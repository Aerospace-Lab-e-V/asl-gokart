import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Avatar } from "~/components/avatar";
import { DriveTable } from "~/components/drive-table";
import { RoleBadges } from "~/components/role-badges";
import { requireViewer } from "~/server/auth/viewer";
import { db } from "~/server/db";
import { getProfile } from "~/server/drivers/profile";
import { api, HydrateClient } from "~/trpc/server";

import { ProfileForm } from "./profile-form";

export const metadata: Metadata = { title: "Driver" };

/** Everyone signed in may see every driver (ADR-0003). */
export default async function DriverPage({ params }: { params: Promise<{ userId: string }> }) {
    const viewer = await requireViewer();
    const driver = await getProfile(db, (await params).userId);
    if (!driver) notFound();
    void api.drives.list.prefetchInfinite({ userId: driver.id });
    return (
        <HydrateClient>
            <div className="space-y-8">
                <div className="flex items-center gap-5">
                    <Avatar
                        userId={driver.id}
                        name={driver.name}
                        picture={driver.picture}
                        className="size-20 text-2xl"
                    />
                    <div className="space-y-1">
                        <h1 className="text-2xl font-semibold">{driver.name}</h1>
                        {driver.nickname && (
                            <p className="text-muted-foreground text-lg">{driver.nickname}</p>
                        )}
                        <RoleBadges roles={driver.roles} />
                        {!driver.active && (
                            <p className="text-muted-foreground text-sm">Account deactivated</p>
                        )}
                    </div>
                </div>
                {driver.id === viewer.id && (
                    <section aria-label="Edit your profile" className="space-y-3">
                        <ProfileForm
                            nickname={driver.nickname}
                            hasPicture={driver.picture !== null}
                        />
                        <p className="text-muted-foreground text-sm">
                            The picture is also shown on the kart you are signed in on. Everyone in
                            the portal sees both.
                        </p>
                    </section>
                )}
                <section className="space-y-3">
                    <h2 className="text-lg font-medium">Drives</h2>
                    <DriveTable userId={driver.id} />
                </section>
            </div>
        </HydrateClient>
    );
}
