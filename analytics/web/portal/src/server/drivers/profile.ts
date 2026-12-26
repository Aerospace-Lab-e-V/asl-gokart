import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";

import type { Db } from "~/server/db";
import { auditLog, profilePicture, user, type Role } from "~/server/db/schema";
import { UserChangeError } from "~/server/users/service";

import { refreshKartsOf } from "./drives";

/** What everyone signed in may see of a driver (ADR-0003): no e-mail address, keys or limits. */
export interface DriverProfile {
    id: string;
    name: string;
    nickname: string | null;
    /** `null`: no picture, show the initials. */
    picture: string | null;
    roles: Role[];
    active: boolean;
}

export async function getProfile(db: Db, userId: string): Promise<DriverProfile | null> {
    const [found] = await db
        .select({
            id: user.id,
            name: user.name,
            nickname: user.nickname,
            picture: profilePicture.version,
            roles: user.roles,
            deactivatedAt: user.deactivatedAt,
        })
        .from(user)
        .leftJoin(profilePicture, eq(profilePicture.userId, user.id))
        .where(eq(user.id, userId));
    if (!found) return null;
    const { deactivatedAt, ...profile } = found;
    return { ...profile, active: deactivatedAt === null };
}

/** Control characters, and those that turn the direction of the text around them. */
const INVISIBLE = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

/** Drivers change their own only. Nothing but spaces removes it. */
export async function setNickname(db: Db, userId: string, input: string): Promise<void> {
    const nickname = input.replace(INVISIBLE, "").trim() || null;
    await db.transaction(async (tx) => {
        const [before] = await tx.select().from(user).where(eq(user.id, userId)).for("update");
        if (!before) throw new UserChangeError("This user doesn't exist.");
        if (before.nickname === nickname) return;
        await tx.update(user).set({ nickname }).where(eq(user.id, userId));
        await tx.insert(auditLog).values({
            actorId: userId,
            action: "profile.nickname",
            subjectId: userId,
            details: { from: before.nickname, to: nickname },
        });
    });
}

/** `null` removes it. A kart they are signed in on shows the change right away. */
export async function setPicture(
    db: Db,
    userId: string,
    picture: { webp: Uint8Array; kartJpeg: Uint8Array } | null
): Promise<void> {
    await db.transaction(async (tx) => {
        if (picture) {
            const row = { ...picture, version: randomUUID() };
            await tx
                .insert(profilePicture)
                .values({ userId, ...row })
                .onConflictDoUpdate({ target: profilePicture.userId, set: row });
        } else {
            const removed = await tx
                .delete(profilePicture)
                .where(eq(profilePicture.userId, userId))
                .returning({ userId: profilePicture.userId });
            if (removed.length === 0) return;
        }
        await tx.insert(auditLog).values({
            actorId: userId,
            action: picture ? "profile.picture" : "profile.picture_removed",
            subjectId: userId,
        });
        await refreshKartsOf(tx, userId);
    });
}

export async function getPicture(db: Db, userId: string): Promise<Uint8Array | null> {
    const [found] = await db
        .select({ webp: profilePicture.webp })
        .from(profilePicture)
        .where(eq(profilePicture.userId, userId));
    return found?.webp ?? null;
}
