import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Db } from "~/server/db";
import { drive, driverKey } from "~/server/db/schema";
import { createTestDb, resetPeople } from "~/server/db/test-db";
import { setActive } from "~/server/users/service";

import { confirmActive, kartDriver, listDrives, reportEnded, requestSignIn } from "./drives";
import { linkKey, listKeys, unlinkKey } from "./keys";

vi.mock("~/server/db", () => ({}));

const ADA_KEY = "04789B0A927280";
const BEN_KEY = "04A1B2C3D4E5F6";
const SESSION = "01900000-0000-7000-8000-0000000000aa";
const signInId = (n: number) => `01900000-0000-7000-8000-00000000000${n}`;
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

let db: Db;

beforeAll(async () => {
    db = await createTestDb();
});

beforeEach(async () => {
    await resetPeople(db);
    await db.insert(driverKey).values([
        { uid: ADA_KEY, userId: "ada", name: "Chip" },
        { uid: BEN_KEY, userId: "ben", name: "Chip" },
    ]);
});

const request = (n: number, keyUid: string, kartId = "kart-01") =>
    requestSignIn(db, { kartId, signInId: signInId(n), sessionId: SESSION, keyUid });

/** A whole sign-in, as the kart goes through it. */
async function signIn(n: number, keyUid: string, { kartId = "kart-01", since = new Date() } = {}) {
    expect(await request(n, keyUid, kartId)).toEqual({ type: "driver" });
    await confirmActive(db, { kartId, signInId: signInId(n), since });
}

const end = (n: number, at: Date | null, reason: "MANUAL" | "POWER_OFF" = "MANUAL") =>
    reportEnded(db, { kartId: "kart-01", signInId: signInId(n), at, reason });

const find = async (n: number) =>
    (
        await db
            .select()
            .from(drive)
            .where(eq(drive.id, signInId(n)))
    )[0];

const online = (value: boolean, lastSeen: Date) =>
    db.execute(
        sql`INSERT INTO public.sessions VALUES (${SESSION}, ${lastSeen.toISOString()}, ${value})`
    );

const lap = (kartId: string, from: Date, seconds: number) =>
    db.execute(sql`
        INSERT INTO public.laps (kart_id, started_at, ended_at, lap_us)
        VALUES (${kartId}, ${from.toISOString()},
                ${new Date(from.getTime() + seconds * 1000).toISOString()}, ${seconds * 1e6})`);

describe("signing in", () => {
    it("tells the kart who drives, and only counts once the kart has confirmed it", async () => {
        await request(1, ADA_KEY);
        expect(await kartDriver(db, "kart-01")).toEqual({
            signInId: signInId(1),
            driver: { userId: "ada", name: "Ada", roles: ["DRIVER", "ADMIN"], picture: null },
        });
        expect(await listDrives(db, { limit: 10 })).toEqual([]);

        const since = minutesAgo(1);
        await confirmActive(db, { kartId: "kart-01", signInId: signInId(1), since });
        expect((await listDrives(db, { limit: 10 }))[0]).toMatchObject({
            driver: "Ada",
            startedAt: since,
            endedAt: null,
        });
    });

    it("takes repeated messages", async () => {
        const since = minutesAgo(3);
        await signIn(1, ADA_KEY, { since });
        await request(1, ADA_KEY);
        await confirmActive(db, { kartId: "kart-01", signInId: signInId(1), since: new Date() });
        expect((await find(1))?.startedAt).toEqual(since);
    });

    it("keeps the current driver when the kart gives up on a switch", async () => {
        await signIn(1, ADA_KEY);
        await request(2, BEN_KEY);
        expect((await kartDriver(db, "kart-01"))?.driver?.name).toBe("Ben");
        await end(2, null, "POWER_OFF");
        expect(await find(2)).toBeUndefined();
        expect((await kartDriver(db, "kart-01"))?.driver?.name).toBe("Ada");
    });

    it("ends the previous driver's drive when the next one is active", async () => {
        await signIn(1, ADA_KEY, { since: minutesAgo(5) });
        await signIn(2, BEN_KEY, { since: minutesAgo(1) });
        const first = await find(1);
        expect(first).toMatchObject({ closed: true, endReason: "SWITCHED" });
        expect(first?.endedAt).toEqual((await find(2))?.startedAt);
    });

    it("refuses a deactivated user", async () => {
        await setActive(db, "ada", "ben", false);
        expect(await request(1, BEN_KEY)).toEqual({ type: "deactivated" });
        expect(await kartDriver(db, "kart-01")).toBeNull();
    });

    it("signs a driver out of the other kart, which still has to be told", async () => {
        await signIn(1, ADA_KEY);
        await signIn(2, ADA_KEY, { kartId: "kart-02" });
        expect(await kartDriver(db, "kart-01")).toEqual({ signInId: signInId(1), driver: null });
        // It was without a connection and knows better when the driver got off.
        const at = new Date();
        await end(1, at);
        expect(await find(1)).toMatchObject({ endReason: "OTHER_KART", closed: true });
        expect(await kartDriver(db, "kart-01")).toBeNull();
        expect((await kartDriver(db, "kart-02"))?.driver?.name).toBe("Ada");
    });
});

