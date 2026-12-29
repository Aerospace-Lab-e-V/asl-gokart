import type { Address, RequestResult } from "@asl-gokart/sero-node";
import { BATTERY_MAX_VOLTAGE, BATTERY_MIN_VOLTAGE } from "@/data/battery-config";
import { REVERSE_MAX_KMH } from "@/data/motor-config";
import { WHEEL_CIRCUMFERENCE_M } from "@/main/derive";
import { EVENT, METHOD, RC, SERVICE, type Runtime } from "@/main/adapters/sero";
import { defaultLightsConfig, encodeLightsConfig, type LightsConfig } from "@/main/adapters/lights-config-codec";
import { findAnimation, welcomeTotalMs, type AnimationLayer } from "@/domain/lights";
import type { GpsEpoch } from "@/main/dev/nmea";
import { publish } from "@/main/signal-hub";

/*
 * A simulated kart behind the Sero runtime interface (HEADUNIT_MOCK=1). It sends the zone controllers'
 * real event payloads, so the adapter decodes and derives everything exactly as on the kart, and it
 * answers light and relay commands like the firmware does. A driver loops one lap; the rest is physics.
 * main/dev/mock-kart.ts passes the same kart on to kart-agent.
 */

type EventHandler = (serviceId: number, eventId: number, payload: Buffer) => void;
type AckHandler = (serviceId: number, eventId: number, returnCode: number, grantedTtl: number) => void;

const ok = (payload = Buffer.alloc(0)): RequestResult => ({ returnCode: RC.E_OK, payload });
const refused = (returnCode: number): RequestResult => ({ returnCode, payload: Buffer.alloc(0) });

/** `[t s, target km/h]`, linear in between, looping; negative is reverse. */
const LAP: [number, number][] = [
    [0, 0], [3, 0], [14, 95], [17, 95], [21, 30], [29, 35], [37, 65], [42, 0], [45, 0], [46, -6], [50, -6], [51, 0], [56, 0],
];
const LAP_S = LAP[LAP.length - 1][0];
/** `[from s, to s, side]`: the driver signals before the corner and before pulling over. */
const SIGNALS: [number, number, "left" | "right"][] = [[15, 21, "left"], [36, 42, "right"]];
/** Corner where the outer wheel turns faster. */
const CORNER: [number, number] = [21, 29];

const KMH_PER_RPM = (WHEEL_CIRCUMFERENCE_M * 3.6) / 60;
const AMBIENT_C = 22;
const CAPACITY_AH = 40;
const PACK_OHM = 0.008;
const BLINK_MS = 400;
const TEMPS_EVERY_S = 2;
/** Fixed sensor spread across the 10 pack sensors. */
const CELL_OFFSETS = [-1.2, -0.4, 0.3, 0.8, 1.5, -0.8, 0.1, 0.6, -0.3, 1.1];

export interface Sim {
    /** Lap time, s. */
    t: number;
    /** Signed, km/h. */
    speed: number;
    /** Pedals, 0-100 %. */
    throttle: number;
    brake: number;
    reverse: boolean;
    /** A; negative is drawn from the pack, positive is regen (flowStateFor's convention). */
    current: number;
    soc: number;
    motorTemp: number;
    escTemp: number;
    packTemp: number;
}

export const initialSim = (): Sim => ({
    t: 0, speed: 0, throttle: 0, brake: 0, reverse: false, current: 0, soc: 88, motorTemp: 24, escTemp: 23, packTemp: AMBIENT_C,
});

