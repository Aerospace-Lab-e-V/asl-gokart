"use client";

import { Button } from "~/components/ui/button";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { api } from "~/trpc/react";

import { describeChange } from "./describe-change";

export function AuditTable() {
    const [data, query] = api.admin.auditLog.useSuspenseInfiniteQuery(
        {},
        { getNextPageParam: (page) => page.nextCursor }
    );
    const entries = data.pages.flatMap((page) => page.entries);

    if (entries.length === 0) {
        return <p className="text-muted-foreground">Nothing has been changed yet.</p>;
    }
    return (
        <div className="space-y-4">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>When</TableHead>
                        <TableHead>Who</TableHead>
                        <TableHead>User</TableHead>
                        <TableHead>Change</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {entries.map((entry) => (
                        <TableRow key={entry.id}>
                            {/* The server renders in its own time zone; the browser's wins. */}
                            <TableCell suppressHydrationWarning>
                                {entry.at.toLocaleString("en-GB")}
                            </TableCell>
                            <TableCell>{entry.actor ?? "Command on the server"}</TableCell>
                            <TableCell>{entry.subject}</TableCell>
                            <TableCell>{describeChange(entry.action, entry.details)}</TableCell>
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
                    Show older entries
                </Button>
            )}
        </div>
    );
}
