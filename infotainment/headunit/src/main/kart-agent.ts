import { BrowserWindow, ipcMain } from "electron";
import { CH } from "@/ipc/channels";
import { cancelEnrollment, getConfig, getStatus, putConfig, startEnrollment } from "@/main/kart-agent-client";
import type { AgentState, ConfigPatch } from "@/services/kart-agent/schema";
import { isAdmin, requireAdmin } from "./admin";

/* Polls kart-agent's status from main and pushes it to the window, so the renderer never fetches it. */

const POLL_MS = 1000;

let state: AgentState = { status: null, error: null };
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

/** One poll. The last status is kept while the agent is unreachable; `error` says why. */
export async function pollAgent(): Promise<AgentState> {
    try {
        state = { status: await getStatus(), error: null };
    } catch (e) {
        state = { ...state, error: e instanceof Error ? e.message : String(e) };
    }
    return state;
}

/** What the renderer gets: a key's identifier is enough to copy the key, so it leaves main in admin mode only. */
export function forRenderer(full: AgentState): AgentState {
    const nfc = full.status?.nfc;
    if (isAdmin() || !full.status || !nfc?.last_key) return full;
    return { ...full, status: { ...full.status, nfc: { ...nfc, last_key: { ...nfc.last_key, uid: null } } } };
}

export function registerKartAgentListeners(mainWindow: BrowserWindow): void {
    ipcMain.handle(CH.agent.getState, () => forRenderer(state));
    ipcMain.handle(CH.agent.getConfig, () => getConfig());
    ipcMain.handle(CH.agent.putConfig, requireAdmin((_event, patch: ConfigPatch) => putConfig(patch)));
    ipcMain.handle(
        CH.agent.enroll,
        requireAdmin((_event, requestedId?: string) =>
            startEnrollment(typeof requestedId === "string" ? requestedId : undefined)
        )
    );
    ipcMain.handle(CH.agent.cancelEnroll, requireAdmin(() => cancelEnrollment()));

    running = true;
    // Next poll starts after the previous one finished, so a slow agent never stacks requests.
    const tick = async () => {
        const next = await pollAgent();
        if (!running) return;
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send(CH.agent.state, forRenderer(next));
        timer = setTimeout(tick, POLL_MS);
    };
    void tick();
}

export function stopKartAgent(): void {
    running = false;
    if (timer) clearTimeout(timer);
    timer = null;
}
