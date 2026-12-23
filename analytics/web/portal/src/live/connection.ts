import mqtt, { type ErrorWithReasonCode, type MqttClient } from "mqtt";

import { decodeBatch, decodeLapCrossing, decodeStatus, type KartStatus } from "./decode";
import { laps } from "./laps";
import { telemetry } from "./store";

export type BrokerState = "connecting" | "connected" | "reconnecting" | "offline" | "signed-out";

export interface LiveSnapshot {
    broker: BrokerState;
    /** Latest retained status per kart id. */
    karts: ReadonlyMap<string, KartStatus>;
}

export interface Login {
    username: string;
    password: string;
    clientId: string;
}

/** Where the connection gets its broker logins from: the portal's API (ADR-0005). */
export interface LoginSource {
    /** `null`: the broker needs no login (local development). */
    create(): Promise<Login | null>;
    renew(username: string): Promise<"renewed" | "ended">;
    /** Is this the server saying that nobody is signed in any more? */
    isSignedOut(error: unknown): boolean;
}

/**
 * Same path in every environment: Caddy, the border Nginx and the development server all lead it
 * to the broker. `/mqtt` on the border Nginx is taken by the devices; this one is named after the
 * portal's predecessor.
 */
const MQTT_PATH = "/pit-wall/mqtt";

/** The login lasts 5 min (crates/enroll/src/browser.rs). Background tabs get one timer a minute. */
const RENEW_MS = 60_000;
const RECONNECT_MS = 1000;
/** After the portal could not provide a login. */
const LOGIN_RETRY_MS = 3000;

/** MQTT 5 reason codes: the broker does not (or no longer) accept this login. */
const LOGIN_REFUSED = new Set([134, 135]);
/** "Administrative action": the login was deleted. */
const DISCONNECTED_BY_ADMIN = 152;

const STATUS_TOPIC = "kart/+/status";
const liveTopic = (kartId: string) => `kart/${kartId}/live`;
/** Crossings of a trackside timing device (QoS 1, so none is lost on a flaky link). */
const lapsTopic = (kartId: string) => `kart/${kartId}/laps`;

const IDLE: LiveSnapshot = { broker: "offline", karts: new Map() };

/**
 * The single MQTT-over-WebSocket connection. Read-only: it subscribes to every kart's status and
 * to the live and laps topics of the kart on screen, and never publishes. Live batches and lap
 * crossings go straight into their stores, bypassing React.
 *
 * Reconnecting is done here and not by mqtt.js, because it may need a new login first.
 */
class LiveConnection {
    private source: LoginSource | null = null;
    private client: MqttClient | null = null;
    private login: Login | null = null;
    private watched: string | null = null;
    private retryTimer: ReturnType<typeof setTimeout> | undefined;
    private renewTimer: ReturnType<typeof setInterval> | undefined;
    private snapshot = IDLE;
    private readonly listeners = new Set<() => void>();

    /** Connects and stays connected until `close`. */
    open(source: LoginSource): void {
        this.close();
        this.source = source;
        this.update({ broker: "connecting" });
        this.renewTimer = setInterval(() => void this.renewLogin(source), RENEW_MS);
        void this.connect(source);
    }

    /** The login is kept: coming back within its lifetime uses it again. */
    close(): void {
        this.source = null;
        clearTimeout(this.retryTimer);
        clearInterval(this.renewTimer);
        this.dropClient();
        this.update(IDLE);
    }

    /** Switches the live subscription to `kartId` (null: no kart on screen). */
    watch(kartId: string | null): void {
        if (kartId === this.watched) return;
        if (this.watched && this.client?.connected) {
            this.client.unsubscribe([liveTopic(this.watched), lapsTopic(this.watched)]);
        }
        this.watched = kartId;
        telemetry.reset(null);
        laps.reset(null);
        if (this.client?.connected) this.subscribeKart(this.client);
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getSnapshot = (): LiveSnapshot => this.snapshot;

    private async connect(source: LoginSource): Promise<void> {
        let login = this.login;
        if (!login) {
            try {
                login = await source.create();
            } catch (error) {
                if (source !== this.source) return;
                if (source.isSignedOut(error)) return this.signedOut();
                this.update({ broker: "offline" });
                return this.connectAfter(source, LOGIN_RETRY_MS);
            }
            if (source !== this.source) return; // closed meanwhile; the login ends by itself
            this.login = login;
        }

        const protocol = location.protocol === "https:" ? "wss:" : "ws:";
        const client = mqtt.connect(`${protocol}//${location.host}${MQTT_PATH}`, {
            protocolVersion: 5,
            ...login,
            clean: true,
            reconnectPeriod: 0,
            connectTimeout: 5000,
            keepalive: 10,
        });
        this.client = client;
        client.on("connect", () => {
            this.update({ broker: "connected" });
            client.subscribe(STATUS_TOPIC, { qos: 1 });
            this.subscribeKart(client);
        });
        client.on("message", (topic, payload) => this.onMessage(topic, payload));
        client.on("error", (error) => {
            if (LOGIN_REFUSED.has((error as ErrorWithReasonCode).code)) this.login = null;
        });
        client.on("disconnect", (packet) => {
            if (packet.reasonCode === DISCONNECTED_BY_ADMIN) this.login = null;
        });
        client.on("close", () => {
            if (client !== this.client) return;
            this.dropClient();
            this.update({ broker: "reconnecting" });
            this.connectAfter(source, RECONNECT_MS);
        });
    }

    private connectAfter(source: LoginSource, ms: number): void {
        this.retryTimer = setTimeout(() => void this.connect(source), ms);
    }

    private dropClient(): void {
        const client = this.client;
        this.client = null;
        client?.end(true);
    }

    private async renewLogin(source: LoginSource): Promise<void> {
        const login = this.login;
        if (!login) return;
        try {
            const result = await source.renew(login.username);
            // The broker disconnects this page, and then it gets a new login.
            if (result === "ended" && this.login === login) this.login = null;
        } catch (error) {
            // Anything else may be a short outage: the next renewals are still in time.
            if (source === this.source && source.isSignedOut(error)) this.signedOut();
        }
    }

    private signedOut(): void {
        this.login = null;
        this.close();
        this.update({ broker: "signed-out" });
    }

    private subscribeKart(client: MqttClient): void {
        if (!this.watched) return;
        client.subscribe(liveTopic(this.watched), { qos: 0 });
        client.subscribe(lapsTopic(this.watched), { qos: 1 });
    }

    private onMessage(topic: string, payload: Uint8Array): void {
        const [prefix, kartId, kind] = topic.split("/");
        if (prefix !== "kart" || !kartId) return;
        try {
            if (kind === "live") {
                if (kartId === this.watched) telemetry.ingest(decodeBatch(payload));
            } else if (kind === "laps") {
                if (kartId === this.watched) laps.ingest(decodeLapCrossing(payload));
            } else if (kind === "status") {
                const karts = new Map(this.snapshot.karts);
                const status = decodeStatus(payload);
                if (status) karts.set(kartId, status);
                else karts.delete(kartId);
                this.update({ karts });
            }
        } catch (e) {
            console.warn(`live view: cannot decode ${topic}`, e);
        }
    }

    private update(patch: Partial<LiveSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...patch };
        for (const l of this.listeners) l();
    }
}

export const live = new LiveConnection();
