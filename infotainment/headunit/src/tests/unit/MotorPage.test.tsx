import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import MotorPage from "@/pages/motor";
import { HOLD_MS } from "@/components/motor/contactor-control";
import { CONFIRM_MS } from "@/components/motor/direction-control";
import { FlowState, type SignalName } from "@/domain/signals";
import { useSignals } from "@/stores/signals";

jest.mock("@/components/shared/header-bar", () => ({ HeaderBar: () => null }));
jest.mock("@/components/motor/power-path-scene", () => ({ __esModule: true, default: () => null }));
const toastError = jest.fn();
jest.mock("sonner", () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }));

const command = jest.fn();

const STANDING = { "drive.relay_1": 1, "drive.relay_2": 0, "drive.reverse": 0, "drive.speed": 0, "drive.rpm_left": 0, "drive.rpm_right": 0 };

const signals = (values: Partial<Record<SignalName, number>>) =>
    act(() => useSignals.setState(Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value, ts: 0, stale: false }]))));

const open = async (values: Partial<Record<SignalName, number>>) => {
    useSignals.setState({}, true);
    render(<MotorPage />);
    await act(async () => {});
    signals(values);
};

const contactors = () => screen.getByRole("button", { name: "Main contactors" });
const direction = (name: RegExp) => screen.getByRole("button", { name });
/** A finger down and up again after `ms`; the browser sends the click after the release. */
const hold = async (ms: number) => {
    fireEvent.pointerDown(contactors());
    act(() => jest.advanceTimersByTime(ms));
    fireEvent.pointerUp(contactors());
    fireEvent.click(contactors());
    await act(async () => {});
};

beforeEach(() => {
    jest.useFakeTimers();
    toastError.mockReset();
    command.mockReset().mockResolvedValue({ ok: true });
    Object.assign(window, { api: { command } });
});
afterEach(() => jest.useRealTimers());

describe("main contactors", () => {
    test("one tap closes them, and the state only changes when the ECU reports it", async () => {
        await open({ ...STANDING, "drive.relay_1": 0 });
        await hold(50);
        expect(command.mock.calls).toEqual([[{ type: "motor.setRelay", relay: 0, on: true }]]);
        expect(contactors()).toHaveTextContent("Open");

        signals({ "drive.relay_1": 1 });
        expect(contactors()).toHaveTextContent("Closed");
    });

    test("one tap opens them at standstill", async () => {
        await open(STANDING);
        await hold(50);
        expect(command.mock.calls).toEqual([[{ type: "motor.setRelay", relay: 0, on: false }]]);
    });

    test("while moving a tap does nothing and a full hold opens them once", async () => {
        await open({ ...STANDING, "drive.speed": 40 });
        expect(contactors()).toHaveTextContent("Hold to open");
        await hold(HOLD_MS - 100);
        expect(command).not.toHaveBeenCalled();

        await hold(HOLD_MS + 100);
        expect(command.mock.calls).toEqual([[{ type: "motor.setRelay", relay: 0, on: false }]]);
    });

    test("the click that ends a hold does not close them again, even once they are open", async () => {
        await open({ ...STANDING, "drive.speed": 40 });
        fireEvent.pointerDown(contactors());
        await act(async () => jest.advanceTimersByTime(HOLD_MS));
        signals({ "drive.relay_1": 0, "drive.speed": 0 });
        fireEvent.pointerUp(contactors());
        fireEvent.click(contactors());
        expect(command).toHaveBeenCalledTimes(1);
    });

    test("sliding off the button cancels the hold", async () => {
        await open({ ...STANDING, "drive.speed": 40 });
        fireEvent.pointerDown(contactors());
        fireEvent.pointerLeave(contactors());
        await act(async () => jest.advanceTimersByTime(HOLD_MS * 2));
        expect(command).not.toHaveBeenCalled();
    });

    test("an unknown speed counts as moving when opening, closing stays one tap", async () => {
        await open({ "drive.relay_1": 1, "drive.relay_2": 0 });
        await hold(50);
        expect(command).not.toHaveBeenCalled();
        signals({ "drive.relay_1": 0 });
        await hold(50);
        expect(command).toHaveBeenCalledWith({ type: "motor.setRelay", relay: 0, on: true });
    });
});

describe("direction", () => {
    test("follows relay 2 and can be selected with open contactors", async () => {
        await open({ ...STANDING, "drive.relay_1": 0 });
        expect(direction(/Forward/)).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(direction(/Reverse/));
        await act(async () => {});
        expect(command.mock.calls).toEqual([[{ type: "motor.setRelay", relay: 1, on: true }]]);
        expect(direction(/Reverse/)).toHaveAttribute("aria-pressed", "false");
        signals({ "drive.relay_2": 1 });
        expect(direction(/Reverse/)).toHaveAttribute("aria-pressed", "true");
    });

    test("above 3 km/h reverse is locked with a reason, forward is not", async () => {
        await open({ ...STANDING, "drive.speed": 3 });
        expect(direction(/Reverse/)).toBeEnabled();
        signals({ "drive.speed": 3.1 });
        expect(direction(/Reverse/)).toBeDisabled();
        expect(direction(/Reverse/)).toHaveTextContent("Stop to select reverse");

        signals({ "drive.relay_2": 1, "drive.reverse": 1 });
        fireEvent.click(direction(/Forward/));
        await act(async () => {});
        expect(command).toHaveBeenCalledWith({ type: "motor.setRelay", relay: 1, on: false });
    });

    test("says when the controllers do not follow", async () => {
        await open({ ...STANDING, "drive.relay_2": 1 });
        expect(screen.queryByText("Waiting for the controllers")).toBeNull();
        act(() => jest.advanceTimersByTime(CONFIRM_MS));
        expect(direction(/Reverse/)).toHaveTextContent("Waiting for the controllers");
        signals({ "drive.reverse": 1 });
        expect(screen.queryByText("Waiting for the controllers")).toBeNull();
    });

    test("shows why a selection failed", async () => {
        command.mockResolvedValue({ ok: false, error: "zc_motor did not answer" });
        await open(STANDING);
        fireEvent.click(direction(/Reverse/));
        await act(async () => {});
        expect(toastError).toHaveBeenCalledWith("Could not select reverse: zc_motor did not answer");
    });
});

test("without zc_motor every control is locked and says why", async () => {
    await open({ "battery.power": -0.1 });
    expect(contactors()).toBeDisabled();
    expect(contactors()).toHaveTextContent("No data from zc_motor");
    expect(direction(/Forward/)).toBeDisabled();
    expect(direction(/Reverse/)).toBeDisabled();
});

test("the power has no sign, its label tells the direction", async () => {
    await open({ ...STANDING, "drive.rpm_left": 300, "drive.flow_state": FlowState.POWER, "battery.power": -7.4 });
    expect(screen.getByText("7.4")).toBeInTheDocument();
    expect(screen.getByText("Driving")).toBeInTheDocument();
    signals({ "drive.flow_state": FlowState.REGEN, "battery.power": 2.5 });
    expect(screen.getByText("Regen")).toBeInTheDocument();
    signals({ "drive.relay_1": 0 });
    expect(screen.getByText("Off")).toBeInTheDocument();
});
