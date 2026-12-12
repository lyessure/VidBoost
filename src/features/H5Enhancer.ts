import { InputManager } from '../lib/InputManager';
import { PlaybackSupply } from '../lib/playbackSupply';
import { VideoController } from '../lib/VideoController';
import {
    getVideoTitleSelectorsForHost
} from '../lib/siteProfiles';
import { DEFAULT_SETTINGS, type H5Config as StoredH5Config, type Settings } from '../lib/settings-content';
import type { YouTubeSubtitleRuntimeStatus } from './YouTubeSubtitleOverlay';
import type { YouTubeCdnRuntimeStatus } from './YouTubeCdnStatus';
import type { Feature } from './Feature';

type H5Config = {
    maxSpeed: number;
    autoSpeedEnabled: boolean;
    autoSpeedStartupSlowdown: boolean;
    autoSpeedMinBufferSeconds: number;
    autoSpeedDropStep: number;
    autoSpeedRecoverSeconds: number;
};

type BufferHistoryEntry = {
    at: number;
    event: string;
    rate: number;
    bufferAhead: number;
    drainRate: number | null;
    readyState: number;
};

const SPEED_BADGE_SELECTOR = '[data-vb-speed-title-badge]';
const BUFFER_SAMPLE_INTERVAL_MS = 500;
const SEEK_GRACE_MS = 1200;
const VIDEO_INIT_GRACE_MS = 2000;
const STALL_LOG_COOLDOWN_MS = 1500;
const MAX_BUFFER_HISTORY = 24;
const METADATA_RELOAD_GRACE_MS = 3000;
const MAX_METADATA_RELOAD_GUARD_RETRIES = 6;
const STARTUP_WARMUP_STABLE_SECONDS = 1;
const STARTUP_RATE_STEP = 0.5;
const MIN_AUTO_SPEED = 1.0;
const MIN_BACKOFF_WINDOW_SECONDS = 45;
const BUFFER_RANGE_GAP_TOLERANCE_SECONDS = 0.5;
const RATE_EPSILON = 0.01;

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
}

export class H5Enhancer implements Feature {
    private input = InputManager.getInstance();
    private videoCtrl = VideoController.getInstance();
    private enabled = false;
    private activeVideo: HTMLVideoElement | null = null;
    private titleObserver: MutationObserver | null = null;
    private unsubscribeVideo: (() => void) | null = null;
    private playbackInfoPopover: HTMLElement | null = null;
    private readonly boundHandleRateChange = this.handleRateChange.bind(this);
    private readonly boundStartTitleObserver = this.startTitleObserver.bind(this);
    private readonly boundApplyDefaultSpeed = this.applyDefaultSpeedForVideo.bind(this);
    private readonly boundHandlePlaybackInfoKeydown = this.handlePlaybackInfoKeydown.bind(this);
    private readonly boundHandleVideoWaiting = this.handleVideoWaiting.bind(this);
    private readonly boundHandleVideoSeeking = this.handleVideoSeeking.bind(this);

    private readonly boundHandleVideoSeeked = () => {
        this.resetBufferMonitorState();
        this.seekGraceUntil = Date.now() + SEEK_GRACE_MS;
    };

    private bufferMonitorTimer: number | null = null;
    private prevBufferAhead: number | null = null;
    private lastSampleAt = 0;
    private sampleInterval = BUFFER_SAMPLE_INTERVAL_MS;
    private seekGraceUntil = 0;
    private samples: { at: number; end: number }[] = [];
    private recoveryWait = 0;
    private healthySeconds = 0;
    private lastDropAt = 0;
    private lastStallLogAt = 0;
    private lastRecoverAt = 0;
    private consecutiveCleanRecoveries = 0;
    private recoverBackoffMultiplier = 1;
    private videoAttachedAt = 0;
    private autoAdjusted = false;
    private autoSlowedRate: number | null = null;
    private startupWarmupActive = false;
    private startupWarmupStableSeconds = 0;
    private applyingInternalSpeed = false;
    private lastAppliedPageUrl = '';
    private lastAppliedVideoDuration: number | null = null;
    private lastMetadataReloadAt = 0;
    private metadataReloadGuardRetries = 0;
    private lastInternalSpeedAt = 0;
    private bufferHistory: BufferHistoryEntry[] = [];
    private supplyModel = new PlaybackSupply();
    private displayedSupply: number | null = null;

    private config: H5Config = {
        maxSpeed: DEFAULT_SETTINGS.h5_config.maxSpeed ?? 3.0,
        autoSpeedEnabled: DEFAULT_SETTINGS.h5_config.autoSpeedEnabled ?? true,
        autoSpeedStartupSlowdown: DEFAULT_SETTINGS.h5_config.autoSpeedStartupSlowdown ?? true,
        autoSpeedMinBufferSeconds: DEFAULT_SETTINGS.h5_config.autoSpeedMinBufferSeconds ?? 8,
        autoSpeedDropStep: DEFAULT_SETTINGS.h5_config.autoSpeedDropStep ?? 0.5,
        autoSpeedRecoverSeconds: DEFAULT_SETTINGS.h5_config.autoSpeedRecoverSeconds ?? 25
    };
    private readonly listenerIds = [
        'h5-speed-toggle'
    ];

    constructor(
        private readonly getSubtitleRuntimeStatus: () => YouTubeSubtitleRuntimeStatus,
        private readonly getCdnRuntimeStatus: () => YouTubeCdnRuntimeStatus
    ) {}

    mount() {
        this.enabled = true;
        this.installSpeedTitleBadge();
        this.registerShortcuts();
        this.syncBufferMonitor();
    }

    unmount() {
        this.enabled = false;
        this.stopBufferMonitor();
        this.listenerIds.forEach(id => this.input.off(id));
        this.removeSpeedTitleBadge();
        this.titleObserver?.disconnect();
        this.titleObserver = null;
        document.removeEventListener('DOMContentLoaded', this.boundStartTitleObserver);
        this.unsubscribeVideo?.();
        this.unsubscribeVideo = null;
        this.setActiveVideo(null);
    }

