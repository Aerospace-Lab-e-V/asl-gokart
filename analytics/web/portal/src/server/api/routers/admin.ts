import { z } from "zod";

import { refusable } from "~/server/api/refusable";
import { adminProcedure, createTRPCRouter } from "~/server/api/trpc";
import { revokeBrokerLogins } from "~/server/live/broker-logins";
import { listServices } from "~/server/services/versions";
import { listAuditLog, listUsers, setActive, setRoles } from "~/server/users/service";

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

    services: adminProcedure.query(({ ctx }) => listServices(ctx.db)),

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
