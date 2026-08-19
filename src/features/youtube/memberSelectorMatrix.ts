import rawMatrix from './member-selector-matrix.json';
import type { YTMemberBlockMode } from '../../lib/settings';

type MatrixScene = {
    id: string;
    all: string[];
    listModes?: string[];
};

type MemberSelectorMatrix = {
    cardSelectors: string[];
    channelSelectors: string[];
    scenes: MatrixScene[];
};

const matrix = rawMatrix as MemberSelectorMatrix;

export const MEMBER_CARD_SELECTORS = Object.freeze([...matrix.cardSelectors]);
export const MEMBER_CHANNEL_SELECTORS = Object.freeze([...matrix.channelSelectors]);
export const MEMBER_SCENE_MATRIX = Object.freeze(
    matrix.scenes.map(scene => Object.freeze({
        id: scene.id,
        all: Object.freeze([...scene.all]),
        listModes: Object.freeze([...(scene.listModes ?? scene.all)])
    }))
);

export const MEMBER_BADGE_ARIA_LABELS = Object.freeze(['members only', 'members first']);
export const MEMBER_BADGE_CLASS_NAMES = Object.freeze([
    'yt-badge-shape--membership',
    'badge-style-type-members-only',
    'badge-style-type-membership'
]);
export const MEMBER_COMMERCE_BADGE_CLASS_NAMES = Object.freeze([
    'yt-badge-shape--commerce',
    'ytBadgeShapeCommerce'
]);
export const MEMBER_COMMERCE_ICON_SELECTORS = Object.freeze([
    '.yt-badge-shape__icon',
    '.ytBadgeShapeIcon'
]);
export const MEMBER_MOBILE_BADGE_DATA_TYPE = 'BADGE_STYLE_TYPE_MEMBERS_ONLY';

export const YOUTUBE_HOME_AD_CARD_SELECTORS = Object.freeze([
    'ytd-rich-item-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer',
    'ytd-compact-promoted-video-renderer',
    'ytm-rich-item-renderer',
    'ytm-in-feed-ad-layout-renderer',
    'ytm-promoted-sparkles-web-renderer',
    'ytm-promoted-video-renderer',
    'ytm-compact-promoted-video-renderer'
]);

export const YOUTUBE_HOME_AD_MARKER_TAG_NAMES = Object.freeze([
    'ytd-ad-slot-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer',
    'ytd-compact-promoted-video-renderer',
    'ytm-ad-slot-renderer',
    'ytm-in-feed-ad-layout-renderer',
    'ytm-promoted-sparkles-web-renderer',
    'ytm-promoted-video-renderer',
    'ytm-compact-promoted-video-renderer'
]);

export const YOUTUBE_HOME_AD_FAST_SELECTORS = Object.freeze([
    'ytd-rich-item-renderer:has(ytd-ad-slot-renderer)',
    'ytd-rich-item-renderer:has(ytd-in-feed-ad-layout-renderer)',
    'ytd-rich-item-renderer:has(ytd-promoted-sparkles-web-renderer)',
    'ytd-rich-item-renderer:has(ytd-promoted-video-renderer)',
    'ytd-rich-item-renderer:has(ytd-compact-promoted-video-renderer)',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer',
    'ytd-compact-promoted-video-renderer',
    'ytm-rich-item-renderer:has(ytm-ad-slot-renderer)',
    'ytm-rich-item-renderer:has(ytm-in-feed-ad-layout-renderer)',
    'ytm-rich-item-renderer:has(ytm-promoted-sparkles-web-renderer)',
    'ytm-rich-item-renderer:has(ytm-promoted-video-renderer)',
    'ytm-rich-item-renderer:has(ytm-compact-promoted-video-renderer)',
    'ytm-in-feed-ad-layout-renderer',
    'ytm-promoted-sparkles-web-renderer',
    'ytm-promoted-video-renderer',
    'ytm-compact-promoted-video-renderer'
]);

function dedupeSelectors(selectors: string[]): string[] {
    return Array.from(new Set(selectors));
}

export function getFastMembershipSelectorsForMode(mode: YTMemberBlockMode): string[] {
    const selectors = MEMBER_SCENE_MATRIX.flatMap((scene) => (
        mode === 'all' ? scene.all : scene.listModes
    ));
    return dedupeSelectors(selectors);
}

export function buildMemberSelectorSnapshotText(): string {
    const allSelectors = getFastMembershipSelectorsForMode('all');
    const listSelectors = getFastMembershipSelectorsForMode('blocklist');
    const sceneLines = MEMBER_SCENE_MATRIX.map((scene) => (
        `${scene.id} | all:${scene.all.length} | list:${scene.listModes.length}`
    ));

    return [
        '# YouTube Member Selector Snapshot',
        '',
        `Scenes: ${MEMBER_SCENE_MATRIX.length}`,
        `Card selectors: ${MEMBER_CARD_SELECTORS.length}`,
        `Channel selectors: ${MEMBER_CHANNEL_SELECTORS.length}`,
        `All-mode selectors: ${allSelectors.length}`,
        `List-mode selectors: ${listSelectors.length}`,
        '',
        '## Scene Matrix',
        ...sceneLines,
        '',
        '## All Mode Selectors',
        ...allSelectors.map((sel, index) => `${index + 1}. ${sel}`),
        '',
        '## List Mode Selectors',
        ...listSelectors.map((sel, index) => `${index + 1}. ${sel}`),
        ''
    ].join('\n');
}
