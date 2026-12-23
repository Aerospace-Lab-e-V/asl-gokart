import { createCallerFactory, createTRPCRouter } from "~/server/api/trpc";

import { adminRouter } from "./routers/admin";
import { drivesRouter } from "./routers/drives";
import { keysRouter } from "./routers/keys";
import { liveRouter } from "./routers/live";

export const appRouter = createTRPCRouter({
    admin: adminRouter,
    drives: drivesRouter,
    keys: keysRouter,
    live: liveRouter,
});

export type AppRouter = typeof appRouter;

export const createCaller = createCallerFactory(appRouter);