export function lapTarget(t: number): number {
    const i = LAP.findIndex(([at]) => at > t);
    const [t0, v0] = LAP[i - 1];
    const [t1, v1] = LAP[i];
    return v0 + ((t - t0) / (t1 - t0)) * (v1 - v0);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const approach = (v: number, to: number, maxStep: number) => v + clamp(to - v, -maxStep, maxStep);

/** The person driving; the Kart menu (main/dev/kart-menu.ts) tells them to stop. */
export const mockDriver = { parked: false };

/**
 * Advances the kart by `dt` seconds. A parked kart brakes to a standstill and starts a new lap afterwards.
 * Without `powered` (main contactors open) the motors neither drive nor regenerate, so it rolls out.
 */
export function step(s: Sim, dt: number, parked = false, powered = true): void {
    s.t = parked ? 0 : (s.t + dt) % LAP_S;
    const target = lapTarget(s.t);
    const v = Math.abs(s.speed);
    // The direction only changes at a standstill.
    if (v < 0.3 && target !== 0) s.reverse = target < 0;
    const wanted = Math.sign(target) === (s.reverse ? -1 : 1) ? Math.abs(target) : 0;

    // Driver: hold-speed feed-forward plus a proportional term, pedals moved at a human rate.
    const drag = v > 0.1 ? 0.5 + 0.002 * v * v : 0;
    const err = wanted - v;
    const throttle = err > -2 && wanted > 0 ? clamp(drag / 0.18 + err * 8, 0, s.reverse ? 25 : 100) : 0;
    const brake = Math.max(err < -1 ? clamp((-err - 1) * 10, 0, 100) : 0, wanted === 0 && v > 0.3 ? 30 : 0);
    s.throttle = approach(s.throttle, throttle, 250 * dt);
    s.brake = approach(s.brake, brake, 400 * dt);

    // km/h per s: full throttle is 0-80 in about 6 s, top speed about 93.
    const accel = (powered ? s.throttle * 0.18 : 0) - drag - s.brake * 0.4;
    const next = Math.max(0, v + accel * dt);
    s.speed = s.reverse ? -next : next;

    const draw = powered ? s.throttle * 1.6 : 0;
    const regen = powered ? s.brake * 0.6 * Math.min(1, next / 20) : 0;
    s.current = regen - draw - 1.5;
    s.soc += (s.current * dt * 100) / 3600 / CAPACITY_AH;
    // ponytail: a "charged" pack after every few laps, so the low-SoC states show up during a dev session.
    if (s.soc < 12) s.soc = 90;

    const i2 = s.current * s.current;
    s.motorTemp += (0.00004 * i2 - (s.motorTemp - AMBIENT_C) / 90) * dt;
    s.escTemp += (0.00003 * i2 - (s.escTemp - AMBIENT_C) / 60) * dt;
    s.packTemp += (0.000005 * i2 - (s.packTemp - AMBIENT_C) / 600) * dt;
}

/*
 * GPS: the kart drives a closed loop near Herrenberg at the simulated speed, 5 Hz epochs, and the receiver
 * needs a few seconds to get a fix after start. While kart-agent reads the receiver, gps.* comes from its
 * stream as on the kart. Without an agent the mock publishes gps.* itself, so there is only ever one writer.
 */
const GPS_ORIGIN = { lat: 48.5941, lon: 8.866 };
/** Loop corners in metres east/north of GPS_ORIGIN, closed back to the first. */
const TRACK: [number, number][] = [
    [0, 0], [180, 0], [220, 20], [240, 60], [220, 100], [180, 120], [60, 120], [20, 100], [0, 60],
];
const TRACK_LEGS = TRACK.map((p, i) => {
    const q = TRACK[(i + 1) % TRACK.length];
    return { from: p, dx: q[0] - p[0], dy: q[1] - p[1], length: Math.hypot(q[0] - p[0], q[1] - p[1]) };
});
export const TRACK_LENGTH_M = TRACK_LEGS.reduce((sum, leg) => sum + leg.length, 0);
const M_PER_DEG_LAT = 111_320;
const GPS_EVERY_S = 0.2;
export const GPS_FIX_AFTER_S = 5;
/** The receiver sends no course below this (signals.yaml, gps.heading). */
const GPS_HEADING_MIN_KMH = 3;

/** Position and course on the loop `distance` metres from the start, either direction. */
export function trackPosition(distance: number): { lat: number; lon: number; bearing: number } {
    let d = ((distance % TRACK_LENGTH_M) + TRACK_LENGTH_M) % TRACK_LENGTH_M;
    const leg = TRACK_LEGS.find((l) => (d -= l.length) < 0) ?? TRACK_LEGS[TRACK_LEGS.length - 1];
    const f = 1 + d / leg.length;
    const east = leg.from[0] + leg.dx * f;
    const north = leg.from[1] + leg.dy * f;
    return {
        lat: GPS_ORIGIN.lat + north / M_PER_DEG_LAT,
        lon: GPS_ORIGIN.lon + east / (M_PER_DEG_LAT * Math.cos((GPS_ORIGIN.lat * Math.PI) / 180)),
        bearing: ((Math.atan2(leg.dx, leg.dy) * 180) / Math.PI + 360) % 360,
    };
}

const voltage = (s: Sim) => BATTERY_MIN_VOLTAGE + ((BATTERY_MAX_VOLTAGE - BATTERY_MIN_VOLTAGE) * s.soc) / 100 + s.current * PACK_OHM;

const byte = (v: number) => clamp(Math.round(v), 0, 255);

const float = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v);
    return b;
};

