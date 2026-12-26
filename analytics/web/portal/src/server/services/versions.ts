import { sql } from "drizzle-orm";
import { z } from "zod";

import { env } from "~/env";
import { type Build, parseApplicationName, toBuild } from "~/lib/build";
import type { Db } from "~/server/db";

export interface Service {
    name: string;
    purpose: string;
    /** Null: it doesn't run, or can't be reached. */
    build: Build | null;
}

/** Our own services and the versions that are running right now. */
export async function listServices(db: Db): Promise<Service[]> {
    const [connected, enroll] = await Promise.all([connectedServices(db), enrollBuild()]);
    return [
        {
            name: "Portal",
            purpose: "This website",
            build: toBuild(env.APP_VERSION, env.APP_COMMIT),
        },
        {
            name: "Portal worker",
            purpose: "Signs drivers in on the karts",
            build: connected.get("portal-worker") ?? null,
        },
        {
            name: "Ingest",
            purpose: "Stores the karts' telemetry",
            build: connected.get("kart-ingest") ?? null,
        },
        {
            name: "Enroll",
            purpose: "Gives karts and the live view access to the broker",
            build: enroll,
        },
    ];
}

/** Ingest and the worker have no API, but name their database connections (lib/build.ts). */
async function connectedServices(db: Db): Promise<Map<string, Build>> {
    // Postgres shows these names to every role, unlike the rest of other roles' sessions.
    const rows = (await db.execute(
        sql`SELECT DISTINCT application_name AS name FROM pg_stat_activity
            WHERE datname = current_database() AND application_name LIKE '%/%/%'`
    )) as unknown as { name: string }[] | { rows: { name: string }[] };
    const names = Array.isArray(rows) ? rows : rows.rows;
    return new Map(
        names.map(({ name }) => {
            const { service, build } = parseApplicationName(name);
            return [service, build];
        })
    );
}

const enrollVersion = z.object({ version: z.string().nullable(), commit: z.string().nullable() });

async function enrollBuild(): Promise<Build | null> {
    if (!env.ENROLL_URL) return null;
    try {
        const response = await fetch(`${env.ENROLL_URL}/portal/v1/version`, {
            headers: { authorization: `Bearer ${env.ENROLL_SECRET}` },
            cache: "no-store",
            signal: AbortSignal.timeout(3000),
        });
        if (!response.ok)
            throw new Error(`enroll: reading its version failed (${response.status})`);
        const { version, commit } = enrollVersion.parse(await response.json());
        return toBuild(version, commit);
    } catch (error) {
        console.error(error);
        return null;
    }
}
