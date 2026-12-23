import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { safeNext } from "~/lib/link-code";
import { getViewer } from "~/server/auth/viewer";

import { SignInButton } from "./sign-in-button";

export const metadata: Metadata = { title: "Sign in" };

const MESSAGES: Record<string, string> = {
    account_deactivated: "Your account is deactivated. Ask an admin if this is a mistake.",
    access_denied: "The sign-in was cancelled.",
};

export default async function SignInPage({
    searchParams,
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const { error, ...params } = await searchParams;
    const next = safeNext(params.next);
    if (await getViewer(await headers())) redirect(next ?? "/");
    const message =
        typeof error === "string"
            ? (MESSAGES[error] ?? "The sign-in didn't work. Please try again.")
            : undefined;

    return (
        <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 p-6">
            <div className="space-y-2">
                <h1 className="text-2xl font-semibold">Kart portal</h1>
                <p className="text-muted-foreground">Use your lab account to sign in.</p>
            </div>
            {message && (
                <p role="alert" className="text-destructive">
                    {message}
                </p>
            )}
            <SignInButton next={next} />
        </main>
    );
}
