import { expect, it } from "vitest";

import { applicationName, parseApplicationName } from "./build";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

it("carries version and commit in a name that Postgres does not cut off", () => {
    const name = applicationName("portal-worker", "10.20.30-rc.10", COMMIT);
    expect(name.length).toBeLessThan(64);
    expect(parseApplicationName(name)).toEqual({
        service: "portal-worker",
        build: { version: "10.20.30-rc.10", commit: "0123456789ab" },
    });
});

it("marks local builds", () => {
    expect(parseApplicationName(applicationName("portal-worker"))).toEqual({
        service: "portal-worker",
        build: { version: "dev", commit: null },
    });
});
