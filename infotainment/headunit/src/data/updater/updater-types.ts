export interface AppRelease {
    tag: string;
    version: string;
    publishedAt: string;
    downloadUrl: string;
    assetName: string;
    assetSize: number;
    isPrerelease: boolean;
}

export enum UpdateStep {
    Check,
    Download,
    Install,
    /** Installed; the new version runs after a restart. */
    Done,
}

/** An update as main reports it at every change. */
export interface UpdateRun {
    tag: string;
    /** The step in progress, or the failed one with `error`. */
    step: UpdateStep;
    /** While downloading, and only if the server said how large the file is. */
    percent?: number;
    downloadedBytes?: number;
    totalBytes?: number;
    error?: string;
}
