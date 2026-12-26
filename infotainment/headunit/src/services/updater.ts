import type { UpdateRun } from "@/data/updater/updater-types";
import { getShowPrereleases, pickUpdate } from "@/lib/releases";
import { useApp } from "@/stores/app";
import log from "@/lib/logger";

/** Headunit app updates. Main resolves URL and asset from the tag. */
export const updater = {
    getReleases: () => window.api.updater.getReleases(),
    /** Resolves once started; `onRun` reports everything after that. */
    install: (tag: string) => window.api.updater.install(tag),
    getRun: () => window.api.updater.getRun(),
    onRun: (callback: (run: UpdateRun) => void) => window.api.updater.onRun(callback),
    relaunch: () => window.api.updater.relaunch(),
};

/** Refreshes `updateAvailable`. Returns the tag of a newer stable release, whatever the updater lists. */
export async function checkForUpdate(): Promise<string | null> {
    const { version } = useApp.getState();
    if (!version) return null;
    try {
        const releases = await updater.getReleases();
        useApp.setState({ updateAvailable: pickUpdate(releases, version, getShowPrereleases(version))?.tag ?? null });
        return pickUpdate(releases, version, false)?.tag ?? null;
    } catch (err) {
        // Offline is normal on the kart, so a failed check is not an error
        log.debug("[updater] Update check failed:", err);
        return null;
    }
}
