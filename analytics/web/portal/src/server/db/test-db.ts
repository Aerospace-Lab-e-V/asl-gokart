import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

import type { Db } from "~/server/db";

import * as schema from "./schema";

/** For tests: a database with the portal's tables, and ingest's as far as drives need them. */
export async function createTestDb(): Promise<Db> {
    const db = drizzle(new PGlite(), { schema });
    await migrate(db, { migrationsFolder: "drizzle", migrationsSchema: "portal" });
    // The columns of analytics/db/migrations; the real ones need TimescaleDB.
    await db.execute(sql`
        CREATE TABLE sessions (session_id uuid PRIMARY KEY, last_seen_at timestamptz,
                               online boolean)`);
    await db.execute(sql`
        CREATE TABLE laps (crossing_id uuid DEFAULT gen_random_uuid(), kart_id text,
                           started_at timestamptz, ended_at timestamptz, lap_us bigint)`);
    return db;
}

/** Ada is an admin, Ben and Dora are drivers. */
export async function resetPeople(db: Db): Promise<void> {
    await db.execute(sql`TRUNCATE portal."user", portal.audit_log, portal.key_link_code,
                                  public.sessions, public.laps CASCADE`);
    await db.insert(schema.user).values([
        { id: "ada", name: "Ada", email: "ada@lab.example", roles: ["DRIVER", "ADMIN"] },
        { id: "ben", name: "Ben", email: "ben@lab.example" },
        { id: "dora", name: "Dora", email: "dora@lab.example" },
    ]);
}