    updateSettings(settings: unknown) {
        const payload = settings as Partial<Settings> | null;
        this.updateLocalConfig(payload?.h5_config ?? DEFAULT_SETTINGS.h5_config);
    }

    private updateLocalConfig(newConf: Partial<StoredH5Config>) {
        const defaults = DEFAULT_SETTINGS.h5_config;
        this.config = {
            maxSpeed: clampNumber(newConf.maxSpeed, defaults.maxSpeed ?? 3.0, 0.25, 6.0),
            autoSpeedEnabled: typeof newConf.autoSpeedEnabled === 'boolean'
                ? newConf.autoSpeedEnabled
                : (defaults.autoSpeedEnabled ?? true),
            autoSpeedStartupSlowdown: typeof newConf.autoSpeedStartupSlowdown === 'boolean'
                ? newConf.autoSpeedStartupSlowdown
                : (defaults.autoSpeedStartupSlowdown ?? true),
            autoSpeedMinBufferSeconds: clampNumber(
                newConf.autoSpeedMinBufferSeconds,
                defaults.autoSpeedMinBufferSeconds ?? 8,
                2,
                30
            ),
            autoSpeedDropStep: clampNumber(
                newConf.autoSpeedDropStep,
                defaults.autoSpeedDropStep ?? 0.5,
                0.1,
                2.0
            ),
            autoSpeedRecoverSeconds: clampNumber(
                newConf.autoSpeedRecoverSeconds,
                defaults.autoSpeedRecoverSeconds ?? 25,
                5,
                120
            )
        };
        if (!this.config.autoSpeedEnabled) {
            this.resetBufferMonitorState(true);
        } else if (!this.config.autoSpeedStartupSlowdown && this.startupWarmupActive) {
            const video = this.activeVideo;
            this.resetBufferMonitorState(true);
            if (video) {
                this.applySpeed(this.config.maxSpeed, true, video);
            }
        } else if (
            this.autoAdjusted &&
            this.activeVideo &&
            this.activeVideo.playbackRate >= this.config.maxSpeed - RATE_EPSILON
        ) {
            this.resetBufferMonitorState(true);
        }
        this.syncBufferMonitor();
        this.syncSpeedTitleBadge();
        this.refreshPlaybackInfoPopover();
    }

    // --- Video title speed badge ---

    private installSpeedTitleBadge() {
        this.unsubscribeVideo = this.videoCtrl.subscribe((video) => this.setActiveVideo(video));
        this.setActiveVideo(this.videoCtrl.video);

        this.startTitleObserver();
    }

    private startTitleObserver() {
        if (!this.enabled || this.titleObserver) return;
        if (!document.body) {
            document.addEventListener('DOMContentLoaded', this.boundStartTitleObserver, { once: true });
            return;
        }

        this.titleObserver = new MutationObserver(() => this.syncSpeedTitleBadge());
        this.titleObserver.observe(document.body, { childList: true, subtree: true });
        this.syncSpeedTitleBadge();
    }

    private isSameVideoContext(video: HTMLVideoElement): boolean {
        if (this.lastAppliedPageUrl !== window.location.href) return false;
        if (
            this.lastAppliedVideoDuration !== null &&
            Number.isFinite(video.duration) &&
            video.duration > 0 &&
            Math.abs(video.duration - this.lastAppliedVideoDuration) > 1.0
        ) {
            return false;
        }
        return true;
    }

    private setActiveVideo(video: HTMLVideoElement | null) {
        if (this.activeVideo === video) return;
        this.activeVideo?.removeEventListener('ratechange', this.boundHandleRateChange);
        this.activeVideo?.removeEventListener('loadedmetadata', this.boundApplyDefaultSpeed);
        this.activeVideo?.removeEventListener('waiting', this.boundHandleVideoWaiting);
        this.activeVideo?.removeEventListener('seeking', this.boundHandleVideoSeeking);
        this.activeVideo?.removeEventListener('seeked', this.boundHandleVideoSeeked);
        this.activeVideo = video;
        this.seekGraceUntil = 0;
        this.videoAttachedAt = video ? Date.now() : 0;

        const isSamePageSlowed =
            Boolean(video) &&
            this.autoAdjusted &&
            this.autoSlowedRate !== null &&
            this.isSameVideoContext(video!);

        if (!isSamePageSlowed) {
            this.lastAppliedPageUrl = '';
            this.lastAppliedVideoDuration = null;
            this.bufferHistory = [];
            this.resetBufferMonitorState(true);
        } else {
            this.resetBufferMonitorState();
        }

        this.activeVideo?.addEventListener('ratechange', this.boundHandleRateChange);
        this.activeVideo?.addEventListener('loadedmetadata', this.boundApplyDefaultSpeed);
        this.activeVideo?.addEventListener('waiting', this.boundHandleVideoWaiting);
        this.activeVideo?.addEventListener('seeking', this.boundHandleVideoSeeking);
        this.activeVideo?.addEventListener('seeked', this.boundHandleVideoSeeked);

        if (this.activeVideo?.readyState) {
            if (isSamePageSlowed && this.autoSlowedRate !== null) {
                this.applySpeed(this.autoSlowedRate, true, this.activeVideo);
            } else {
                this.applyDefaultSpeed(this.activeVideo);
            }
        }
        this.syncBufferMonitor();
        this.syncSpeedTitleBadge();
        this.refreshPlaybackInfoPopover();
    }

    private applyDefaultSpeedForVideo(event: Event) {
        const video = event.currentTarget;
        if (!(video instanceof HTMLVideoElement)) return;
        this.lastMetadataReloadAt = Date.now();
        this.metadataReloadGuardRetries = 0;
        // Same-video quality switches can re-fire loadedmetadata; keep auto-slowed speed instead of jumping back to maxSpeed.
        if (this.autoAdjusted && this.autoSlowedRate !== null && this.isSameVideoContext(video)) {
            this.supplyModel.reset();
            this.resetBufferMonitorState();
            if (Math.abs(video.playbackRate - this.autoSlowedRate) > RATE_EPSILON) {
                this.applySpeed(this.autoSlowedRate, true, video);
            }
            return;
        }
        this.applyDefaultSpeed(video);
    }

