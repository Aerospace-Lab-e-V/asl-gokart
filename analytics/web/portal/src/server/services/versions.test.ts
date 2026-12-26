import { sql } from "drizzle-orm";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import type { Db } from "~/server/db";
import { createTestDb } from "~/server/db/test-db";

import { listServices } from "./versions";

const SECRET = "0123456789abcdef0123456789abcdef";
vi.mock("~/env", () => ({
    env: {
        APP_VERSION: "0.7.0",
        APP_COMMIT: "0123456789abcdef0123456789abcdef01234567",
        ENROLL_URL: "http://enroll:8084",
        ENROLL_SECRET: "0123456789abcdef0123456789abcdef",
    },
}));

let db: Db;
beforeAll(async () => {
    db = await createTestDb();
});
afterEach(() => vi.unstubAllGlobals());

const builds = async () =>
    Object.fromEntries((await listServices(db)).map(({ name, build }) => [name, build]));

it("lists what runs, and in which version", async () => {
    // PGlite has a single session; it plays ingest.
    await db.execute(sql`SET application_name = 'kart-ingest/0.6.0/abcdef123456'`);
    const fetch = vi.fn().mockResolvedValue(Response.json({ version: "0.7.0", commit: null }));
    vi.stubGlobal("fetch", fetch);

    expect(await builds()).toEqual({
        Portal: { version: "0.7.0", commit: "0123456789abcdef0123456789abcdef01234567" },
        "Portal worker": null,
        Ingest: { version: "0.6.0", commit: "abcdef123456" },
        Enroll: { version: "0.7.0", commit: null },
    });
    expect(fetch).toHaveBeenCalledWith(
        "http://enroll:8084/portal/v1/version",
        expect.objectContaining({ headers: { authorization: `Bearer ${SECRET}` } })
    );
});

it("still lists the others when enroll does not answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("connection refused")));
    expect(await builds()).toMatchObject({ Portal: { version: "0.7.0" }, Enroll: null });
});
