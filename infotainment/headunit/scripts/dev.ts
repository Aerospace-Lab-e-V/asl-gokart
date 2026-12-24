/*
 * `bun run start`: the headunit with a simulated kart, and next to it the real kart-agent.
 *
 * The app starts right away. kart-agent (Rust, analytics/crates/kart-agent) is built in the background and
 * the headunit connects to it once it runs; without a Rust toolchain only the agent's features are missing.
 * Both see the same simulated kart (src/main/dev/mock-kart.ts).
 */
import { existsSync } from "node:fs";
import path from "node:path";

const HEADUNIT = path.resolve(import.meta.dir, "..");
const ANALYTICS = path.resolve(HEADUNIT, "../../analytics");
const SERO_HEADER = path.join(ANALYTICS, "crates/sero-sys/vendor/sero/include/sero.hpp");
/** Agent state (session log, settings from the Telemetry page). Not in here: Vite watches this folder. */
const STATE = path.join(ANALYTICS, "target/dev-headunit");
const AGENT_URL = "http://127.0.0.1:7411";

const say = (message: string) => console.log(`\x1b[36m[dev]\x1b[0m ${message}`);

const children: Bun.Subprocess[] = [];
let stopping = false;

/** Runs to the end and returns whether it worked. Prints the output only if it did not. */
async function run(...cmd: string[]): Promise<boolean> {
    const child = Bun.spawn(cmd, { cwd: ANALYTICS, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    children.push(child);
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0 && !stopping) console.error(out + err);
    return code === 0;
}

async function prefixLines(name: string, stream: ReadableStream<Uint8Array>): Promise<void> {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of stream) {
        const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) console.log(`\x1b[35m[${name}]\x1b[0m ${line}`);
    }
}

/** Starts a background process that ends with this one, even if this one is killed. */
function start(name: string, ...cmd: string[]): void {
    const tied = Bun.which("setpriv") ? ["setpriv", "--pdeathsig", "TERM", ...cmd] : cmd;
    const child = Bun.spawn(tied, { cwd: ANALYTICS, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    children.push(child);
    void prefixLines(name, child.stdout);
    void prefixLines(name, child.stderr);
    void child.exited.then((code) => {
        if (!stopping) say(`${name} stopped (exit code ${code}). Restart \`bun run start\` to get it back.`);
    });
}

async function agentIsRunning(): Promise<boolean> {
    try {
        await fetch(`${AGENT_URL}/v1/health`, { signal: AbortSignal.timeout(1000) });
        return true;
    } catch {
        return false;
    }
}

async function startAgent(): Promise<void> {
    if (await agentIsRunning()) {
        say(`Using the kart-agent that already runs at ${AGENT_URL}. It may not see the simulated kart.`);
        return;
    }
    const without = "The headunit runs without kart-agent: no Telemetry page, driver sign-in or uplink.";
    if (!Bun.which("cargo")) {
        say(`${without} To get it, install Rust (https://rustup.rs) and a C++ compiler.`);
        return;
    }
    if (!existsSync(SERO_HEADER)) {
        say("Fetching the sero submodule...");
        if (!(await run("git", "submodule", "update", "--init", "crates/sero-sys/vendor/sero"))) {
            say(`${without} The submodule could not be fetched, see above.`);
            return;
        }
    }
    say("Building kart-agent (the first time takes a few minutes)...");
    if (!(await run("cargo", "build", "--locked", "-p", "kart-agent", "--bin", "kart-agent", "--example", "dev-portal"))) {
        if (!stopping) say(`${without} It did not build, see above. It needs a current Rust (\`rustup update\`) and a C++ compiler.`);
        return;
    }
    if (stopping) return;
    const cargoRun = ["cargo", "run", "--quiet", "--locked", "-p", "kart-agent"];
    start("portal", ...cargoRun, "--example", "dev-portal");
    start(
        "agent",
        ...cargoRun,
        ...["--bin", "kart-agent", "--", "--simulated-keys"],
        ...["--config-dir", path.join(ANALYTICS, "crates/kart-agent/dev/headunit")],
        ...["--state-dir", path.join(STATE, "state"), "--runtime-dir", path.join(STATE, "run")]
    );
    say("kart-agent is starting.");
}

say("Simulated kart. For the car network use `bun run start:kart`.");
say("In the window, Alt shows the Kart menu: Ctrl+P parks the kart, Ctrl+1 to Ctrl+4 tap a driver's key.");

// Extra arguments go to Electron, e.g. `bun run start --remote-debugging-port=9333`.
const app = Bun.spawn(["electron-forge", "start", "--", ...process.argv.slice(2)], {
    cwd: HEADUNIT,
    env: { ...process.env, HEADUNIT_MOCK: "1" },
    stdio: ["inherit", "inherit", "inherit"],
});
// Ctrl-C reaches every process of the terminal's group; this one waits for the app and then cleans up.
let interrupted = false;
process.on("SIGINT", () => (interrupted = true));
process.on("SIGTERM", () => app.kill());

void startAgent();
const code = await app.exited;
stopping = true;
// The agent before its broker, so that it can say goodbye.
for (const child of children.reverse()) {
    child.kill();
    await child.exited;
}
process.exit(interrupted ? 0 : code);
