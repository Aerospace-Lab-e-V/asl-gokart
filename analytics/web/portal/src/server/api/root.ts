import { createCallerFactory, createTRPCRouter } from "~/server/api/trpc";

import { adminRouter } from "./routers/admin";
import { liveRouter } from "./routers/live";

export const appRouter = createTRPCRouter({
    admin: adminRouter,
    live: liveRouter,
});

export type AppRouter = typeof appRouter;

export const createCaller = createCallerFactory(appRouter);