    private getStartupTargetBufferSeconds(): number {
        if (this.supplyModel.capacity !== null) {
            return this.supplyModel.safeBuffer(this.config.maxSpeed, this.config.autoSpeedMinBufferSeconds);
        }
        const minBuffer = this.config.autoSpeedMinBufferSeconds;
        const extraMargin = Math.min(6, Math.max(3, minBuffer * 0.4));
        return Math.max(minBuffer + extraMargin, this.config.maxSpeed * 4.0);
    }

    private applyDefaultSpeed(video: HTMLVideoElement) {
        if (!this.enabled) return;
        this.supplyModel.reset();
        this.lastMetadataReloadAt = Date.now();
        this.metadataReloadGuardRetries = 0;
        this.lastAppliedPageUrl = window.location.href;
        this.lastAppliedVideoDuration =
            Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;

        const bufferAhead = this.getBufferAhead(video);
        const isBufferedToEnd = this.isBufferedToEnd(video, bufferAhead);
        const shouldStartupSlowdown =
            this.config.autoSpeedEnabled &&
            this.config.autoSpeedStartupSlowdown &&
            this.config.maxSpeed > MIN_AUTO_SPEED + RATE_EPSILON &&
            !isBufferedToEnd &&
            bufferAhead < this.getStartupTargetBufferSeconds();
        const initialRate = shouldStartupSlowdown ? MIN_AUTO_SPEED : this.config.maxSpeed;

        this.lastInternalSpeedAt = Date.now();
        this.applyingInternalSpeed = true;
        try {
            try {
                video.defaultPlaybackRate = initialRate;
            } catch {
                // Some sites reject default playback rate writes.
            }
            video.playbackRate = initialRate;
        } finally {
            this.applyingInternalSpeed = false;
        }
        this.resetBufferMonitorState(true);
        if (shouldStartupSlowdown && initialRate < this.config.maxSpeed - RATE_EPSILON) {
            this.autoAdjusted = true;
            this.autoSlowedRate = initialRate;
            this.startupWarmupActive = true;
            this.startupWarmupStableSeconds = 0;
        }
        this.syncSpeedTitleBadge();
        this.refreshPlaybackInfoPopover();
        this.recordBufferHistory(
            shouldStartupSlowdown && initialRate < this.config.maxSpeed - RATE_EPSILON
                ? 'startup-slow'
                : 'startup',
            video,
            bufferAhead,
            null
        );
    }

    private handleRateChange() {
        const video = this.activeVideo;
        const isRecentInternalSpeed = Date.now() - this.lastInternalSpeedAt < 150;
        if (!this.applyingInternalSpeed && video) {
            const currentRate = video.playbackRate;
            const matchesAutoSlowed =
                this.autoSlowedRate !== null &&
                Math.abs(currentRate - this.autoSlowedRate) <= RATE_EPSILON;
            const inMetadataReloadGrace =
                Date.now() - this.lastMetadataReloadAt < METADATA_RELOAD_GRACE_MS &&
                this.isSameVideoContext(video);

            if (inMetadataReloadGrace && this.autoAdjusted && this.autoSlowedRate !== null) {
                if (!matchesAutoSlowed && this.metadataReloadGuardRetries < MAX_METADATA_RELOAD_GUARD_RETRIES) {
                    this.metadataReloadGuardRetries += 1;
                    this.recordBufferHistory('guard-restore', video, this.getBufferAhead(video), null);
                    this.applySpeed(this.autoSlowedRate, true, video);
                    return;
                }
            } else if (!isRecentInternalSpeed && !matchesAutoSlowed) {
                // External/manual speed change: respect user's chosen speed and exit auto-slowed state.
                this.recordBufferHistory('external-rate', video, this.getBufferAhead(video), null);
                this.resetBufferMonitorState(true);
            }
        }
        this.syncSpeedTitleBadge();
        this.refreshPlaybackInfoPopover();
    }

    private removeSpeedTitleBadge() {
        this.closePlaybackInfoPopover();
        document.querySelectorAll(SPEED_BADGE_SELECTOR).forEach((badge) => badge.remove());
    }

    private syncSpeedTitleBadge() {
        if (!this.enabled) return;

        const rate = this.activeVideo?.playbackRate ?? this.videoCtrl.video?.playbackRate ?? 1;
        const selectors = getVideoTitleSelectorsForHost();
        if (!selectors) return;
        const title = selectors
            .map((selector) => document.querySelector<HTMLElement>(selector))
            .find((element): element is HTMLElement => Boolean(element));
        if (!title) {
            this.closePlaybackInfoPopover();
            return;
        }

        const text = `${rate.toFixed(2)}x`;
        const badges = Array.from(document.querySelectorAll<HTMLElement>(SPEED_BADGE_SELECTOR));
        const badge = badges.find((element) => element.parentElement === title);
        badges
            .filter((element) => element !== badge)
            .forEach((element) => element.remove());

        const isAutoSlowed = this.config.autoSpeedEnabled && this.autoAdjusted;
        const nextText = `倍速 ${text}`;
        const nextTitle = !isAutoSlowed
            ? '悬停查看播放与字幕参数'
            : this.startupWarmupActive
                ? '起播预缓冲中，悬停查看播放与字幕参数'
                : '卡顿自动降速中，悬停查看播放与字幕参数';

        if (badge) {
            if (badge.title !== nextTitle) badge.title = nextTitle;
            this.applySpeedBadgeAppearance(badge, isAutoSlowed);
            const icon = badge.querySelector<HTMLElement>('[data-vb-speed-title-badge-icon]');
            const label = badge.querySelector<HTMLElement>('[data-vb-speed-title-badge-label]');
            if (icon && label) {
                this.applySpeedBadgeIcon(icon, isAutoSlowed);
                if (label.textContent !== nextText) label.textContent = nextText;
            } else {
                this.setSpeedBadgeContent(badge, nextText, isAutoSlowed);
            }
            return;
        }

        const nextBadge = document.createElement('button');
        nextBadge.type = 'button';
        nextBadge.dataset.vbSpeedTitleBadge = '';
        nextBadge.setAttribute('aria-label', '查看播放与字幕参数');
        nextBadge.title = nextTitle;
        this.setSpeedBadgeContent(nextBadge, nextText, isAutoSlowed);
        nextBadge.style.cssText = 'display:inline-flex;align-items:center;margin-right:10px;padding:3px 8px;color:currentColor;background:rgba(127,127,127,.12);border:1px solid rgba(127,127,127,.25);border-radius:6px;font:600 12px/1 Roboto,Arial,sans-serif;opacity:.8;vertical-align:middle;white-space:nowrap;cursor:help';
        this.applySpeedBadgeAppearance(nextBadge, isAutoSlowed);
        nextBadge.addEventListener('mouseenter', (event) => {
            this.openPlaybackInfoPopover(event.clientX, event.clientY);
        });
        nextBadge.addEventListener('mouseleave', () => this.closePlaybackInfoPopover());
        nextBadge.addEventListener('mousedown', (event) => event.stopPropagation());
        title.insertBefore(nextBadge, title.firstChild);
    }

