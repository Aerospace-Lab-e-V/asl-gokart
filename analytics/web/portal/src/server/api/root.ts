import { createCallerFactory, createTRPCRouter } from "~/server/api/trpc";

import { adminRouter } from "./routers/admin";
import { drivesRouter } from "./routers/drives";
import { keysRouter } from "./routers/keys";
import { liveRouter } from "./routers/live";
import { profileRouter } from "./routers/profile";

export const appRouter = createTRPCRouter({
    admin: adminRouter,
    drives: drivesRouter,
    keys: keysRouter,
    live: liveRouter,
    profile: profileRouter,
});

export type AppRouter = typeof appRouter;

export const createCaller = createCallerFactory(appRouter);
