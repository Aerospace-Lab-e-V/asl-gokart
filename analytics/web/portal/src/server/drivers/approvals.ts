import { eq, sql } from "drizzle-orm";

import type { Db } from "~/server/db";
import { auditLog, driverKey, user, type Role } from "~/server/db/schema";

import { lockDrives } from "./drives";

/** What a key can approve on the headunit, and the role it takes (ADR-0003). */
const NEEDS = { ENGINEERING_MODE: "ENGINEER" } as const satisfies Record<string, Role>;
export type ApprovableAction = keyof typeof NEEDS;

/** Who approved it, or `null` if this key may not. A repeated request gets the same answer. */
export async function approveWithKey(
    db: Db,
    request: { requestId: string; kartId: string; keyUid: string; action: ApprovableAction }
): Promise<{ name: string } | null> {
    const { requestId, kartId, keyUid, action } = request;
    return db.transaction(async (tx) => {
        await lockDrives(tx);
        const [owner] = await tx
            .select({
                id: user.id,
                name: user.name,
                roles: user.roles,
                deactivatedAt: user.deactivatedAt,
            })
            .from(driverKey)
            .innerJoin(user, eq(user.id, driverKey.userId))
            .where(eq(driverKey.uid, keyUid));
        if (!owner || owner.deactivatedAt || !owner.roles.includes(NEEDS[action])) return null;
        const [logged] = await tx
            .select({ id: auditLog.id })
            .from(auditLog)
            .where(sql`${auditLog.details}->>'request' = ${requestId}`)
            .limit(1);
        if (!logged) {
            await tx.insert(auditLog).values({
                actorId: owner.id,
                action: "kart.approve",
                details: { action, kart: kartId, request: requestId },
            });
        }
        return { name: owner.name };
    });
}
