import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import React from "react";
import { toast } from "sonner";
import { DriverAvatar } from "@/components/driver/driver-avatar";
import { DriverSection } from "@/components/driver/driver-section";
import { EngineeringChoice } from "@/components/driver/engineering-choice";
import { LinkKeyDialog } from "@/components/driver/link-key-dialog";
import { showKeyTap } from "@/services/bridge";
import { driverLabel, driverNews } from "@/services/driver-notices";
import type { AgentStatus, DriverStatus } from "@/services/kart-agent/schema";
import { useAgent } from "@/stores/agent";
import { useSession } from "@/stores/session";
import { useSignals } from "@/stores/signals";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), info: jest.fn(), warning: jest.fn(), error: jest.fn() } }));

const LINK = { code: "7KMP-Q2XW", url: "https://portal.example/link/7KMP-Q2XW", expires_at_s: 1 };

const ADA = { name: "Ada", roles: ["DRIVER"] };
const EMIL = { name: "Emil", roles: ["DRIVER", "ENGINEER"] };

const status = (over: Partial<DriverStatus> = {}) =>
    ({ driver: { state: "guest", driver: null, since_us: null, link: null, notice: null, ...over } }) as AgentStatus;
const show = (over: Partial<DriverStatus>) => act(() => useAgent.setState({ status: status(over) }));
const speed = (value: number) => act(() => useSignals.setState({ "drive.speed": { value, ts: 1, stale: false } }));

beforeEach(() => {
    jest.clearAllMocks();
    useAgent.setState({ status: null, error: null });
    useSession.setState({ dismissedLinkCode: null, engineeringOffer: null, adminMode: false });
    useSignals.setState({}, true);
});

test("the header names the driver, and nobody for agents without sign-in", () => {
    expect(driverLabel(null)).toBeNull();
    expect(driverLabel({} as AgentStatus)).toBeNull();
    expect(driverLabel(status())).toBe("Guest");
    expect(driverLabel(status({ state: "signed_in", driver: ADA }))).toBe("Ada");
});

test("shows the picture, or else initials in the driver's colour", () => {
    const { container, rerender } = render(<DriverAvatar driver={{ ...ADA, name: "Ada von Example", picture: null, color: "#0369a1" }} />);
    expect(screen.getByText("AE")).toHaveStyle({ backgroundColor: "#0369a1" });
    rerender(<DriverAvatar driver={{ ...ADA, picture: "data:image/jpeg;base64,/9j/" }} />);
    expect(container.querySelector("img")).toHaveAttribute("src", "data:image/jpeg;base64,/9j/");
    expect(container).toHaveTextContent("");
    // Agents from before there were pictures.
    rerender(<DriverAvatar driver={ADA} />);
    expect(screen.getByText("A")).toBeInTheDocument();
});

test("the picture is on the sign-in notice only", () => {
    const news = driverNews();
    news(status());
    news(status({ state: "signed_in", driver: ADA, notice: { kind: "signed_in", name: "Ada", t_us: 1 } }));
    expect(toast.success).toHaveBeenLastCalledWith("Signed in: Ada", expect.objectContaining({ icon: expect.anything() }));
    news(status({ notice: { kind: "signed_out", name: "Ada", t_us: 2 } }));
    // Explicitly none: the toast has the same id, and sonner would keep the picture.
    expect(jest.mocked(toast.info).mock.lastCall?.[1]).toHaveProperty("icon", undefined);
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
    show({ state: "signed_in", driver: ADA });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Sign out" })));
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith("Not signed out", expect.anything());
});

describe("an engineer who signs in", () => {
    const unlockAsDriver = jest.fn().mockResolvedValue(true);
    const signIn = (driver: typeof ADA, since_us: number) => {
        const news = driverNews();
        news(status());
        const next = { state: "signed_in", driver, since_us, notice: { kind: "signed_in", name: driver.name, t_us: since_us } };
        // As in the bridge: the store has the status before the news go out.
        show(next);
        act(() => news(status(next)));
    };

    beforeEach(() => {
        Object.assign(window, { api: { admin: { unlockAsDriver } } });
        render(<EngineeringChoice />);
    });

    test("chooses engineering mode or just drives, and is asked once", async () => {
        signIn(EMIL, 5);
        fireEvent.click(screen.getByRole("button", { name: "Just drive" }));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(unlockAsDriver).not.toHaveBeenCalled();

        signIn(EMIL, 6);
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Engineering mode" })));
        expect(unlockAsDriver).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("drives off without an answer: the question is gone for good", () => {
        signIn(EMIL, 5);
        speed(12);
        speed(0);
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    test("is not asked without the role", () => {
        signIn(ADA, 5);
        expect(screen.queryByRole("dialog")).toBeNull();
    });
});
