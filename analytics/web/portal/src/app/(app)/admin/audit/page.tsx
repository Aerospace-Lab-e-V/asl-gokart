import type { Metadata } from "next";

import { requireViewer } from "~/server/auth/viewer";
import { api, HydrateClient } from "~/trpc/server";

import { AuditTable } from "./audit-table";

export const metadata: Metadata = { title: "Audit log" };

export default async function AuditPage() {
    await requireViewer("ADMIN");
    void api.admin.auditLog.prefetchInfinite({});
    return (
        <HydrateClient>
            <div className="space-y-6">
                <h1 className="text-2xl font-semibold">Audit log</h1>
                <AuditTable />
            </div>
        </HydrateClient>
    );
}