/** zc_motor telemetry, 23 bytes (layout: sero.ts motorEvent). */
function motorPayload(s: Sim, relays: [number, number]): Buffer {
    const p = Buffer.alloc(23);
    const rpm = Math.abs(s.speed) / KMH_PER_RPM;
    const inCorner = s.t >= CORNER[0] && s.t < CORNER[1];
    const switches = (s.brake > 0 ? 1 : 0) | (s.throttle > 0 ? 2 : 0) | (s.reverse ? 8 | 16 | 32 : 4);
    for (const [o, spread, temp] of [[0, inCorner ? 1.03 : 1, 0], [8, inCorner ? 0.97 : 1, 0.7]]) {
        p.writeUInt16BE(clamp(Math.round(rpm * spread), 0, 0xffff), o);
        p[o + 2] = byte(s.throttle * 2.55);
        p[o + 3] = byte(s.brake * 2.55);
        p[o + 4] = switches;
        p[o + 5] = byte(voltage(s));
        p[o + 6] = byte(s.motorTemp + temp);
        p[o + 7] = byte(s.escTemp + temp);
    }
    p[16] = relays[0];
    p[17] = relays[1];
    p[18] = s.reverse ? 1 : 0;
    p.writeUInt16BE(Math.round(Math.abs(s.current) * 4), 19);
    p.writeUInt16BE(Math.round(Math.abs(s.current) * 4), 21);
    return p;
}

/** Where else the simulated kart's outputs go (main/dev/mock-kart.ts). */
export interface MockOutputs {
    onEvent?: (serviceId: number, eventId: number, payload: Buffer) => void;
    /** True if somebody reads the receiver. */
    onGps?: (epoch: GpsEpoch) => boolean;
}

export class MockRuntime implements Runtime {
    constructor(private readonly outputs: MockOutputs = {}) {}

    private sim = initialSim();
    private last: number | null = null;
    private sinceTemps = TEMPS_EVERY_S;
    private uptime = 0;
    private sinceGps = GPS_EVERY_S;
    /** Along the GPS loop; reversing drives it back. */
    private distance = 0;
    private handlers = new Map<string, EventHandler>();
    /** Last lights payload per event, so lights are sent on change like zc_lights does. */
    private sentLights = new Map<number, string>();
    private found: ((serviceId: number, address: Address) => void) | null = null;
    private ack: AckHandler | null = null;
    /** Main contactors, reverse. */
    private relays: [number, number] = [1, 0];
    /** Lights the user switched; the turn signals, brake and reverse also follow the driver. */
    private user = { drl: 1, tail: 1, highBeam: 0, hazard: 0, turnLeft: 0, turnRight: 0, brake: 0, reverse: 0 };
    /** zc_lights' stored welcome settings. */
    private lights: LightsConfig = defaultLightsConfig();
    /** When the running welcome ends, or null. */
    private welcomeUntil: number | null = null;

