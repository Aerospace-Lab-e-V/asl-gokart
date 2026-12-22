import { defineConfig } from "@playwright/test";

// Needs the database and Keycloak of the compose profile "portal", a migrated database and a
// running portal (README).
export default defineConfig({
    testDir: "e2e",
    timeout: 45_000,
    workers: 1,
    use: { baseURL: process.env.PORTAL_URL ?? "http://localhost:3100", locale: "en-GB" },
});