    private setSpeedBadgeContent(badge: HTMLElement, text: string, isAutoSlowed: boolean) {
        const icon = document.createElement('span');
        icon.dataset.vbSpeedTitleBadgeIcon = '';
        icon.setAttribute('aria-hidden', 'true');
        icon.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;margin-right:4px;font-size:13px;line-height:1';
        this.applySpeedBadgeIcon(icon, isAutoSlowed);

        const label = document.createElement('span');
        label.dataset.vbSpeedTitleBadgeLabel = '';
        label.textContent = text;
        badge.replaceChildren(icon, label);
    }

    private applySpeedBadgeAppearance(badge: HTMLElement, isAutoSlowed: boolean) {
        badge.style.background = isAutoSlowed ? 'rgba(245,158,11,.16)' : 'rgba(127,127,127,.12)';
        badge.style.borderColor = isAutoSlowed ? 'rgba(245,158,11,.55)' : 'rgba(127,127,127,.25)';
        badge.style.opacity = isAutoSlowed ? '1' : '.8';
    }

    private applySpeedBadgeIcon(icon: HTMLElement, isAutoSlowed: boolean) {
        const nextMode = isAutoSlowed ? 'slow' : 'info';
        if (icon.dataset.vbIconMode === nextMode) return;
        icon.dataset.vbIconMode = nextMode;

        if (!isAutoSlowed) {
            icon.style.color = '';
            icon.textContent = 'ⓘ';
            return;
        }

        icon.style.color = '#f59e0b';
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('width', '14');
        svg.setAttribute('height', '14');
        svg.setAttribute('fill', 'none');
        svg.style.display = 'block';

        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', 'M4 4.5L8 8.5L12 4.5M4 8.5L8 12.5L12 8.5');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '2.2');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        svg.appendChild(path);
        icon.replaceChildren(svg);
    }

    private openPlaybackInfoPopover(pointerX: number, pointerY: number) {
        this.closePlaybackInfoPopover();
        const popover = document.createElement('div');
        popover.dataset.vbPlaybackInfoPopover = '';
        popover.setAttribute('role', 'dialog');
        popover.setAttribute('aria-label', '播放与字幕参数');
        popover.style.cssText = 'position:fixed;z-index:2147483647;width:260px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);box-sizing:border-box;overflow:auto;padding:12px;color:#1f2937;background:#fff;border:1px solid rgba(71,85,105,.24);border-radius:8px;box-shadow:0 10px 28px rgba(15,23,42,.18);font:13px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';

        const title = document.createElement('div');
        title.textContent = '播放与字幕参数';
        title.style.cssText = 'margin-bottom:8px;font-weight:600;color:#334155';
        popover.append(title);

        const details = document.createElement('div');
        details.dataset.vbPlaybackInfoDetails = '';
        details.style.cssText = 'display:grid;grid-template-columns:auto 1fr;gap:5px 12px';
        this.renderPlaybackInfoDetails(details);
        popover.append(details);
        document.body.append(popover);
        this.positionPlaybackInfoPopover(popover, pointerX, pointerY);
        this.playbackInfoPopover = popover;
        document.addEventListener('keydown', this.boundHandlePlaybackInfoKeydown);
    }

    private renderPlaybackInfoDetails(details: HTMLElement) {
        const nodes: HTMLElement[] = [];
        this.getPlaybackInfoEntries().forEach(([label, value]) => {
            const labelElement = document.createElement('span');
            labelElement.textContent = label;
            labelElement.style.cssText = 'color:#64748b;white-space:nowrap';
            const valueElement = document.createElement('span');
            valueElement.textContent = value;
            valueElement.style.cssText = 'min-width:0;color:#334155;overflow-wrap:anywhere;text-align:right';
            nodes.push(labelElement, valueElement);
        });
        details.replaceChildren(...nodes);
    }

    private refreshPlaybackInfoPopover() {
        if (!this.playbackInfoPopover) return;
        const details = this.playbackInfoPopover.querySelector<HTMLElement>('[data-vb-playback-info-details]');
        if (details) {
            this.renderPlaybackInfoDetails(details);
        }
    }

