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

    const MIN_SPEED = 0.25;
    const MAX_SPEED = 6.0;
    const SPEED_STEP = 0.01;

    let maxSpeed = 3.0;
    let loaded = false;
    const SAVE_DEBOUNCE_MS = 180;
    let saveTimer: number | null = null;
    let pendingSettings: Partial<Settings> | null = null;

    onMount(() => {
        getSettings(["h5_config"]).then((res) => {
            const conf = res.h5_config || {};
            selectSpeed(conf.maxSpeed ?? DEFAULT_SETTINGS.h5_config.maxSpeed!);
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
        maxSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
    }

    function handleSpeedInput(event: Event) {
        selectSpeed(Number((event.currentTarget as HTMLInputElement).value));
    }

    $: speedProgress = ((maxSpeed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED)) * 100;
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
                <div class="flex items-baseline justify-between px-1">
                    <span class="text-[10px] text-gray-500 dark:text-white/45">当前默认倍速</span>
                    <output class="text-2xl font-semibold tracking-tight text-blue-500 tabular-nums">
                        {maxSpeed.toFixed(2)}x
                    </output>
                </div>
                <div class="mt-3 px-1">
                    <input
                        class="speed-slider"
                        type="range"
                        min={MIN_SPEED}
                        max={MAX_SPEED}
                        step={SPEED_STEP}
                        value={maxSpeed}
                        aria-label="默认播放速度"
                        style={`--speed-progress: ${speedProgress}%`}
                        on:input={handleSpeedInput}
                    />
                    <div class="mt-1 flex justify-between text-[10px] text-gray-400 dark:text-white/35 tabular-nums">
                        <span>0.25x</span>
                        <span>1x</span>
                        <span>2x</span>
                        <span>3x</span>
                        <span>4x</span>
                        <span>5x</span>
                        <span>6x</span>
                    </div>
                </div>
                <div class="mt-3 flex items-center justify-between gap-2">
                    <button
                        class="rounded-lg bg-black/5 px-2.5 py-1.5 text-[11px] font-medium text-gray-600 transition-colors hover:bg-black/10 dark:bg-white/10 dark:text-white/65 dark:hover:bg-white/15"
                        on:click={() => selectSpeed(1)}
                    >
                        重置为 1x
                    </button>
                    <span class="text-right text-[10px] text-gray-500 dark:text-white/40">拖动滑块以 0.01x 精细调速</span>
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

    .speed-slider {
        width: 100%;
        height: 6px;
        appearance: none;
        border-radius: 999px;
        outline: none;
        cursor: grab;
        background: linear-gradient(to right, #3b82f6 0%, #60a5fa var(--speed-progress), rgba(148, 163, 184, 0.28) var(--speed-progress), rgba(148, 163, 184, 0.28) 100%);
    }

    .speed-slider:active {
        cursor: grabbing;
    }

    .speed-slider::-webkit-slider-thumb {
        width: 18px;
        height: 18px;
        appearance: none;
        border: 3px solid white;
        border-radius: 50%;
        background: #3b82f6;
        box-shadow: 0 2px 8px rgba(37, 99, 235, 0.35);
    }

    .speed-slider::-moz-range-thumb {
        width: 12px;
        height: 12px;
        border: 3px solid white;
        border-radius: 50%;
        background: #3b82f6;
        box-shadow: 0 2px 8px rgba(37, 99, 235, 0.35);
    }
</style>
