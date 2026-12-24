import net from "net";
import { SeroRuntime } from "@asl-gokart/sero-node";
import log from "electron-log/main";
import { MockRuntime } from "@/main/adapters/mock";
import { EVENT, RC, SERVICE, type Runtime } from "@/main/adapters/sero";
import { acknowledge, nmeaEpoch, type GpsEpoch } from "./nmea";

/*
 * Lets kart-agent see the simulated kart (HEADUNIT_MOCK=1) through its real inputs, so there is one kart
 * for both: the zone controllers' events over Sero on loopback, and a GPS receiver as a byte stream over
 * TCP. The other end is analytics/crates/kart-agent/dev/headunit/agent.toml.
 */

const LOOPBACK = "127.0.0.1";
/** Like kart-sim's ECUs (analytics README, "Sero clients"). */
const ECU_PORT = 30500;
const ECU_CLIENT_ID = 0x0f00;
const OFFER_TTL_S = 10;
/** [gps] device in agent.toml. */
const GPS_PORT = 18831;
/** Lights are sent on change; repeating them tells an agent that starts later. */
const LIGHTS_REPEAT_MS = 5000;

/** What the agent subscribes to, per service. A function, as sero.ts imports this file as well. */
function offeredEvents(): [number, number[]][] {
    // CONFIG and WELCOME_STATE are for the headunit only.
    const { CONFIG: _config, WELCOME_STATE: _welcome, ...lights } = EVENT.lights;
    return [
        [SERVICE.LIGHTS, Object.values(lights)],
        [SERVICE.BATTERY, Object.values(EVENT.battery)],
        [SERVICE.MOTOR, Object.values(EVENT.motor)],
    ];
}

/** Offers the zone controllers on loopback. */
class Ecus {
    private readonly rt = new SeroRuntime({ bindIp: LOOPBACK, port: ECU_PORT, clientId: ECU_CLIENT_ID });
    private readonly offered = offeredEvents();
    private readonly lights = new Map<number, Buffer>();
    private repeatAt = 0;

    constructor() {
        for (const [service, events] of this.offered) {
            // Commands reach the mock kart directly from the command bus; the agent sends none.
            const ok =
                this.rt.registerService(service, { onRequest: () => ({ returnCode: RC.E_UNKNOWN_METHOD }) }) &&
                events.every((event) => this.rt.registerEvent(service, event)) &&
                this.rt.offerService(service, OFFER_TTL_S);
            if (!ok) throw new Error(`cannot offer service 0x${service.toString(16)}`);
        }
    }

    send(service: number, event: number, payload: Buffer): void {
        if (!this.offered.some(([s, events]) => s === service && events.includes(event))) return;
        if (service === SERVICE.LIGHTS) this.lights.set(event, payload);
        this.rt.notifyEvent(service, event, payload);
    }

    process(): void {
        this.rt.process();
        if (Date.now() < this.repeatAt) return;
        this.repeatAt = Date.now() + LIGHTS_REPEAT_MS;
        this.lights.forEach((payload, event) => this.rt.notifyEvent(SERVICE.LIGHTS, event, payload));
    }

    destroy(): void {
        this.rt.destroy();
    }
}

/** A u-blox receiver for whoever connects. */
class GpsReceiver {
    private readonly clients = new Set<net.Socket>();
    private readonly server = net.createServer((socket) => {
        this.clients.add(socket);
        let input: Buffer = Buffer.alloc(0);
        socket.on("data", (data: Buffer) => {
            const { acks, rest } = acknowledge(Buffer.concat([input, data]));
            input = rest;
            socket.write(acks);
        });
        socket.on("error", () => socket.destroy());
        socket.on("close", () => this.clients.delete(socket));
    });

    constructor() {
        this.server.on("error", (err) => log.warn("[mock-kart] No GPS receiver for kart-agent:", err.message));
        this.server.listen(GPS_PORT, LOOPBACK);
    }

    /** False if nobody reads the receiver. */
    send(epoch: GpsEpoch): boolean {
        if (this.clients.size === 0) return false;
        const lines = nmeaEpoch(epoch, new Date());
        this.clients.forEach((c) => c.write(lines));
        return true;
    }

    destroy(): void {
        this.clients.forEach((c) => c.destroy());
        this.server.close();
    }
}

function startEcus(): Ecus | null {
    try {
        return new Ecus();
    } catch (err) {
        log.warn("[mock-kart] kart-agent will not see the zone controllers:", err);
        return null;
    }
}

/** The simulated kart, for the headunit's Sero adapter and for kart-agent. */
export function createMockKart(): Runtime {
    const ecus = startEcus();
    const gps = new GpsReceiver();
    const kart = new MockRuntime({
        onEvent: (service, event, payload) => ecus?.send(service, event, payload),
        onGps: (epoch) => gps.send(epoch),
    });
    const process = kart.process.bind(kart);
    const destroy = kart.destroy.bind(kart);
    kart.process = (nowMs) => {
        process(nowMs);
        ecus?.process();
    };
    kart.destroy = () => {
        destroy();
        ecus?.destroy();
        gps.destroy();
    };
    return kart;
}
