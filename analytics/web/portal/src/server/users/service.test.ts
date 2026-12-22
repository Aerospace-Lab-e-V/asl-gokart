import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Db } from "~/server/db";
import * as schema from "~/server/db/schema";

import { listAuditLog, makeAdmin, setActive, setRoles } from "./service";

// The service only takes the type from here; the real module connects to a server.
vi.mock("~/server/db", () => ({}));

let db: Db;

beforeAll(async () => {
    const pglite = drizzle(new PGlite(), { schema });
    await migrate(pglite, { migrationsFolder: "drizzle", migrationsSchema: "portal" });
    db = pglite;
});

beforeEach(async () => {
    await db.execute(sql`TRUNCATE portal."user", portal.audit_log CASCADE`);
    await db.insert(schema.user).values([
        { id: "ada", name: "Ada", email: "ada@lab.example", roles: ["DRIVER", "ADMIN"] },
        { id: "dora", name: "Dora", email: "dora@lab.example" },
    ]);
});

const find = async (id: string) =>
    (await db.select().from(schema.user).where(eq(schema.user.id, id)))[0];
const audit = () => listAuditLog(db, { limit: 50 });

describe("roles", () => {
    it("makes every new account a driver and nothing else", async () => {
        expect((await find("dora"))?.roles).toEqual(["DRIVER"]);
    });

    it("lets an admin assign roles and records who did it", async () => {
        await setRoles(db, "ada", "dora", ["ENGINEER"]);
        expect((await find("dora"))?.roles).toEqual(["DRIVER", "ENGINEER"]);
        expect(await audit()).toMatchObject([
            {
                action: "user.roles",
                actor: "Ada",
                subject: "Dora",
                details: { from: ["DRIVER"], to: ["DRIVER", "ENGINEER"] },
            },
        ]);
    });

    it("refuses anyone who is not an admin", async () => {
        await expect(setRoles(db, "dora", "dora", ["ADMIN"])).rejects.toThrow("Only admins");
        expect((await find("dora"))?.roles).toEqual(["DRIVER"]);
        expect(await audit()).toEqual([]);
    });

    it("refuses a deactivated admin", async () => {
        await setRoles(db, "ada", "dora", ["ADMIN"]);
        await setActive(db, "dora", "ada", false);
        await expect(setRoles(db, "ada", "dora", [])).rejects.toThrow("Only admins");
    });

    it("never leaves the portal without an admin", async () => {
        await expect(setRoles(db, "ada", "ada", [])).rejects.toThrow("your own admin role");
        await expect(setActive(db, "ada", "ada", false)).rejects.toThrow("your own account");
    });

    it("records nothing when nothing changes", async () => {
        await setRoles(db, "ada", "dora", []);
        expect(await audit()).toEqual([]);
    });
});

describe("deactivating", () => {
    it("ends the user's sessions and keeps the user", async () => {
        const expiresAt = new Date(Date.now() + 60_000);
        await db.insert(schema.session).values([
            { id: "1", token: "a", userId: "dora", expiresAt },
            { id: "2", token: "b", userId: "ada", expiresAt },
        ]);
        await setActive(db, "ada", "dora", false);
        expect((await find("dora"))?.deactivatedAt).toBeInstanceOf(Date);
        const left = await db.select().from(schema.session);
        expect(left.map((s) => s.userId)).toEqual(["ada"]);

        await setActive(db, "ada", "dora", true);
        expect((await find("dora"))?.deactivatedAt).toBeNull();
        expect((await audit()).map((e) => e.action)).toEqual([
            "user.reactivate",
            "user.deactivate",
        ]);
    });
});

describe("makeAdmin", () => {
    it("works by e-mail, whatever its case, and is recorded without an actor", async () => {
        await makeAdmin(db, "Dora@Lab.example");
        expect((await find("dora"))?.roles).toEqual(["DRIVER", "ADMIN"]);
        expect(await audit()).toMatchObject([{ actor: null, subject: "Dora" }]);
    });

    it("refuses someone who has never signed in", async () => {
        await expect(makeAdmin(db, "nobody@lab.example")).rejects.toThrow("has not signed in");
    });
});

it("pages through the audit log from newest to oldest", async () => {
    await setRoles(db, "ada", "dora", ["ENGINEER"]);
    await setRoles(db, "ada", "dora", []);
    const [newest] = await listAuditLog(db, { limit: 1 });
    const older = await listAuditLog(db, { before: newest?.id, limit: 50 });
    expect(newest?.details).toMatchObject({ to: ["DRIVER"] });
    expect(older.map((e) => e.details)).toMatchObject([{ to: ["DRIVER", "ENGINEER"] }]);
});
