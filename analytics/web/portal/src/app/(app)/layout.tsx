import Link from "next/link";

import { Avatar } from "~/components/avatar";
import { requireViewer } from "~/server/auth/viewer";

import { SignOutButton } from "./sign-out-button";
import { ThemeToggle } from "./theme-toggle";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
    const viewer = await requireViewer();
    return (
        <>
            <header className="border-b">
                <div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-3">
                    <Link href="/" className="font-semibold">
                        Kart portal
                    </Link>
                    <nav aria-label="Main" className="flex gap-4 text-sm">
                        <Link href="/live" className="hover:underline">
                            Live
                        </Link>
                        <Link href="/drives" className="hover:underline">
                            Drives
                        </Link>
                        <Link href="/keys" className="hover:underline">
                            My keys
                        </Link>
                        {viewer.roles.includes("ADMIN") && (
                            <>
                                <Link href="/admin/users" className="hover:underline">
                                    Users
                                </Link>
                                <Link href="/admin/audit" className="hover:underline">
                                    Audit log
                                </Link>
                                <Link href="/admin/services" className="hover:underline">
                                    Services
                                </Link>
                            </>
                        )}
                    </nav>
                    <div className="ml-auto flex items-center gap-3 text-sm">
                        <Link
                            href={`/drivers/${viewer.id}`}
                            className="inline-flex items-center gap-2 hover:underline"
                        >
                            <Avatar
                                userId={viewer.id}
                                name={viewer.name}
                                picture={viewer.picture}
                            />
                            {viewer.name}
                        </Link>
                        <ThemeToggle />
                        <SignOutButton />
                    </div>
                </div>
            </header>
            <main className="mx-auto max-w-screen-2xl p-6">{children}</main>
        </>
    );
}
