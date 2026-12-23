import type { Metadata } from "next";
import Link from "next/link";

import { normalizeCode } from "~/lib/link-code";
import { requireViewer } from "~/server/auth/viewer";
import { db } from "~/server/db";
import { findLinkCode } from "~/server/drivers/keys";
import { listUsers } from "~/server/users/service";

import { LinkForm } from "./link-form";

export const metadata: Metadata = { title: "Link a key" };

export default async function LinkPage({ params }: { params: Promise<{ code: string }> }) {
    const code = normalizeCode((await params).code);
    const viewer = await requireViewer(undefined, `/link/${code}`);
    const found = await findLinkCode(db, code);
    if (!found) {
        return (
            <div className="space-y-2">
                <h1 className="text-2xl font-semibold">This code isn&apos;t valid</h1>
                <p className="text-muted-foreground">
                    Codes last 10 minutes and work once. Tap the key on the kart again to get a new
                    one, or{" "}
                    <Link href="/link" className="underline underline-offset-4">
                        type the code
                    </Link>
                    .
                </p>
            </div>
        );
    }
    const others = viewer.roles.includes("ADMIN")
        ? (await listUsers(db)).filter((u) => !u.deactivatedAt && u.id !== viewer.id)
        : [];
    return (
        <LinkForm
            code={code}
            kartId={found.kartId}
            viewer={{ id: viewer.id, name: viewer.name }}
            others={others.map(({ id, name, email }) => ({ id, name, email }))}
        />
    );
}
