<script lang="ts">
    import { createEventDispatcher, onMount, onDestroy } from "svelte";
    import { i18n, type I18nKey } from "../lib/i18n";
    import {
        getSettings,
        setSettings,
        DEFAULT_SETTINGS,
        type Settings,
    } from "../lib/settings";
    import { hasStorageApi } from "../lib/webext";

    const dispatch = createEventDispatcher();

    $: t = (key: I18nKey) => i18n(key);

    const SPEED_PRESETS = [1.0, 1.5, 2.0, 2.5, 3.0];

    let maxSpeed = 3.0;
    let loaded = false;
    const SAVE_DEBOUNCE_MS = 180;
    let saveTimer: number | null = null;
    let pendingSettings: Partial<Settings> | null = null;

    onMount(() => {
        getSettings(["h5_config"]).then((res) => {
            const conf = res.h5_config || {};
            maxSpeed = conf.maxSpeed ?? DEFAULT_SETTINGS.h5_config.maxSpeed!;
            loaded = true;
        });
    });

    $: {
        if (loaded && hasStorageApi("local")) {
            pendingSettings = {
                h5_config: {
                    maxSpeed,
                },
            };
            if (saveTimer) clearTimeout(saveTimer);
            saveTimer = window.setTimeout(() => {
                saveTimer = null;
                if (pendingSettings) {
                    setSettings(pendingSettings);
                    pendingSettings = null;
                }
            }, SAVE_DEBOUNCE_MS);
        }
    }

    onDestroy(() => {
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
        }
        if (pendingSettings && hasStorageApi("local")) {
            setSettings(pendingSettings);
            pendingSettings = null;
        }
    });

    function goBack() {
        dispatch("back");
    }

    function selectSpeed(speed: number) {
        maxSpeed = speed;
    }
</script>

<div class="h-full flex flex-col">
    <div class="px-5 pt-6 pb-3 flex items-center gap-3 relative z-10">
        <button
            class="p-2 -ml-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer text-gray-500 hover:text-gray-900 dark:text-white/70 dark:hover:text-white group"
            on:click={goBack}
            title={t("back")}
        >
            <svg
                class="w-5 h-5 transform group-hover:-translate-x-0.5 transition-transform"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                ><path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2.5"
                    d="M15 19l-7-7 7-7"
                /></svg
            >
        </button>
        <h2
            class="text-lg font-semibold text-gray-900 dark:text-white tracking-tight"
        >
            {t("settings_title")}
        </h2>
    </div>
    <div
        class="h-[1px] w-full bg-gradient-to-r from-transparent via-gray-200 dark:via-white/10 to-transparent mb-2"
    ></div>

    <div
        class="flex-1 overflow-y-auto px-4 pb-4 space-y-5 no-scrollbar relative z-10"
    >
        <section class="space-y-2">
            <div class="flex items-center gap-2 ml-1">
                <span class="h-[10px] w-[2px] rounded-full bg-blue-500/60"></span>
                <h3
                    class="text-[11px] font-semibold tracking-wide text-gray-500 dark:text-white/50"
                >
                    {t("speed_control")}
                </h3>
            </div>
            <div class="glass-panel rounded-xl overflow-hidden p-3">
                <div class="grid grid-cols-5 gap-2">
                    {#each SPEED_PRESETS as speed}
                        <button
                            class="py-2 px-1 rounded-xl text-sm font-medium transition-all cursor-pointer
                                {maxSpeed === speed
                                    ? 'bg-blue-500 text-white shadow-lg shadow-blue-500/30 scale-105'
                                    : 'bg-black/5 dark:bg-white/10 text-gray-700 dark:text-white/70 hover:bg-black/10 dark:hover:bg-white/20'}"
                            on:click={() => selectSpeed(speed)}
                        >
                            {speed}x
                        </button>
                    {/each}
                </div>
                <p class="text-[10px] text-gray-500 dark:text-white/40 mt-3 text-center">
                    按 ` 键在 1x 与选中速度间切换
                </p>
            </div>
        </section>
    </div>
</div>

<style>
    :global(.num-input) {
        appearance: textfield;
        -moz-appearance: textfield;
    }
    :global(.num-input::-webkit-outer-spin-button),
    :global(.num-input::-webkit-inner-spin-button) {
        -webkit-appearance: none;
        margin: 0;
    }
</style>
