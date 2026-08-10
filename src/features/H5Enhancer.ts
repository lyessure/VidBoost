import { InputManager } from '../lib/InputManager';
import { VideoController } from '../lib/VideoController';
import {
    getVideoTitleSelectorsForHost
} from '../lib/siteProfiles';
import { DEFAULT_SETTINGS, type Settings } from '../lib/settings-content';
import type { YouTubeSubtitleRuntimeStatus } from './YouTubeSubtitleOverlay';
import type { YouTubeCdnRuntimeStatus } from './YouTubeCdnStatus';
import type { Feature } from './Feature';

type H5Config = {
    maxSpeed: number;
};

const SPEED_BADGE_SELECTOR = '[data-vb-speed-title-badge]';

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
    private readonly boundHandlePlaybackInfoMouseDown = this.handlePlaybackInfoMouseDown.bind(this);
    private readonly boundHandlePlaybackInfoKeydown = this.handlePlaybackInfoKeydown.bind(this);

    private config: H5Config = {
        maxSpeed: 3.0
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
    }

    unmount() {
        this.enabled = false;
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

    private updateLocalConfig(newConf: Partial<H5Config>) {
        this.config = { ...this.config, ...newConf };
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

    private setActiveVideo(video: HTMLVideoElement | null) {
        if (this.activeVideo === video) return;
        this.activeVideo?.removeEventListener('ratechange', this.boundHandleRateChange);
        this.activeVideo?.removeEventListener('loadedmetadata', this.boundApplyDefaultSpeed);
        this.activeVideo = video;
        this.activeVideo?.addEventListener('ratechange', this.boundHandleRateChange);
        this.activeVideo?.addEventListener('loadedmetadata', this.boundApplyDefaultSpeed);
        if (this.activeVideo?.readyState) {
            this.applyDefaultSpeed(this.activeVideo);
        }
        this.syncSpeedTitleBadge();
    }

    private applyDefaultSpeedForVideo(event: Event) {
        const video = event.currentTarget;
        if (!(video instanceof HTMLVideoElement)) return;
        this.applyDefaultSpeed(video);
    }

    private applyDefaultSpeed(video: HTMLVideoElement) {
        if (!this.enabled) return;
        try {
            video.defaultPlaybackRate = this.config.maxSpeed;
        } catch {
            // Some sites reject default playback rate writes.
        }
        video.playbackRate = this.config.maxSpeed;
        this.syncSpeedTitleBadge();
    }

    private handleRateChange() {
        this.syncSpeedTitleBadge();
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

        if (badge) {
            const nextText = `倍速 ${text}`;
            const label = badge.querySelector<HTMLElement>('[data-vb-speed-title-badge-label]');
            if (label) {
                if (label.textContent !== nextText) label.textContent = nextText;
            } else {
                this.setSpeedBadgeContent(badge, nextText);
            }
            return;
        }

        const nextBadge = document.createElement('button');
        nextBadge.type = 'button';
        nextBadge.dataset.vbSpeedTitleBadge = '';
        nextBadge.setAttribute('aria-label', '查看播放与字幕参数');
        nextBadge.title = '点击查看播放与字幕参数';
        this.setSpeedBadgeContent(nextBadge, `倍速 ${text}`);
        nextBadge.style.cssText = 'display:inline-flex;align-items:center;margin-right:10px;padding:3px 8px;color:currentColor;background:rgba(127,127,127,.12);border:1px solid rgba(127,127,127,.25);border-radius:6px;font:600 12px/1 Roboto,Arial,sans-serif;opacity:.8;vertical-align:middle;white-space:nowrap;cursor:pointer';
        nextBadge.addEventListener('click', (event) => {
            event.stopPropagation();
            this.togglePlaybackInfoPopover(nextBadge);
        });
        nextBadge.addEventListener('mousedown', (event) => event.stopPropagation());
        title.insertBefore(nextBadge, title.firstChild);
    }

    private setSpeedBadgeContent(badge: HTMLElement, text: string) {
        const icon = document.createElement('span');
        icon.textContent = 'ⓘ';
        icon.setAttribute('aria-hidden', 'true');
        icon.style.cssText = 'margin-right:4px;font-size:13px;line-height:1';

        const label = document.createElement('span');
        label.dataset.vbSpeedTitleBadgeLabel = '';
        label.textContent = text;
        badge.replaceChildren(icon, label);
    }

    private togglePlaybackInfoPopover(anchor: HTMLElement) {
        if (this.playbackInfoPopover) {
            this.closePlaybackInfoPopover();
            return;
        }

        const popover = document.createElement('div');
        popover.dataset.vbPlaybackInfoPopover = '';
        popover.setAttribute('role', 'dialog');
        popover.setAttribute('aria-label', '播放与字幕参数');
        popover.style.cssText = 'position:fixed;z-index:2147483647;width:260px;padding:12px;color:#1f2937;background:#fff;border:1px solid rgba(71,85,105,.24);border-radius:8px;box-shadow:0 10px 28px rgba(15,23,42,.18);font:13px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';

        const title = document.createElement('div');
        title.textContent = '播放与字幕参数';
        title.style.cssText = 'margin-bottom:8px;font-weight:600;color:#334155';
        popover.append(title);

        const details = document.createElement('div');
        details.style.cssText = 'display:grid;grid-template-columns:auto 1fr;gap:5px 12px';
        this.getPlaybackInfoEntries().forEach(([label, value]) => {
            const labelElement = document.createElement('span');
            labelElement.textContent = label;
            labelElement.style.cssText = 'color:#64748b;white-space:nowrap';
            const valueElement = document.createElement('span');
            valueElement.textContent = value;
            valueElement.style.cssText = 'min-width:0;color:#334155;overflow-wrap:anywhere;text-align:right';
            details.append(labelElement, valueElement);
        });
        popover.append(details);
        document.body.append(popover);
        this.positionPlaybackInfoPopover(anchor, popover);
        this.playbackInfoPopover = popover;
        document.addEventListener('mousedown', this.boundHandlePlaybackInfoMouseDown);
        document.addEventListener('keydown', this.boundHandlePlaybackInfoKeydown);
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
            ['当前倍速', `${rate.toFixed(2)}x`],
            ['默认倍速', `${this.config.maxSpeed.toFixed(2)}x`],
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

    private positionPlaybackInfoPopover(anchor: HTMLElement, popover: HTMLElement) {
        const rect = (this.activeVideo ?? this.videoCtrl.video ?? anchor).getBoundingClientRect();
        const margin = 8;
        const left = Math.min(
            Math.max(margin, rect.left + (rect.width - popover.offsetWidth) / 2),
            window.innerWidth - popover.offsetWidth - margin
        );
        const top = Math.min(
            Math.max(margin, rect.top + (rect.height - popover.offsetHeight) / 2),
            window.innerHeight - popover.offsetHeight - margin
        );
        popover.style.left = `${left}px`;
        popover.style.top = `${top}px`;
    }

    private handlePlaybackInfoMouseDown() {
        this.closePlaybackInfoPopover();
    }

    private handlePlaybackInfoKeydown(event: KeyboardEvent) {
        if (event.key === 'Escape') this.closePlaybackInfoPopover();
    }

    private closePlaybackInfoPopover() {
        this.playbackInfoPopover?.remove();
        this.playbackInfoPopover = null;
        document.removeEventListener('mousedown', this.boundHandlePlaybackInfoMouseDown);
        document.removeEventListener('keydown', this.boundHandlePlaybackInfoKeydown);
    }

    private applySpeed(rate: number) {
        this.videoCtrl.setSpeed(rate);
        this.syncSpeedTitleBadge();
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
