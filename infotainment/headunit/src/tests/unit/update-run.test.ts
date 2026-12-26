/** @jest-environment node */
import fs from "fs";
import os from "os";
import path from "path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "headunit-update-run-"));

jest.mock("electron", () => ({ app: { getPath: () => process.env.TEST_TEMP } }));
jest.mock("electron-log/main", () => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() }));
jest.mock("@/helpers/ipc/updater/updater-github-releases", () => ({
    resolveAppRelease: async (tag: string) => ({ tag, downloadUrl: "https://github.com/deb", assetName: "headunit_1.0.0_amd64.deb" }),
}));
// Jest's process.env is a copy that child processes don't see, so the fake sudo is named by its path.
jest.mock("child_process", () => ({
    ...jest.requireActual("child_process"),
    execFile: (file: string, ...rest: unknown[]) =>
        jest.requireActual("child_process").execFile(`${process.env.TEST_TEMP}/${file}`, ...rest),
}));
jest.mock("@/main/https-get", () => ({ httpsGet: jest.fn() }));

import { Readable } from "stream";
import { httpsGet } from "@/main/https-get";
import { type UpdateRun, UpdateStep } from "@/data/updater/updater-types";

const deb = path.join(dir, "headunit-update", "headunit_1.0.0_amd64.deb");
const sudoCalls = path.join(dir, "calls");

/** A `sudo` that notes its arguments; `script` decides how it ends. */
const fakeSudo = (script: string) =>
    fs.writeFileSync(path.join(dir, "sudo"), `#!/bin/sh\nprintf "%s\\n" "$*" >> ${sudoCalls}\n${script}\n`, { mode: 0o755 });

const calls = () => fs.readFileSync(sudoCalls, "utf8").trim().split("\n");

/** Runs an update to its end, in a fresh module, and returns everything it reported. */
async function update() {
    let mod!: typeof import("@/helpers/ipc/updater/update-run");
    jest.isolateModules(() => {
        mod = require("@/helpers/ipc/updater/update-run");
    });
    const pushed: UpdateRun[] = [];
    await new Promise<void>((resolve) => {
        mod.startUpdate("v1.0.0", (run) => {
            pushed.push(run);
            if (run.error || run.step === UpdateStep.Done) resolve();
        });
        expect(() => mod.startUpdate("v1.0.0", () => {})).toThrow("already being installed");
    });
    return { pushed, steps: [...new Set(pushed.map((r) => r.step))], last: pushed[pushed.length - 1], mod };
}

beforeEach(() => {
    process.env.TEST_TEMP = dir;
    fs.rmSync(sudoCalls, { force: true });
    jest.mocked(httpsGet).mockImplementation(async () =>
        Object.assign(Readable.from([Buffer.alloc(50), Buffer.alloc(50)]), { headers: { "content-length": "100" } }) as never
    );
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test("reports the installation as its own step, before dpkg is done", async () => {
    fakeSudo("exit 0");
    const { pushed, steps, mod } = await update();
    expect(steps).toEqual([UpdateStep.Check, UpdateStep.Download, UpdateStep.Install, UpdateStep.Done]);
    expect(pushed).toContainEqual({ tag: "v1.0.0", step: UpdateStep.Download, percent: 50, downloadedBytes: 50, totalBytes: 100 });
    expect(calls()).toEqual([`-n -l dpkg -i ${deb}`, `-n dpkg -i ${deb}`]);
    // Kept, as the new version only runs after a restart.
    expect(mod.getUpdateRun()?.step).toBe(UpdateStep.Done);
    expect(fs.existsSync(deb)).toBe(false);
});

test("without passwordless sudo nothing is downloaded", async () => {
    fakeSudo("echo 'sudo: a password is required' >&2; exit 1");
    const { last, mod } = await update();
    expect(last).toMatchObject({ step: UpdateStep.Check, error: expect.stringContaining("without a password") });
    expect(httpsGet).not.toHaveBeenCalled();
    expect(mod.getUpdateRun()).toBeNull();
});

test("a failed dpkg ends the install step with its message and cleans up", async () => {
    fakeSudo('[ "$2" = -l ] && exit 0; echo "dpkg: broken archive" >&2; exit 1');
    const { last, mod } = await update();
    expect(last).toMatchObject({ step: UpdateStep.Install, error: "dpkg: broken archive" });
    expect(fs.existsSync(deb)).toBe(false);
    expect(mod.getUpdateRun()).toBeNull();
});

test("a failed download ends the download step", async () => {
    fakeSudo("exit 0");
    jest.mocked(httpsGet).mockRejectedValue(new Error("offline"));
    expect((await update()).last).toMatchObject({ step: UpdateStep.Download, error: "offline" });
});
