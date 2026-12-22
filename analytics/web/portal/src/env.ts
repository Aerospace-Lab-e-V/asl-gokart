import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
    server: {
        DATABASE_URL: z.url(),
        /** The address users open, without a trailing slash. Keycloak redirects back to it. */
        PORTAL_URL: z.url().transform((url) => url.replace(/\/$/, "")),
        /** Signs the session cookies. */
        BETTER_AUTH_SECRET: z.string().min(32),
        /** The Keycloak realm, e.g. https://<SSO_HOST>/realms/<REALM>. */
        OIDC_ISSUER: z.url(),
        PORTAL_OIDC_CLIENT_ID: z.string().min(1),
        PORTAL_OIDC_CLIENT_SECRET: z.string().min(1),
        /** Link to Grafana; hidden when empty. */
        GRAFANA_ROOT_URL: z.url().optional(),
        NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    },
    client: {},
    experimental__runtimeEnv: {},
    // The image is built without any configuration; it is checked when the server starts.
    skipValidation: !!process.env.SKIP_ENV_VALIDATION,
    emptyStringAsUndefined: true,
});
