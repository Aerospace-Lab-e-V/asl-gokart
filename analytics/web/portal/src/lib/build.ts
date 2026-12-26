/** What a running service was built from. */
export interface Build {
    version: string;
    /** Shortened or in full; null in local builds. */
    commit: string | null;
}

/** `version` and `commit` are empty in local builds. */
export const toBuild = (version?: string | null, commit?: string | null): Build => ({
    version: version || "dev",
    commit: commit && /^[0-9a-f]{7,40}$/.test(commit) ? commit : null,
});

/**
 * The name a service gives its database connections, by which the portal knows that it runs and
 * in which version. ingest does the same (crates/ingest/src/main.rs). Postgres cuts names off at
 * 63 bytes, hence the short commit.
 */
export const applicationName = (service: string, version?: string, commit?: string): string => {
    const build = toBuild(version, commit);
    return `${service}/${build.version}/${build.commit?.slice(0, 12) ?? ""}`;
};

export function parseApplicationName(name: string): { service: string; build: Build } {
    const [service = "", version, commit] = name.split("/");
    return { service, build: toBuild(version, commit) };
}
