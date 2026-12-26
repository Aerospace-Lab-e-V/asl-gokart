jest.mock("electron", () => {
    const dir = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "headunit-engineering-"));
    return { app: { getPath: () => dir }, ipcMain: { handle: jest.fn() } };
});
jest.mock("electron-log/main", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("@/main/kart-agent-client", () => ({ askApproval: jest.fn(), closeApproval: jest.fn(async () => {}) }));

import { isAdmin, lock, unlock } from "@/main/admin";
import {
    closePrompt,
    IDLE_LOCK_MS,
    onAgentState,
    openPrompt,
    startEngineeringMode,
    unlockAsDriver,
    welcomePlayed,
} from "@/main/engineering-mode";
import { askApproval, closeApproval } from "@/main/kart-agent-client";
import { publish, resetSignalHub } from "@/main/signal-hub";
import type { AgentState, DriverStatus } from "@/services/kart-agent/schema";

const PIN = "69420";
const MINUTE = 60_000;

let stop: () => void;

const agent = (over: Partial<DriverStatus>, error: string | null = null) =>
    onAgentState({
        status: { driver: { state: "guest", driver: null, since_us: null, link: null, approval: null, notice: null, ...over } },
        error,
    } as AgentState);
const guest = (notice: string | null = null) => agent({ notice: notice ? { kind: notice, name: "Emil", t_us: 1 } : null });
const signedIn = (since_us: number, ...roles: string[]) =>
    agent({ state: "signed_in", since_us, driver: { name: "Emil", roles: ["DRIVER", ...roles] } });

beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    jest.clearAllMocks();
    stop = startEngineeringMode();
});

afterEach(() => {
    lock();
    stop();
    resetSignalHub();
    jest.useRealTimers();
});

test("only a signed-in engineer opens it without a PIN", () => {
    expect(unlockAsDriver()).toBe(false);
    signedIn(1);
    expect(unlockAsDriver()).toBe(false);
    expect(isAdmin()).toBe(false);
    signedIn(2, "ENGINEER");
    expect(unlockAsDriver()).toBe(true);
    expect(isAdmin()).toBe(true);
});

test("it ends when the driver changes or loses the role, not while the same one drives", () => {
    signedIn(1, "ENGINEER");
    unlockAsDriver();
    signedIn(1, "ENGINEER");
    // Waiting for the next driver's profile: still the old one.
    agent({ state: "signing_in", since_us: 1, driver: { name: "Emil", roles: ["ENGINEER"] } });
    // Restarting or unreachable: nobody knows better.
    agent({ state: "" });
    agent({}, "not reachable");
    expect(isAdmin()).toBe(true);
    signedIn(1);
    expect(isAdmin()).toBe(false);

    guest();
    unlock(PIN);
    signedIn(2);
    expect(isAdmin()).toBe(false);
    unlock(PIN);
    guest("signed_out");
    expect(isAdmin()).toBe(false);
});

test("a PIN entered before the agent answers stays valid", () => {
    unlock(PIN);
    guest();
    expect(isAdmin()).toBe(true);
});

test("ten minutes at standstill end it, driving does not", () => {
    guest();
    unlock(PIN);
    jest.advanceTimersByTime(9 * MINUTE);
    publish("drive.speed", 12);
    jest.advanceTimersByTime(5000);
    publish("drive.speed", 0);
    jest.advanceTimersByTime(IDLE_LOCK_MS - 5000);
    expect(isAdmin()).toBe(true);
    jest.advanceTimersByTime(5000);
    expect(isAdmin()).toBe(false);
});

test("a show at a booth goes on after its engineer was signed out, but ends with it", () => {
    signedIn(1, "ENGINEER");
    unlockAsDriver();
    for (let i = 0; i < 15; i++) {
        welcomePlayed();
        jest.advanceTimersByTime(MINUTE);
        if (i === 10) guest("signed_out_idle");
    }
    expect(isAdmin()).toBe(true);
    jest.advanceTimersByTime(IDLE_LOCK_MS);
    expect(isAdmin()).toBe(false);
});

test("signing out by hand ends it even during a show", () => {
    signedIn(1, "ENGINEER");
    unlockAsDriver();
    welcomePlayed();
    guest("signed_out");
    expect(isAdmin()).toBe(false);
});

describe("with someone's key", () => {
    const approval = (id: string, state: string) => agent({ approval: { id, state } });
    const open = async (id: string) => {
        (askApproval as jest.Mock).mockResolvedValueOnce({ approval: { id, state: "waiting_for_key" } });
        await openPrompt();
    };

    test("an approval of this prompt opens it once", async () => {
        await open("p1");
        approval("p1", "checking");
        expect(isAdmin()).toBe(false);
        approval("p1", "approved");
        expect(isAdmin()).toBe(true);
        expect(closeApproval).toHaveBeenCalledTimes(1);
        lock();
        approval("p1", "approved");
        expect(isAdmin()).toBe(false);
    });

    test("an approval of a closed or unknown prompt opens nothing", async () => {
        approval("before-the-restart", "approved");
        await open("p1");
        await closePrompt();
        approval("p1", "approved");
        expect(isAdmin()).toBe(false);
    });
});
