import { sql } from "drizzle-orm";

import { db } from "~/server/db";

export const dynamic = "force-dynamic";

/** For the container's health check: the server runs and reaches its database. */
export async function GET() {
    try {
        await db.execute(sql`SELECT 1`);
        return new Response("ok");
    } catch (error) {
        console.error("health check:", error);
        return new Response("database unavailable", { status: 503 });
    }
}
