import { execFileSync } from "node:child_process";

import { expect, test, type Browser, type Page } from "@playwright/test";

// The made-up people of deploy/compose/keycloak/lab-realm.dev.json; password = user name.

async function signIn(page: Page, username: string) {
    await page.goto("/");
    await page.getByRole("button", { name: "Sign in with Lab SSO" }).click();
    await page.locator("#username").fill(username);
    await page.locator("#password").fill(username);
    await page.locator("#kc-login").click();
}

async function signedInAs(browser: Browser, username: string) {
    const page = await (await browser.newContext()).newPage();
    await signIn(page, username);
    await expect(page.getByRole("heading", { name: /^Hello/ })).toBeVisible();
    return page;
}

test("nothing is reachable without signing in", async ({ page, request }) => {
    for (const path of ["/", "/admin/users", "/admin/audit"]) {
        await page.goto(path);
        await expect(page).toHaveURL(/\/sign-in$/);
    }
    const api = await request.get("/api/trpc/admin.users?input=%7B%22json%22%3Anull%7D");
    expect(api.status()).toBe(401);
});

test("better-auth's other endpoints are closed", async ({ request }) => {
    for (const path of ["update-user", "sign-up/email", "sign-in/email", "change-email"]) {
        const response = await request.post(`/api/auth/${path}`, { data: {} });
        expect(response.status(), path).toBe(404);
    }
    expect((await request.get("/api/auth/list-accounts")).status()).toBe(404);
});

test("roles, deactivating and signing out", async ({ browser }) => {
    const dora = await signedInAs(browser, "dora");
    await expect(dora.getByText("Driver", { exact: true })).toBeVisible();
    // Not an admin: no links, no pages, no API.
    await expect(dora.getByRole("link", { name: "Users" })).toHaveCount(0);
    await dora.goto("/admin/users");
    await expect(dora).toHaveURL(/3100\/$/);
    const denied = await dora.request.get("/api/trpc/admin.users?input=%7B%22json%22%3Anull%7D");
    expect(denied.status()).toBe(403);

    const ada = await signedInAs(browser, "ada");
    execFileSync("bun", ["scripts/make-admin.ts", "ada@lab.example"], { stdio: "inherit" });
    await ada.goto("/admin/users");
    const row = ada.getByRole("row", { name: /dora@lab\.example/ });

    // A role applies without signing in again.
    await row.getByRole("checkbox", { name: "Dora Driver: Engineer" }).click();
    await expect(row.getByRole("checkbox", { name: "Dora Driver: Engineer" })).toBeChecked();
    await dora.goto("/");
    await expect(dora.getByText("Engineer", { exact: true })).toBeVisible();

    // Deactivating signs out at once and blocks the next sign-in.
    await row.getByRole("button", { name: "Deactivate" }).click();
    await ada.getByRole("alertdialog").getByRole("button", { name: "Deactivate" }).click();
    await expect(row.getByText("Deactivated")).toBeVisible();
    await dora.goto("/");
    await expect(dora).toHaveURL(/\/sign-in$/);
    await dora.getByRole("button", { name: "Sign in with Lab SSO" }).click();
    await expect(dora.getByRole("alert").filter({ hasText: "deactivated" })).toBeVisible();

    // Back to how it was, so the test can run again.
    await row.getByRole("button", { name: "Reactivate" }).click();
    await expect(row.getByRole("button", { name: "Deactivate" })).toBeVisible();
    await row.getByRole("checkbox", { name: "Dora Driver: Engineer" }).click();
    await expect(row.getByRole("checkbox", { name: "Dora Driver: Engineer" })).not.toBeChecked();

    await ada.goto("/admin/audit");
    await expect(ada.getByRole("cell", { name: "Account deactivated" }).first()).toBeVisible();

    // Signing out also ends the Keycloak session: signing in asks for the password again.
    await ada.getByRole("button", { name: "Sign out" }).click();
    await expect(ada).toHaveURL(/\/sign-in$/);
    await ada.goto("/sign-in");
    await ada.getByRole("button", { name: "Sign in with Lab SSO" }).click();
    await expect(ada.locator("#password")).toBeVisible();
});
