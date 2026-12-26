// The portal's worker (ADR-0005): signs drivers in on the karts. One long-running process with
// one MQTT connection, next to the web server. Bundled to worker.mjs in the image.
import { rmSync, writeFileSync } from "node:fs";

import { drizzle } from "drizzle-orm/postgres-js";
import mqtt from "mqtt";
import postgres from "postgres";
import { z } from "zod";

import { applicationName } from "~/lib/build";
import * as schema from "~/server/db/schema";
import { WORKER_CHANNEL, workerNotice } from "~/server/drivers/notify";

import { DRIVER_TOPICS, Karts } from "./karts";

const env = z
    .object({
        DATABASE_URL: z.url(),
        /** With the login of the broker user `portal-worker` (crates/enroll). */
        MQTT_URL: z.url(),
        /** Link codes lead there. */
        PORTAL_URL: z.url().transform((url) => url.replace(/\/$/, "")),
        /** Exists while the worker can serve the karts, for the container's health check. */
        WORKER_READY_FILE: z.string().optional(),
        APP_VERSION: z.string().optional(),
        APP_COMMIT: z.string().optional(),
    })
    .parse(process.env);

/** After a failed change; publishing everything makes the karts report their state again. */
const RECOVER_MS = 5000;
const PUBLISH_TIMEOUT_MS = 5000;

const sql = postgres(env.DATABASE_URL, {
    max: 2,
    onnotice: () => {},
    connection: {
        application_name: applicationName("portal-worker", env.APP_VERSION, env.APP_COMMIT),
    },
});
// A clean session: a tap from before a restart must not sign anyone in minutes later.
const client = mqtt.connect(env.MQTT_URL, {
    clientId: "portal-worker",
    clean: true,
    protocolVersion: 5,
    reconnectPeriod: 2000,
    // On the first start, and with a new password, enroll may set up our login only after us.
    reconnectOnConnackError: true,
});
const karts = new Karts(
    drizzle(sql, { schema }),
    async (topic, payload, { retain }) => {
        if (!client.connected) return;
        // Without an answer the connection is gone; don't let everything else wait for it.
        const timeout = AbortSignal.timeout(PUBLISH_TIMEOUT_MS);
        await Promise.race([
            client.publishAsync(topic, Buffer.from(payload), { qos: 1, retain }),
            new Promise<never>((_, reject) => {
                timeout.addEventListener("abort", () => reject(new Error("no answer")));
            }),
        ]);
    },
    env.PORTAL_URL
);

let queue = Promise.resolve();
let recovery: NodeJS.Timeout | undefined;

/** One after the other, so that a kart's messages take effect in order. */
function run(what: string, job: () => Promise<void>): void {
    queue = queue.then(job).catch((error: unknown) => {
        // Only the message: some errors carry the query's parameters, and with them a key.
        console.error(`${what} failed: ${describe(error)}`);
        recovery ??= setTimeout(() => {
            recovery = undefined;
            run("recovering", () => karts.publishAll());
        }, RECOVER_MS);
    });
}

function describe(error: unknown): string {
    if (error instanceof z.ZodError) return "unexpected content";
    // Drizzle wraps the driver's error and puts the parameters into its own message.
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    return cause instanceof Error ? cause.message : String(cause);
}

// Left over if this container's last process crashed.
if (env.WORKER_READY_FILE) rmSync(env.WORKER_READY_FILE, { force: true });

client.on("connect", () => {
    void (async () => {
        try {
            // Throws if the broker refuses it.
            await client.subscribeAsync(DRIVER_TOPICS, { qos: 1 });
            console.log("connected to the broker");
            if (env.WORKER_READY_FILE) writeFileSync(env.WORKER_READY_FILE, "");
            run("publishing all drivers", () => karts.publishAll());
        } catch (error) {
            console.error(`subscribing failed: ${describe(error)}`);
            setTimeout(() => client.reconnect(), RECOVER_MS);
        }
    })();
});
client.on("close", () => {
    if (env.WORKER_READY_FILE) rmSync(env.WORKER_READY_FILE, { force: true });
});
client.on("error", (error) => console.error(`broker: ${describe(error)}`));
client.on("message", (topic, payload) =>
    run(`message on ${topic}`, () => karts.onMessage(topic, payload))
);

await sql.listen(
    WORKER_CHANNEL,
    (payload) =>
        run("notification", async () => karts.onNotice(workerNotice.parse(JSON.parse(payload)))),
    // Also after a lost connection: notifications in between are gone.
    () => run("publishing all drivers", () => karts.publishAll())
);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
        void (async () => {
            await queue;
            await client.endAsync();
            await sql.end({ timeout: 5 });
            process.exit(0);
        })();
    });
}
