import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../src/server/db/schema";

/** One connection for a command; needs only DATABASE_URL, not the app's whole configuration. */
export function connect() {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const conn = postgres(url, { max: 1, onnotice: () => {} });
    return { db: drizzle(conn, { schema }), close: () => conn.end() };
}
