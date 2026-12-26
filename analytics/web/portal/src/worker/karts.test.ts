import { create, fromBinary, toBinary, type MessageInitShape } from "@bufbuild/protobuf";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
    Action,
    DriverEventSchema,
    DriverResultSchema,
    ProfileAckSchema,
    ProfileSchema,
    Role,
    SignOutReason,
} from "~/gen/commands_pb";
import type { Db } from "~/server/db";
import { auditLog, driverKey, user } from "~/server/db/schema";
import { createTestDb, resetPeople } from "~/server/db/test-db";
import { listDrives } from "~/server/drivers/drives";
import { KART_MAX_BYTES } from "~/server/drivers/picture";
import { setPicture } from "~/server/drivers/profile";

import { Karts } from "./karts";

vi.mock("~/server/db", () => ({}));
vi.mock("server-only", () => ({}));

const KEY = "04789B0A927280";
const SESSION = "01900000-0000-7000-8000-0000000000aa";
const ID = "01900000-0000-7000-8000-000000000001";

let db: Db;
let karts: Karts;
let sent: { topic: string; payload: Uint8Array; retain: boolean }[];

beforeAll(async () => {
    db = await createTestDb();
});

beforeEach(async () => {
    await resetPeople(db);
    vi.spyOn(console, "log").mockReturnValue();
    sent = [];
    const publish = async (topic: string, payload: Uint8Array, { retain }: { retain: boolean }) => {
        sent.push({ topic, payload, retain });
    };
    karts = new Karts(db, publish, "https://portal.example");
});

type EventInit = MessageInitShape<typeof DriverEventSchema>;
const send = (init: EventInit, kartId = "kart-01") =>
    karts.onMessage(
        `kart/${kartId}/driver`,
        toBinary(DriverEventSchema, create(DriverEventSchema, init))
    );
const tap = (keyUid = KEY) =>
    send({
        signInId: ID,
        tUs: 1n,
        event: { case: "signIn", value: { keyUid, sessionId: SESSION } },
    });

const link = () => db.insert(driverKey).values({ uid: KEY, userId: "ada", name: "Chip" });

describe("a tap", () => {
    it("publishes the driver as the kart's retained profile", async () => {
        await link();
        await tap();
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ topic: "kart/kart-01/profile", retain: true });
        expect(fromBinary(ProfileSchema, sent[0]!.payload)).toMatchObject({
            signInId: ID,
            driver: { userId: "ada", name: "Ada", roles: [Role.DRIVER, Role.ADMIN] },
        });
    });

    it("sends the picture along, in a packet that every kart accepts", async () => {
        await link();
        const kartJpeg = Buffer.alloc(KART_MAX_BYTES, 0xff);
        await setPicture(db, "ada", { webp: Buffer.from("portal"), kartJpeg });
        await tap();
        const { driver } = fromBinary(ProfileSchema, sent[0]!.payload);
        expect(Buffer.from(driver!.picture)).toEqual(kartJpeg);
        expect(driver!.color).toMatch(/^#[0-9a-f]{6}$/);
        // kart-agent's MQTT client disconnects above 10 KiB, and would do so again and again.
        expect(sent[0]!.payload.length).toBeLessThan(9 * 1024);
    });

    it("of an unknown key is answered with a link to the portal", async () => {
        await tap();
        expect(sent[0]).toMatchObject({ topic: "kart/kart-01/driver/result", retain: false });
        const { result } = fromBinary(DriverResultSchema, sent[0]!.payload);
        if (result.case !== "linkCode") throw new Error(`unexpected ${result.case}`);
        expect(result.value.url).toBe(`https://portal.example/link/${result.value.code}`);
        const inTenMinutes = Date.now() / 1000 + 600;
        expect(Math.abs(Number(result.value.expiresAtS) - inTenMinutes)).toBeLessThan(5);
    });

    it("with something else than an identifier is refused", async () => {
        await expect(tap("'; DROP TABLE")).rejects.toThrow();
        expect(sent).toEqual([]);
    });
});

describe("a tap at a prompt", () => {
    const approve = async (keyUid = KEY, action = Action.ENGINEERING_MODE) => {
        await send({
            signInId: ID,
            tUs: 1n,
            event: { case: "approvalRequest", value: { keyUid, action } },
        });
        const { signInId, result } = fromBinary(DriverResultSchema, sent.at(-1)!.payload);
        if (result.case !== "approval") throw new Error(`unexpected ${result.case}`);
        expect(signInId).toBe(ID);
        return result.value;
    };
    const setAda = (change: Partial<typeof user.$inferInsert>) =>
        db.update(user).set(change).where(eq(user.id, "ada"));

    it("with an engineer's key approves, is logged once and signs nobody in", async () => {
        await link();
        await setAda({ roles: ["DRIVER", "ENGINEER"] });
        expect(await approve()).toMatchObject({ approved: true, name: "Ada" });
        // The broker may deliver it twice.
        expect(await approve()).toMatchObject({ approved: true, name: "Ada" });
        expect(sent.map((m) => m.topic)).toEqual(Array(2).fill("kart/kart-01/driver/result"));
        expect(await db.select().from(auditLog)).toMatchObject([
            {
                actorId: "ada",
                action: "kart.approve",
                details: { action: "ENGINEERING_MODE", kart: "kart-01", request: ID },
            },
        ]);
    });

    it("with any other key is refused", async () => {
        expect(await approve()).toMatchObject({ approved: false, name: "" });
        await link();
        // Ada is an admin, which is not enough.
        expect(await approve()).toMatchObject({ approved: false });
        await setAda({ roles: ["DRIVER", "ENGINEER"], deactivatedAt: new Date() });
        expect(await approve()).toMatchObject({ approved: false });
        await setAda({ deactivatedAt: null });
        expect(await approve(KEY, Action.UNSPECIFIED)).toMatchObject({ approved: false });
        expect(await db.select().from(auditLog)).toEqual([]);
    });
});

it("a drive runs from the kart's confirmation to its sign-out", async () => {
    await link();
    await tap();
    const start = Date.now() - 60_000;
    await karts.onMessage(
        "kart/kart-01/cmd/ack",
        toBinary(
            ProfileAckSchema,
            create(ProfileAckSchema, { signInId: ID, activeSinceUs: BigInt(start) * 1000n })
        )
    );
    await send({
        signInId: ID,
        tUs: BigInt(start + 30_000) * 1000n,
        event: { case: "signOut", value: { reason: SignOutReason.MANUAL } },
    });
    expect(await listDrives(db, { limit: 5 })).toMatchObject([
        { driver: "Ada", startedAt: new Date(start), endedAt: new Date(start + 30_000) },
    ]);
    // Nothing left to tell the kart: clears the retained message.
    expect(sent.at(-1)).toMatchObject({ topic: "kart/kart-01/profile", retain: true });
    expect(sent.at(-1)?.payload).toHaveLength(0);
});

it("publishes every open drive again after a restart", async () => {
    await link();
    await tap();
    sent = [];
    await karts.publishAll();
    expect(sent.map((m) => m.topic)).toEqual(["kart/kart-01/profile"]);
});

it("ignores other topics", async () => {
    await karts.onMessage("kart/kart-01/driver/result", new Uint8Array([1]));
    await karts.onMessage("kart/kart-01/live", new Uint8Array([1]));
    expect(sent).toEqual([]);
});
