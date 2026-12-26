import { z } from "zod";

import { refusable } from "~/server/api/refusable";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { renderPicture } from "~/server/drivers/picture";
import { setNickname, setPicture } from "~/server/drivers/profile";

/** Everyone changes their own profile only, so nothing here takes a user. */
export const profileRouter = createTRPCRouter({
    setNickname: protectedProcedure
        .input(z.object({ nickname: z.string().max(30) }))
        .mutation(({ ctx, input }) =>
            refusable(setNickname(ctx.db, ctx.viewer.id, input.nickname))
        ),

    /** 512 x 512 JPEG from the browser, which keeps it well below the proxies' limit of 1 MB. */
    setPicture: protectedProcedure
        .input(z.object({ jpeg: z.base64().min(8).max(700_000) }))
        .mutation(({ ctx, input }) =>
            refusable(
                renderPicture(Buffer.from(input.jpeg, "base64")).then((picture) =>
                    setPicture(ctx.db, ctx.viewer.id, picture)
                )
            )
        ),

    removePicture: protectedProcedure.mutation(({ ctx }) =>
        setPicture(ctx.db, ctx.viewer.id, null)
    ),
});
