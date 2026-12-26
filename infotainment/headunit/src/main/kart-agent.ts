import { BrowserWindow, ipcMain } from "electron";
import { CH } from "@/ipc/channels";
import { cancelEnrollment, getConfig, getStatus, putConfig, signOutDriver, startEnrollment } from "@/main/kart-agent-client";
import type { AgentState, ConfigPatch } from "@/services/kart-agent/schema";
import { isAdmin, requireAdmin } from "./admin";
import { onAgentState } from "./engineering-mode";

/* Polls kart-agent's status from main and pushes it to the window, so the renderer never fetches it. */

const POLL_MS = 1000;

let state: AgentState = { status: null, error: null };
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let polling = false;
/** Asked for while a poll was under way, which may have read the status just before the news. */
let pollAgain = false;
let push: (state: AgentState) => void = () => {};

/** One poll. The last status is kept while the agent is unreachable; `error` says why. */
export async function pollAgent(): Promise<AgentState> {
    try {
        state = { status: await getStatus(), error: null };
    } catch (e) {
        state = { ...state, error: e instanceof Error ? e.message : String(e) };
    }
    return state;
}

/** What the renderer gets: a key's identifier is enough to copy the key, so it leaves main in engineering mode only. */
export function forRenderer(full: AgentState): AgentState {
    const nfc = full.status?.nfc;
    if (isAdmin() || !full.status || !nfc?.last_key) return full;
    return { ...full, status: { ...full.status, nfc: { ...nfc, last_key: { ...nfc.last_key, uid: null } } } };
}

/** Polls now and then every POLL_MS after the last poll finished, so a slow agent never stacks requests. */
export async function pollNow(): Promise<void> {
    if (!running) return;
    if (polling) {
        pollAgain = true;
        return;
    }
    polling = true;
    if (timer) clearTimeout(timer);
    do {
        pollAgain = false;
        const next = await pollAgent();
        if (running) push(next);
    } while (running && pollAgain);
    polling = false;
    if (running) timer = setTimeout(pollNow, POLL_MS);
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
    ipcMain.handle(CH.agent.signOut, () => signOutDriver());

    push = (next) => {
        onAgentState(next);
        if (!mainWindow.isDestroyed()) mainWindow.webContents.send(CH.agent.state, forRenderer(next));
    };
    running = true;
    void pollNow();
}

export function stopKartAgent(): void {
    running = false;
    if (timer) clearTimeout(timer);
    timer = null;
}