describe("signing out", () => {
    it("takes the kart's time, but never one before the start or in the future", async () => {
        const [start, stop] = [minutesAgo(10), minutesAgo(2)];
        await signIn(1, ADA_KEY, { since: start });
        await end(1, stop);
        expect((await find(1))?.endedAt).toEqual(stop);

        await signIn(2, ADA_KEY, { since: start });
        await end(2, minutesAgo(60));
        expect((await find(2))?.endedAt).toEqual(start);

        await signIn(3, ADA_KEY, { since: start });
        await end(3, new Date(Date.now() + 3_600_000));
        expect((await find(3))!.endedAt!.getTime()).toBeLessThan(Date.now() + 5000);
    });

    it("ends with the last sign of life when the kart was switched off", async () => {
        const lastSeen = minutesAgo(20);
        await online(false, lastSeen);
        await signIn(1, ADA_KEY, { since: minutesAgo(30) });
        // Already before the kart is back.
        expect((await listDrives(db, { limit: 1 }))[0]?.endedAt).toEqual(lastSeen);
        await end(1, null, "POWER_OFF");
        expect(await find(1)).toMatchObject({ endedAt: lastSeen, endReason: "POWER_OFF" });
    });

    it("ignores a kart that reports another kart's driver", async () => {
        await signIn(1, ADA_KEY);
        await reportEnded(db, {
            kartId: "kart-02",
            signInId: signInId(1),
            at: new Date(),
            reason: "MANUAL",
        });
        expect((await kartDriver(db, "kart-01"))?.driver?.name).toBe("Ada");
    });

    it.each(["unlinking", "deactivating"])("happens on %s, also while driving", async (what) => {
        await signIn(1, BEN_KEY);
        if (what === "unlinking") await unlinkKey(db, "ben", (await listKeys(db, "ben"))[0]!.id);
        else await setActive(db, "ada", "ben", false);
        expect(await kartDriver(db, "kart-01")).toEqual({ signInId: signInId(1), driver: null });
        expect((await listDrives(db, { limit: 1 }))[0]?.driver).toBe("Ben");
    });
});

