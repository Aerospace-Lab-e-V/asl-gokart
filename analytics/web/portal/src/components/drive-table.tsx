"use client";

import Link from "next/link";

import { Avatar } from "~/components/avatar";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { formatLapTime } from "~/live/laps";
import { api } from "~/trpc/react";

/** Someone may be driving right now. */
const REFRESH_MS = 10_000;

/** Everyone's drives, or one driver's. */
export function DriveTable({ userId }: { userId?: string }) {
    const [data, query] = api.drives.list.useSuspenseInfiniteQuery(
        { userId },
        { getNextPageParam: (page) => page.nextCursor, refetchInterval: REFRESH_MS }
    );
    const drives = data.pages.flatMap((page) => page.drives);

    if (drives.length === 0) {
        return (
            <p className="text-muted-foreground">
                {userId ? "No drives yet." : "Nobody has signed in on a kart yet."}
            </p>
        );
    }
    return (
        <div className="space-y-4">
            <Table>
                <TableHeader>
                    <TableRow>
                        {!userId && <TableHead>Driver</TableHead>}
                        <TableHead>Kart</TableHead>
                        <TableHead>Start</TableHead>
                        <TableHead>Duration</TableHead>
                        <TableHead className="text-right">Laps</TableHead>
                        <TableHead className="text-right">Best lap</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {drives.map((drive) => (
                        <TableRow key={drive.id}>
                            {!userId && (
                                <TableCell className="font-medium">
                                    <Link
                                        href={`/drivers/${drive.driverId}`}
                                        className="flex w-fit items-center gap-2 underline-offset-4 hover:underline"
                                    >
                                        <Avatar
                                            userId={drive.driverId}
                                            name={drive.driver}
                                            picture={drive.picture}
                                        />
                                        {drive.driver}
                                    </Link>
                                </TableCell>
                            )}
                            <TableCell>{drive.kartId}</TableCell>
                            {/* The server renders in its own time zone; the browser's wins. */}
                            <TableCell suppressHydrationWarning>
                                {drive.startedAt.toLocaleString("en-GB")}
                            </TableCell>
                            <TableCell>
                                {drive.endedAt ? (
                                    duration(drive.endedAt.getTime() - drive.startedAt.getTime())
                                ) : (
                                    <Badge variant="secondary">Signed in now</Badge>
                                )}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{drive.laps}</TableCell>
                            <TableCell className="text-right tabular-nums">
                                {drive.bestLapMs === null ? "–" : formatLapTime(drive.bestLapMs)}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            {query.hasNextPage && (
                <Button
                    variant="outline"
                    disabled={query.isFetchingNextPage}
                    onClick={() => query.fetchNextPage()}
                >
                    Show older drives
                </Button>
            )}
        </div>
    );
}

function duration(ms: number): string {
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1) return "under 1 min";
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
