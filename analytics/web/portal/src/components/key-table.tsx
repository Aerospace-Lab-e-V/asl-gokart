"use client";

import { toast } from "sonner";

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "~/components/ui/alert-dialog";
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

export function KeyTable({ userId }: { userId: string }) {
    const [keys] = api.keys.list.useSuspenseQuery({ userId });
    const utils = api.useUtils();
    const unlink = api.keys.unlink.useMutation({
        onError: (error) => toast.error(error.message),
        onSettled: () => utils.keys.list.invalidate(),
    });

    if (keys.length === 0) return <p className="text-muted-foreground">No keys yet.</p>;
    return (
        <Table>
            <TableHeader>
                <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Ends with</TableHead>
                    <TableHead>Linked</TableHead>
                    <TableHead>
                        <span className="sr-only">Unlink</span>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {keys.map((key) => (
                    <TableRow key={key.id}>
                        <TableCell className="font-medium">{key.name}</TableCell>
                        <TableCell className="font-mono">{key.key}</TableCell>
                        {/* The server renders in its own time zone; the browser's wins. */}
                        <TableCell suppressHydrationWarning>
                            {key.linkedAt.toLocaleDateString("en-GB")}
                        </TableCell>
                        <TableCell className="text-right">
                            <AlertDialog>
                                <AlertDialogTrigger asChild>
                                    <Button variant="outline" size="sm" disabled={unlink.isPending}>
                                        Unlink
                                    </Button>
                                </AlertDialogTrigger>
                                <AlertDialogContent>
                                    <AlertDialogHeader>
                                        <AlertDialogTitle>Unlink {key.name}?</AlertDialogTitle>
                                        <AlertDialogDescription>
                                            It no longer signs anyone in. A kart that is being
                                            driven with it goes back to guest right away. Past
                                            drives stay.
                                        </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                                        <AlertDialogAction
                                            onClick={() => unlink.mutate({ keyId: key.id })}
                                        >
                                            Unlink
                                        </AlertDialogAction>
                                    </AlertDialogFooter>
                                </AlertDialogContent>
                            </AlertDialog>
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}