    private getPlaybackInfoEntries(): Array<[string, string]> {
        const rate = this.activeVideo?.playbackRate ?? this.videoCtrl.video?.playbackRate ?? 1;
        const video = this.activeVideo ?? this.videoCtrl.video;
        const subtitle = this.getSubtitleRuntimeStatus();
        const cdn = this.getCdnRuntimeStatus();
        const cdnCountry = !cdn.enabled
            ? '未开启'
            : cdn.countryCode
                ? `${cdn.countryName} (${cdn.countryCode})`
                : '获取中';

        const entries: Array<[string, string]> = [
            ['当前 / 默认倍速', `${rate.toFixed(2)}x / ${this.config.maxSpeed.toFixed(2)}x`]
        ];
        const status = video?.paused ? '已暂停' : '播放中';
        if (video && this.config.autoSpeedEnabled) {
            const ahead = this.getBufferAhead(video);
            const full = this.isBufferedToEnd(video, ahead);
            const progress = Math.floor(this.healthySeconds);
            const adjustment = this.startupWarmupActive ? '起播预缓冲'
                : progress > 0 ? `回升计时 ${progress}/${this.recoveryWait} 秒`
                : this.autoAdjusted ? '已自动降速' : '监控中';
            entries.push(['播放状态', full ? `${status} · 已缓冲至结尾` : `${status} · ${adjustment}`]);
            if (!full) {
                const safe = this.supplyModel.safeBuffer(rate, this.config.autoSpeedMinBufferSeconds);
                entries.push(['缓冲 / 安全值', `${ahead.toFixed(1)} / ${safe.toFixed(1)} 秒`]);
                if (!video.paused) {
                    entries.push(['预计可支撑', this.displayedSupply === null
                        ? '采样中' : `约 ${this.displayedSupply.toFixed(2)}x`]);
                }
            }
        } else {
            entries.push(['播放状态', `${status} · 自动降速关闭`]);
        }
        entries.push(['CDN 国家', cdnCountry]);

        if (subtitle.loading) {
            return [...entries, ['字幕可用性', '正在检测字幕']];
        }

        if (subtitle.unavailable) {
            return [...entries, ['字幕可用性', '本视频没有可用字幕']];
        }

        if (!subtitle.available) {
            const status = !subtitle.configuredEnabled
                ? '自定义字幕功能未启用'
                : subtitle.nativeSubtitleEnabled === false
                    ? '播放器字幕已关闭'
                    : '正在获取字幕';
            return [...entries, ['字幕状态', status]];
        }

        const subtitleState = !subtitle.configuredEnabled
            ? '自定义字幕未启用'
            : subtitle.nativeSubtitleEnabled === false
                ? '请在播放器中开启字幕'
                : subtitle.overlayActive
                    ? '正在显示'
                    : '已就绪';
        const nativeSubtitleState = subtitle.nativeSubtitleEnabled === null
            ? '未识别'
            : subtitle.nativeSubtitleEnabled ? '开启' : '关闭';
        const trackType = subtitle.trackKind === 'asr' ? '自动生成' : subtitle.trackKind || '人工字幕';
        const currentFragment = subtitle.currentFragmentIndex >= 0
            ? `${subtitle.currentFragmentIndex + 1} / ${subtitle.processedFragmentCount}`
            : '无';

        return [
            ...entries,
            ['字幕可用性', '已检测到字幕'],
            ['自定义字幕', subtitleState],
            ['原生字幕开关', nativeSubtitleState],
            ['字幕轨道', `${subtitle.trackLanguage} · ${trackType}`],
            ['已接收切片', `${subtitle.receivedFragmentCount} 条`],
            ['处理后切片', `${subtitle.processedFragmentCount} 条`],
            ['当前切片', currentFragment],
            ['当前字幕', subtitle.currentText || '无'],
            ['加载失败重试', `${subtitle.consecutiveLoadFailures} 次`]
        ];
    }

    private positionPlaybackInfoPopover(popover: HTMLElement, pointerX: number, pointerY: number) {
        const margin = 8;
        const horizontalGap = 12;
        const verticalGap = 4;
        const maxLeft = Math.max(margin, window.innerWidth - popover.offsetWidth - margin);
        const maxTop = Math.max(margin, window.innerHeight - popover.offsetHeight - margin);
        let left = pointerX + horizontalGap;
        let top = pointerY + verticalGap;

        if (left > maxLeft) left = pointerX - popover.offsetWidth - horizontalGap;
        if (top > maxTop) top = pointerY - popover.offsetHeight - verticalGap;

        left = Math.min(Math.max(margin, left), maxLeft);
        top = Math.min(Math.max(margin, top), maxTop);
        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
    }

    private handlePlaybackInfoKeydown(event: KeyboardEvent) {
        if (event.key === 'Escape') this.closePlaybackInfoPopover();
    }

    private closePlaybackInfoPopover() {
        this.playbackInfoPopover?.remove();
        this.playbackInfoPopover = null;
        document.removeEventListener('keydown', this.boundHandlePlaybackInfoKeydown);
    }

    private applySpeed(rate: number, isAuto = false, targetVideo?: HTMLVideoElement | null) {
        const video = targetVideo ?? this.activeVideo ?? this.videoCtrl.video;
        if (!video) return;
        this.lastInternalSpeedAt = Date.now();
        this.applyingInternalSpeed = true;
        try {
            try {
                video.defaultPlaybackRate = rate;
            } catch {
                // Ignore sites/browsers that reject default playback rate writes.
            }
            video.playbackRate = rate;
        } finally {
            this.applyingInternalSpeed = false;
        }
        if (!isAuto) {
            this.resetBufferMonitorState(true);
        }
        this.syncSpeedTitleBadge();
        this.refreshPlaybackInfoPopover();
    }

    // --- Adaptive buffer-based speed control ---

    private syncBufferMonitor(interval = BUFFER_SAMPLE_INTERVAL_MS) {
        if (interval !== this.sampleInterval) {
            this.stopBufferMonitor();
            this.sampleInterval = interval;
        }
        if (this.enabled && this.config.autoSpeedEnabled && this.activeVideo) {
            if (this.bufferMonitorTimer === null) {
                this.bufferMonitorTimer = window.setInterval(
                    () => this.sampleBufferAndAdjustSpeed(),
                    interval
                );
            }
            return;
        }
        this.stopBufferMonitor();
    }

    private stopBufferMonitor() {
        if (this.bufferMonitorTimer !== null) {
            clearInterval(this.bufferMonitorTimer);
            this.bufferMonitorTimer = null;
        }
    }

    private resetBufferMonitorState(clearAutoAdjusted = false) {
        this.displayedSupply = null;
        if (clearAutoAdjusted) this.supplyModel.reset();
        else this.supplyModel.interrupt();
        this.prevBufferAhead = null;
        this.lastSampleAt = 0;
        this.samples = [];
        this.healthySeconds = 0;
        this.startupWarmupStableSeconds = 0;
        if (clearAutoAdjusted) {
            this.lastDropAt = 0;
            this.autoAdjusted = false;
            this.autoSlowedRate = null;
            this.startupWarmupActive = false;
            this.lastRecoverAt = 0;
            this.consecutiveCleanRecoveries = 0;
            this.recoverBackoffMultiplier = 1;
        }
    }

