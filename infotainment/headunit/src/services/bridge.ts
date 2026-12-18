import { toast } from "sonner";
import { useSignals } from "@/stores/signals";
import { useAgent } from "@/stores/agent";
import { useApp } from "@/stores/app";
import { useSession } from "@/stores/session";
import { getShowPrereleases, pickUpdate } from "@/lib/releases";
import type { KeyTap } from "@/services/kart-agent/schema";
import log from "@/lib/logger";

/*
 * Pipes main's pushes into the stores. Started once from renderer.ts, outside React, so ingestion
 * does not depend on what is mounted. Each push is one store write, except key taps, which are toasts.
 */
export function startBridge(): () => void {
    const { api } = window;
    const offs = [
        api.signals.onBatch((batch) => useSignals.setState(batch)),
        api.agent.onState((state) => useAgent.setState(state)),
        api.agent.onKeyTap(showKeyTap),
        api.hardware.onConnection((lanConnected) => useApp.setState({ lanConnected })),
        api.admin.onState((adminMode) => useSession.setState({ adminMode })),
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

/** Only confirms that the key was read; signing in with it comes with #245. One id, so taps do not stack up. */
export function showKeyTap({ usable }: KeyTap): void {
    if (usable) toast.success("Key read", { id: "key-tap", description: undefined });
    else toast.warning("This key can't be used", { id: "key-tap", description: "Phones and some cards have no fixed ID" });
}
