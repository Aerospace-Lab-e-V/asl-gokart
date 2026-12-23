import { and, eq, gt } from "drizzle-orm";

import { normalizeCode } from "~/lib/link-code";
import type { Db, Tx } from "~/server/db";
import { auditLog, driverKey, keyLinkCode, user } from "~/server/db/schema";
import { UserChangeError } from "~/server/users/service";

import { endDrivesOf, lockDrives } from "./drives";
import { notifyWorker } from "./notify";

/** Enough to tell two keys apart, not enough to copy one. */
const masked = (uid: string) => `…${uid.slice(-4)}`;

const EXPIRED = "This code has expired or was already used. Tap the key on the kart again.";

/** The kart that shows the code, or `null` if the code is not valid (any more). */
export async function findLinkCode(db: Db, code: string): Promise<{ kartId: string } | null> {
    const [found] = await db
        .select({ kartId: keyLinkCode.kartId })
        .from(keyLinkCode)
        .where(validCode(code));
    return found ?? null;
}

/** Links the key behind `code` to `userId`; only admins may do that for someone else. */
export async function linkKey(
    db: Db,
    actorId: string,
    { code, userId, name }: { code: string; userId: string; name: string }
): Promise<void> {
    await db.transaction(async (tx) => {
        await lockDrives(tx);
        if (!(await mayManageKeysOf(tx, actorId, userId))) {
            throw new UserChangeError("Only admins can link keys for others.");
        }
        const [owner] = await tx.select().from(user).where(eq(user.id, userId));
        if (!owner || owner.deactivatedAt) {
            throw new UserChangeError("This account can't have keys.");
        }
        const [used] = await tx.delete(keyLinkCode).where(validCode(code)).returning();
        if (!used) throw new UserChangeError(EXPIRED);
        const [key] = await tx
            .insert(driverKey)
            .values({ uid: used.uid, userId, name })
            .onConflictDoNothing()
            .returning({ id: driverKey.id });
        if (!key) throw new UserChangeError("This key is already linked to an account.");
        await tx.insert(auditLog).values({
            actorId,
            action: "key.link",
            subjectId: userId,
            details: { name, key: masked(used.uid), kart: used.kartId },
        });
        await notifyWorker(tx, {
            type: "linked",
            kartId: used.kartId,
            signInId: used.signInId,
            name: owner.name,
        });
    });
}

/** Whoever is signed in with the key goes back to guest, also while driving. */
export async function unlinkKey(db: Db, actorId: string, keyId: string): Promise<void> {
    await db.transaction(async (tx) => {
        await lockDrives(tx);
        const [key] = await tx.select().from(driverKey).where(eq(driverKey.id, keyId));
        // The same answer for someone else's key as for one that does not exist.
        if (!key || !(await mayManageKeysOf(tx, actorId, key.userId))) {
            throw new UserChangeError("This key isn't linked any more.");
        }
        await endDrivesOf(tx, { keyId }, "KEY_UNLINKED");
        await tx.delete(driverKey).where(eq(driverKey.id, keyId));
        await tx.insert(auditLog).values({
            actorId,
            action: "key.unlink",
            subjectId: key.userId,
            details: { name: key.name, key: masked(key.uid) },
        });
    });
}

/** Never contains a whole identifier. */
export async function listKeys(db: Db, userId: string) {
    const keys = await db
        .select()
        .from(driverKey)
        .where(eq(driverKey.userId, userId))
        .orderBy(driverKey.linkedAt);
    return keys.map(({ id, name, uid, linkedAt }) => ({ id, name, key: masked(uid), linkedAt }));
}

const validCode = (code: string) =>
    and(eq(keyLinkCode.code, normalizeCode(code)), gt(keyLinkCode.expiresAt, new Date()));

/** Reads the actor inside the transaction, so that a change of their rights applies at once. */
async function mayManageKeysOf(tx: Tx, actorId: string, userId: string): Promise<boolean> {
    const [actor] = await tx.select().from(user).where(eq(user.id, actorId));
    if (!actor || actor.deactivatedAt) return false;
    return actorId === userId || actor.roles.includes("ADMIN");
}
