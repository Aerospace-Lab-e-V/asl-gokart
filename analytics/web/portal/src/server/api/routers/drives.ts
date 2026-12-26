import { z } from "zod";

import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { listDrives } from "~/server/drivers/drives";

const PAGE_SIZE = 50;

export const drivesRouter = createTRPCRouter({
    /** Everyone signed in may see who drove (ADR-0003). */
    list: protectedProcedure
        .input(z.object({ cursor: z.date().optional(), userId: z.string().optional() }))
        .query(async ({ ctx, input }) => {
            const drives = await listDrives(ctx.db, {
                before: input.cursor,
                userId: input.userId,
                limit: PAGE_SIZE,
            });
            return {
                drives,
                nextCursor: drives.length === PAGE_SIZE ? drives.at(-1)?.startedAt : undefined,
            };
        }),
});
