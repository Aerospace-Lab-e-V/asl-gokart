import { desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Db, Tx } from "~/server/db";
import { auditLog, session, user, type Role } from "~/server/db/schema";
import { endDrivesOf, refreshKartsOf } from "~/server/drivers/drives";

/** A change that is refused, with a message for the person who tried it. */
export class UserChangeError extends Error {}

/** `DRIVER` comes with every account (ADR-0003) and cannot be taken away. */
export type AssignableRole = Exclude<Role, "DRIVER">;

export function listUsers(db: Db) {
    return db
        .select({
            id: user.id,
            name: user.name,
            email: user.email,
            roles: user.roles,
            deactivatedAt: user.deactivatedAt,
            createdAt: user.createdAt,
        })
        .from(user)
        .orderBy(user.name);
}

export async function setRoles(
    db: Db,
    actorId: string,
    userId: string,
    assigned: AssignableRole[]
): Promise<void> {
    await asAdmin(db, actorId, async (tx) => {
        const before = await lockUser(tx, userId);
        const roles: Role[] = [
            "DRIVER",
            ...(["ENGINEER", "ADMIN"] as const).filter((role) => assigned.includes(role)),
        ];
        if (sameRoles(before.roles, roles)) return;
        // Whoever makes the change stays admin, so there is always at least one.
        if (userId === actorId && !roles.includes("ADMIN")) {
            throw new UserChangeError("You can't remove your own admin role.");
        }
        await tx.update(user).set({ roles }).where(eq(user.id, userId));
        await tx.insert(auditLog).values({
            actorId,
            action: "user.roles",
            subjectId: userId,
            details: { from: before.roles, to: roles },
        });
        await refreshKartsOf(tx, userId);
    });
}

/** Deactivating also ends the user's sessions and signs them out of a kart. Their data stays (ADR-0003). */
export async function setActive(
    db: Db,
    actorId: string,
    userId: string,
    active: boolean
): Promise<void> {
    await asAdmin(db, actorId, async (tx) => {
        const before = await lockUser(tx, userId);
        if ((before.deactivatedAt === null) === active) return;
        if (userId === actorId) {
            throw new UserChangeError("You can't deactivate your own account.");
        }
        await tx
            .update(user)
            .set({ deactivatedAt: active ? null : new Date() })
            .where(eq(user.id, userId));
        if (!active) {
            await tx.delete(session).where(eq(session.userId, userId));
            await endDrivesOf(tx, { userId }, "DEACTIVATED");
        }
        await tx.insert(auditLog).values({
            actorId,
            action: active ? "user.reactivate" : "user.deactivate",
            subjectId: userId,
        });
    });
}

/** For the command on the server that sets the first admin. */
export async function makeAdmin(db: Db, email: string): Promise<{ name: string }> {
    return db.transaction(async (tx) => {
        await lockUserChanges(tx);
        const [found] = await tx
            .select()
            .from(user)
            .where(eq(sql`lower(${user.email})`, email.toLowerCase()));
        if (!found) throw new UserChangeError(`${email} has not signed in to the portal yet.`);
        if (found.deactivatedAt) throw new UserChangeError(`${email} is deactivated.`);
        if (!found.roles.includes("ADMIN")) {
            const roles: Role[] = [...found.roles, "ADMIN"];
            await tx.update(user).set({ roles }).where(eq(user.id, found.id));
            await tx.insert(auditLog).values({
                action: "user.roles",
                subjectId: found.id,
                details: { from: found.roles, to: roles },
            });
        }
        return { name: found.name };
    });
}

/** Newest first; `before` is the id of the last entry of the previous page. */
export function listAuditLog(db: Db, { before, limit }: { before?: number; limit: number }) {
    const actor = alias(user, "actor");
    const subject = alias(user, "subject");
    return db
        .select({
            id: auditLog.id,
            at: auditLog.at,
            action: auditLog.action,
            details: auditLog.details,
            actor: actor.name,
            subject: subject.name,
        })
        .from(auditLog)
        .leftJoin(actor, eq(actor.id, auditLog.actorId))
        .leftJoin(subject, eq(subject.id, auditLog.subjectId))
        .where(before === undefined ? undefined : sql`${auditLog.id} < ${before}`)
        .orderBy(desc(auditLog.id))
        .limit(limit);
}

/**
 * Runs a change while nobody else can change users, and checks the actor's rights inside it.
 * Otherwise two admins could remove each other at the same moment and leave none.
 */
async function asAdmin(db: Db, actorId: string, change: (tx: Tx) => Promise<void>): Promise<void> {
    await db.transaction(async (tx) => {
        await lockUserChanges(tx);
        const [actor] = await tx.select().from(user).where(eq(user.id, actorId));
        if (!actor || actor.deactivatedAt || !actor.roles.includes("ADMIN")) {
            throw new UserChangeError("Only admins can do this.");
        }
        await change(tx);
    });
}

const lockUserChanges = (tx: Tx) =>
    tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('portal.user_changes'))`);

async function lockUser(tx: Tx, userId: string) {
    const [found] = await tx.select().from(user).where(eq(user.id, userId)).for("update");
    if (!found) throw new UserChangeError("This user doesn't exist.");
    return found;
}

const sameRoles = (a: Role[], b: Role[]) =>
    a.length === b.length && a.every((role) => b.includes(role));