    private handleVideoSeeking() {
        this.supplyModel.reset();
        this.resetBufferMonitorState();
    }

    private recordBufferHistory(
        event: string,
        video: HTMLVideoElement,
        bufferAhead: number,
        drainRate: number | null
    ) {
        this.bufferHistory.push({
            at: Date.now(),
            event,
            rate: Number(video.playbackRate.toFixed(2)),
            bufferAhead: Number(bufferAhead.toFixed(2)),
            drainRate: drainRate !== null ? Number(drainRate.toFixed(2)) : null,
            readyState: video.readyState
        });
        if (this.bufferHistory.length > MAX_BUFFER_HISTORY) {
            this.bufferHistory.shift();
        }
    }

    private logStallDiagnostics(
        source: 'waiting' | 'buffer-starve',
        video: HTMLVideoElement,
        action: 'drop' | 'cooldown' | 'at-min-speed' | 'init-grace',
        metrics?: {
            prevRate?: number;
            bufferAhead?: number;
            drainRate?: number;
            timeToEmptySec?: number;
            effectiveMinBuffer?: number;
            criticalBuffer?: number;
        }
    ) {
        const now = Date.now();
        if (action !== 'drop' && now - this.lastStallLogAt < STALL_LOG_COOLDOWN_MS) return;
        this.lastStallLogAt = now;

        const currentRate = Number(video.playbackRate.toFixed(2));
        const bufferAhead = metrics?.bufferAhead ?? this.getBufferAhead(video);
        const effectiveMinBuffer = metrics?.effectiveMinBuffer ?? this.supplyModel.safeBuffer(
            currentRate, this.config.autoSpeedMinBufferSeconds
        );
        const criticalBuffer = metrics?.criticalBuffer ?? currentRate * 2;
        const timeToEmptySec =
            metrics?.timeToEmptySec !== undefined && Number.isFinite(metrics.timeToEmptySec)
                ? Number(metrics.timeToEmptySec.toFixed(2))
                : null;
        const history = this.bufferHistory.map((entry) => ({
            tOffsetSec: Number(((entry.at - now) / 1000).toFixed(2)),
            event: entry.event,
            rate: entry.rate,
            bufferAhead: entry.bufferAhead,
            drainRate: entry.drainRate,
            readyState: entry.readyState
        }));

        console.warn('[VidBoost][AutoSpeed] 检测到卡顿转圈', {
            source,
            action,
            prevRate: metrics?.prevRate ?? currentRate,
            currentRate,
            targetMaxSpeed: this.config.maxSpeed,
            bufferAhead: Number(bufferAhead.toFixed(2)),
            drainRate: metrics?.drainRate !== undefined ? Number(metrics.drainRate.toFixed(2)) : null,
            timeToEmptySec,
            readyState: video.readyState,
            networkState: video.networkState,
            currentTime: Number(video.currentTime.toFixed(2)),
            effectiveMinBuffer: Number(effectiveMinBuffer.toFixed(2)),
            criticalBuffer: Number(criticalBuffer.toFixed(2)),
            sampleInterval: this.sampleInterval,
            startupWarmupActive: this.startupWarmupActive,
            recoverBackoffMultiplier: this.recoverBackoffMultiplier,
            sinceAttachedMs: this.videoAttachedAt > 0 ? now - this.videoAttachedAt : null,
            sinceLastDropMs: this.lastDropAt > 0 ? now - this.lastDropAt : null,
            config: {
                minBufferSeconds: this.config.autoSpeedMinBufferSeconds,
                dropStep: this.config.autoSpeedDropStep,
                recoverSeconds: this.config.autoSpeedRecoverSeconds,
                startupSlowdown: this.config.autoSpeedStartupSlowdown
            },
            history
        });
    }

    private handleVideoWaiting() {
        const video = this.activeVideo;
        if (!this.enabled || !this.config.autoSpeedEnabled || !video) return;
        if (video.paused || video.ended || video.seeking) return;
        if (video.readyState >= 3 && this.getBufferAhead(video) >= 1.5) return;
        if (Date.now() < this.seekGraceUntil || Date.now() - this.videoAttachedAt < VIDEO_INIT_GRACE_MS) {
            this.logStallDiagnostics('waiting', video, 'init-grace');
            return;
        }

        this.healthySeconds = 0;
        this.startupWarmupStableSeconds = 0;
        if (this.isBufferedToEnd(video, this.getBufferAhead(video))) {
            if (!this.startupWarmupActive) {
                this.restoreFullSpeed(video);
            }
            return;
        }
        if (this.getBufferAhead(video) < 1.5) this.supplyModel.recordStall();
        if (video.playbackRate <= MIN_AUTO_SPEED + RATE_EPSILON) {
            this.logStallDiagnostics('waiting', video, 'at-min-speed');
            this.refreshPlaybackInfoPopover();
            return;
        }

        const prevRate = Number(video.playbackRate.toFixed(2));
        const dropped = this.tryDropSpeed(video, MIN_AUTO_SPEED, 0);
        this.logStallDiagnostics('waiting', video, dropped ? 'drop' : 'cooldown', { prevRate });
    }

    private getBufferAhead(video: HTMLVideoElement): number {
        try {
            const currentTime = video.currentTime;
            const buffered = video.buffered;
            let matchedEnd: number | null = null;
            for (let i = 0; i < buffered.length; i++) {
                const start = buffered.start(i);
                const end = buffered.end(i);
                if (matchedEnd === null) {
                    if (
                        currentTime >= start - BUFFER_RANGE_GAP_TOLERANCE_SECONDS &&
                        currentTime <= end + BUFFER_RANGE_GAP_TOLERANCE_SECONDS
                    ) {
                        matchedEnd = end;
                    }
                } else if (start <= matchedEnd + BUFFER_RANGE_GAP_TOLERANCE_SECONDS) {
                    matchedEnd = Math.max(matchedEnd, end);
                } else {
                    break;
                }
            }
            if (matchedEnd !== null) {
                return Math.max(0, matchedEnd - currentTime);
            }
        } catch {
            return 0;
        }
        return 0;
    }

