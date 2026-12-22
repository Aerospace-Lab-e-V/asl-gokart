import { z } from "zod";

import { env } from "~/env";

/**
 * Broker logins for the live view, from the enroll service (ADR-0005). One login per open page:
 * it can only read live data, and ends a few minutes after the page stops renewing it.
 */

const credentials = z
    .object({ username: z.string(), password: z.string(), client_id: z.string() })
    .transform(({ username, password, client_id }) => ({
        username,
        password,
        clientId: client_id,
    }));

export type BrokerLogin = z.infer<typeof credentials>;

/** `null` without an enroll service (local development): the broker there needs no login. */
export async function createBrokerLogin(userId: string): Promise<BrokerLogin | null> {
    if (!env.ENROLL_URL) return null;
    const response = await callEnroll("", userId);
    if (!response.ok) throw new Error(`enroll: creating a login failed (${response.status})`);
    return credentials.parse(await response.json());
}

/** False when the login has ended or isn't this user's. */
export async function renewBrokerLogin(userId: string, username: string): Promise<boolean> {
    if (!env.ENROLL_URL) return true;
    const response = await callEnroll(`/${encodeURIComponent(username)}/renew`, userId);
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`enroll: renewing a login failed (${response.status})`);
    return true;
}

/**
 * Disconnects all of a user's live views. Never throws: signing out has to work without enroll
 * too, and a login that can't be renewed ends by itself.
 */
export async function revokeBrokerLogins(userId: string): Promise<void> {
    if (!env.ENROLL_URL) return;
    try {
        const response = await callEnroll("/revoke", userId);
        if (!response.ok) throw new Error(`enroll: revoking logins failed (${response.status})`);
    } catch (error) {
        console.error(error);
    }
}

function callEnroll(path: string, owner: string): Promise<Response> {
    return fetch(`${env.ENROLL_URL}/portal/v1/browser-logins${path}`, {
        method: "POST",
        headers: {
            authorization: `Bearer ${env.ENROLL_SECRET}`,
            "content-type": "application/json",
        },
        body: JSON.stringify({ owner }),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
    });
}
