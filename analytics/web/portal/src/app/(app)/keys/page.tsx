import type { Metadata } from "next";
import Link from "next/link";

import { KeyTable } from "~/components/key-table";
import { requireViewer } from "~/server/auth/viewer";
import { api, HydrateClient } from "~/trpc/server";

export const metadata: Metadata = { title: "My keys" };

export default async function KeysPage() {
    const viewer = await requireViewer();
    void api.keys.list.prefetch({ userId: viewer.id });
    return (
        <HydrateClient>
            <div className="space-y-6">
                <div className="space-y-1">
                    <h1 className="text-2xl font-semibold">My keys</h1>
                    <p className="text-muted-foreground">
                        Tap one of these on a kart to drive under your name. To add one, tap it on a
                        kart and scan the code, or{" "}
                        <Link href="/link" className="underline underline-offset-4">
                            type the code
                        </Link>
                        . Unlink a key you have lost: whoever finds it can drive as you.
                    </p>
                </div>
                <KeyTable userId={viewer.id} />
            </div>
        </HydrateClient>
    );
}
