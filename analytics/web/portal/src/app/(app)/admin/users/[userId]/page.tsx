import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { KeyTable } from "~/components/key-table";
import { RoleBadges } from "~/components/role-badges";
import { requireViewer } from "~/server/auth/viewer";
import { db } from "~/server/db";
import { listUsers } from "~/server/users/service";
import { api, HydrateClient } from "~/trpc/server";

export const metadata: Metadata = { title: "User" };

export default async function UserPage({ params }: { params: Promise<{ userId: string }> }) {
    await requireViewer("ADMIN");
    const { userId } = await params;
    const user = (await listUsers(db)).find((u) => u.id === userId);
    if (!user) notFound();
    void api.keys.list.prefetch({ userId });
    return (
        <HydrateClient>
            <div className="space-y-6">
                <div className="space-y-2">
                    <h1 className="text-2xl font-semibold">{user.name}</h1>
                    <p className="text-muted-foreground">{user.email}</p>
                    <RoleBadges roles={user.roles} />
                </div>
                <section className="space-y-3">
                    <h2 className="text-lg font-medium">Keys</h2>
                    <KeyTable userId={userId} />
                </section>
            </div>
        </HydrateClient>
    );
}
