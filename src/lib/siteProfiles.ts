import { normalizeDomain } from './domain';

export type SiteKey = 'youtube' | 'iqiyi' | 'youku' | 'qq';

type FastPauseConfig = {
    videoAreaSelectors: string[];
    controlSelectors: string[];
};

type SiteProfile = {
    domains: string[];
    fullscreenSelector?: string;
    videoTitleSelectors?: string[];
    autoPauseContainerSelectors?: string[];
    fastPause?: FastPauseConfig;
};

const SITE_PROFILES: Record<SiteKey, SiteProfile> = {
    youtube: {
        domains: ['youtube.com', 'youtu.be'],
        fullscreenSelector: '.ytp-fullscreen-button',
        videoTitleSelectors: [
            'ytd-watch-metadata h1',
            '#title h1'
        ],
        autoPauseContainerSelectors: ['#movie_player'],
        fastPause: {
            videoAreaSelectors: ['#movie_player', '.html5-video-container'],
            controlSelectors: [
                '.ytp-chrome-bottom',
                '.ytp-chrome-top',
                '.ytp-settings-menu',
                '.ytp-popup',
                '.ytp-tooltip',
                '.ytp-button',
                'yt-player-quick-action-buttons',
                '.ytPlayerQuickActionButtonsHost',
                '.yt-spec-button-shape-next',
                'button-view-model',
                'toggle-button-view-model',
                '.ytp-skip-ad-button',
                '.ytp-ad-component--clickable',
                '.ytp-menuitem',
                '.ytp-panel',
                '.html5-video-info-panel',
                '.html5-video-info-panel-content',
                // Legacy compatibility until custom overlays migrate to the
                // shared interaction-root helper.
                '[data-slot="subtitles-settings-panel"]',
                '[data-vb-yt-subtitle-overlay]',
                '[data-vb-yt-subtitle-drag-handle]',
                '.ytp-sfn-content',
                '.ytp-ce-element',
                '.ytp-iv-player-content',
                '.ytp-progress-bar-container',
                '.ytp-scrubber-container',
                '.ytp-volume-panel',
                '.ytp-right-controls',
                '.ytp-left-controls',
                '.annotation',
                '.ytp-spinner'
            ]
        }
    },
    iqiyi: {
        domains: ['iqiyi.com'],
        fullscreenSelector: '.iqp-btn-fullscreen',
        videoTitleSelectors: ['.title-wrap .title', '.iqp-title']
    },
    youku: {
        domains: ['youku.com'],
        fullscreenSelector: '.control-fullscreen-icon',
        videoTitleSelectors: ['.video-title', '.title-wrap .title']
    },
    qq: {
        domains: ['qq.com'],
        fullscreenSelector: 'txpdiv[data-report="window-fullscreen"]',
        videoTitleSelectors: ['.video-title', '.txp_title']
    }
};

function normalizeHost(host: string): string {
    return normalizeDomain(host) || host.trim().toLowerCase();
}

function getDebugSiteAlias(host: string): SiteKey | null {
    if (typeof document === 'undefined') return null;

    const normalizedHost = normalizeHost(host);
    const isLoopbackHost =
        normalizedHost === '127.0.0.1'
        || normalizedHost === 'localhost'
        || normalizedHost === '[::1]'
        || normalizedHost.endsWith('.localhost');
    if (!isLoopbackHost) return null;

    const alias = document.documentElement?.dataset?.vbSite?.trim().toLowerCase();
    if (!alias) return null;
    if (!(alias in SITE_PROFILES)) return null;
    return alias as SiteKey;
}

function hostMatchesDomain(host: string, domain: string): boolean {
    const normalizedHost = normalizeHost(host);
    const normalizedDomain = normalizeDomain(domain) || domain.toLowerCase();
    if (!normalizedHost || !normalizedDomain) return false;
    return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

function findProfileByHost(host: string): SiteProfile | null {
    const debugAlias = getDebugSiteAlias(host);
    if (debugAlias) return SITE_PROFILES[debugAlias];

    const entries = Object.values(SITE_PROFILES);
    for (const profile of entries) {
        if (profile.domains.some((domain) => hostMatchesDomain(host, domain))) {
            return profile;
        }
    }
    return null;
}

function getCurrentHost(): string {
    if (typeof window === 'undefined') return '';
    return window.location.host;
}

export function isSiteHost(site: SiteKey, host: string = getCurrentHost()): boolean {
    const debugAlias = getDebugSiteAlias(host);
    if (debugAlias) return debugAlias === site;

    const profile = SITE_PROFILES[site];
    return profile.domains.some((domain) => hostMatchesDomain(host, domain));
}

export function getFastPauseConfig(site: SiteKey): FastPauseConfig | null {
    return SITE_PROFILES[site].fastPause || null;
}

export function getFullscreenSelectorForHost(host: string = getCurrentHost()): string | null {
    return findProfileByHost(host)?.fullscreenSelector || null;
}

export function getAutoPauseContainerSelectorsForHost(host: string = getCurrentHost()): string[] | null {
    const selectors = findProfileByHost(host)?.autoPauseContainerSelectors;
    return selectors ? [...selectors] : null;
}

export function getVideoTitleSelectorsForHost(host: string = getCurrentHost()): string[] | null {
    const selectors = findProfileByHost(host)?.videoTitleSelectors;
    return selectors ? [...selectors] : null;
}
