import Link from "next/link";

import { requireViewer } from "~/server/auth/viewer";

import { SignOutButton } from "./sign-out-button";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
    const viewer = await requireViewer();
    return (
        <>
            <header className="border-b">
                <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-3">
                    <Link href="/" className="font-semibold">
                        Kart portal
                    </Link>
                    {viewer.roles.includes("ADMIN") && (
                        <nav aria-label="Administration" className="flex gap-4 text-sm">
                            <Link href="/admin/users" className="hover:underline">
                                Users
                            </Link>
                            <Link href="/admin/audit" className="hover:underline">
                                Audit log
                            </Link>
                        </nav>
                    )}
                    <div className="ml-auto flex items-center gap-3 text-sm">
                        <span>{viewer.name}</span>
                        <SignOutButton />
                    </div>
                </div>
            </header>
            <main className="mx-auto max-w-6xl p-6">{children}</main>
        </>
    );
}
