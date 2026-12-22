// Applies drizzle/ to the database. Runs before the server starts (Dockerfile).
import { migrate } from "drizzle-orm/postgres-js/migrator";

import { connect } from "./connect";

const { db, close } = connect();
await migrate(db, { migrationsFolder: "drizzle", migrationsSchema: "portal" });
await close();
console.log("portal: database is up to date");
