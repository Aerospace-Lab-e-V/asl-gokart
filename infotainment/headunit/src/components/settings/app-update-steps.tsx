import React from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { RowBadge, SettingsRadioRow, SettingsSection, Status, VersionBadge } from "@/components/settings/settings-list";
import { StepList, UpdateConfirmation } from "@/components/settings/update-steps";
import { type AppRelease, type UpdateRun, UpdateStep } from "@/data/updater/updater-types";
import { formatDate, previousStable } from "@/lib/releases";

/* The parts of the App update page. */

export const formatBytes = (bytes: number): string => {
    if (bytes === 0) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

type ReleaseListProps = {
    releases: AppRelease[] | null;
    error: string | null;
    currentVersion: string | null;
    selected: AppRelease | null;
    onSelect: (release: AppRelease) => void;
};

export const ReleaseList = ({ releases, error, currentVersion, selected, onSelect }: ReleaseListProps) => {
    if (error) {
        return (
            <Status>
                <XCircle className="h-14 w-14 text-red-500" />
                <p className="text-2xl font-medium">Could not fetch the releases</p>
                <p className="text-muted-foreground text-lg">{error}</p>
            </Status>
        );
    }
    if (!releases) {
        return (
            <Status>
                <Loader2 className="text-muted-foreground h-10 w-10 animate-spin" />
                <p className="text-muted-foreground text-xl">Fetching releases…</p>
            </Status>
        );
    }
    if (releases.length === 0) {
        return (
            <Status>
                <p className="text-muted-foreground text-xl">No releases found for this architecture</p>
            </Status>
        );
    }
    const rollback = previousStable(releases, currentVersion);
    return (
        <SettingsSection title="Available releases" role="radiogroup">
            {releases.map((release) => (
                <SettingsRadioRow
                    key={release.tag}
                    title={release.tag}
                    description={`${formatDate(release.publishedAt)} · ${formatBytes(release.assetSize)}`}
                    checked={selected?.tag === release.tag}
                    onSelect={() => onSelect(release)}
                >
                    {release.isPrerelease && <RowBadge className="border-yellow-500 text-yellow-500">pre-release</RowBadge>}
                    {release === rollback && <RowBadge className="border-sky-500 text-sky-500">previous stable</RowBadge>}
                    <VersionBadge tag={release.tag} currentVersion={currentVersion} />
                </SettingsRadioRow>
            ))}
        </SettingsSection>
    );
};

export const ConfirmStep = ({ release, currentVersion }: { release: AppRelease; currentVersion: string | null }) => (
    <UpdateConfirmation title="Update the headunit" from={currentVersion && `v${currentVersion}`} release={release}>
        The headunit downloads {formatBytes(release.assetSize)} and installs the package. The new version runs after a
        restart of the app. <span className="font-semibold">Do not power off the kart while it installs.</span>
    </UpdateConfirmation>
);

const STEP_TITLES = {
    [UpdateStep.Check]: "Check that it can be installed",
    [UpdateStep.Download]: "Download from GitHub",
    [UpdateStep.Install]: "Install the package",
};

const stepDetail = (step: number, { percent, downloadedBytes = 0, totalBytes = 0 }: UpdateRun) => {
    if (step === UpdateStep.Install) return "Do not power off the kart";
    if (step !== UpdateStep.Download || percent === undefined) return null;
    return `${percent}% · ${formatBytes(downloadedBytes)} of ${formatBytes(totalBytes)}`;
};

/** The steps of an update with their progress; the failed step carries the error. */
export const UpdateSteps = ({ run }: { run: UpdateRun }) => (
    <StepList
        titles={Object.values(STEP_TITLES)}
        current={run.step}
        error={run.error}
        percent={run.percent}
        detail={(step, state) => state === "active" && stepDetail(step, run)}
    />
);

export const SuccessStep = ({ tag }: { tag: string }) => (
    <Status>
        <CheckCircle2 className="h-14 w-14 text-green-500" />
        <p className="text-2xl font-medium">Installation complete</p>
        <p className="text-muted-foreground text-lg">
            Restart the app to run <span className="text-foreground font-mono">{tag}</span>
        </p>
    </Status>
);