    private isBufferedToEnd(video: HTMLVideoElement, ahead: number) {
        return ahead > 0 && Number.isFinite(video.duration) && video.duration > 0 &&
            video.currentTime + ahead >= video.duration - 0.5;
    }

    private restoreFullSpeed(video: HTMLVideoElement) {
        if (!this.autoAdjusted) return;
        this.resetBufferMonitorState(true);
        this.applySpeed(this.config.maxSpeed, true, video);
    }

    // The buffered endpoint advances by the amount downloaded, even across rate changes.
    private measureSupply(now: number, end: number) {
        const samples = this.samples;
        if (samples.length && end < samples[samples.length - 1].end - 0.5) {
            samples.length = 0;
            this.supplyModel.reset();
        }
        samples.push({ at: now, end });
        while (samples.length > 1 && samples[1].at <= now - 12000) samples.shift();
        const supply = (seconds: number) => {
            for (let i = samples.length - 2; i >= 0; i--) {
                const elapsed = (now - samples[i].at) / 1000;
                if (elapsed >= seconds) return Math.max(0, (end - samples[i].end) / elapsed);
            }
            return null;
        };
        return { short: supply(1), stalled: (supply(2) ?? Infinity) < 0.1, medium: supply(5), long: supply(12) };
    }

    private sampleBufferAndAdjustSpeed() {
        const video = this.activeVideo;
        if (!this.enabled || !this.config.autoSpeedEnabled || !video) return;
        const now = Date.now();
        if (video.paused || video.ended || video.seeking || now < this.seekGraceUntil) {
            this.resetBufferMonitorState();
            this.syncBufferMonitor();
            this.refreshPlaybackInfoPopover();
            return;
        }

        const ahead = this.getBufferAhead(video);
        if (this.isBufferedToEnd(video, ahead)) {
            if (this.startupWarmupActive) {
                const dt = this.lastSampleAt ? Math.min(3, Math.max(0, (now - this.lastSampleAt) / 1000)) : 0;
                this.lastSampleAt = now;
                this.startupWarmupStableSeconds += dt;
                if (this.startupWarmupStableSeconds >= STARTUP_WARMUP_STABLE_SECONDS) {
                    const max = this.config.maxSpeed;
                    const next = Math.min(max, Number((video.playbackRate + STARTUP_RATE_STEP).toFixed(2)));
                    this.startupWarmupStableSeconds = 0;
                    this.startupWarmupActive = next < max - RATE_EPSILON;
                    this.tryRecoverSpeed(video, next);
                }
            } else {
                this.restoreFullSpeed(video);
            }
            this.syncBufferMonitor();
            this.refreshPlaybackInfoPopover();
            return;
        }
        if (this.lastRecoverAt && now - this.lastRecoverAt >= this.backoffWindowMs) {
            this.lastRecoverAt = 0;
            this.recoverBackoffMultiplier = 1;
            this.consecutiveCleanRecoveries = 0;
        }
        const rate = video.playbackRate;
        const runway = ahead / rate;
        this.syncBufferMonitor(runway < 2 ? 100 : runway < 5 ? 200 : runway < 10 ? 300 : 500);
        const elapsed = (now - this.lastSampleAt) / 1000;
        if (elapsed > 3 || elapsed <= 0) this.resetBufferMonitorState();
        const dt = this.lastSampleAt ? elapsed : 0;
        const drain = dt && this.prevBufferAhead !== null ? (this.prevBufferAhead - ahead) / dt : 0;
        this.lastSampleAt = now;
        this.prevBufferAhead = ahead;
        const { short, stalled, medium, long } = this.measureSupply(now, video.currentTime + ahead);
        this.recordBufferHistory('sample', video, ahead, drain);
        if (now - this.videoAttachedAt < VIDEO_INIT_GRACE_MS && video.currentTime === 0) return;

        // Never wait for a trend window or a cooldown when starvation is imminent.
        const starving = ahead < 1.5 && video.readyState < 4;
        const emergency = starving || (runway <= 2 && drain > 0.08);
        const model = this.supplyModel;
        model.observe(now, video.currentTime + ahead, runway, dt, rate);
        const minimum = this.config.autoSpeedMinBufferSeconds;
        const warning = model.safeBuffer(rate, minimum);
        const trend = medium === null ? null : long === null ? medium : (medium + long) / 2;
        const supply = model.capacity === null || model.overdue ? trend : model.capacity;
        this.displayedSupply = supply;
        const max = this.config.maxSpeed;
        const refillSeconds = Math.max(5, model.p95 * 2);
        const reserveGap = Math.max(0, warning - ahead - rate * model.elapsedGap(now));
        const sustainable = (supply ?? rate) - reserveGap / refillSeconds;
        const suggested = Math.max(MIN_AUTO_SPEED, Math.min(max, sustainable));
        const falling = drain > 0.08 && short !== null && short < rate - 0.08;
        const deficit = supply !== null && supply < rate - 0.08;
        const rebuild = model.capacity !== null && reserveGap > rate * 0.5 && suggested < rate - 0.08;
        const urgent = runway <= 3 && drain > 0.08;
        const warningDrain = falling && (
            rebuild ||
            (ahead <= warning && deficit && (short >= 0.1 || model.overdue || model.capacity !== null)) ||
            (runway <= 5 && stalled && model.overdue && (deficit || runway <= 4))
        );

        if (rate > MIN_AUTO_SPEED + RATE_EPSILON && (emergency || urgent || warningDrain)) {
            const step = this.config.autoSpeedDropStep;
            const target = emergency ? MIN_AUTO_SPEED
                : urgent ? Math.min(rate - step, ahead / 6)
                : runway <= 4 && model.overdue && short !== null && short < 0.1 ? rate - 2 * step
                : model.capacity !== null && (deficit || rebuild) ? suggested
                : deficit && supply !== null ? Math.max(rate - step, supply * 0.92)
                : rate - step;
            const dropped = this.tryDropSpeed(video, target, emergency ? 0 : urgent ? 200 : runway <= 4 ? 500 : 1000);
            if (starving) {
                this.logStallDiagnostics('buffer-starve', video, dropped ? 'drop' : 'cooldown', {
                    prevRate: rate, bufferAhead: ahead, drainRate: drain, timeToEmptySec: runway
                });
            }
            this.refreshPlaybackInfoPopover();
            return;
        }
        if (starving) this.logStallDiagnostics('buffer-starve', video, 'at-min-speed');

        if (this.startupWarmupActive) {
            // Step up gradually so startup never jumps straight from 1x to maxSpeed.
            const capacity = supply ?? short ?? 0;
            const next = Math.min(max, Number((rate + STARTUP_RATE_STEP).toFixed(2)));
            const isFinalStep = next >= max - RATE_EPSILON;
            const fullSpeedReady = ahead >= this.getStartupTargetBufferSeconds() &&
                (capacity >= max || ahead >= max * 10);
            const stepReady = !model.overdue && capacity >= next &&
                ahead >= model.safeBuffer(next, minimum);
            const ready = !starving && video.readyState >= 3 && (
                fullSpeedReady || (!isFinalStep && stepReady)
            );
            this.startupWarmupStableSeconds = ready ? this.startupWarmupStableSeconds + dt : 0;
            if (this.startupWarmupStableSeconds >= STARTUP_WARMUP_STABLE_SECONDS) {
                this.startupWarmupStableSeconds = 0;
                this.startupWarmupActive = !isFinalStep;
                this.tryRecoverSpeed(video, next);
                return;
            }
            // Fall back to gradual recovery if the connection cannot sustain max speed.
            if (long !== null && !ready) this.startupWarmupActive = false;
        }

        if (this.autoAdjusted && !this.startupWarmupActive && rate < max - RATE_EPSILON) {
            const fast = runway >= 10 && medium !== null && medium >= max;
            const growing = supply !== null && supply >= rate + 0.2;
            const step = Math.min(this.config.autoSpeedDropStep, fast ? 0.5 : growing ? 0.2 : 0.1);
            const next = Math.min(max, Number((rate + step).toFixed(2)));
            const recoveryBuffer = model.capacity === null
                ? Math.max(minimum + Math.min(6, Math.max(3, minimum * 0.4)), next * 5)
                : model.safeBuffer(next, minimum) + next;
            const healthy = ahead >= recoveryBuffer && (runway >= 10 ||
                (!model.overdue && supply !== null && supply >= next - RATE_EPSILON));
            this.healthySeconds = healthy ? this.healthySeconds + dt : 0;
            const factor = fast ? 0.2 : growing ? 0.4 : 1;
            this.recoveryWait = Math.min(180, Math.max(3, Math.ceil(
                this.config.autoSpeedRecoverSeconds * factor * this.recoverBackoffMultiplier
            )));
            if (this.healthySeconds >= this.recoveryWait) {
                this.tryRecoverSpeed(video, next);
                return;
            }
        }
        this.refreshPlaybackInfoPopover();
    }

