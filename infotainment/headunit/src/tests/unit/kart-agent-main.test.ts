jest.mock("electron", () => ({ app: { getPath: () => require("os").tmpdir() }, ipcMain: { handle: jest.fn() } }));
jest.mock("electron-log/main", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("@/main/kart-agent-client", () => ({ getStatus: jest.fn(), getConfig: jest.fn(), putConfig: jest.fn() }));

jest.mock("@/main/admin", () => ({ isAdmin: jest.fn(() => false), requireAdmin: (h: unknown) => h }));

import { getStatus } from "@/main/kart-agent-client";
import { isAdmin } from "@/main/admin";
import type { BrowserWindow } from "electron";
import { forRenderer, pollAgent, pollNow, registerKartAgentListeners, stopKartAgent } from "@/main/kart-agent";
import type { AgentState } from "@/services/kart-agent/schema";

test("the last status is kept while the agent is unreachable", async () => {
    const status = { agent: { version: "1" } };
    (getStatus as jest.Mock).mockResolvedValueOnce(status).mockRejectedValueOnce(new Error("not reachable"));

    expect(await pollAgent()).toEqual({ status, error: null });
    expect(await pollAgent()).toEqual({ status, error: "not reachable" });
});

test("a key's identifier reaches the renderer in admin mode only", () => {
    const last_key = { uid: "04A1B2C3D4E5F6", usable: true, t_us: 1 };
    const state = { status: { nfc: { state: "running", error: null, last_key } }, error: null } as unknown as AgentState;

    expect(JSON.stringify(forRenderer(state))).not.toContain(last_key.uid);
    expect(forRenderer(state).status?.nfc?.last_key).toEqual({ ...last_key, uid: null });
    (isAdmin as jest.Mock).mockReturnValueOnce(true);
    expect(forRenderer(state).status?.nfc?.last_key).toEqual(last_key);
});

test("news during a poll is read right after it, not a second later", async () => {
    const send = jest.fn();
    let answer: (status: unknown) => void = () => {};
    (getStatus as jest.Mock)
        .mockReset()
        .mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
        .mockResolvedValueOnce({ driver: "new" });
    try {
        registerKartAgentListeners({ isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow);
        void pollNow();
        void pollNow();
        answer({ driver: "old" });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(send.mock.calls.map(([, state]) => state.status.driver)).toEqual(["old", "new"]);
    } finally {
        stopKartAgent();
    }
});
