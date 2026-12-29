import { FlowState } from "@/domain/signals";

/*
 * What the Motor page's power path shows for the kart's signals. Nothing in it moves unless something real does:
 * pulses need current, rotors need a turning wheel.
 */

/**
 * `off`: main contactors open. `idle`: closed, but no energy flows through the motors.
 * `unknown`: zc_motor does not say whether they are closed.
 */
export type PathState = "unknown" | "off" | "idle" | "driving" | "regen";

export const PATH_LABEL: Record<PathState, string> = {
    unknown: "--",
    off: "Off",
    idle: "Idle",
    driving: "Driving",
    regen: "Regen",
};

/**
 * Size of the part of the picture that always fits into its area, in scene units at the middle of the picture. The
 * labels over the picture are placed in the same units.
 */
export const STAGE = { w: 7.9, h: 4.4 };

/** Signal values, null when unknown or stale. */
export interface PathInput {
    /** drive.relay_1 */
    contactors: number | null;
    /** drive.flow_state */
    flow: number | null;
    rpmLeft: number | null;
    rpmRight: number | null;
}

export function pathState({ contactors, flow, rpmLeft, rpmRight }: PathInput): PathState {
    if (contactors === null) return "unknown";
    if (contactors !== 1) return "off";
    if (flow === FlowState.POWER) return "driving";
    // Current into the pack while the wheels stand still comes from a charger, not from the motors.
    if (flow === FlowState.REGEN && ((rpmLeft ?? 0) > 0 || (rpmRight ?? 0) > 0)) return "regen";
    return "idle";
}

/** Current (A) drawn at full strength. Regen tops out at about a third of the drive current (see flowLevel). */
const FULL_FLOW_A = { driving: 180, regen: 60 };

/** How strong the flow is, 0-1; 0 while nothing flows. The root keeps small currents visible. */
export function flowStrength(state: PathState, batteryCurrent: number | null): number {
    if (state !== "driving" && state !== "regen") return 0;
    return Math.sqrt(Math.min(1, Math.abs(batteryCurrent ?? 0) / FULL_FLOW_A[state]));
}

/** The rotor has 12 bolts: above one turn per second they would flicker or seem to run backwards at 30 fps. */
const MAX_VISIBLE_REV_S = 1;

/** Turns per second to draw for a wheel speed: real when slow, levelling off below MAX_VISIBLE_REV_S. */
export function visibleRevPerSecond(rpm: number | null): number {
    const real = Math.max(0, rpm ?? 0) / 60;
    return MAX_VISIBLE_REV_S * (1 - Math.exp(-real / MAX_VISIBLE_REV_S));
}
