import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { genericOAuth, keycloak } from "better-auth/plugins/generic-oauth";
import { eq } from "drizzle-orm";

import { env } from "~/env";
import { db } from "~/server/db";
import * as schema from "~/server/db/schema";
import { revokeBrokerLogins } from "~/server/live/broker-logins";

/** Also the last part of the redirect URI registered in Keycloak. */
export const SSO_PROVIDER = "keycloak";

/**
 * Keycloak only says who someone is (ADR-0003). We never call it on a user's behalf, so its
 * access and refresh tokens are not stored. The ID token stays: signing out of Keycloak needs it.
 */
const withoutTokens = <T extends object>(account: T) => ({
    data: { ...account, accessToken: null, refreshToken: null },
});

const createAuth = () => {
    const signInUrl = `${env.PORTAL_URL}/sign-in`;
    return betterAuth({
        appName: "Kart portal",
        baseURL: env.PORTAL_URL,
        secret: env.BETTER_AUTH_SECRET,
        database: drizzleAdapter(db, { provider: "pg", schema }),
        plugins: [
            genericOAuth({
                config: [
                    keycloak({
                        issuer: env.OIDC_ISSUER,
                        clientId: env.PORTAL_OIDC_CLIENT_ID,
                        clientSecret: env.PORTAL_OIDC_CLIENT_SECRET,
                        pkce: true,
                        // The real name follows the lab account.
                        overrideUserInfo: true,
                    }),
                ],
            }),
        ],
        account: {
            // A lab account is recognised by its Keycloak ID only, never by its e-mail address.
            accountLinking: { enabled: false },
        },
        session: {
            expiresIn: 7 * 24 * 60 * 60,
            updateAge: 24 * 60 * 60,
        },
        databaseHooks: {
            account: {
                create: { before: async (account) => withoutTokens(account) },
                update: { before: async (account) => withoutTokens(account) },
            },
            session: {
                create: {
                    before: async (session, ctx) => {
                        const [found] = await db
                            .select({ deactivatedAt: schema.user.deactivatedAt })
                            .from(schema.user)
                            .where(eq(schema.user.id, session.userId));
                        if (!found?.deactivatedAt) return;
                        // In the middle of the redirect back from Keycloak, so answer with a page.
                        if (ctx) throw ctx.redirect(`${signInUrl}?error=account_deactivated`);
                        throw new APIError("FORBIDDEN");
                    },
                },
                // Signing out ends all of the user's live views. Pages where they are still signed
                // in ask for a new login.
                delete: { after: async (session) => revokeBrokerLogins(session.userId) },
            },
        },
        rateLimit: {
            // The default of 3 in 10 s is per address, and the whole lab may share one. Passwords
            // are only entered at Keycloak, so there is nothing to guess here.
            customRules: { "/sign-in/social": { window: 60, max: 60 } },
        },
        onAPIError: { errorURL: signInUrl },
        advanced: {
            cookiePrefix: "portal",
            // Set by the border Nginx, which replaces whatever the client sent.
            ipAddress: { ipAddressHeaders: ["x-real-ip"] },
        },
        telemetry: { enabled: false },
    });
};

let auth: ReturnType<typeof createAuth> | undefined;

/** Created on first use: `next build` loads this file without any configuration. */
export const getAuth = () => (auth ??= createAuth());
