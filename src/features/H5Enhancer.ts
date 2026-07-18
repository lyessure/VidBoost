import { InputManager } from '../lib/InputManager';
import { VideoController } from '../lib/VideoController';
import {
    getVideoTitleSelectorsForHost
} from '../lib/siteProfiles';
import { DEFAULT_SETTINGS, type Settings } from '../lib/settings-content';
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
    private readonly boundHandleRateChange = this.handleRateChange.bind(this);
    private readonly boundStartTitleObserver = this.startTitleObserver.bind(this);
    private readonly boundApplyDefaultSpeed = this.applyDefaultSpeedForVideo.bind(this);

    private config: H5Config = {
        maxSpeed: 3.0
    };

    private readonly listenerIds = [
        'h5-speed-toggle'
    ];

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
        if (!title) return;

        const text = `${rate.toFixed(2)}x`;
        const badges = Array.from(document.querySelectorAll<HTMLElement>(SPEED_BADGE_SELECTOR));
        const badge = badges.find((element) => element.parentElement === title);
        badges
            .filter((element) => element !== badge)
            .forEach((element) => element.remove());

        if (badge) {
            const nextText = `倍速 ${text}`;
            if (badge.textContent !== nextText) badge.textContent = nextText;
            return;
        }

        const nextBadge = document.createElement('span');
        nextBadge.dataset.vbSpeedTitleBadge = '';
        nextBadge.textContent = `倍速 ${text}`;
        nextBadge.style.cssText = 'display:inline-flex;align-items:center;margin-right:10px;padding:3px 8px;color:currentColor;background:rgba(127,127,127,.12);border:1px solid rgba(127,127,127,.25);border-radius:6px;font:600 12px/1 Roboto,Arial,sans-serif;opacity:.8;vertical-align:middle;white-space:nowrap';
        title.insertBefore(nextBadge, title.firstChild);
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
