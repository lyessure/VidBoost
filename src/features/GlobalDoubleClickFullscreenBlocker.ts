import type { Feature } from './Feature';
import { InputManager } from '../lib/InputManager';
import {
    eventHitsAnyVideoSurface,
    eventTargetsGenericInteractive,
    eventTargetsProtectedCursor,
    eventTargetsSelectableText,
} from '../lib/pointerTargets';

/** Blocks player double-click fullscreen on every site with an HTML5 video. */
export class GlobalDoubleClickFullscreenBlocker implements Feature {
    private input = InputManager.getInstance();
    private enabled = false;
    private listenersRegistered = false;

    mount() {
        if (this.enabled) return;
        this.enabled = true;

        if (this.listenersRegistered) return;
        this.listenersRegistered = true;

        this.input.on('dblclick', 'prevent-video-double-click-fullscreen', (event) => {
            if (!this.enabled) return false;
            if (!eventHitsAnyVideoSurface(event)) return false;

            if (eventTargetsGenericInteractive(event)
                || eventTargetsSelectableText(event)
                || eventTargetsProtectedCursor(event)) {
                return false;
            }

            return true;
        }, { priority: 100 });
    }

    unmount() {
        this.enabled = false;
        if (!this.listenersRegistered) return;

        this.input.off('prevent-video-double-click-fullscreen');
        this.listenersRegistered = false;
    }

    updateSettings(_settings: unknown) { }
}
