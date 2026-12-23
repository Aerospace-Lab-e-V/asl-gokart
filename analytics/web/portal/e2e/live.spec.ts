import { execFileSync } from "node:child_process";

import { expect, test, type Page } from "@playwright/test";

import { signedInAs } from "./sign-in";

// Needs exactly one kart online: kart-01 from kart-sim (README).

const PIXEL = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64"
);

const tile = (page: Page, name: string) => page.getByRole("group", { name, exact: true });

async function dataAgeMs(page: Page): Promise<number> {
    const text = await page.locator("dt:text-is('Data age') + dd").innerText();
    const match = /^(\d+) ms$/.exec(text.trim());
    return match ? Number(match[1]) : Infinity;
}

test("opens the online kart and shows live data", async ({ browser }) => {
    const page = await signedInAs(browser, "dora");
    const errors: string[] = [];
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));

    // Stands in for the map server, so the test needs no internet. A request only gets here if our
    // Content-Security-Policy allows it.
    const tileReferrers = new Set<string | null>();
    await page.route("https://tile.openstreetmap.org/**", async (route) => {
        tileReferrers.add(await route.request().headerValue("referer"));
        await route.fulfill({ contentType: "image/png", body: PIXEL });
    });

    await page.getByRole("link", { name: "Live" }).click();
    await expect(page).toHaveURL(/\/live\/kart-01$/);
    await expect(page.getByRole("heading", { name: "kart-01" })).toBeVisible();
    await expect(tile(page, "Speed")).toHaveText(/\d+ ?km\/h/, { timeout: 10_000 });
    // 250 ms from ECU to screen is the target, 500 ms the hard limit (README, latency target).
    await expect.poll(() => dataAgeMs(page)).toBeLessThan(500);

    await page.getByRole("link", { name: "1 min", exact: true }).click();
    await expect(page).toHaveURL(/\?window=1$/);
    for (const view of ["Battery", "Drivetrain", "Thermal", "Overview"]) {
        await page.getByRole("link", { name: view }).click();
        await expect(page.getByRole("link", { name: view })).toHaveAttribute(
            "aria-current",
            "page"
        );
        await expect(page.locator("canvas").first()).toBeVisible();
        await expect(page).toHaveURL(/\?window=1$/);
    }

    await page.getByRole("link", { name: "Track" }).click();
    await expect(page.locator(".leaflet-container")).toBeVisible();
    await expect(page.getByText("No GPS data from this kart yet")).toBeHidden();
    await expect(page.locator("img.leaflet-tile-loaded").first()).toBeAttached();
    // OpenStreetMap refuses requests without it.
    expect([...tileReferrers]).toEqual([`${new URL(page.url()).origin}/`]);

    await page.getByRole("link", { name: "Laps" }).click();
    await expect(page.getByRole("heading", { name: /^(No laps yet|Laps)$/ })).toBeVisible();

    // The list stays open when coming back to it.
    await page.getByRole("link", { name: "Live" }).click();
    await expect(page.getByRole("link", { name: /kart-01/ })).toBeVisible();
    await expect(page).toHaveURL(/\/live$/);
    expect(errors).toEqual([]);
});

test("the live view needs a signed-in user", async ({ page, request }) => {
    for (const path of ["/live", "/live/kart-01", "/live/kart-01/laps"]) {
        await page.goto(path);
        await expect(page).toHaveURL(/\/sign-in$/);
    }
    const login = await request.post("/api/trpc/live.createLogin", { data: { json: null } });
    expect(login.status()).toBe(401);
    const input = encodeURIComponent(
        JSON.stringify({
            json: { kartId: "kart-01", sessionId: "01900000-0000-7000-8000-000000000001" },
        })
    );
    expect((await request.get(`/api/trpc/live.laps?input=${input}`)).status()).toBe(401);
});

test("deactivating a user ends their live view", async ({ browser }) => {
    test.skip(!process.env.ENROLL_URL, "the development broker accepts everyone");
    const ada = await signedInAs(browser, "ada");
    execFileSync("bun", ["scripts/make-admin.ts", "ada@lab.example"], { stdio: "inherit" });

    const dora = await signedInAs(browser, "dora");
    await dora.goto("/live/kart-01");
    await expect(tile(dora, "Speed")).toHaveText(/\d+ ?km\/h/, { timeout: 10_000 });

    await ada.goto("/admin/users");
    const row = ada.getByRole("row", { name: /dora@lab\.example/ });
    await row.getByRole("button", { name: "Deactivate" }).click();
    await ada.getByRole("alertdialog").getByRole("button", { name: "Deactivate" }).click();
    await expect(dora.getByRole("alert").filter({ hasText: "You are signed out" })).toBeVisible();
    const before = await tile(dora, "Speed").innerText();
    await dora.waitForTimeout(1500);
    expect(await tile(dora, "Speed").innerText()).toBe(before);

    await row.getByRole("button", { name: "Reactivate" }).click();
    await expect(row.getByRole("button", { name: "Deactivate" })).toBeVisible();
});
