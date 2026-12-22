import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { WINDOWS_MIN } from "~/live/presets";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import { createBrokerLogin, renewBrokerLogin } from "~/server/live/broker-logins";
import { lapCrossings, recentSamples } from "~/server/live/history";

const kartSession = z.object({ kartId: z.string().max(64), sessionId: z.guid() });

export const liveRouter = createTRPCRouter({
    /** A broker login for one open page. */
    createLogin: protectedProcedure.mutation(({ ctx }) => createBrokerLogin(ctx.viewer.id)),

    /** `NOT_FOUND`: the login has ended, ask for a new one. */
    renewLogin: protectedProcedure
        .input(z.object({ username: z.string().max(64) }))
        .mutation(async ({ ctx, input }) => {
            if (!(await renewBrokerLogin(ctx.viewer.id, input.username))) {
                throw new TRPCError({ code: "NOT_FOUND" });
            }
        }),

    /** Seed for the charts; live data from the broker takes over from there. */
    samples: protectedProcedure
        .input(kartSession.extend({ minutes: z.literal(WINDOWS_MIN) }))
        .query(({ ctx, input }) => recentSamples(ctx.db, input)),

    laps: protectedProcedure
        .input(kartSession)
        .query(({ ctx, input }) => lapCrossings(ctx.db, input)),
});