describe("laps", () => {
    it("belong to whoever drove the whole lap", async () => {
        await online(true, new Date());
        await signIn(1, ADA_KEY, { since: minutesAgo(30) });
        await end(1, minutesAgo(20));
        await signIn(2, BEN_KEY, { since: minutesAgo(10) });
        await lap("kart-01", minutesAgo(29), 42.5);
        await lap("kart-01", minutesAgo(25), 41);
        await lap("kart-01", minutesAgo(21), 120); // still running when Ada signed out
        await lap("kart-01", minutesAgo(15), 30); // a guest
        await lap("kart-01", minutesAgo(5), 50);
        await lap("kart-02", minutesAgo(5), 20);
        expect(await listDrives(db, { limit: 10 })).toMatchObject([
            { driver: "Ben", laps: 1, bestLapMs: 50_000 },
            { driver: "Ada", laps: 2, bestLapMs: 41_000 },
        ]);
    });

    it("are listed in pages", async () => {
        await signIn(1, ADA_KEY, { since: minutesAgo(30) });
        await signIn(2, BEN_KEY, { since: minutesAgo(10) });
        const [newest] = await listDrives(db, { limit: 1 });
        const older = await listDrives(db, { before: newest?.startedAt, limit: 1 });
        expect([newest?.driver, older[0]?.driver]).toEqual(["Ben", "Ada"]);
    });
});

describe("linking a key", () => {
    const NEW_KEY = "04C0FFEE123456";

    async function codeFor(n: number, kartId = "kart-01") {
        const answer = await request(n, NEW_KEY, kartId);
        if (answer.type !== "link") throw new Error(`unexpected ${answer.type}`);
        return answer.link.code;
    }

    it("makes the next tap sign its owner in", async () => {
        const code = await codeFor(1);
        expect(code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
        const typed = code.toLowerCase().replace("-", " ");
        await linkKey(db, "dora", { code: typed, userId: "dora", name: "Blue chip" });
        // Linking signs nobody in.
        expect(await kartDriver(db, "kart-01")).toBeNull();
        expect(await request(2, NEW_KEY)).toEqual({ type: "driver" });
        expect((await kartDriver(db, "kart-01"))?.driver?.name).toBe("Dora");
        expect(await listKeys(db, "dora")).toMatchObject([{ name: "Blue chip", key: "…3456" }]);
    });

    it("works once, and only until the code expires", async () => {
        const code = await codeFor(1);
        const link = () => linkKey(db, "dora", { code, userId: "dora", name: "Chip" });
        await db.execute(sql`UPDATE portal.key_link_code SET expires_at = now()`);
        await expect(link()).rejects.toThrow("expired");
        const next = await codeFor(2);
        expect(next).not.toBe(code);
        await linkKey(db, "dora", { code: next, userId: "dora", name: "Chip" });
        await expect(
            linkKey(db, "ben", { code: next, userId: "ben", name: "Mine" })
        ).rejects.toThrow("already used");
    });

    it("shows the same code again on the same kart, and a new one on another", async () => {
        const code = await codeFor(1);
        expect(await codeFor(2)).toBe(code);
        expect(await codeFor(3, "kart-02")).not.toBe(code);
        await expect(linkKey(db, "dora", { code, userId: "dora", name: "Chip" })).rejects.toThrow(
            "expired"
        );
    });

    it("for someone else is up to admins", async () => {
        const code = await codeFor(1);
        await expect(linkKey(db, "ben", { code, userId: "dora", name: "Chip" })).rejects.toThrow(
            "Only admins"
        );
        await linkKey(db, "ada", { code, userId: "dora", name: "Chip" });
        const [key] = await listKeys(db, "dora");
        await expect(unlinkKey(db, "ben", key!.id)).rejects.toThrow("isn't linked");
        await unlinkKey(db, "ada", key!.id);
        expect(await listKeys(db, "dora")).toEqual([]);
    });

    it("never puts a whole identifier into the audit log", async () => {
        await linkKey(db, "dora", { code: await codeFor(1), userId: "dora", name: "Chip" });
        await unlinkKey(db, "dora", (await listKeys(db, "dora"))[0]!.id);
        const log = JSON.stringify(await db.query.auditLog.findMany());
        expect(log).toContain("key.link");
        expect(log).toContain("key.unlink");
        expect(log).not.toContain(NEW_KEY);
    });
});
