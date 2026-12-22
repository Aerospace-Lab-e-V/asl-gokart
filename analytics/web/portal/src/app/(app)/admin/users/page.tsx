import type { Metadata } from "next";

import { requireViewer } from "~/server/auth/viewer";
import { api, HydrateClient } from "~/trpc/server";

import { UserTable } from "./user-table";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage() {
    const viewer = await requireViewer("ADMIN");
    void api.admin.users.prefetch();
    return (
        <HydrateClient>
            <div className="space-y-6">
                <div className="space-y-1">
                    <h1 className="text-2xl font-semibold">Users</h1>
                    <p className="text-muted-foreground">
                        Everyone who has signed in with their lab account. Changes apply at once.
                    </p>
                </div>
                <UserTable viewerId={viewer.id} />
            </div>
        </HydrateClient>
    );
}
