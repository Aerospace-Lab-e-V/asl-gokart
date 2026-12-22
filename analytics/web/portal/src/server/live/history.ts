import { sql } from "drizzle-orm";

import type { LapCrossing, VerdictName } from "~/live/decode";
import type { SeriesColumns } from "~/live/store";
import type { Db } from "~/server/db";

/** The tables belong to ingest (db/migrations); the portal's database user can only read them. */

/** Far above 10 min of every signal (about 150 samples/s). */
const MAX_ROWS = 500_000;

/**
 * The last minutes of a session, as columns per signal and sorted by time: compact on the wire,
 * and what the charts need. Uses `samples_kart_signal_time_idx`.
 */
export async function recentSamples(
    db: Db,
    { kartId, sessionId, minutes }: { kartId: string; sessionId: string; minutes: number }
): Promise<Map<number, SeriesColumns>> {
    const rows = await query<{ signal_id: number; t_ms: number[]; v: number[] }>(
        db,
        sql`
            SELECT signal_id,
                   array_agg((extract(epoch FROM time) * 1000)::float8 ORDER BY time) AS t_ms,
                   array_agg(value ORDER BY time) AS v
            FROM (
                SELECT signal_id, time, value
                FROM public.samples
                WHERE kart_id = ${kartId}
                  AND session_id = ${sessionId}
                  AND time >= now() - make_interval(mins => ${minutes}::int)
                ORDER BY time DESC
                LIMIT ${MAX_ROWS}
            ) AS recent
            GROUP BY signal_id`
    );
    return new Map(rows.map((row) => [row.signal_id, { tMs: row.t_ms, v: row.v }]));
}

/** Every crossing of the session, counted or not, in time order: a few hundred at most. */
export async function lapCrossings(
    db: Db,
    { kartId, sessionId }: { kartId: string; sessionId: string }
): Promise<LapCrossing[]> {
    const rows = await query<{
        crossing_id: string;
        device_id: string;
        t_ms: number;
        lap_number: number;
        lap_ms: number | null;
        speed_kmh: number;
        verdict: VerdictName;
        distance_m: number | null;
        barrier_lat: number;
        barrier_lon: number;
        clock_synced: boolean;
    }>(
        db,
        sql`
            SELECT crossing_id, device_id, lap_number, speed_kmh, verdict, distance_m,
                   barrier_lat, barrier_lon, clock_synced,
                   (extract(epoch FROM time) * 1000)::float8 AS t_ms,
                   lap_us / 1000.0::float8 AS lap_ms
            FROM public.lap_crossings
            WHERE kart_id = ${kartId} AND session_id = ${sessionId}
            ORDER BY time`
    );
    return rows.map((row) => ({
        crossingId: row.crossing_id,
        deviceId: row.device_id,
        kartSessionId: sessionId,
        tMs: row.t_ms,
        lapNumber: row.lap_number,
        lapMs: row.lap_ms,
        speedKmh: row.speed_kmh,
        verdict: row.verdict,
        distanceM: row.distance_m,
        barrierLat: row.barrier_lat,
        barrierLon: row.barrier_lon,
        clockSynced: row.clock_synced,
    }));
}

/** postgres.js returns the rows, PGlite (tests) an object around them. */
async function query<Row>(db: Db, statement: ReturnType<typeof sql>): Promise<Row[]> {
    const result = (await db.execute(statement)) as Row[] | { rows: Row[] };
    return Array.isArray(result) ? result : result.rows;
}
