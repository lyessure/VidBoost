<script lang="ts">
    import { createEventDispatcher, onMount, onDestroy } from "svelte";
    import { i18n, type I18nKey } from "../lib/i18n";
    import {
        getSettings,
        setSettings,
        DEFAULT_SETTINGS,
        type H5Config,
        type Settings,
    } from "../lib/settings";
    import { hasStorageApi } from "../lib/webext";

    const dispatch = createEventDispatcher();

    $: t = (key: I18nKey) => i18n(key);

    const MIN_SPEED = 0.25;
    const MAX_SPEED = 6.0;
    const SPEED_STEP = 0.01;
    const SPEED_MARKS = [
        { value: MIN_SPEED, label: "0.25x", align: "left" },
        { value: 1, label: "1x", align: "center" },
        { value: 2, label: "2x", align: "center" },
        { value: 3, label: "3x", align: "center" },
        { value: 4, label: "4x", align: "center" },
        { value: 5, label: "5x", align: "center" },
        { value: MAX_SPEED, label: "6x", align: "right" },
    ] as const;

    const DEFAULT_AUTO_SPEED_ENABLED =
        DEFAULT_SETTINGS.h5_config.autoSpeedEnabled ?? true;
    const DEFAULT_STARTUP_SLOWDOWN =
        DEFAULT_SETTINGS.h5_config.autoSpeedStartupSlowdown ?? true;
    const DEFAULT_MIN_BUFFER_SECONDS =
        DEFAULT_SETTINGS.h5_config.autoSpeedMinBufferSeconds ?? 8;
    const DEFAULT_DROP_STEP =
        DEFAULT_SETTINGS.h5_config.autoSpeedDropStep ?? 0.5;
    const DEFAULT_RECOVER_SECONDS =
        DEFAULT_SETTINGS.h5_config.autoSpeedRecoverSeconds ?? 25;

    let maxSpeed = 3.0;
    let speedInput = maxSpeed.toFixed(2);
    let autoSpeedEnabled = DEFAULT_AUTO_SPEED_ENABLED;
    let autoSpeedStartupSlowdown = DEFAULT_STARTUP_SLOWDOWN;
    let autoSpeedMinBufferSeconds = DEFAULT_MIN_BUFFER_SECONDS;
    let autoSpeedDropStep = DEFAULT_DROP_STEP;
    let autoSpeedRecoverSeconds = DEFAULT_RECOVER_SECONDS;
    let baseH5Config: H5Config = { ...DEFAULT_SETTINGS.h5_config };
    let loaded = false;
    const SAVE_DEBOUNCE_MS = 180;
    let saveTimer: number | null = null;
    let pendingSettings: Partial<Settings> | null = null;

    function clampInt(value: number, min: number, max: number, fallback: number): number {
        if (!Number.isFinite(value)) return fallback;
        return Math.min(max, Math.max(min, Math.round(value)));
    }

    function clampFloat(value: number, min: number, max: number, fallback: number): number {
        if (!Number.isFinite(value)) return fallback;
        return Number(Math.min(max, Math.max(min, value)).toFixed(2));
    }

    onMount(() => {
        getSettings(["h5_config"]).then((res) => {
            const conf = res.h5_config || {};
            baseH5Config = { ...DEFAULT_SETTINGS.h5_config, ...conf };
            selectSpeed(conf.maxSpeed ?? DEFAULT_SETTINGS.h5_config.maxSpeed!);
            autoSpeedEnabled =
                typeof conf.autoSpeedEnabled === "boolean"
                    ? conf.autoSpeedEnabled
                    : DEFAULT_AUTO_SPEED_ENABLED;
            autoSpeedStartupSlowdown =
                typeof conf.autoSpeedStartupSlowdown === "boolean"
                    ? conf.autoSpeedStartupSlowdown
                    : DEFAULT_STARTUP_SLOWDOWN;
            autoSpeedMinBufferSeconds = clampInt(
                conf.autoSpeedMinBufferSeconds ?? DEFAULT_MIN_BUFFER_SECONDS,
                2,
                30,
                DEFAULT_MIN_BUFFER_SECONDS,
            );
            autoSpeedDropStep = clampFloat(
                conf.autoSpeedDropStep ?? DEFAULT_DROP_STEP,
                0.1,
                2.0,
                DEFAULT_DROP_STEP,
            );
            autoSpeedRecoverSeconds = clampInt(
                conf.autoSpeedRecoverSeconds ?? DEFAULT_RECOVER_SECONDS,
                5,
                120,
                DEFAULT_RECOVER_SECONDS,
            );
            loaded = true;
        });
    });

    $: {
        if (loaded && hasStorageApi("local")) {
            pendingSettings = {
                h5_config: {
                    ...baseH5Config,
                    maxSpeed,
                    autoSpeedEnabled,
                    autoSpeedStartupSlowdown,
                    autoSpeedMinBufferSeconds,
                    autoSpeedDropStep,
                    autoSpeedRecoverSeconds,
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

    function resetAdaptiveSpeedDefaults() {
        autoSpeedMinBufferSeconds = DEFAULT_MIN_BUFFER_SECONDS;
        autoSpeedDropStep = DEFAULT_DROP_STEP;
        autoSpeedRecoverSeconds = DEFAULT_RECOVER_SECONDS;
    }

    function commitMinBufferInput() {
        autoSpeedMinBufferSeconds = clampInt(
            Number(autoSpeedMinBufferSeconds),
            2,
            30,
            DEFAULT_MIN_BUFFER_SECONDS,
        );
    }

    function commitDropStepInput() {
        autoSpeedDropStep = clampFloat(
            Number(autoSpeedDropStep),
            0.1,
            2.0,
            DEFAULT_DROP_STEP,
        );
    }

    function commitRecoverSecondsInput() {
        autoSpeedRecoverSeconds = clampInt(
            Number(autoSpeedRecoverSeconds),
            5,
            120,
            DEFAULT_RECOVER_SECONDS,
        );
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
        if (!Number.isFinite(speed)) return;
        maxSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
        speedInput = maxSpeed.toFixed(2);
    }

    function sanitizeSpeedInput(raw: string): string {
        const cleaned = raw.replace(/[^\d.]/g, "");
        const dotIndex = cleaned.indexOf(".");
        if (dotIndex === -1) return cleaned;
        return (
            cleaned.slice(0, dotIndex + 1) +
            cleaned.slice(dotIndex + 1).replace(/\./g, "")
        );
    }

    function handleSpeedInput(event: Event) {
        const input = event.currentTarget as HTMLInputElement;
        const sanitized = sanitizeSpeedInput(input.value);
        if (sanitized !== input.value) {
            input.value = sanitized;
        }
        speedInput = sanitized;
        if (sanitized !== "" && sanitized !== ".") {
            const speed = Number(sanitized);
            if (Number.isFinite(speed)) {
                maxSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
            }
        }
    }

    function handleSpeedSliderInput(event: Event) {
        const value = (event.currentTarget as HTMLInputElement).value;
        selectSpeed(Number(value));
    }

    function commitSpeedInput() {
        if (speedInput.trim() === "" || speedInput === ".") {
            speedInput = maxSpeed.toFixed(2);
            return;
        }
        const speed = Number(speedInput);
        if (!Number.isFinite(speed)) {
            speedInput = maxSpeed.toFixed(2);
            return;
        }
        selectSpeed(speed);
    }

    function handleSpeedInputKeydown(event: KeyboardEvent) {
        if (event.key === "Enter") {
            commitSpeedInput();
            (event.currentTarget as HTMLInputElement).blur();
            return;
        }
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const delta = event.key === "ArrowUp" ? SPEED_STEP : -SPEED_STEP;
            const base =
                speedInput !== "" && speedInput !== "." && Number.isFinite(Number(speedInput))
                    ? Number(speedInput)
                    : maxSpeed;
            selectSpeed(Number((base + delta).toFixed(2)));
        }
    }

    $: speedProgress = ((maxSpeed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED)) * 100;
    function speedMarkPosition(speed: number) {
        return ((speed - MIN_SPEED) / (MAX_SPEED - MIN_SPEED)) * 100;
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
                <div class="flex items-baseline justify-between px-1">
                    <span class="text-[10px] text-gray-500 dark:text-white/45">当前默认倍速</span>
                    <div class="flex items-center gap-1">
                        <input
                            class="num-input w-16 rounded-lg border border-black/10 bg-black/5 px-2 py-1 text-right text-sm font-semibold tabular-nums text-gray-900 outline-none transition-all focus:border-blue-500/50 focus:bg-black/10 dark:border-white/20 dark:bg-white/10 dark:text-white dark:focus:border-blue-400/50 dark:focus:bg-white/20"
                            type="text"
                            inputmode="decimal"
                            value={speedInput}
                            aria-label="直接输入默认播放速度"
                            on:input={handleSpeedInput}
                            on:change={commitSpeedInput}
                            on:blur={commitSpeedInput}
                            on:keydown={handleSpeedInputKeydown}
                        />
                        <span class="text-sm font-medium text-gray-500 dark:text-white/50">x</span>
                    </div>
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
                        on:input={handleSpeedSliderInput}
                    />
                    <div class="speed-marks mt-1 text-[10px] text-gray-400 dark:text-white/35 tabular-nums">
                        {#each SPEED_MARKS as mark}
                            <span
                                style={`left: ${speedMarkPosition(mark.value)}%; transform: translateX(${mark.align === "left" ? "0" : mark.align === "right" ? "-100%" : "-50%"})`}
                            >{mark.label}</span>
                        {/each}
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

        <section class="space-y-2">
            <div class="flex items-center gap-2 ml-1">
                <span class="h-[10px] w-[2px] rounded-full bg-blue-500/60"></span>
                <h3
                    class="text-[11px] font-semibold tracking-wide text-gray-500 dark:text-white/50"
                >
                    卡顿自动降速
                </h3>
            </div>
            <div class="glass-panel rounded-xl overflow-hidden p-3 space-y-3">
                <div class="flex items-center justify-between gap-3">
                    <div>
                        <div class="text-xs font-medium text-gray-900 dark:text-white">
                            缓冲不足时自动降速
                        </div>
                        <div class="text-[10px] text-gray-500 dark:text-white/45 mt-0.5">
                            最低降至 1x，缓冲恢复健康后逐步回升至默认倍速
                        </div>
                    </div>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={autoSpeedEnabled}
                        aria-label="卡顿自动降速"
                        class={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                            autoSpeedEnabled
                                ? "bg-blue-500"
                                : "bg-gray-300 dark:bg-white/20"
                        }`}
                        on:click={() => (autoSpeedEnabled = !autoSpeedEnabled)}
                    >
                        <span
                            class={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                autoSpeedEnabled ? "translate-x-4" : "translate-x-1"
                            }`}
                        ></span>
                    </button>
                </div>

                {#if autoSpeedEnabled}
                    <div class="h-[1px] bg-black/5 dark:bg-white/10"></div>

                    <div class="flex items-center justify-between gap-3">
                        <div>
                            <div class="text-xs text-gray-800 dark:text-white/85">
                                起播预缓冲
                            </div>
                            <div class="text-[10px] text-gray-500 dark:text-white/40 mt-0.5">
                                缓冲不足时从 1x 起播，按缓冲和下载情况自动提速
                            </div>
                        </div>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={autoSpeedStartupSlowdown}
                            aria-label="起播预缓冲"
                            class={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                                autoSpeedStartupSlowdown
                                    ? "bg-blue-500"
                                    : "bg-gray-300 dark:bg-white/20"
                            }`}
                            on:click={() => (autoSpeedStartupSlowdown = !autoSpeedStartupSlowdown)}
                        >
                            <span
                                class={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                                    autoSpeedStartupSlowdown ? "translate-x-4" : "translate-x-1"
                                }`}
                            ></span>
                        </button>
                    </div>

                    <div class="h-[1px] bg-black/5 dark:bg-white/10"></div>

                    <div class="space-y-2.5">
                        <div class="flex items-center justify-between gap-2">
                            <div>
                                <div class="text-xs text-gray-800 dark:text-white/85">
                                    缓冲警戒阈值
                                </div>
                                <div class="text-[10px] text-gray-500 dark:text-white/40">
                                    样本不足时使用，之后按补充间隔和速度动态计算
                                </div>
                            </div>
                            <div class="flex items-center gap-1">
                                <input
                                    class="num-input w-14 rounded-lg border border-black/10 bg-black/5 px-2 py-1 text-right text-xs font-semibold tabular-nums text-gray-900 outline-none focus:border-blue-500/50 dark:border-white/20 dark:bg-white/10 dark:text-white"
                                    type="number"
                                    min="2"
                                    max="30"
                                    step="1"
                                    aria-label="缓冲警戒阈值（秒）"
                                    bind:value={autoSpeedMinBufferSeconds}
                                    on:blur={commitMinBufferInput}
                                    on:change={commitMinBufferInput}
                                />
                                <span class="text-xs text-gray-500 dark:text-white/50 w-4">秒</span>
                            </div>
                        </div>

                        <div class="flex items-center justify-between gap-2">
                            <div>
                                <div class="text-xs text-gray-800 dark:text-white/85">
                                    每次降速幅度
                                </div>
                                <div class="text-[10px] text-gray-500 dark:text-white/40">
                                    常规降速步长，紧急时可直接降至 1x
                                </div>
                            </div>
                            <div class="flex items-center gap-1">
                                <input
                                    class="num-input w-14 rounded-lg border border-black/10 bg-black/5 px-2 py-1 text-right text-xs font-semibold tabular-nums text-gray-900 outline-none focus:border-blue-500/50 dark:border-white/20 dark:bg-white/10 dark:text-white"
                                    type="number"
                                    min="0.1"
                                    max="2.0"
                                    step="0.05"
                                    aria-label="每次降速幅度"
                                    bind:value={autoSpeedDropStep}
                                    on:blur={commitDropStepInput}
                                    on:change={commitDropStepInput}
                                />
                                <span class="text-xs text-gray-500 dark:text-white/50 w-4">x</span>
                            </div>
                        </div>

                        <div class="flex items-center justify-between gap-2">
                            <div>
                                <div class="text-xs text-gray-800 dark:text-white/85">
                                    健康恢复等待
                                </div>
                                <div class="text-[10px] text-gray-500 dark:text-white/40">
                                    基础等待时间，缓冲增长快时提前回升，反复卡顿时延长
                                </div>
                            </div>
                            <div class="flex items-center gap-1">
                                <input
                                    class="num-input w-14 rounded-lg border border-black/10 bg-black/5 px-2 py-1 text-right text-xs font-semibold tabular-nums text-gray-900 outline-none focus:border-blue-500/50 dark:border-white/20 dark:bg-white/10 dark:text-white"
                                    type="number"
                                    min="5"
                                    max="120"
                                    step="1"
                                    aria-label="健康恢复等待（秒）"
                                    bind:value={autoSpeedRecoverSeconds}
                                    on:blur={commitRecoverSecondsInput}
                                    on:change={commitRecoverSecondsInput}
                                />
                                <span class="text-xs text-gray-500 dark:text-white/50 w-4">秒</span>
                            </div>
                        </div>

                        <div class="flex items-center justify-between pt-1">
                            <span class="text-[10px] text-gray-500 dark:text-white/40">
                                默认：8 秒 / 降 0.5x / 等 25 秒
                            </span>
                            <button
                                type="button"
                                class="rounded-lg bg-black/5 px-2 py-1 text-[10px] font-medium text-gray-600 transition-colors hover:bg-black/10 dark:bg-white/10 dark:text-white/65 dark:hover:bg-white/15"
                                on:click={resetAdaptiveSpeedDefaults}
                            >
                                恢复默认
                            </button>
                        </div>
                    </div>
                {/if}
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

    .speed-marks {
        position: relative;
        height: 14px;
    }

    .speed-marks span {
        position: absolute;
        white-space: nowrap;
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
