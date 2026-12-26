import { act, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { readFileSync } from "fs";
import path from "path";
import React from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AdminUnlockPage from "@/pages/settings/admin-unlock";
import type { AgentStatus } from "@/services/kart-agent/schema";
import { useAgent } from "@/stores/agent";
import { useSession } from "@/stores/session";

const admin = { openPrompt: jest.fn(async () => {}), closePrompt: jest.fn(async () => {}), unlock: jest.fn() };

/** The agent's own contract fixture. */
const STATUS = JSON.parse(
    readFileSync(path.resolve(__dirname, "../../../../../analytics/crates/kart-agent/tests/fixtures/status.json"), "utf8")
) as AgentStatus;

const agent = (connected: boolean, approval?: { id: string; state: string } | null) =>
    act(() =>
        useAgent.setState({
            status: { ...STATUS, live: { ...STATUS.live, connected }, driver: { ...STATUS.driver!, approval } },
            error: null,
        })
    );

const show = () =>
    render(
        <MemoryRouter initialEntries={["/settings/unlock"]}>
            <Routes>
                <Route path="/settings/unlock" element={<AdminUnlockPage />} />
                <Route path="/settings" element={<p>Settings page</p>} />
            </Routes>
        </MemoryRouter>
    );

beforeAll(() => {
    // input-otp measures itself; jsdom has neither.
    global.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
    document.elementFromPoint ??= () => null;
});

beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(window, { api: { admin } });
    useSession.setState({ adminMode: false });
});

test("asks for a key while the page is open, and leaves once it is approved", () => {
    agent(true, null);
    const page = show();
    expect(admin.openPrompt).toHaveBeenCalledTimes(1);
    agent(true, { id: "p1", state: "waiting_for_key" });
    expect(screen.getByTestId("how")).toHaveTextContent("Tap an engineer's key");
    agent(true, { id: "p1", state: "checking" });
    expect(screen.getByTestId("how")).toHaveTextContent("Checking the key…");
    act(() => useSession.setState({ adminMode: true }));
    expect(screen.getByText("Settings page")).toBeInTheDocument();
    expect(admin.closePrompt).toHaveBeenCalledTimes(1);
    page.unmount();
});

test("a prompt that nobody answered closes the page", () => {
    agent(true, null);
    show();
    agent(true, { id: "p1", state: "waiting_for_key" });
    agent(true, null);
    expect(screen.getByText("Settings page")).toBeInTheDocument();
});

test.each([
    ["without a connection", false, null],
    ["with an older agent", true, undefined],
])("%s only the PIN is offered", (_name, connected, approval) => {
    agent(connected, approval);
    show();
    expect(screen.getByTestId("how")).toHaveTextContent("Enter the PIN");
    expect(admin.openPrompt).not.toHaveBeenCalled();
});
