import { FlowState } from "@/domain/signals";
import { flowStrength, pathState, visibleRevPerSecond } from "@/lib/motor/power-path";

const turning = { rpmLeft: 300, rpmRight: 300 };
const still = { rpmLeft: 0, rpmRight: 0 };

test.each([
    ["unknown", { contactors: null, flow: FlowState.POWER, ...turning }],
    ["off", { contactors: 0, flow: FlowState.IDLE, ...still }],
    ["off", { contactors: 0, flow: FlowState.REGEN, ...turning }], // current with open contactors is not the motors'
    ["idle", { contactors: 1, flow: FlowState.IDLE, ...still }],
    ["idle", { contactors: 1, flow: FlowState.IDLE, ...turning }], // coasting
    ["idle", { contactors: 1, flow: null, ...turning }],
    ["driving", { contactors: 1, flow: FlowState.POWER, ...turning }],
    ["driving", { contactors: 1, flow: FlowState.POWER, ...still }], // pulling away
    ["regen", { contactors: 1, flow: FlowState.REGEN, ...turning }],
    ["regen", { contactors: 1, flow: FlowState.REGEN, rpmLeft: 0, rpmRight: 40 }],
    ["idle", { contactors: 1, flow: FlowState.REGEN, ...still }], // charger plugged in
    ["idle", { contactors: 1, flow: FlowState.REGEN, rpmLeft: null, rpmRight: null }],
])("%s for %j", (expected, input) => {
    expect(pathState(input)).toBe(expected);
});

test("the flow grows with the current and is zero while nothing flows", () => {
    expect(flowStrength("idle", -100)).toBe(0);
    expect(flowStrength("off", -100)).toBe(0);
    expect(flowStrength("driving", null)).toBe(0);
    expect(flowStrength("driving", -20)).toBeLessThan(flowStrength("driving", -90));
    expect(flowStrength("driving", -500)).toBe(1);
    expect(flowStrength("regen", 60)).toBe(1);
});

test("the drawn rotor speed is real when slow, always grows, and never exceeds one turn per second", () => {
    expect(visibleRevPerSecond(null)).toBe(0);
    expect(visibleRevPerSecond(0)).toBe(0);
    expect(visibleRevPerSecond(6)).toBeCloseTo(0.1, 1);
    expect(visibleRevPerSecond(200)).toBeLessThan(visibleRevPerSecond(400));
    expect(visibleRevPerSecond(6000)).toBeLessThanOrEqual(1);
});
