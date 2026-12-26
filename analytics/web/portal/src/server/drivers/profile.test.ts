import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { Db } from "~/server/db";
import { drive } from "~/server/db/schema";
import { createTestDb, resetPeople } from "~/server/db/test-db";
import { listAuditLog, setActive } from "~/server/users/service";

import { kartDriver, listDrives } from "./drives";
import { getPicture, getProfile, setNickname, setPicture } from "./profile";

vi.mock("~/server/db", () => ({}));

const SESSION = "01900000-0000-7000-8000-0000000000aa";
const PICTURE = { webp: Uint8Array.of(1, 2, 3), kartJpeg: Uint8Array.of(4, 5) };

let db: Db;

beforeAll(async () => {
    db = await createTestDb();
});
beforeEach(() => resetPeople(db));

const audit = async () =>
    (await listAuditLog(db, { limit: 9 })).map(({ action, actor, details }) => ({
        action,
        actor,
        details,
    }));

it("shows others a driver without their e-mail address", async () => {
    expect(await getProfile(db, "ben")).toEqual({
        id: "ben",
        name: "Ben",
        nickname: null,
        picture: null,
        roles: ["DRIVER"],
        active: true,
    });
    await setActive(db, "ada", "ben", false);
    expect(await getProfile(db, "ben")).toMatchObject({ name: "Ben", active: false });
    expect(await getProfile(db, "nobody")).toBeNull();
});

it("changes and removes the nickname, and records both", async () => {
    await setNickname(db, "ben", "  Big\u202e Ben\n ");
    expect(await getProfile(db, "ben")).toMatchObject({ name: "Ben", nickname: "Big Ben" });
    await setNickname(db, "ben", "Big Ben");
    await setNickname(db, "ben", "   ");
    expect((await getProfile(db, "ben"))?.nickname).toBeNull();
    expect(await audit()).toEqual([
        { action: "profile.nickname", actor: "Ben", details: { from: "Big Ben", to: null } },
        { action: "profile.nickname", actor: "Ben", details: { from: null, to: "Big Ben" } },
    ]);
});

it("gives every picture a new version, and removes it once", async () => {
    await setPicture(db, "ben", PICTURE);
    const first = (await getProfile(db, "ben"))?.picture;
    expect(await getPicture(db, "ben")).toEqual(PICTURE.webp);
    await setPicture(db, "ben", { ...PICTURE, webp: Uint8Array.of(6) });
    expect((await getProfile(db, "ben"))?.picture).not.toBe(first);
    expect(await getPicture(db, "ben")).toEqual(Uint8Array.of(6));

    await setPicture(db, "ben", null);
    await setPicture(db, "ben", null);
    expect(await getPicture(db, "ben")).toBeNull();
    expect((await getProfile(db, "ben"))?.picture).toBeNull();
    expect((await audit()).map((entry) => entry.action)).toEqual([
        "profile.picture_removed",
        "profile.picture",
        "profile.picture",
    ]);
});

it("reaches the kart its driver is on, and the list of drives", async () => {
    const at = new Date(Date.now() - 60_000);
    await db.insert(drive).values([
        { id: SESSION, kartId: "kart-01", sessionId: SESSION, userId: "ben", startedAt: at },
        {
            id: SESSION.replace("aa", "bb"),
            kartId: "kart-02",
            sessionId: SESSION,
            userId: "dora",
            startedAt: at,
        },
    ]);
    expect((await kartDriver(db, "kart-01"))?.driver?.picture).toBeNull();
    await setPicture(db, "ben", PICTURE);
    expect((await kartDriver(db, "kart-01"))?.driver?.picture).toEqual(PICTURE.kartJpeg);

    const { picture } = (await getProfile(db, "ben"))!;
    expect(await listDrives(db, { userId: "ben", limit: 5 })).toMatchObject([
        { driverId: "ben", driver: "Ben", picture },
    ]);
    expect(await listDrives(db, { limit: 5 })).toHaveLength(2);
});
