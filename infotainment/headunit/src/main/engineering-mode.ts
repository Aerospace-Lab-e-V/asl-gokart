import log from "electron-log/main";
import { isAdmin, lock, onAdminChange, unlockWithoutPin } from "@/main/admin";
import { askApproval, closeApproval } from "@/main/kart-agent-client";
import { getFresh } from "@/main/signal-hub";
import { STANDSTILL_KMH } from "@/main/standstill";
import type { AgentState } from "@/services/kart-agent/schema";

/*
 * Engineering mode without the PIN (analytics ADR-0003), and when it ends by itself. A signed-in ENGINEER opens
 * it directly; for anyone else, an engineer taps their key and the portal decides. It ends with whoever is
 * driving: when the driver changes, loses the role, or after ten minutes at standstill, however it was opened.
 */

export const IDLE_LOCK_MS = 10 * 60_000;
const IDLE_CHECK_MS = 5000;

interface Driver {
    /** Start of the sign-in, which identifies it; null for a guest. */
    since: number | null;
    engineer: boolean;
}

/** Undefined until the agent has said who drives. */
let driver: Driver | undefined;
/** The prompt this app opened; an approval of any other one opens nothing. */
let promptId: string | null = null;
let lastActive = 0;
let idleTimer: ReturnType<typeof setInterval> | null = null;
let showUntil = 0;

/** The showroom replays the welcome for hours at standstill, so every play counts as activity. */
export function welcomePlayed(now = Date.now()): void {
    lastActive = now;
    showUntil = now + IDLE_LOCK_MS;
}

/** Every status main reads from kart-agent. The last one is kept while the agent is unreachable. */
export function onAgentState({ status, error }: AgentState): void {
    const now = status?.driver;
    // The agent has just started and does not know yet.
    if (error || !now?.state) return;

    const before = driver;
    driver = { since: now.since_us ?? null, engineer: now.driver?.roles.includes("ENGINEER") ?? false };
    if (before && isAdmin()) {
        const idle = driver.since === null && now.notice?.kind === "signed_out_idle";
        if (before.since !== driver.since) {
            // The engineer who started a show at a booth is signed out after ten minutes; the show goes on.
            if (!(idle && Date.now() < showUntil)) lock();
        } else if (before.engineer && !driver.engineer) {
            lock();
        }
    }

    if (promptId && now.approval?.id === promptId && now.approval.state === "approved") {
        promptId = null;
        unlockWithoutPin("approved with a key");
        // It counts once.
        closeApproval().catch((e) => log.warn("[engineering] Closing the prompt failed:", e));
    }
}

/** For a signed-in engineer. False when the driver is none. */
export function unlockAsDriver(): boolean {
    if (!driver?.engineer) return false;
    unlockWithoutPin("driver is an engineer");
    return true;
}

/** Until it is closed, or for a minute, a tap at the key reader answers this prompt and signs nobody in. */
export async function openPrompt(): Promise<void> {
    promptId = (await askApproval("engineering_mode")).approval?.id ?? null;
}

export async function closePrompt(): Promise<void> {
    promptId = null;
    await closeApproval();
}

function checkIdle(): void {
    const speed = getFresh("drive.speed");
    if (speed !== undefined && Math.abs(speed) >= STANDSTILL_KMH) lastActive = Date.now();
    if (Date.now() - lastActive >= IDLE_LOCK_MS) lock();
}

/** Returns a function that stops it. */
export function startEngineeringMode(): () => void {
    const stopTimer = () => {
        if (idleTimer) clearInterval(idleTimer);
        idleTimer = null;
    };
    const off = onAdminChange((open) => {
        stopTimer();
        if (!open) return;
        lastActive = Date.now();
        idleTimer = setInterval(checkIdle, IDLE_CHECK_MS);
    });
    return () => {
        off();
        stopTimer();
        driver = undefined;
        promptId = null;
        showUntil = 0;
    };
}
