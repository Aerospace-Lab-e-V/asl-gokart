import React from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import {
    RowBadge,
    SettingsRadioRow,
    SettingsSection,
    Status,
    VersionBadge,
} from "@/components/settings/settings-list";
import { StepList, type StepState, UpdateConfirmation } from "@/components/settings/update-steps";
import { EcuDefinition, EcuPresence, FirmwareRelease } from "@/data/ecu/ecu-types";
import { formatDate } from "@/lib/releases";
import { cn } from "@/lib/utils";

/* The parts of the ECU Manager: the live status of a controller and the steps of a flash. */

/** "● Online · 192.168.1.21", "● Offline", or "Checking…" before the first status arrives. */
export const EcuStatusLine = ({ presence }: { presence: EcuPresence | undefined }) => {
    if (!presence) return <>Checking…</>;
    return (
        <span className="inline-flex items-center gap-2">
            <span
                className={cn(
                    "h-2.5 w-2.5 shrink-0 rounded-full",
                    presence.online ? "bg-green-500" : "bg-muted-foreground/40"
                )}
                aria-hidden
            />
            {presence.online ? `Online · ${presence.ip}` : "Offline"}
        </span>
    );
};

type ReleaseListProps = {
    releases: FirmwareRelease[] | null;
    error: string | null;
    cachedTags: string[];
    lastFlashed: string | undefined;
    selected: FirmwareRelease | null;
    onSelect: (release: FirmwareRelease) => void;
};

export const ReleaseList = ({
    releases,
    error,
    cachedTags,
    lastFlashed,
    selected,
    onSelect,
}: ReleaseListProps) => {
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
                <p className="text-muted-foreground text-xl">
                    No releases contain firmware for this controller
                </p>
            </Status>
        );
    }
    return (
        <SettingsSection title="Available releases" role="radiogroup">
            {releases.map((release) => (
                <SettingsRadioRow
                    key={release.tag}
                    title={release.tag}
                    description={formatDate(release.publishedAt)}
                    checked={selected?.tag === release.tag}
                    onSelect={() => onSelect(release)}
                >
                    {release.isPrerelease && (
                        <RowBadge className="border-yellow-500 text-yellow-500">
                            pre-release
                        </RowBadge>
                    )}
                    {cachedTags.includes(release.tag) && <RowBadge>downloaded</RowBadge>}
                    <VersionBadge tag={release.tag} currentVersion={lastFlashed} />
                </SettingsRadioRow>
            ))}
        </SettingsSection>
    );
};

type ConfirmStepProps = {
    definition: EcuDefinition;
    release: FirmwareRelease;
    lastFlashed: string | undefined;
};

export const ConfirmStep = ({ definition, release, lastFlashed }: ConfirmStepProps) => (
    <UpdateConfirmation
        title={`Flash the ${definition.displayName}`}
        from={lastFlashed}
        release={release}
    >
        The controller downloads the firmware from the headunit and restarts, so its functions drop
        out for a few seconds.{" "}
        <span className="font-semibold">Do not power off the kart while it flashes.</span>
    </UpdateConfirmation>
);

export enum FlashStep {
    Download,
    Send,
    EcuDownload,
    Reboot,
    Online,
}

/** A flash as the controller page shows it. */
export type FlashRun = {
    tag: string;
    /** The step in progress, the failed one with `error`, or Online once done. */
    step: FlashStep;
    /** The binary was already on the headunit, so the GitHub download was skipped. */
    cached: boolean;
    /** Set while the ECU downloads; undefined while waiting for it to start. */
    percent?: number;
    error?: string;
};

const STEP_TITLES: Record<FlashStep, string> = {
    [FlashStep.Download]: "Download from GitHub",
    [FlashStep.Send]: "Send the update to the ECU",
    [FlashStep.EcuDownload]: "ECU downloads the firmware",
    [FlashStep.Reboot]: "ECU writes it and restarts",
    [FlashStep.Online]: "Back online",
};

const stepDetail = (step: FlashStep, run: FlashRun, state: StepState): React.ReactNode => {
    if (step === FlashStep.Download && run.cached) return "Already on the headunit";
    if (state !== "active") return null;
    switch (step) {
        case FlashStep.EcuDownload:
            return run.percent === undefined ? "Waiting for the ECU to start…" : `${run.percent}%`;
        case FlashStep.Reboot:
            return "Usually takes a few seconds";
        default:
            return null;
    }
};

export const FlashSteps = ({ run }: { run: FlashRun }) => (
    <StepList
        titles={Object.values(STEP_TITLES)}
        // Being online again is a step that is done as soon as it is reached.
        current={run.step === FlashStep.Online && !run.error ? run.step + 1 : run.step}
        error={run.error}
        percent={run.step === FlashStep.EcuDownload ? run.percent : undefined}
        detail={(step, state) => stepDetail(step, run, state)}
    />
);

export const SuccessStep = ({ definition, tag }: { definition: EcuDefinition; tag: string }) => (
    <Status>
        <CheckCircle2 className="h-14 w-14 text-green-500" />
        <p className="text-2xl font-medium">{definition.displayName} is back online</p>
        <p className="text-muted-foreground text-lg">
            Running <span className="text-foreground font-mono">{tag}</span>
        </p>
    </Status>
);
