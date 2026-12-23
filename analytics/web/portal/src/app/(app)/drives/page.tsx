import type { Metadata } from "next";

import { requireViewer } from "~/server/auth/viewer";
import { api, HydrateClient } from "~/trpc/server";

import { DriveTable } from "./drive-table";

export const metadata: Metadata = { title: "Drives" };

export default async function DrivesPage() {
    await requireViewer();
    void api.drives.list.prefetchInfinite({});
    return (
        <HydrateClient>
            <div className="space-y-6">
                <div className="space-y-1">
                    <h1 className="text-2xl font-semibold">Drives</h1>
                    <p className="text-muted-foreground">
                        Everyone who signed in on a kart, from sign-in to sign-out. Guests are not
                        listed.
                    </p>
                </div>
                <DriveTable />
            </div>
        </HydrateClient>
    );
}
