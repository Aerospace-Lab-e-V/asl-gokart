import { expect, test } from "@playwright/test";
import sharp from "sharp";

import { signedInAs } from "./sign-in";

/** A photo as a phone takes it: not square, and far more than the proxies let through. */
const photo = () =>
    sharp({
        create: {
            width: 4000,
            height: 3000,
            channels: 3,
            background: "#808080",
            noise: { type: "gaussian", mean: 128, sigma: 40 },
        },
    })
        .jpeg({ quality: 95 })
        .toBuffer();

test("a driver sets a nickname and a picture, and others see both", async ({ browser }) => {
    const nickname = `Speedy ${Date.now() % 10_000}`;
    const dora = await signedInAs(browser, "dora");
    await dora.getByRole("banner").getByRole("link", { name: "Dora Driver" }).click();
    await expect(dora).toHaveURL(/\/drivers\/[^/]+$/);
    const profile = dora.url();

    await dora.getByLabel("Nickname").fill(nickname);
    await dora.getByRole("button", { name: "Save" }).click();
    await expect(dora.getByText(nickname, { exact: true })).toBeVisible();

    const large = await photo();
    expect(large.length).toBeGreaterThan(2_000_000);
    await dora
        .getByLabel("Picture", { exact: true })
        .setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: large });
    const pictures = dora.locator('img[src^="/api/pictures/"]');
    // Next to the name and in the header.
    await expect(pictures).toHaveCount(2);
    await expect
        .poll(() => pictures.first().evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBe(256);

    await dora
        .getByLabel("Picture", { exact: true })
        .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("no") });
    await expect(dora.getByText("Your browser can't open this picture")).toBeVisible();

    const emil = await signedInAs(browser, "emil");
    await emil.goto(profile);
    await expect(emil.getByText(nickname, { exact: true })).toBeVisible();
    await expect(emil.getByRole("main").locator('img[src^="/api/pictures/"]')).toHaveCount(1);
    await expect(emil.getByLabel("Nickname")).toHaveCount(0);
    expect(await emil.content()).not.toContain("dora@lab.example");

    // Back to how it was, so the test can run again.
    await dora.getByRole("button", { name: "Remove picture" }).click();
    await expect(pictures).toHaveCount(0);
    await dora.getByLabel("Nickname").fill("");
    await dora.getByRole("button", { name: "Save" }).click();
    await expect(dora.getByText(nickname, { exact: true })).toHaveCount(0);
});

test("pictures need a signed-in user", async ({ request }) => {
    expect((await request.get("/api/pictures/anyone")).status()).toBe(401);
});