    private get backoffWindowMs() {
        return Math.max(this.config.autoSpeedRecoverSeconds * 2, MIN_BACKOFF_WINDOW_SECONDS) * 1000;
    }

    private tryDropSpeed(video: HTMLVideoElement, target: number, cooldownMs: number): boolean {
        const now = Date.now();
        this.healthySeconds = 0;
        this.startupWarmupStableSeconds = 0;
        if (now - this.lastDropAt < cooldownMs) return false;
        const nextRate = Math.max(MIN_AUTO_SPEED, Number(target.toFixed(2)));
        if (nextRate >= video.playbackRate - RATE_EPSILON) return false;

        if (this.lastRecoverAt > 0 && now - this.lastRecoverAt < this.backoffWindowMs) {
            this.recoverBackoffMultiplier = Math.min(4, this.recoverBackoffMultiplier * 2);
        }

        // Only the first drop after a recovery counts as a failed recovery.
        this.lastRecoverAt = 0;
        this.lastDropAt = now;
        this.autoAdjusted = true;
        this.autoSlowedRate = nextRate;
        this.startupWarmupActive = false;
        this.startupWarmupStableSeconds = 0;
        this.consecutiveCleanRecoveries = 0;
        this.applySpeed(nextRate, true, video);
        this.recordBufferHistory(
            cooldownMs === 0 ? 'drop-emergency' : 'drop',
            video,
            this.getBufferAhead(video),
            null
        );
        return true;
    }

    private tryRecoverSpeed(video: HTMLVideoElement, nextRate: number) {
        this.healthySeconds = 0;
        this.autoAdjusted = nextRate < this.config.maxSpeed - RATE_EPSILON;
        this.autoSlowedRate = this.autoAdjusted ? nextRate : null;
        this.lastRecoverAt = Date.now();
        this.consecutiveCleanRecoveries += 1;
        if (this.consecutiveCleanRecoveries >= 2) {
            this.recoverBackoffMultiplier = Math.max(1, this.recoverBackoffMultiplier / 2);
            this.consecutiveCleanRecoveries = 0;
        }
        this.applySpeed(nextRate, true, video);
        this.recordBufferHistory('recover', video, this.getBufferAhead(video), null);
    }

    // --- Shortcut ---

    private registerShortcuts() {
        this.input.on('keydown', 'h5-speed-toggle', (e) => {
            if (!this.enabled) return false;

            const ke = e as KeyboardEvent;
            if (ke.ctrlKey || ke.altKey || ke.metaKey || ke.shiftKey) return false;

            if (ke.code === 'Backquote') {
                const v = this.videoCtrl.video;
                if (!v) return false;

                if (v.playbackRate === 1.0) {
                    this.applySpeed(this.config.maxSpeed);
                } else {
                    this.applySpeed(1.0);
                }
                return true;
            }
            return false;
        }, { priority: 100 });
    }
}
