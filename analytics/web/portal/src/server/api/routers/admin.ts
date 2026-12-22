import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { adminProcedure, createTRPCRouter } from "~/server/api/trpc";
import { revokeBrokerLogins } from "~/server/live/broker-logins";
import {
    listAuditLog,
    listUsers,
    setActive,
    setRoles,
    UserChangeError,
} from "~/server/users/service";

const PAGE_SIZE = 50;

export const adminRouter = createTRPCRouter({
    users: adminProcedure.query(({ ctx }) => listUsers(ctx.db)),

    setRoles: adminProcedure
        .input(z.object({ userId: z.string(), roles: z.array(z.enum(["ENGINEER", "ADMIN"])) }))
        .mutation(({ ctx, input }) =>
            refusable(setRoles(ctx.db, ctx.viewer.id, input.userId, input.roles))
        ),

    setActive: adminProcedure
        .input(z.object({ userId: z.string(), active: z.boolean() }))
        .mutation(async ({ ctx, input }) => {
            await refusable(setActive(ctx.db, ctx.viewer.id, input.userId, input.active));
            if (!input.active) await revokeBrokerLogins(input.userId);
        }),

    auditLog: adminProcedure
        .input(z.object({ cursor: z.number().int().optional() }))
        .query(async ({ ctx, input }) => {
            const entries = await listAuditLog(ctx.db, { before: input.cursor, limit: PAGE_SIZE });
            return {
                entries,
                nextCursor: entries.length === PAGE_SIZE ? entries.at(-1)?.id : undefined,
            };
        }),
});

/** Passes the reason for a refused change on to the page; other errors stay on the server. */
async function refusable(change: Promise<void>): Promise<void> {
    try {
        await change;
    } catch (error) {
        if (error instanceof UserChangeError) {
            throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        }
        throw error;
    }
}
