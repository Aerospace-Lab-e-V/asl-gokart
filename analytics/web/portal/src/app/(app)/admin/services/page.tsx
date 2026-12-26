import type { Metadata } from "next";

import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { requireViewer } from "~/server/auth/viewer";
import { api } from "~/trpc/server";

export const metadata: Metadata = { title: "Services" };

const COMMITS = "https://github.com/Aerospace-Lab-e-V/asl-gokart/commit";

export default async function ServicesPage() {
    await requireViewer("ADMIN");
    const services = await api.admin.services();
    return (
        <div className="space-y-6">
            <div className="space-y-1">
                <h1 className="text-2xl font-semibold">Services</h1>
                <p className="text-muted-foreground">The versions that are running right now.</p>
            </div>
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Service</TableHead>
                        <TableHead>Version</TableHead>
                        <TableHead>Commit</TableHead>
                        <TableHead>What it does</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {services.map(({ name, purpose, build }) => (
                        <TableRow key={name}>
                            <TableCell className="font-medium">{name}</TableCell>
                            <TableCell>
                                {build?.version ?? (
                                    <span className="text-destructive">Not reachable</span>
                                )}
                            </TableCell>
                            <TableCell>
                                {build?.commit && (
                                    <a
                                        href={`${COMMITS}/${build.commit}`}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="font-mono underline"
                                    >
                                        {build.commit.slice(0, 7)}
                                    </a>
                                )}
                            </TableCell>
                            <TableCell className="text-muted-foreground">{purpose}</TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </div>
    );
}
