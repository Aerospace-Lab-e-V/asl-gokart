import { and, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";

import type { Db, Tx } from "~/server/db";
import {
    drive,
    driverKey,
    profilePicture,
    user,
    type DriveEnd,
    type Role,
} from "~/server/db/schema";

import { issueLinkCode, type LinkCode } from "./link-codes";
import { notifyWorker } from "./notify";

/**
 * Who drives which kart (ADR-0003). A drive goes through these steps:
 *
 *  1. The kart asks to sign a key in: `requestSignIn` creates the drive, not started yet.
 *  2. The worker publishes it as the kart's profile (`kartDriver`), and the kart confirms that the
 *     driver is active: `confirmActive`.
 *  3. It ends on the kart (`reportEnded`) or here (`endDrivesOf`), in which case the kart still has
 *     to be told: it stays open until the kart reports the end as well.
 *
 * Messages may arrive twice or not at all, so every step can be repeated.
 */

export type SignInAnswer =
    { type: "driver" } | { type: "deactivated" } | { type: "link"; link: LinkCode };

export async function requestSignIn(
    db: Db,
    request: { kartId: string; signInId: string; sessionId: string; keyUid: string }
): Promise<SignInAnswer> {
    const { kartId, signInId, sessionId, keyUid } = request;
    return db.transaction(async (tx) => {
        await lockDrives(tx);
        const [found] = await tx
            .select({
                keyId: driverKey.id,
                userId: user.id,
                deactivatedAt: user.deactivatedAt,
            })
            .from(driverKey)
            .innerJoin(user, eq(user.id, driverKey.userId))
            .where(eq(driverKey.uid, keyUid));
        if (!found) return { type: "link", link: await issueLinkCode(tx, request) };
        if (found.deactivatedAt) return { type: "deactivated" };
        // The kart has given up on requests it has not confirmed.
        await tx
            .delete(drive)
            .where(and(eq(drive.kartId, kartId), isNull(drive.startedAt), ne(drive.id, signInId)));
        await tx
            .insert(drive)
            .values({ id: signInId, kartId, sessionId, userId: found.userId, keyId: found.keyId })
            .onConflictDoNothing();
        return { type: "driver" };
    });
}

export interface KartDriver {
    signInId: string;
    /** `null`: this sign-in has ended, and the kart has not confirmed it yet. */
    driver: { userId: string; name: string; roles: Role[]; picture: Uint8Array | null } | null;
}

/** What the kart has to know; `null` when there is nothing to tell it. */
export async function kartDriver(db: Db, kartId: string): Promise<KartDriver | null> {
    const [found] = await db
        .select({
            signInId: drive.id,
            endedAt: drive.endedAt,
            userId: user.id,
            name: user.name,
            roles: user.roles,
            picture: profilePicture.kartJpeg,
        })
        .from(drive)
        .innerJoin(user, eq(user.id, drive.userId))
        .leftJoin(profilePicture, eq(profilePicture.userId, drive.userId))
        .where(and(eq(drive.kartId, kartId), eq(drive.closed, false)))
        .orderBy(desc(drive.requestedAt))
        .limit(1);
    if (!found) return null;
    const { signInId, endedAt, ...driver } = found;
    return { signInId, driver: endedAt ? null : driver };
}

/** Karts that may have something to be told. */
export async function kartsWithOpenDrives(db: Db): Promise<string[]> {
    const rows = await db
        .selectDistinct({ kartId: drive.kartId })
        .from(drive)
        .where(eq(drive.closed, false));
    return rows.map((row) => row.kartId);
}

/**
 * The driver is active on the kart since `since`. A driver is signed in on one kart at most, so
 * this ends their drive on any other; the worker is notified about those karts.
 */
export async function confirmActive(
    db: Db,
    { kartId, signInId, since }: { kartId: string; signInId: string; since: Date }
): Promise<void> {
    await db.transaction(async (tx) => {
        await lockDrives(tx);
        const [started] = await tx
            .update(drive)
            .set({ startedAt: notInFuture(since) })
            .where(and(eq(drive.id, signInId), eq(drive.kartId, kartId), isNull(drive.startedAt)))
            .returning({ userId: drive.userId, startedAt: drive.startedAt });
        if (!started) return;
        // Usually reported by the kart just before this.
        await tx
            .update(drive)
            .set({
                closed: true,
                endedAt: sql`coalesce(${drive.endedAt}, greatest(${drive.startedAt}, ${started.startedAt?.toISOString()}::timestamptz))`,
                endReason: sql`coalesce(${drive.endReason}, 'SWITCHED')`,
            })
            .where(and(eq(drive.kartId, kartId), eq(drive.closed, false), ne(drive.id, signInId)));
        await endDrives(
            tx,
            and(
                eq(drive.userId, started.userId),
                ne(drive.id, signInId),
                isNotNull(drive.startedAt)
            ),
            "OTHER_KART"
        );
    });
}

/**
 * The sign-in is not active on the kart (any more). `at` is `null` when the kart does not know
 * when it ended because it was switched off meanwhile; then it was the last sign of life.
 */
export async function reportEnded(
    db: Db,
    report: { kartId: string; signInId: string; at: Date | null; reason: DriveEnd }
): Promise<void> {
    const { kartId, signInId, at, reason } = report;
    await db.transaction(async (tx) => {
        await lockDrives(tx);
        const thisDrive = and(eq(drive.id, signInId), eq(drive.kartId, kartId));
        // Never became active: nobody drove.
        await tx.delete(drive).where(and(thisDrive, isNull(drive.startedAt)));
        const endedAt = at
            ? sql`${notInFuture(at)}::timestamptz`
            : sql`least(
                  coalesce(${drive.endedAt}, now()),
                  (SELECT last_seen_at FROM public.sessions s WHERE s.session_id = ${drive.sessionId})
              )`;
        await tx
            .update(drive)
            .set({
                closed: true,
                endedAt: sql`greatest(${drive.startedAt}, ${endedAt})`,
                endReason: sql`coalesce(${drive.endReason}, ${reason})`,
            })
            .where(and(thisDrive, eq(drive.closed, false)));
    });
}

/** Signs a user, or whoever used a key, out of the kart they are on, also while driving. */
export async function endDrivesOf(
    tx: Tx,
    who: { userId: string } | { keyId: string },
    reason: DriveEnd
): Promise<void> {
    await lockDrives(tx);
    await endDrives(
        tx,
        "userId" in who ? eq(drive.userId, who.userId) : eq(drive.keyId, who.keyId),
        reason
    );
}

async function endDrives(tx: Tx, which: ReturnType<typeof and>, reason: DriveEnd) {
    const ended = await tx
        .update(drive)
        .set({
            endedAt: sql`greatest(${drive.startedAt}, now())`,
            endReason: reason,
        })
        .where(and(which, eq(drive.closed, false), isNull(drive.endedAt)))
        .returning({ kartId: drive.kartId });
    for (const { kartId } of ended) await notifyWorker(tx, { type: "driver", kartId });
}

/** The kart shows the user's name and picture, and acts on their roles: publish them again after a change. */
export async function refreshKartsOf(tx: Tx, userId: string): Promise<void> {
    const karts = await tx
        .selectDistinct({ kartId: drive.kartId })
        .from(drive)
        .where(and(eq(drive.userId, userId), eq(drive.closed, false)));
    for (const { kartId } of karts) await notifyWorker(tx, { type: "driver", kartId });
}

export interface DriveSummary {
    id: string;
    driverId: string;
    driver: string;
    /** Version of the driver's picture. */
    picture: string | null;
    kartId: string;
    startedAt: Date;
    /** `null`: still driving. */
    endedAt: Date | null;
    laps: number;
    bestLapMs: number | null;
}

/** Newest first; `before` is the start of the last drive of the previous page. */
export async function listDrives(
    db: Db,
    { before, userId, limit }: { before?: Date; userId?: string; limit: number }
): Promise<DriveSummary[]> {
    // A kart that is off cannot report the end; its last sign of life is the end then.
    const result = (await db.execute(sql`
        SELECT d.id, d.user_id, u.name AS driver, p.version AS picture, d.kart_id,
               (extract(epoch FROM d.started_at) * 1000)::float8 AS started_ms,
               (extract(epoch FROM d.over_at) * 1000)::float8 AS ended_ms,
               count(l.crossing_id)::int AS laps,
               (min(l.lap_us) / 1000.0)::float8 AS best_lap_ms
        FROM (
            SELECT d.*, coalesce(d.ended_at, CASE WHEN NOT s.online THEN
                       greatest(d.started_at, s.last_seen_at) END) AS over_at
            FROM portal.drive d
            LEFT JOIN public.sessions s ON s.session_id = d.session_id
            WHERE d.started_at IS NOT NULL
              AND (${before?.toISOString() ?? null}::timestamptz IS NULL
                   OR d.started_at < ${before?.toISOString() ?? null}::timestamptz)
              AND (${userId ?? null}::text IS NULL OR d.user_id = ${userId ?? null})
            ORDER BY d.started_at DESC
            LIMIT ${limit}
        ) d
        JOIN portal."user" u ON u.id = d.user_id
        LEFT JOIN portal.profile_picture p ON p.user_id = d.user_id
        -- Whole laps only: one during which the driver changed belongs to nobody.
        LEFT JOIN public.laps l ON l.kart_id = d.kart_id
             AND l.started_at >= d.started_at
             AND l.ended_at <= coalesce(d.over_at, now())
        GROUP BY d.id, d.user_id, u.name, p.version, d.kart_id, d.started_at, d.over_at
        ORDER BY d.started_at DESC`)) as DriveRow[] | { rows: DriveRow[] };
    // postgres.js returns the rows, PGlite (tests) an object around them.
    const rows = Array.isArray(result) ? result : result.rows;
    return rows.map((row) => ({
        id: row.id,
        driverId: row.user_id,
        driver: row.driver,
        picture: row.picture,
        kartId: row.kart_id,
        startedAt: new Date(row.started_ms),
        endedAt: row.ended_ms === null ? null : new Date(row.ended_ms),
        laps: row.laps,
        bestLapMs: row.best_lap_ms,
    }));
}

interface DriveRow {
    id: string;
    user_id: string;
    driver: string;
    picture: string | null;
    kart_id: string;
    started_ms: number;
    ended_ms: number | null;
    laps: number;
    best_lap_ms: number | null;
}

/**
 * The portal and its worker change drives at the same time. One at a time, and only then reading
 * users and keys, so that nobody is signed in with a key that is being unlinked.
 */
export const lockDrives = (tx: Tx) =>
    tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('portal.drives'))`);

/** Kart clocks can be wrong, and an end in the future would claim other people's laps. */
const notInFuture = (at: Date) => sql`least(${at.toISOString()}::timestamptz, now())`;
