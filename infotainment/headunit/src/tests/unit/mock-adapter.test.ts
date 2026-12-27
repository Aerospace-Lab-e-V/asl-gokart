jest.mock("@asl-gokart/sero-node", () => ({ SeroRuntime: jest.fn() }));
jest.mock("electron-log/main", () => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("@/helpers/ipc/hardware/network-config", () => ({ getBindAddress: () => "0.0.0.0" }));

import { mockDriver, MockRuntime, TRACK_LENGTH_M, trackPosition } from "@/main/adapters/mock";
import { handleEvent } from "@/main/adapters/sero";
import { getFresh, resetSignalHub } from "@/main/signal-hub";
import { resetDerive } from "@/main/derive";
import { FlowState, type SignalName } from "@/domain/signals";

afterEach(() => {
    mockDriver.parked = false;
    resetSignalHub();
    resetDerive();
});

/** Drives the mock through the real decoder for `seconds` of simulated time, sampling every tick. */
function run(seconds: number, beforeTick?: (rt: MockRuntime, ms: number) => void) {
    const rt = new MockRuntime();
    rt.onServiceFound((service) => {
        for (let event = 0x8001; event <= 0x8009; event++) rt.subscribeEvent(service, event, (s, e, p) => handleEvent(s, e, p));
    });
    [1, 2, 3, 4].forEach((s) => rt.findService(s));
    const seen: Partial<Record<SignalName, number[]>> = {};
    for (let ms = 0; ms <= seconds * 1000; ms += 100) {
        beforeTick?.(rt, ms);
        rt.process(ms);
        for (const name of ["drive.speed", "drive.rpm_left", "drive.reverse", "drive.relay_1", "drive.relay_2", "drive.flow_state", "battery.soc", "temp.motor_left", "battery.temp_avg", "lights.turn_left", "lights.hazard"] as SignalName[]) {
            const v = getFresh(name);
            if (v !== undefined) (seen[name] ??= []).push(v);
        }
    }
    return seen;
}

test("two laps drive the kart through every state", () => {
    const seen = run(112);
    expect(Math.max(...seen["drive.speed"]!)).toBeGreaterThan(80);
    expect(seen["drive.speed"]).toContain(0);
    expect(seen["drive.rpm_left"]!.every((r) => r >= 0 && r <= 1500)).toBe(true);
    expect(seen["drive.reverse"]).toContain(1);
    expect(seen["drive.flow_state"]).toEqual(expect.arrayContaining([FlowState.POWER, FlowState.REGEN, FlowState.IDLE]));
    expect(seen["battery.soc"]!.every((v) => v >= 0 && v <= 100)).toBe(true);
    expect(seen["temp.motor_left"]!.at(-1)).toBeGreaterThan(seen["temp.motor_left"]![0]);
    expect(seen["battery.temp_avg"]!.length).toBeGreaterThan(0);
    expect(seen["lights.turn_left"]).toEqual(expect.arrayContaining([0, 1]));
});

test("hazard toggle blinks both sides and reads as hazard", () => {
    const seen = run(3, (rt, ms) => ms === 0 && rt.fireAndForget(0x0001, 0x0004));
    expect(seen["lights.hazard"]).toContain(1);
});

test("GPS searches for a fix first, then drives the loop", () => {
    const rt = new MockRuntime();
    const track: { lat: number; lon: number; heading?: number }[] = [];
    const satellitesBeforeFix: number[] = [];
    for (let ms = 0; ms <= 30_000; ms += 100) {
        rt.process(ms);
        const lat = getFresh("gps.lat");
        if (lat === undefined) {
            const sats = getFresh("gps.satellites");
            if (sats !== undefined) satellitesBeforeFix.push(sats);
            continue;
        }
        track.push({ lat, lon: getFresh("gps.lon")!, heading: getFresh("gps.heading") });
    }

    expect(getFresh("gps.fix")).toBe(3);
    expect(satellitesBeforeFix.length).toBeGreaterThan(0);
    expect(satellitesBeforeFix.at(-1)!).toBeGreaterThan(satellitesBeforeFix[0]);
    // Moves once the driver pulls away, near Herrenberg.
    expect(new Set(track.map((p) => `${p.lat},${p.lon}`)).size).toBeGreaterThan(20);
    expect(track.every((p) => Math.abs(p.lat - 48.594) < 0.01 && Math.abs(p.lon - 8.866) < 0.01)).toBe(true);
    expect(track.some((p) => p.heading !== undefined)).toBe(true);
});

test("gps.* has one writer: nothing is published while kart-agent reads the receiver", () => {
    let agentReads = true;
    const onGps = jest.fn(() => agentReads);
    const rt = new MockRuntime({ onGps });
    for (let ms = 0; ms <= 10_000; ms += 100) rt.process(ms);
    expect(onGps).toHaveBeenCalled();
    expect(getFresh("gps.fix")).toBeUndefined();

    agentReads = false;
    rt.process(10_500);
    expect(getFresh("gps.fix")).toBe(3);
});

test("a parked kart stops and stays, and drives on afterwards", () => {
    const seen = run(60, (_rt, ms) => {
        mockDriver.parked = ms >= 12_000 && ms < 40_000;
    });
    const speed = seen["drive.speed"]!; // one per 100 ms
    expect(speed[119]).toBeGreaterThan(30);
    expect(speed.slice(220, 400).every((v) => v < 1)).toBe(true); // kart-agent's threshold for changing drivers
    expect(Math.max(...speed.slice(400))).toBeGreaterThan(30);
});

test("opening the main contactors cuts the drive and the regen, and the kart rolls out", async () => {
    const seen = run(60, (rt, ms) => {
        if (ms === 12_000) void rt.request(0x0004, 0x0006, Buffer.from([0, 0]));
    });
    expect(seen["drive.relay_1"]!.at(0)).toBe(1);
    expect(seen["drive.relay_1"]!.at(-1)).toBe(0);
    expect(seen["drive.flow_state"]!.slice(-450).every((f) => f === FlowState.IDLE)).toBe(true);
    expect(seen["drive.speed"]!.at(-1)).toBeLessThan(1);
});

test("reverse is refused at speed, and relay 2 follows the driver's reverse button", () => {
    const answers: Promise<{ returnCode: number }>[] = [];
    const seen = run(56, (rt, ms) => {
        if (ms === 1_000 || ms === 12_000) answers.push(rt.request(0x0004, 0x0006, Buffer.from([1, 1])));
    });
    expect(seen["drive.relay_2"]![12]).toBe(1); // selected at standstill
    expect(seen["drive.relay_2"]![130]).toBe(0); // the driver pulled away forwards, then the kart was too fast
    expect(seen["drive.relay_2"]!.slice(450, 510)).toContain(1); // the lap's reversing
    return expect(Promise.all(answers)).resolves.toEqual([expect.objectContaining({ returnCode: 0 }), expect.objectContaining({ returnCode: 1 })]);
});

test("the GPS loop is closed and its course follows each leg", () => {
    const start = trackPosition(0);
    expect(trackPosition(TRACK_LENGTH_M)).toEqual(start);
    expect(trackPosition(-1).lat).toBeCloseTo(trackPosition(TRACK_LENGTH_M - 1).lat, 9);
    // First leg runs due east, the last one due south back to the start.
    expect(trackPosition(10).bearing).toBeCloseTo(90);
    expect(trackPosition(10).lon).toBeGreaterThan(start.lon);
    expect(trackPosition(TRACK_LENGTH_M - 10).bearing).toBeCloseTo(180);
});

test("zc_lights welcome settings: GET, SET and the playing pulse", async () => {
    const rt = new MockRuntime();
    rt.onServiceFound((service) => {
        for (let event = 0x8001; event <= 0x8009; event++) rt.subscribeEvent(service, event, (s, e, p) => handleEvent(s, e, p));
    });
    [1, 2, 3, 4].forEach((s) => rt.findService(s));
    rt.process(0);

    const get = await rt.request(0x0001, 0x0010, Buffer.alloc(0));
    expect(get.returnCode).toBe(0);
    expect(get.payload[0]).toBe(1); // blob version

    const set = await rt.request(0x0001, 0x000e, Buffer.from([0b0110, 0, 2, 1, 0]));
    expect(set.returnCode).toBe(0);
    expect(getFresh("lights.welcome_front")).toBe(2); // the config event
    expect(getFresh("lights.welcome_rear")).toBe(1);

    expect((await rt.request(0x0001, 0x000f, Buffer.from([1, 1, 0, 0, 255]))).returnCode).toBe(1); // wing: fixed colour

    expect((await rt.request(0x0001, 0x000a, Buffer.alloc(0))).returnCode).toBe(0);
    rt.process(100);
    expect(getFresh("lights.welcome_playing")).toBe(1);
    rt.process(100 + 4000); // sweep 1500 / cue 1100 + wing 1700 + settle 400 = 3200 ms
    expect(getFresh("lights.welcome_playing")).toBe(0);
});
