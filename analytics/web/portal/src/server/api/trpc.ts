import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";

import { getViewer } from "~/server/auth/viewer";
import { db } from "~/server/db";
import type { Role } from "~/server/db/schema";

export const createTRPCContext = async (opts: { headers: Headers }) => ({
    db,
    viewer: await getViewer(opts.headers),
});

const t = initTRPC.context<typeof createTRPCContext>().create({ transformer: superjson });

export const createCallerFactory = t.createCallerFactory;
export const createTRPCRouter = t.router;

/** Everything needs a signed-in user; there is deliberately no public procedure. */
export const protectedProcedure = t.procedure.use(({ ctx, next }) => {
    if (!ctx.viewer) throw new TRPCError({ code: "UNAUTHORIZED" });
    return next({ ctx: { ...ctx, viewer: ctx.viewer } });
});

const withRole = (role: Role) =>
    protectedProcedure.use(({ ctx, next }) => {
        if (!ctx.viewer.roles.includes(role)) throw new TRPCError({ code: "FORBIDDEN" });
        return next();
    });

export const adminProcedure = withRole("ADMIN");
