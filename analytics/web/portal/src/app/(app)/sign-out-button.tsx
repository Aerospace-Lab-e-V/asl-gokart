"use client";

import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";

export function SignOutButton() {
    async function signOut() {
        // Also ends the session in Keycloak, which then sends the browser back here.
        const { data } = await authClient.signOut({ callbackURL: "/" });
        if (!data?.url) window.location.assign("/sign-in");
    }

    return (
        <Button variant="outline" size="sm" onClick={signOut}>
            Sign out
        </Button>
    );
}
