import React from "react";
import { AlertTriangle, ArrowRight, Check, Loader2, X } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { RowBadge, VersionBadge } from "@/components/settings/settings-list";
import { cn } from "@/lib/utils";

/* What updating the app and flashing a zone controller have in common. */

type UpdateConfirmationProps = {
    title: string;
    /** Installed now; unknown when left out. */
    from: string | null | undefined;
    release: { tag: string; isPrerelease: boolean };
    /** What to expect and what not to do meanwhile. */
    children: React.ReactNode;
};

/** The version change in large type, readable while standing next to the kart. */
export const UpdateConfirmation = ({ title, from, release, children }: UpdateConfirmationProps) => (
    <div className="flex flex-1 flex-col justify-center gap-8">
        <div className="flex flex-col items-center gap-3">
            <p className="text-muted-foreground text-xl">{title}</p>
            <div className="flex items-center gap-5 font-mono text-4xl font-semibold">
                <span className={cn(!from && "text-muted-foreground")}>{from ?? "unknown"}</span>
                <ArrowRight className="text-muted-foreground h-8 w-8" aria-label="to" />
                <span>{release.tag}</span>
            </div>
            <div className="flex gap-3">
                {release.isPrerelease && (
                    <RowBadge className="border-yellow-500 text-yellow-500">pre-release</RowBadge>
                )}
                <VersionBadge tag={release.tag} currentVersion={from} />
            </div>
        </div>

        <div className="mx-auto flex max-w-3xl items-start gap-4 rounded-lg border border-yellow-500/40 bg-yellow-500/10 px-5 py-4">
            <AlertTriangle className="mt-0.5 h-7 w-7 shrink-0 text-yellow-500" />
            <p className="text-lg">{children}</p>
        </div>
    </div>
);

export type StepState = "done" | "active" | "failed" | "pending";

const StepMark = ({ state }: { state: StepState }) => (
    <span
        className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2",
            state === "done" && "border-green-500 bg-green-500 text-white",
            state === "active" && "border-primary",
            state === "failed" && "border-red-500 bg-red-500 text-white",
            state === "pending" && "border-muted-foreground/30"
        )}
        aria-hidden
    >
        {state === "done" && <Check className="h-6 w-6" strokeWidth={3} />}
        {state === "active" && <Loader2 className="h-6 w-6 animate-spin" />}
        {state === "failed" && <X className="h-6 w-6" strokeWidth={3} />}
    </span>
);

type StepListProps = {
    titles: string[];
    /** Index of the step in progress, or of the failed one with `error`. All are done past the last. */
    current: number;
    error?: string;
    /** Of the step in progress; undefined while unknown. */
    percent?: number;
    detail: (step: number, state: StepState) => React.ReactNode;
};

/** The steps of an update with their progress; the failed step carries the error. */
export const StepList = ({ titles, current, error, percent, detail }: StepListProps) => (
    <ol className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-5 py-4">
        {titles.map((title, step) => {
            const state: StepState =
                step < current ? "done" : step > current ? "pending" : error ? "failed" : "active";
            const text =
                state === "failed" ? <span className="text-red-500">{error}</span> : detail(step, state);
            return (
                <li key={title} className="flex items-start gap-5" aria-current={state === "active" ? "step" : undefined}>
                    <StepMark state={state} />
                    <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1.5">
                        <span className={cn("text-xl", state === "pending" && "text-muted-foreground")}>
                            {title}
                        </span>
                        {text && <span className="text-muted-foreground text-base break-words">{text}</span>}
                        {state === "active" && percent !== undefined && (
                            <Progress value={percent} className="h-3" />
                        )}
                    </div>
                </li>
            );
        })}
    </ol>
);
