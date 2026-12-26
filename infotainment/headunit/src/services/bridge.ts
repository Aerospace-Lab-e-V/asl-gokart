import { toast } from "sonner";
import { useSignals } from "@/stores/signals";
import { useAgent } from "@/stores/agent";
import { useApp } from "@/stores/app";
import { setDismissedLinkCode, useSession } from "@/stores/session";
import { driverNews } from "@/services/driver-notices";
import { getShowPrereleases, pickUpdate } from "@/lib/releases";
import type { KeyTap } from "@/services/kart-agent/schema";
import log from "@/lib/logger";

/*
 * Pipes main's pushes into the stores. Started once from renderer.ts, outside React, so ingestion
 * does not depend on what is mounted. Each push is one store write, except key taps, which are toasts;
 * so is news about the driver, which comes with the agent's status.
 */
export function startBridge(): () => void {
    const { api } = window;
    const showNews = driverNews();
    const offs = [
        useAgent.subscribe(({ status }) => showNews(status)),
        api.signals.onBatch((batch) => useSignals.setState(batch)),
        api.agent.onState((state) => useAgent.setState(state)),
        api.agent.onKeyTap(showKeyTap),
        api.hardware.onConnection((lanConnected) => useApp.setState({ lanConnected })),
        api.admin.onState((adminMode) => {
            useSession.setState({ adminMode });
            // It also ends by itself, e.g. with the driver.
            toast(adminMode ? "Engineering mode is on" : "Engineering mode is off", { id: "engineering-mode" });
        }),
    ];
    // Snapshots after subscribing, so nothing pushed in between is lost; a push that arrived first wins.
    api.signals.snapshot().then((all) => useSignals.setState((cur) => ({ ...all, ...cur })));
    api.agent.getState().then((state) => useAgent.setState((cur) => (cur.status || cur.error ? cur : state)));
    api.hardware.getConnection().then((c) => useApp.setState((cur) => ({ lanConnected: cur.lanConnected ?? c })));
    api.admin.get().then((adminMode) => useSession.setState({ adminMode }));
    api.app.getVersion().then(async (version) => {
        useApp.setState({ version });
        // Offline is normal on the kart, so a failed check is not an error
        const releases = await api.updater.getReleases().catch((err) => log.debug("[bridge] Update check failed:", err));
        if (releases) useApp.setState({ updateAvailable: pickUpdate(releases, version, getShowPrereleases(version))?.tag ?? null });
    });
    return () => offs.forEach((off) => off());
}

/** Confirms at once that the key was read; what comes of it replaces this toast (same id, driver-notices.ts). */
export function showKeyTap({ usable }: KeyTap): void {
    setDismissedLinkCode(null);
    if (usable) toast.success("Key read", { id: "key-tap", description: undefined, icon: undefined });
    else toast.warning("This key can't be used", { id: "key-tap", description: "Phones and some cards have no fixed ID", icon: undefined });
}
