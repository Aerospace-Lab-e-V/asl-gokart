import { sql } from "drizzle-orm";
import {
    bigint,
    boolean,
    index,
    jsonb,
    pgSchema,
    text,
    timestamp,
    uniqueIndex,
} from "drizzle-orm/pg-core";

/** Everything the portal owns. The telemetry tables in `public` belong to ingest. */
export const portal = pgSchema("portal");

export const role = portal.enum("role", ["DRIVER", "ENGINEER", "ADMIN"]);
export type Role = (typeof role.enumValues)[number];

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
