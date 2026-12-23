"use client";

import { Badge } from "~/components/ui/badge";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { cn } from "~/lib/utils";
import { counts, type LapCrossing, type VerdictName } from "~/live/decode";
import { useTick } from "~/live/hooks";
import { bestLap, formatLapTime, laps, type Lap } from "~/live/laps";

import { Panel } from "./panel";
import { Stat } from "./stat";

/** What the timing device decided, in words for the crew. */
const VERDICT_LABEL: Record<VerdictName, string> = {
    UNSPECIFIED: "Unknown",
    ACCEPTED: "Counted",
    ACCEPTED_UNVERIFIED: "Counted, position not checked",
    REJECTED_FAR: "Ignored, kart not at the line",
    REJECTED_SLOW: "Ignored, too slow for the kart",
    REJECTED_DUPLICATE: "Ignored, double trigger",
    REJECTED_KART_OFFLINE: "Ignored, kart offline",
    REJECTED_DIRECTION: "Ignored, wrong direction",
};

/** How many crossings the log lists, newest first. */
const LOG_LENGTH = 20;

/**
 * Lap times from the trackside light barrier: the running lap, last and best, every lap
 * of the session, and the crossings the barrier saw (including the ones it ignored).
 */
export function LapsView() {
    const now = useTick();
    const all = laps.laps();
    const best = bestLap(all);
    const last = all.at(-1) ?? null;
    const running = laps.running();
    const newest = laps.crossings.at(-1);

    if (!newest) {
        return (
            <div className="space-y-1 py-8 text-center">
                <h2 className="font-medium">No laps yet</h2>
                <p className="text-muted-foreground">
                    Laps appear here when the speedcamera&apos;s lap timer reports crossings for
                    this kart&apos;s session.
                </p>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Stat title={running ? `Lap ${running.number}` : "Running lap"}>
                    {running ? formatLapTime(now - running.startMs, 1) : "—"}
                </Stat>
                <Stat title="Last lap" detail={last && best ? delta(last, best) : undefined}>
                    {last ? formatLapTime(last.ms) : "—"}
                </Stat>
                <Stat title="Best lap" detail={best ? `lap ${best.number}` : undefined}>
                    {best ? formatLapTime(best.ms) : "—"}
                </Stat>
                <Stat title="Laps">{all.length}</Stat>
            </div>
            {!newest.clockSynced && (
                <p className="text-muted-foreground text-sm">
                    The timing device&apos;s clock is not synced: lap times are exact, but the
                    running lap clock and crossing times may be off.
                </p>
            )}
            <Panel title="Laps">
                {all.length === 0 ? (
                    <p className="text-muted-foreground">
                        The first lap ends at the next crossing.
                    </p>
                ) : (
                    <LapTable laps={all} best={best} />
                )}
            </Panel>
            <Panel title="Barrier crossings">
                <CrossingLog crossings={laps.crossings.slice(-LOG_LENGTH).reverse()} />
            </Panel>
        </div>
    );
}

function delta(lap: Lap, best: Lap): string {
    if (lap.number === best.number) return "best lap";
    return `+${formatLapTime(lap.ms - best.ms)} to best`;
}

const clockTime = (ms: number) => new Date(ms).toLocaleTimeString("en-GB");

function LapTable({ laps: all, best }: { laps: Lap[]; best: Lap | null }) {
    return (
        <Table className="tabular-nums">
            <TableHeader>
                <TableRow>
                    <TableHead>Lap</TableHead>
                    <TableHead className="text-right">Time</TableHead>
                    <TableHead className="text-right">To best</TableHead>
                    <TableHead className="text-right">Speed at line</TableHead>
                    <TableHead className="text-right">Finished</TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {all.toReversed().map((lap) => (
                    <TableRow key={lap.number}>
                        <TableCell>
                            {lap.number}
                            {lap.number === best?.number && (
                                <Badge variant="secondary" className="ml-2">
                                    best
                                </Badge>
                            )}
                        </TableCell>
                        <TableCell className="text-right font-medium">
                            {formatLapTime(lap.ms)}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-right">
                            {best && lap.number !== best.number
                                ? `+${formatLapTime(lap.ms - best.ms)}`
                                : "—"}
                        </TableCell>
                        <TableCell className="text-right">
                            {lap.speedAtEndKmh.toFixed(1)} km/h
                        </TableCell>
                        <TableCell className="text-muted-foreground text-right">
                            {clockTime(lap.endMs)}
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}

function CrossingLog({ crossings }: { crossings: LapCrossing[] }) {
    return (
        <ul className="divide-y text-sm">
            {crossings.map((c) => (
                <li
                    key={c.crossingId}
                    className={cn(
                        "flex flex-wrap gap-x-4 gap-y-0.5 py-1.5",
                        !counts(c.verdict) && "text-muted-foreground"
                    )}
                >
                    <span className="tabular-nums">{clockTime(c.tMs)}</span>
                    <span className="min-w-0 flex-1">{VERDICT_LABEL[c.verdict]}</span>
                    <span className="tabular-nums">{c.speedKmh.toFixed(1)} km/h</span>
                    <span className="w-28 text-right tabular-nums">
                        {c.distanceM === null ? "—" : `${c.distanceM.toFixed(0)} m from line`}
                    </span>
                </li>
            ))}
        </ul>
    );
}
