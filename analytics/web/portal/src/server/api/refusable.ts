import { TRPCError } from "@trpc/server";

import { UserChangeError } from "~/server/users/service";

/** Passes the reason for a refused change on to the page; other errors stay on the server. */
export async function refusable(change: Promise<void>): Promise<void> {
    try {
        await change;
    } catch (error) {
        if (error instanceof UserChangeError) {
            throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        }
        throw error;
    }
}
