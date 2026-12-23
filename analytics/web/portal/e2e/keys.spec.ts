import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import { enterCredentials } from "./sign-in";

// Needs the worker, and kart-01 played by kart-agent with simulated keys and kart-sim with pit
// stops (README).
const AGENT = process.env.AGENT_URL ?? "http://localhost:7411";

interface Driver {
    state: "guest" | "signing_in" | "signed_in";
    driver: { name: string } | null;
    link: { code: string; url: string } | null;
    notice: { kind: string; name: string | null } | null;
}

async function driver(): Promise<Driver> {
    const status = (await (await fetch(`${AGENT}/v1/status`)).json()) as { driver: Driver };
    return status.driver;
}

/** Taps until the kart stands still, which is when it takes a key. */
async function tapUntil(uid: string, reached: (driver: Driver) => boolean) {
    await expect(async () => {
        await fetch(`${AGENT}/v1/driver/simulated-key`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ uid }),
        });
        await expect.poll(async () => reached(await driver()), { timeout: 2000 }).toBe(true);
    }).toPass({ timeout: 90_000 });
    return driver();
}

test("a new key is linked, and the next drive is under its owner's name", async ({ browser }) => {
    test.setTimeout(240_000);
    await fetch(`${AGENT}/v1/driver`, { method: "DELETE" });
    const uid = `04${randomBytes(6).toString("hex").toUpperCase()}`;

    const { link } = await tapUntil(uid, (d) => d.link !== null);
    // Scanned with a phone that is not signed in yet: the lab SSO leads back to the code.
    const page = await (await browser.newContext()).newPage();
    await page.goto(new URL(link!.url).pathname, { waitUntil: "networkidle" });
    await enterCredentials(page, "dora");
    await expect(
        page.getByRole("heading", { name: "Link this key to your account?" })
    ).toBeVisible();
    await expect(page.getByText("kart-01")).toBeVisible();
    await expect(page.getByLabel("Account")).toHaveCount(0);
    await page.getByLabel("Name of the key").fill(`Test ${uid.slice(-4)}`);
    await page.getByRole("button", { name: "Link key" }).click();
    await expect(page.getByRole("heading", { name: "Key linked" })).toBeVisible();

    // Linking signs nobody in, but the headunit is told.
    await expect.poll(async () => (await driver()).notice?.kind).toBe("key_linked");
    expect(await driver()).toMatchObject({ state: "guest", link: null });
    await page.goto(new URL(link!.url).pathname);
    await expect(page.getByRole("heading", { name: "This code isn't valid" })).toBeVisible();

    expect((await tapUntil(uid, (d) => d.state === "signed_in")).driver?.name).toBe("Dora Driver");
    await page.goto("/drives");
    const newest = page.getByRole("row").nth(1);
    await expect(newest).toContainText("Dora Driver");
    await expect(newest).toContainText("Signed in now");

    // Unlinking takes the driver off the kart, whether it moves or not.
    await page.goto("/keys");
    const key = page.getByRole("row", { name: new RegExp(`Test ${uid.slice(-4)}`) });
    await expect(key).toContainText(`…${uid.slice(-4)}`);
    expect(await page.content()).not.toContain(uid);
    await key.getByRole("button", { name: "Unlink" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Unlink" }).click();
    await expect(key).toHaveCount(0);
    await expect.poll(async () => (await driver()).notice?.kind).toBe("signed_out_remotely");
    expect((await driver()).state).toBe("guest");
    await page.goto("/drives");
    await expect(newest).toContainText("Dora Driver");
    await expect(newest).not.toContainText("Signed in now");
});

test("keys and links need a signed-in user", async ({ page, request }) => {
    for (const path of ["/keys", "/drives", "/link", "/link/ABCD-EFGH"]) {
        await page.goto(path);
        await expect(page).toHaveURL(/\/sign-in(\?next=.*)?$/);
    }
    const link = await request.post("/api/trpc/keys.link", {
        data: { json: { code: "ABCD-EFGH", userId: "x", name: "x" } },
    });
    expect(link.status()).toBe(401);
});