    process(nowMs = Date.now()): void {
        if (this.last !== null && nowMs - this.last < 100) return;
        const dt = this.last === null ? 0 : (nowMs - this.last) / 1000;
        this.last = nowMs;
        const s = this.sim;
        const wasReverse = s.reverse;
        step(s, dt, mockDriver.parked, this.relays[0] === 1);
        // The driver reverses with the button on the steering wheel, which switches relay 2.
        if (s.reverse !== wasReverse) this.relays[1] = s.reverse ? 1 : 0;

        this.emit(SERVICE.MOTOR, EVENT.motor.TELEMETRY, motorPayload(s, this.relays));
        this.emit(SERVICE.BATTERY, EVENT.battery.VOLTAGE, float(voltage(s)));
        this.emit(SERVICE.BATTERY, EVENT.battery.CURRENT, float(s.current));
        this.sinceTemps += dt;
        if (this.sinceTemps >= TEMPS_EVERY_S) {
            this.sinceTemps = 0;
            this.emit(SERVICE.BATTERY, EVENT.battery.TEMPS, Buffer.concat(CELL_OFFSETS.map((o) => float(s.packTemp + o))));
        }

        const blink = Math.floor(nowMs / BLINK_MS) % 2;
        const signal = SIGNALS.find(([from, to]) => s.t >= from && s.t < to)?.[2];
        const left = this.user.hazard || this.user.turnLeft || signal === "left" ? blink : 0;
        const right = this.user.hazard || this.user.turnRight || signal === "right" ? blink : 0;
        this.light(EVENT.lights.TURN, [left, right]);
        this.light(EVENT.lights.HIGH_BEAM, [this.user.highBeam, this.user.highBeam]);
        const brake = this.user.brake || s.brake > 5 ? 1 : 0;
        const reverse = this.user.reverse || s.reverse ? 1 : 0;
        this.light(EVENT.lights.BRAKE, [brake]);
        this.light(EVENT.lights.REVERSE, [reverse]);
        // Like the firmware: brake, reverse, a turn signal or moving cancel the welcome.
        if (this.welcomeUntil !== null && (nowMs >= this.welcomeUntil || brake || reverse || left || right || Math.abs(s.speed) > 0.5)) {
            this.welcomeUntil = null;
        }
        this.light(EVENT.lights.WELCOME_STATE, [this.welcomeUntil === null ? 0 : 1]);
        this.light(EVENT.lights.DRL, [this.user.drl]);
        this.light(EVENT.lights.TAIL, [this.user.tail]);

        this.uptime += dt;
        this.distance += (s.reverse ? -1 : 1) * (Math.abs(s.speed) / 3.6) * dt;
        this.sinceGps += dt;
        if (this.sinceGps >= GPS_EVERY_S) {
            this.sinceGps = 0;
            this.gps(nowMs);
        }
    }

    private gps(nowMs: number): void {
        const epoch = this.gpsEpoch();
        if (this.outputs.onGps?.(epoch)) return;
        const { fix, satellites } = epoch;
        publish("gps.fix", fix ? 3 : 0, nowMs);
        publish("gps.satellites", satellites, nowMs);
        if (!fix) return;
        publish("gps.lat", fix.lat, nowMs);
        publish("gps.lon", fix.lon, nowMs);
        publish("gps.speed", fix.speed, nowMs);
        publish("gps.altitude", fix.altitude, nowMs);
        publish("gps.hdop", fix.hdop, nowMs);
        if (fix.heading !== null) publish("gps.heading", fix.heading, nowMs);
    }

    private gpsEpoch(): GpsEpoch {
        if (this.uptime < GPS_FIX_AFTER_S) return { satellites: 3 + Math.floor(this.uptime), fix: null };
        const { lat, lon, bearing } = trackPosition(this.distance);
        const speed = Math.abs(this.sim.speed);
        // Course over ground: backwards along the loop when reversing.
        const course = this.sim.reverse ? (bearing + 180) % 360 : bearing;
        const heading = speed >= GPS_HEADING_MIN_KMH ? course : null;
        return { satellites: 9, fix: { lat, lon, speed, heading, altitude: 432, hdop: 0.9 } };
    }

    private emit(service: number, event: number, payload: Buffer): void {
        this.outputs.onEvent?.(service, event, payload);
        this.handlers.get(`${service}:${event}`)?.(service, event, payload);
    }

    private light(event: number, payload: number[]): void {
        if (!this.handlers.has(`${SERVICE.LIGHTS}:${event}`)) return;
        const key = payload.join();
        if (this.sentLights.get(event) === key) return;
        this.sentLights.set(event, key);
        this.emit(SERVICE.LIGHTS, event, Buffer.from(payload));
    }

    destroy(): void {
        this.handlers.clear();
    }

    getLocalAddress(): Address {
        return { ip: "127.0.0.1", port: 0 };
    }

    onServiceFound(callback: (serviceId: number, address: Address) => void): void {
        this.found = callback;
    }

    onServiceLost(): void {}

    onSubscriptionAck(callback: AckHandler): void {
        this.ack = callback;
    }

    /** Every zone controller is "found" right away. */
    findService(serviceId: number): boolean {
        this.found?.(serviceId, { ip: "127.0.0.1", port: 0 });
        return true;
    }

    subscribeEvent(serviceId: number, eventId: number, handler: EventHandler): boolean {
        this.handlers.set(`${serviceId}:${eventId}`, handler);
        this.ack?.(serviceId, eventId, RC.E_OK, 15);
        return true;
    }

