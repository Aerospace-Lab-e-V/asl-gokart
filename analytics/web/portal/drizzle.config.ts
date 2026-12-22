import type { Config } from "drizzle-kit";

export default {
    schema: "./src/server/db/schema.ts",
    out: "./drizzle",
    dialect: "postgresql",
    // The telemetry tables in `public` belong to ingest's migrations.
    schemaFilter: ["portal"],
} satisfies Config;
