import { z } from "zod";

/**
 * Responses of kart-agent's local API (analytics/crates/kart-agent/src/api.rs).
 * Only the fields the headunit uses; unknown fields are dropped, so a newer agent
 * keeps working. Contract test: src/tests/unit/kart-agent-client.test.ts.
 */

const EventStatusSchema = z.object({
    id: z.number(),
    ack: z.number().nullable(),
    last_ack_us: z.number().nullable(),
    last_rx_us: z.number().nullable(),
    rx: z.number(),
    decode_errors: z.number(),
});

const ServiceStatusSchema = z.object({
    id: z.number(),
    name: z.string(),
    found: z.boolean(),
    provider: z.string().nullable(),
    events: z.array(EventStatusSchema),
});

/** The kart's identity for the uplink (analytics ADR-0004); `GET /v1/enroll`. */
export const EnrollmentSchema = z.object({
    /** none, pending (waiting for an admin) or enrolled */
    state: z.string(),
    device_id: z.string().nullable(),
    /** Unix seconds */
    not_after_s: z.number().nullable(),
    code: z.string().nullable(),
    expires_at_s: z.number().nullable(),
    requested_id: z.string().nullable(),
    error: z.string().nullable(),
});

export type Enrollment = z.infer<typeof EnrollmentSchema>;

export const DriverInfoSchema = z.object({
    name: z.string(),
    roles: z.array(z.string()),
    /** A small JPEG as a data: URL; without one, the initials are shown. Missing from older agents. */
    picture: z.string().nullish(),
    /** Behind the initials, #rrggbb. */
    color: z.string().optional(),
});

export type DriverInfo = z.infer<typeof DriverInfoSchema>;

/** Who drives the kart (analytics/crates/kart-agent/src/driver.rs). */
export const DriverStatusSchema = z.object({
    /** guest, signing_in (waiting for the server) or signed_in */
    state: z.string(),
    driver: DriverInfoSchema.nullable(),
    /** Start of the sign-in, µs since the Unix epoch. */
    since_us: z.number().nullable(),
    /** The last tapped key belongs to nobody yet: where its owner links it. */
    link: z.object({ code: z.string(), url: z.string(), expires_at_s: z.number() }).nullable(),
    /** An open prompt that a key can answer. Missing from agents that cannot do it. */
    approval: z
        .object({
            id: z.string(),
            /** waiting_for_key, checking (waiting for the server) or approved */
            state: z.string(),
        })
        .nullable()
        .optional(),
    /** The last thing the driver should be told; a new one has another time. */
    notice: z.object({ kind: z.string(), name: z.string().nullable(), t_us: z.number() }).nullable(),
});

export type DriverStatus = z.infer<typeof DriverStatusSchema>;
export type DriverNotice = NonNullable<DriverStatus["notice"]>;

export const AgentStatusSchema = z.object({
    agent: z.object({
        version: z.string(),
        uptime_s: z.number(),
        runs: z.number(),
        restart_pending: z.boolean(),
    }),
    session: z.object({
        id: z.string(),
        next_seq: z.number(),
    }),
    clock: z.object({
        synced: z.boolean(),
    }),
    sero: z.object({
        state: z.string(),
        error: z.string().nullable(),
        interface: z.string(),
        address: z.string().nullable(),
        services: z.array(ServiceStatusSchema),
        counters: z.record(z.string(), z.number()),
    }),
    /** Missing from agents before the GPS provider. */
    gps: z
        .object({
            state: z.string(),
            error: z.string().nullable(),
            device: z.string().nullable(),
            configured: z.boolean(),
            rate_hz: z.number(),
            fix: z.number(),
            satellites: z.number(),
            hdop: z.number().nullable(),
            last_fix_us: z.number().nullable(),
        })
        .optional(),
    /** The key reader. Missing from agents before it. */
    nfc: z
        .object({
            state: z.string(),
            error: z.string().nullable(),
            last_key: z
                .object({
                    /** Enough to copy the key: main removes it outside engineering mode (src/main/kart-agent.ts). */
                    uid: z.string().nullable(),
                    usable: z.boolean(),
                    t_us: z.number(),
                })
                .nullable(),
        })
        .optional(),
    /** Missing from agents before driver sign-in. */
    driver: DriverStatusSchema.optional(),
    live: z.object({
        enabled: z.boolean(),
        configured: z.boolean(),
        broker_url: z.string(),
        connected: z.boolean(),
        published: z.number(),
        dropped: z.number(),
        /** Why the uplink is not connected. Missing from agents before ADR-0004. */
        error: z.string().nullable().optional(),
    }),
    log: z.object({
        active_segment: z.string().nullable(),
        total_bytes: z.number(),
        segments: z.number(),
        fs_free_bytes: z.number(),
        write_errors: z.number(),
        last_error: z.string().nullable(),
    }),
    /** Missing from agents before ADR-0004. */
    enrollment: EnrollmentSchema.optional(),
});

export type AgentStatus = z.infer<typeof AgentStatusSchema>;

/** The settings the Telemetry page edits. */
export const AgentConfigSchema = z.object({
    kart_id: z.string(),
    live: z.object({
        enabled: z.boolean(),
        broker_url: z.string(),
        batch_ms: z.number(),
    }),
    sero: z.object({
        interface: z.string(),
        client_id: z.number(),
        port: z.number(),
    }),
    gps: z
        .object({
            enabled: z.boolean(),
            device: z.string(),
        })
        .optional(),
    nfc: z.object({ enabled: z.boolean() }).optional(),
});

export type AgentConfig = z.infer<typeof AgentConfigSchema>;

export const ConfigReplySchema = z.object({
    effective: AgentConfigSchema,
    restart_required: z.boolean(),
});

export type ConfigReply = z.infer<typeof ConfigReplySchema>;

/** A JSON merge patch (RFC 7396): only the keys to change; `null` removes an override. */
export type ConfigPatch = {
    kart_id?: string | null;
    live?: Partial<{ enabled: boolean | null; broker_url: string | null; batch_ms: number | null }>;
    sero?: Partial<{ interface: string | null; client_id: number | null; port: number | null }>;
    gps?: Partial<{ enabled: boolean | null; device: string | null }>;
    nfc?: { enabled: boolean | null };
};

/**
 * Data of a `samples` event on `GET /v1/stream` (analytics/crates/kart-agent/src/stream.rs): one timestamp,
 * values by catalog name. Contract test: src/tests/unit/agent-stream.test.ts.
 */
export const StreamSamplesSchema = z.object({
    /** kart-agent's receive time, µs since the Unix epoch. */
    t_us: z.number(),
    samples: z.record(z.string(), z.number()),
});

/** Data of a `key` event on `GET /v1/stream`: one tap at the key reader. */
export const KeyTapSchema = z.object({
    t_us: z.number(),
    /** False for phones and cards that make up a new identifier on every read. */
    usable: z.boolean(),
});

export type KeyTap = z.infer<typeof KeyTapSchema>;

/** What main pushes after each poll: the last status read (kept while unreachable) and why the last poll failed. */
export interface AgentState {
    status: AgentStatus | null;
    error: string | null;
}