    /** Light methods: an empty payload toggles, `[on]` sets, like zc_lights. */
    fireAndForget(serviceId: number, methodId: number, payload?: Buffer): boolean {
        if (serviceId !== SERVICE.LIGHTS) return true;
        const u = this.user;
        const next = (v: number) => (payload && payload.length > 0 ? (payload[0] ? 1 : 0) : v ? 0 : 1);
        if (methodId === METHOD.lights.TURN_LEFT) [u.turnLeft, u.turnRight] = [next(u.turnLeft), 0];
        else if (methodId === METHOD.lights.TURN_RIGHT) [u.turnLeft, u.turnRight] = [0, next(u.turnRight)];
        else if (methodId === METHOD.lights.HAZARD) u.hazard = next(u.hazard);
        else if (methodId === METHOD.lights.HIGH_BEAM) u.highBeam = next(u.highBeam);
        else if (methodId === METHOD.lights.DRL) u.drl = next(u.drl);
        else if (methodId === METHOD.lights.TAIL) u.tail = next(u.tail);
        else if (methodId === METHOD.lights.BRAKE) u.brake = next(u.brake);
        else if (methodId === METHOD.lights.REVERSE) u.reverse = next(u.reverse);
        return true;
    }

    /** Relays and the zc_lights welcome methods succeed; anything else (e.g. an OTA trigger) is refused. */
    async request(serviceId: number, methodId: number, payload: Buffer = Buffer.alloc(0)): Promise<RequestResult> {
        const [relay, on] = payload;
        if (serviceId === SERVICE.MOTOR && methodId === METHOD.motor.SET_RELAY && (relay === 0 || relay === 1)) {
            if (relay === 1 && on && !this.relays[1] && Math.abs(this.sim.speed) > REVERSE_MAX_KMH) return refused(RC.E_NOT_OK);
            this.relays[relay] = on ? 1 : 0;
            if (relay === 1) this.sim.reverse = on === 1;
            return ok();
        }
        if (serviceId === SERVICE.LIGHTS) return this.lightsRequest(methodId, payload);
        return refused(RC.E_NOT_OK);
    }

    private lightsRequest(methodId: number, p: Buffer): RequestResult {
        const c = this.lights;
        switch (methodId) {
            case METHOD.lights.GET_CONFIG:
                this.sentLights.clear(); // re-send every lights event, like the firmware
                return ok(encodeLightsConfig(c));
            case METHOD.lights.SET_WELCOME_CONFIG: {
                const [mask, enabled, front, rear, ambient] = p;
                if (p.length < 5 || !(mask & 0x0f)) return refused(RC.E_NOT_OK);
                if ((mask & 2 && !findAnimation("front", front)) || (mask & 4 && !findAnimation("rear", rear))) return refused(RC.E_NOT_OK);
                if (mask & 1) c.enabled = enabled === 1;
                if (mask & 2) c.front = front;
                if (mask & 4) c.rear = rear;
                if (mask & 8) c.ambient = ambient;
                return this.configChanged();
            }
            case METHOD.lights.SET_ANIM_COLOR: {
                const layer: AnimationLayer = p[0] === 0 ? "front" : "rear";
                const entry = c.colors.find((e) => e.layer === layer && e.id === p[1]);
                if (p.length < 5 || p[0] > 1 || !entry) return refused(RC.E_NOT_OK);
                entry.rgb = [p[2], p[3], p[4]];
                return this.configChanged();
            }
            case METHOD.lights.WELCOME: {
                const u = this.user;
                if (u.brake || u.reverse || u.hazard || u.turnLeft || u.turnRight || Math.abs(this.sim.speed) > 0.5) return refused(RC.E_NOT_READY);
                const front = findAnimation("front", c.front);
                const rear = findAnimation("rear", c.rear);
                if (front && rear) this.welcomeUntil = (this.last ?? Date.now()) + welcomeTotalMs(front, rear);
                return ok();
            }
            default:
                return refused(RC.E_UNKNOWN_METHOD);
        }
    }

    private configChanged(): RequestResult {
        const blob = encodeLightsConfig(this.lights);
        this.emit(SERVICE.LIGHTS, EVENT.lights.CONFIG, blob);
        return ok(blob);
    }
}
