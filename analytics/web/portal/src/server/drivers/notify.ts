import { sql } from "drizzle-orm";
import { z } from "zod";

import type { Tx } from "~/server/db";

/**
 * How the portal wakes its worker, the only one that talks to the karts (ADR-0005). A
 * notification is sent when the transaction commits, and lost while no worker listens: everything
 * that must not get lost is in the tables, which the worker reads when it starts.
 */
export const WORKER_CHANNEL = "portal_worker";

export const workerNotice = z.discriminatedUnion("type", [
    /** The kart's current driver has changed: publish it. */
    z.object({ type: z.literal("driver"), kartId: z.string() }),
    /** The key tapped with this sign-in request is linked now. */
    z.object({
        type: z.literal("linked"),
        kartId: z.string(),
        signInId: z.string(),
        name: z.string(),
    }),
]);
export type WorkerNotice = z.infer<typeof workerNotice>;

export async function notifyWorker(tx: Tx, notice: WorkerNotice): Promise<void> {
    await tx.execute(sql`SELECT pg_notify(${WORKER_CHANNEL}, ${JSON.stringify(notice)})`);
}
