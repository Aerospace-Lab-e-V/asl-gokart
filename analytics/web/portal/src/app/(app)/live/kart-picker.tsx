"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useLive } from "~/live/hooks";

import { StatusDot } from "./status-dot";

// Jump straight to the kart when exactly one is online, but only on the first visit:
// coming back here must show the list.
let autoPicked = false;
function claimAutoPick(): boolean {
    if (autoPicked) return false;
    autoPicked = true;
    return true;
}

export function KartPicker() {
    const { broker, karts } = useLive();
    const router = useRouter();
    const entries = [...karts].sort(([a], [b]) => a.localeCompare(b));
    const online = entries.filter(([, status]) => status.online);
    const onlyOnline = online.length === 1 ? online[0]![0] : null;

    useEffect(() => {
        if (!onlyOnline || !claimAutoPick()) return;
        router.push(`/live/${encodeURIComponent(onlyOnline)}`);
    }, [onlyOnline, router]);

    return (
        <div className="max-w-xl space-y-6">
            <h1 className="text-2xl font-semibold">Live</h1>
            {entries.length > 0 ? (
                <ul className="divide-y rounded-lg border">
                    {entries.map(([kartId, status]) => (
                        <li key={kartId}>
                            <Link
                                href={`/live/${encodeURIComponent(kartId)}`}
                                className="hover:bg-muted flex items-center gap-3 px-4 py-3"
                            >
                                <StatusDot on={status.online} />
                                <span className="font-medium">{kartId}</span>
                                <span className="text-muted-foreground ml-auto text-sm">
                                    {status.online ? "Online" : "Offline"} · {status.agentVersion}
                                </span>
                            </Link>
                        </li>
                    ))}
                </ul>
            ) : (
                broker !== "signed-out" && (
                    <p role="status" className="text-muted-foreground">
                        {broker === "connected"
                            ? "No kart has reported yet."
                            : "Connecting to the broker…"}
                    </p>
                )
            )}
        </div>
    );
}
