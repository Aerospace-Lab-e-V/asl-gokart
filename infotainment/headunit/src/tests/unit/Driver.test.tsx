import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import React from "react";
import { toast } from "sonner";
import { DriverSection } from "@/components/driver/driver-section";
import { LinkKeyDialog } from "@/components/driver/link-key-dialog";
import { showKeyTap } from "@/services/bridge";
import { driverLabel, driverNews } from "@/services/driver-notices";
import type { AgentStatus, DriverStatus } from "@/services/kart-agent/schema";
import { useAgent } from "@/stores/agent";
import { useSession } from "@/stores/session";
import { useSignals } from "@/stores/signals";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), info: jest.fn(), warning: jest.fn(), error: jest.fn() } }));

const LINK = { code: "7KMP-Q2XW", url: "https://portal.example/link/7KMP-Q2XW", expires_at_s: 1 };

const status = (over: Partial<DriverStatus> = {}) =>
    ({ driver: { state: "guest", driver: null, link: null, notice: null, ...over } }) as AgentStatus;
const show = (over: Partial<DriverStatus>) => act(() => useAgent.setState({ status: status(over) }));
const speed = (value: number) => act(() => useSignals.setState({ "drive.speed": { value, ts: 1, stale: false } }));

beforeEach(() => {
    jest.clearAllMocks();
    useAgent.setState({ status: null, error: null });
    useSession.setState({ dismissedLinkCode: null });
    useSignals.setState({}, true);
});

test("the header names the driver, and nobody for agents without sign-in", () => {
    expect(driverLabel(null)).toBeNull();
    expect(driverLabel({} as AgentStatus)).toBeNull();
    expect(driverLabel(status())).toBe("Guest");
    expect(driverLabel(status({ state: "signed_in", driver: { name: "Ada" } }))).toBe("Ada");
});

test("each notice is shown once, and not one from before the start", () => {
    const news = driverNews();
    const notice = (kind: string, t_us: number) => news(status({ notice: { kind, name: "Ada", t_us } }));
    news(null);
    notice("signed_in", 1);
    expect(toast.success).not.toHaveBeenCalled();
    notice("signed_out", 2);
    notice("signed_out", 2);
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith("Signed out: Ada", expect.objectContaining({ id: "key-tap" }));
    expect(() => notice("something_new", 3)).not.toThrow();
});

test("a new key shows its code until it is closed, and again after the next tap", () => {
    render(<LinkKeyDialog />);
    expect(screen.queryByRole("dialog")).toBeNull();
    show({ link: LINK });
    expect(screen.getByRole("dialog")).toHaveTextContent("7KMP-Q2XW");
    expect(screen.getByText("Or enter it at portal.example/link")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "QR code" })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => showKeyTap({ t_us: 2, usable: true }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    show({ link: null });
    expect(screen.queryByRole("dialog")).toBeNull();
});

test("driving off closes the code for good", () => {
    render(<LinkKeyDialog />);
    show({ link: LINK });
    speed(12);
    expect(screen.queryByRole("dialog")).toBeNull();
    speed(0);
    expect(screen.queryByRole("dialog")).toBeNull();
});

test("only a signed-in driver can sign out, and hears when it didn't work", async () => {
    const signOut = jest.fn().mockRejectedValue(new Error("the kart is moving"));
    Object.assign(window, { api: { agent: { signOut } } });
    render(<DriverSection />);
    expect(screen.queryByText("Driver")).toBeNull();
    show({});
    expect(screen.getByText("Guest")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    show({ state: "signed_in", driver: { name: "Ada" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign out" })));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Not signed out", expect.anything());
});
