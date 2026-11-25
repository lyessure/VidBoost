import { InputManager } from '../lib/InputManager';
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
    autoSpeedMinBufferSeconds: number;
    autoSpeedDropStep: number;
    autoSpeedRecoverSeconds: number;
};

const SPEED_BADGE_SELECTOR = '[data-vb-speed-title-badge]';
const BUFFER_SAMPLE_INTERVAL_MS = 1000;
const DECREASE_STREAK_THRESHOLD = 3;
const DROP_COOLDOWN_MS = 4000;
const VIDEO_INIT_GRACE_MS = 2000;
const MIN_AUTO_SPEED = 1.0;
const MIN_HEALTHY_BUFFER_SECONDS = 1.5;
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

    private bufferMonitorTimer: number | null = null;
    private prevBufferAhead: number | null = null;
    private decreaseStreak = 0;
    private healthySeconds = 0;
    private lastDropAt = 0;
    private lastRecoverAt = 0;
    private recoverBackoffMultiplier = 1;
    private videoAttachedAt = 0;
    private autoAdjusted = false;
    private autoSlowedRate: number | null = null;
    private applyingInternalSpeed = false;
    private lastAppliedPageUrl = '';
    private lastAppliedVideoDuration: number | null = null;
    private lastMetadataReloadAt = 0;
    private lastInternalSpeedAt = 0;

    private config: H5Config = {
        maxSpeed: DEFAULT_SETTINGS.h5_config.maxSpeed ?? 3.0,
        autoSpeedEnabled: DEFAULT_SETTINGS.h5_config.autoSpeedEnabled ?? true,
        autoSpeedMinBufferSeconds: DEFAULT_SETTINGS.h5_config.autoSpeedMinBufferSeconds ?? 6,
        autoSpeedDropStep: DEFAULT_SETTINGS.h5_config.autoSpeedDropStep ?? 0.5,
        autoSpeedRecoverSeconds: DEFAULT_SETTINGS.h5_config.autoSpeedRecoverSeconds ?? 15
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
            autoSpeedMinBufferSeconds: clampNumber(
                newConf.autoSpeedMinBufferSeconds,
                defaults.autoSpeedMinBufferSeconds ?? 6,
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
                defaults.autoSpeedRecoverSeconds ?? 15,
                5,
                120
            )
        };
        if (!this.config.autoSpeedEnabled) {
            this.resetBufferMonitorState(true);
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
        this.activeVideo = video;
        this.videoAttachedAt = video ? Date.now() : 0;

        const isSamePageSlowed =
            Boolean(video) &&
            this.autoAdjusted &&
            this.autoSlowedRate !== null &&
            this.isSameVideoContext(video!);

        if (!isSamePageSlowed) {
            this.lastAppliedPageUrl = '';
            this.lastAppliedVideoDuration = null;
            this.resetBufferMonitorState(true);
        } else {
            this.prevBufferAhead = null;
            this.decreaseStreak = 0;
        }

        this.activeVideo?.addEventListener('ratechange', this.boundHandleRateChange);
        this.activeVideo?.addEventListener('loadedmetadata', this.boundApplyDefaultSpeed);
        this.activeVideo?.addEventListener('waiting', this.boundHandleVideoWaiting);
        this.activeVideo?.addEventListener('seeking', this.boundHandleVideoSeeking);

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
        // Same-video quality switches can re-fire loadedmetadata; keep auto-slowed speed instead of jumping back to maxSpeed.
        if (this.autoAdjusted && this.autoSlowedRate !== null && this.isSameVideoContext(video)) {
            this.prevBufferAhead = null;
            this.decreaseStreak = 0;
            if (Math.abs(video.playbackRate - this.autoSlowedRate) > RATE_EPSILON) {
                this.applySpeed(this.autoSlowedRate, true, video);
            }
            return;
        }
        this.applyDefaultSpeed(video);
    }

    private applyDefaultSpeed(video: HTMLVideoElement) {
        if (!this.enabled) return;
        this.lastAppliedPageUrl = window.location.href;
        this.lastAppliedVideoDuration =
            Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
        this.lastInternalSpeedAt = Date.now();
        this.applyingInternalSpeed = true;
        try {
            try {
                video.defaultPlaybackRate = this.config.maxSpeed;
            } catch {
                // Some sites reject default playback rate writes.
            }
            video.playbackRate = this.config.maxSpeed;
        } finally {
            this.applyingInternalSpeed = false;
        }
        this.resetBufferMonitorState(true);
        this.syncSpeedTitleBadge();
        this.refreshPlaybackInfoPopover();
    }

    private handleRateChange() {
        const video = this.activeVideo;
        const isRecentInternalSpeed = Date.now() - this.lastInternalSpeedAt < 150;
        if (!this.applyingInternalSpeed && !isRecentInternalSpeed && video) {
            const currentRate = video.playbackRate;
            const matchesAutoSlowed =
                this.autoSlowedRate !== null &&
                Math.abs(currentRate - this.autoSlowedRate) <= RATE_EPSILON;
            const inMetadataReloadGrace =
                Date.now() - this.lastMetadataReloadAt < 1500 &&
                this.isSameVideoContext(video);

            if (inMetadataReloadGrace && this.autoAdjusted && this.autoSlowedRate !== null) {
                if (!matchesAutoSlowed) {
                    this.applySpeed(this.autoSlowedRate, true, video);
                    return;
                }
            } else if (!matchesAutoSlowed) {
                // External/manual speed change: respect user's chosen speed and exit auto-slowed state.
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
        const nextTitle = isAutoSlowed
            ? '卡顿自动降速中，悬停查看播放与字幕参数'
            : '悬停查看播放与字幕参数';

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

        const requiredHealthySeconds = Math.min(
            180,
            this.config.autoSpeedRecoverSeconds * this.recoverBackoffMultiplier
        );
        const autoSpeedStatus = !this.config.autoSpeedEnabled
            ? '未开启'
            : this.autoAdjusted
                ? this.healthySeconds > 0
                    ? `已降至 ${rate.toFixed(2)}x (回升 ${this.healthySeconds}/${requiredHealthySeconds}s)`
                    : `已降至 ${rate.toFixed(2)}x`
                : video
                    ? `监控中 (${this.getBufferAhead(video).toFixed(1)}s)`
                    : '监控中';

        const entries: Array<[string, string]> = [
            ['当前倍速', `${rate.toFixed(2)}x`],
            ['默认倍速', `${this.config.maxSpeed.toFixed(2)}x`],
            ['卡顿降速', autoSpeedStatus],
            ['播放状态', video?.paused ? '已暂停' : '播放中'],
            ['CDN 国家', cdnCountry]
        ];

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

    private syncBufferMonitor() {
        if (this.enabled && this.config.autoSpeedEnabled && this.activeVideo) {
            if (this.bufferMonitorTimer === null) {
                this.bufferMonitorTimer = window.setInterval(
                    () => this.sampleBufferAndAdjustSpeed(),
                    BUFFER_SAMPLE_INTERVAL_MS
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
        this.prevBufferAhead = null;
        this.decreaseStreak = 0;
        this.healthySeconds = 0;
        if (clearAutoAdjusted) {
            this.autoAdjusted = false;
            this.autoSlowedRate = null;
            this.lastRecoverAt = 0;
            this.recoverBackoffMultiplier = 1;
        }
    }

    private handleVideoSeeking() {
        this.prevBufferAhead = null;
        this.decreaseStreak = 0;
    }

    private handleVideoWaiting() {
        const video = this.activeVideo;
        if (!this.enabled || !this.config.autoSpeedEnabled || !video) return;
        if (video.paused || video.ended || video.seeking) return;
        if (video.readyState >= 3) return;
        if (Date.now() - this.videoAttachedAt < VIDEO_INIT_GRACE_MS) return;

        this.healthySeconds = 0;
        if (video.playbackRate <= MIN_AUTO_SPEED + RATE_EPSILON) {
            this.refreshPlaybackInfoPopover();
            return;
        }

        this.tryDropSpeed(video);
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

    private sampleBufferAndAdjustSpeed() {
        const video = this.activeVideo;
        if (!this.enabled || !this.config.autoSpeedEnabled || !video) return;
        if (video.paused || video.ended || video.seeking) {
            this.prevBufferAhead = null;
            this.decreaseStreak = 0;
            this.refreshPlaybackInfoPopover();
            return;
        }
        if (Date.now() - this.videoAttachedAt < VIDEO_INIT_GRACE_MS) return;

        const bufferAhead = this.getBufferAhead(video);
        const prev = this.prevBufferAhead;
        this.prevBufferAhead = bufferAhead;

        const minBuffer = this.config.autoSpeedMinBufferSeconds;
        const currentRate = video.playbackRate;

        // Track downward trend only when buffer is below the warning threshold.
        if (prev !== null && bufferAhead < minBuffer && bufferAhead < prev - 0.05) {
            this.decreaseStreak += 1;
        } else {
            this.decreaseStreak = 0;
        }

        if (currentRate > MIN_AUTO_SPEED + RATE_EPSILON && this.decreaseStreak >= DECREASE_STREAK_THRESHOLD) {
            this.tryDropSpeed(video);
            return;
        }

        // Recover toward user's target maxSpeed as long as playback isn't starving or dropping.
        if (this.autoAdjusted && currentRate < this.config.maxSpeed - RATE_EPSILON) {
            const isBufferedToEnd =
                Number.isFinite(video.duration) &&
                video.duration > 0 &&
                video.currentTime + bufferAhead >= video.duration - 0.5;
            if (bufferAhead >= MIN_HEALTHY_BUFFER_SECONDS || isBufferedToEnd) {
                this.healthySeconds += 1;
                const requiredHealthySeconds = Math.min(
                    180,
                    this.config.autoSpeedRecoverSeconds * this.recoverBackoffMultiplier
                );
                if (this.healthySeconds >= requiredHealthySeconds) {
                    this.tryRecoverSpeed(video);
                    return;
                }
            } else {
                this.healthySeconds = 0;
            }
        } else {
            this.healthySeconds = 0;
        }

        this.refreshPlaybackInfoPopover();
    }

    private tryDropSpeed(video: HTMLVideoElement) {
        const now = Date.now();
        if (now - this.lastDropAt < DROP_COOLDOWN_MS) return;

        const currentRate = video.playbackRate;
        if (currentRate <= MIN_AUTO_SPEED + RATE_EPSILON) return;

        const nextRate = Math.max(
            MIN_AUTO_SPEED,
            Number((currentRate - this.config.autoSpeedDropStep).toFixed(2))
        );
        if (nextRate >= currentRate - RATE_EPSILON) return;

        if (
            this.lastRecoverAt > 0 &&
            now - this.lastRecoverAt < this.config.autoSpeedRecoverSeconds * 1000
        ) {
            this.recoverBackoffMultiplier = Math.min(4, this.recoverBackoffMultiplier * 2);
        }

        this.lastDropAt = now;
        this.autoAdjusted = true;
        this.autoSlowedRate = nextRate;
        this.decreaseStreak = 0;
        this.healthySeconds = 0;
        this.applySpeed(nextRate, true, video);
    }

    private tryRecoverSpeed(video: HTMLVideoElement) {
        const currentRate = video.playbackRate;
        const targetRate = this.config.maxSpeed;
        if (currentRate >= targetRate - RATE_EPSILON) {
            this.resetBufferMonitorState(true);
            this.syncSpeedTitleBadge();
            this.refreshPlaybackInfoPopover();
            return;
        }

        const recoverStep = Math.min(0.25, this.config.autoSpeedDropStep);
        const nextRate = Math.min(
            targetRate,
            Number((currentRate + recoverStep).toFixed(2))
        );
        this.healthySeconds = 0;
        if (nextRate >= targetRate - RATE_EPSILON) {
            this.resetBufferMonitorState(true);
        } else {
            this.autoSlowedRate = nextRate;
            this.lastRecoverAt = Date.now();
            if (this.recoverBackoffMultiplier > 1) {
                this.recoverBackoffMultiplier = Math.max(1, Math.floor(this.recoverBackoffMultiplier / 2));
            }
        }
        this.applySpeed(nextRate, true, video);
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
