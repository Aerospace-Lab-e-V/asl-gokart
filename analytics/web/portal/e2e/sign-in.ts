import { expect, type Browser, type Page } from "@playwright/test";

// The made-up people of deploy/compose/keycloak/lab-realm.dev.json; password = user name.

/** From the portal's sign-in page through Keycloak. */
export async function enterCredentials(page: Page, username: string) {
    await page.getByRole("button", { name: "Sign in with Lab SSO" }).click();
    await page.locator("#username").fill(username);
    await page.locator("#password").fill(username);
    await page.locator("#kc-login").click();
}

export async function signedInAs(browser: Browser, username: string) {
    const page = await (await browser.newContext()).newPage();
    // The button only works once the scripts are loaded, which the development server delays.
    await page.goto("/", { waitUntil: "networkidle" });
    await enterCredentials(page, username);
    await expect(page.getByRole("heading", { name: /^Hello/ })).toBeVisible();
    return page;
}
