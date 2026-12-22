import { createCallerFactory, createTRPCRouter } from "~/server/api/trpc";

import { adminRouter } from "./routers/admin";

export const appRouter = createTRPCRouter({
    admin: adminRouter,
});

export type AppRouter = typeof appRouter;

export const createCaller = createCallerFactory(appRouter);
