"use client";

import { useState } from "react";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { authClient } from "~/lib/auth-client";

export function SignInButton({ next = "/" }: { next?: string }) {
    const [pending, setPending] = useState(false);

    async function signIn() {
        setPending(true);
        // On success the browser leaves for the lab's sign-in page.
        const { error } = await authClient.signIn.social({
            provider: "keycloak",
            callbackURL: next,
        });
        if (error) {
            setPending(false);
            toast.error("The lab SSO can't be reached. Please try again later.");
        }
    }

    return (
        <Button size="lg" onClick={signIn} disabled={pending}>
            Sign in with Lab SSO
        </Button>
    );
}
