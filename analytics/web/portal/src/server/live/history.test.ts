import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { Db } from "~/server/db";
import * as schema from "~/server/db/schema";

import { lapCrossings, recentSamples } from "./history";

vi.mock("~/server/db", () => ({}));

const SESSION = "01900000-0000-7000-8000-000000000001";
const OTHER_SESSION = "01900000-0000-7000-8000-000000000002";
const kart = { kartId: "kart-01", sessionId: SESSION };

let db: Db;

beforeAll(async () => {
    db = drizzle(new PGlite(), { schema });
    // The columns of analytics/db/migrations; the real ones need TimescaleDB.
    await db.execute(sql`
        CREATE TABLE samples (time timestamptz, kart_id text, session_id uuid, seq bigint,
                              signal_id integer, value double precision)`);
    await db.execute(sql`
        CREATE TABLE lap_crossings (crossing_id uuid, device_id text, kart_id text, session_id uuid,
            time timestamptz, lap_number integer, lap_us bigint, speed_kmh double precision,
            verdict text, distance_m double precision, barrier_lat double precision,
            barrier_lon double precision, clock_synced boolean)`);
});

describe("recentSamples", () => {
    it("returns the session's last minutes as columns in time order", async () => {
        await db.execute(sql`
            INSERT INTO samples (time, kart_id, session_id, signal_id, value) VALUES
                (now() - interval '1 minute', 'kart-01', ${SESSION}, 101, 48.2),
                (now() - interval '2 minutes', 'kart-01', ${SESSION}, 101, 48.1),
                (now() - interval '1 minute', 'kart-01', ${SESSION}, 204, 12),
                (now() - interval '6 minutes', 'kart-01', ${SESSION}, 101, 0),
                (now() - interval '1 minute', 'kart-01', ${OTHER_SESSION}, 101, 0),
                (now() - interval '1 minute', 'kart-02', ${SESSION}, 101, 0)`);
        const samples = await recentSamples(db, { ...kart, minutes: 5 });
        expect(samples.get(101)?.v).toEqual([48.1, 48.2]);
        expect(samples.get(204)?.v).toEqual([12]);
        expect(samples.size).toBe(2);
        const [first, second] = samples.get(101)!.tMs;
        expect(second! - first!).toBeCloseTo(60_000, 1);
        expect(Math.abs(Date.now() - 60_000 - second!)).toBeLessThan(10_000);
    });

    it("is empty for a session without samples", async () => {
        const samples = await recentSamples(db, { kartId: "none", sessionId: SESSION, minutes: 5 });
        expect(samples.size).toBe(0);
    });
});

it("lapCrossings keeps microseconds and missing values", async () => {
    const id = (n: number) => `01900000-0000-7000-8000-00000000010${n}`;
    await db.execute(sql`
        INSERT INTO lap_crossings VALUES
            (${id(2)}, 'cam', 'kart-01', ${SESSION}, '2026-01-01T00:00:31.000250Z', 2, 31000250, 30.5,
             'ACCEPTED', 1.5, 48.1, 11.5, true),
            (${id(1)}, 'cam', 'kart-01', ${SESSION}, '2026-01-01T00:00:00Z', 1, NULL, 28,
             'ACCEPTED_UNVERIFIED', NULL, 48.1, 11.5, true),
            (${id(3)}, 'cam', 'kart-01', ${OTHER_SESSION}, '2026-01-01T00:00:10Z', 1, NULL, 28,
             'ACCEPTED', NULL, 48.1, 11.5, true)`);
    const start = Date.parse("2026-01-01T00:00:00Z");
    expect(await lapCrossings(db, kart)).toMatchObject([
        { crossingId: id(1), tMs: start, lapMs: null, distanceM: null },
        { crossingId: id(2), tMs: start + 31_000.25, lapMs: 31_000.25, distanceM: 1.5 },
    ]);
});
