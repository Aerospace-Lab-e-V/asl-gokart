import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { refusable } from "~/server/api/refusable";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { linkKey, listKeys, unlinkKey } from "~/server/drivers/keys";

export const keysRouter = createTRPCRouter({
    /** Someone's keys are only shown to them and to admins (ADR-0003). */
    list: protectedProcedure.input(z.object({ userId: z.string() })).query(({ ctx, input }) => {
        if (input.userId !== ctx.viewer.id && !ctx.viewer.roles.includes("ADMIN")) {
            throw new TRPCError({ code: "FORBIDDEN" });
        }
        return listKeys(ctx.db, input.userId);
    }),

    link: protectedProcedure
        .input(
            z.object({
                code: z.string().max(32),
                userId: z.string(),
                name: z.string().trim().min(1).max(40),
            })
        )
        .mutation(({ ctx, input }) => refusable(linkKey(ctx.db, ctx.viewer.id, input))),

    unlink: protectedProcedure
        .input(z.object({ keyId: z.guid() }))
        .mutation(({ ctx, input }) => refusable(unlinkKey(ctx.db, ctx.viewer.id, input.keyId))),
});
