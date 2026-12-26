import { sql } from "drizzle-orm";
import {
    bigint,
    boolean,
    customType,
    index,
    jsonb,
    pgSchema,
    text,
    timestamp,
    uniqueIndex,
    uuid,
} from "drizzle-orm/pg-core";

/** Everything the portal owns. The telemetry tables in `public` belong to ingest. */
export const portal = pgSchema("portal");

export const role = portal.enum("role", ["DRIVER", "ENGINEER", "ADMIN"]);
export type Role = (typeof role.enumValues)[number];

const bytes = customType<{ data: Uint8Array }>({ dataType: () => "bytea" });
const time = (name: string) => timestamp(name, { withTimezone: true });

/** `name` and `email` come from the lab account and are refreshed at every sign-in. */
export const user = portal.table("user", {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: time("created_at").notNull().defaultNow(),
    updatedAt: time("updated_at").notNull().defaultNow(),
    // Not known to better-auth, so none of its endpoints can read or change them.
    roles: role("roles")
        .array()
        .notNull()
        .default(sql`'{DRIVER}'`),
    deactivatedAt: time("deactivated_at"),
    /** Chosen by the driver; shown on their page next to the real name. */
    nickname: text("nickname"),
});

/** In a table of its own, so that nobody loads pictures by accident. */
export const profilePicture = portal.table("profile_picture", {
    userId: text("user_id")
        .primaryKey()
        .references(() => user.id, { onDelete: "cascade" }),
    /** Changes with the picture; browsers keep each version forever. */
    version: uuid("version").notNull(),
    /** For the portal. */
    webp: bytes("webp").notNull(),
    /** For the headunit, see `Driver.picture` in commands.proto. */
    kartJpeg: bytes("kart_jpeg").notNull(),
});

export const session = portal.table(
    "session",
    {
        id: text("id").primaryKey(),
        expiresAt: time("expires_at").notNull(),
        token: text("token").notNull().unique(),
        createdAt: time("created_at").notNull().defaultNow(),
        updatedAt: time("updated_at").notNull().defaultNow(),
        ipAddress: text("ip_address"),
        userAgent: text("user_agent"),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
    },
    (t) => [index("session_user_idx").on(t.userId)]
);

/** The link to the lab account: `accountId` is the Keycloak subject. */
export const account = portal.table(
    "account",
    {
        id: text("id").primaryKey(),
        accountId: text("account_id").notNull(),
        providerId: text("provider_id").notNull(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id, { onDelete: "cascade" }),
        accessToken: text("access_token"),
        refreshToken: text("refresh_token"),
        idToken: text("id_token"),
        accessTokenExpiresAt: time("access_token_expires_at"),
        refreshTokenExpiresAt: time("refresh_token_expires_at"),
        scope: text("scope"),
        password: text("password"),
        createdAt: time("created_at").notNull().defaultNow(),
        updatedAt: time("updated_at").notNull().defaultNow(),
    },
    (t) => [
        index("account_user_idx").on(t.userId),
        uniqueIndex("account_provider_idx").on(t.providerId, t.accountId),
    ]
);

export const verification = portal.table(
    "verification",
    {
        id: text("id").primaryKey(),
        identifier: text("identifier").notNull(),
        value: text("value").notNull(),
        expiresAt: time("expires_at").notNull(),
        createdAt: time("created_at").notNull().defaultNow(),
        updatedAt: time("updated_at").notNull().defaultNow(),
    },
    (t) => [index("verification_identifier_idx").on(t.identifier)]
);

/** Who changed what (ADR-0003). Rows are only ever added. */
export const auditLog = portal.table(
    "audit_log",
    {
        id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
        at: time("at").notNull().defaultNow(),
        /** NULL: changed with a command on the server, not by a signed-in user. */
        actorId: text("actor_id").references(() => user.id),
        action: text("action").notNull(),
        /** The user the change is about. */
        subjectId: text("subject_id").references(() => user.id),
        details: jsonb("details").notNull().default({}),
    },
    (t) => [index("audit_log_at_idx").on(t.at)]
);

/** RFID keys that sign their owner in on a kart (ADR-0003). Unlinking deletes the row. */
export const driverKey = portal.table(
    "driver_key",
    {
        id: uuid("id").primaryKey().defaultRandom(),
        /** What the reader sees, upper-case hex. Enough to copy the key: never show it in full. */
        uid: text("uid").notNull().unique(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id),
        name: text("name").notNull(),
        linkedAt: time("linked_at").notNull().defaultNow(),
    },
    (t) => [index("driver_key_user_idx").on(t.userId)]
);

/** An unknown key that was tapped on a kart and can be linked with this code. One per key. */
export const keyLinkCode = portal.table("key_link_code", {
    code: text("code").primaryKey(),
    uid: text("uid").notNull().unique(),
    kartId: text("kart_id").notNull(),
    /** The kart's request, to tell its headunit once the key is linked. */
    signInId: uuid("sign_in_id").notNull(),
    expiresAt: time("expires_at").notNull(),
});

export const driveEnd = portal.enum("drive_end", [
    "MANUAL",
    "SWITCHED",
    "IDLE",
    /** The kart restarted or was switched off. */
    "POWER_OFF",
    "OTHER_KART",
    "KEY_UNLINKED",
    "DEACTIVATED",
]);
export type DriveEnd = (typeof driveEnd.enumValues)[number];

/**
 * One driver on one kart, from sign-in to sign-out. Laps and samples of the kart in between are
 * theirs; everything outside of a drive was driven as a guest.
 */
export const drive = portal.table(
    "drive",
    {
        /** The sign-in's ID, from the kart. */
        id: uuid("id").primaryKey(),
        kartId: text("kart_id").notNull(),
        /** The kart's telemetry session (`public.sessions`). */
        sessionId: uuid("session_id").notNull(),
        userId: text("user_id")
            .notNull()
            .references(() => user.id),
        keyId: uuid("key_id").references(() => driverKey.id, { onDelete: "set null" }),
        requestedAt: time("requested_at").notNull().defaultNow(),
        /** Kart time. NULL until the kart has confirmed that the driver is active. */
        startedAt: time("started_at"),
        endedAt: time("ended_at"),
        endReason: driveEnd("end_reason"),
        /** The kart knows that it is over, so there is nothing left to tell it. */
        closed: boolean("closed").notNull().default(false),
    },
    (t) => [
        index("drive_open_idx")
            .on(t.kartId, t.requestedAt)
            .where(sql`NOT ${t.closed}`),
        index("drive_started_idx").on(t.startedAt),
        index("drive_user_idx").on(t.userId, t.startedAt),
    ]
);
