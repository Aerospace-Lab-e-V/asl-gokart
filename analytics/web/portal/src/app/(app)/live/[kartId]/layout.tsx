import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { requireViewer } from "~/server/auth/viewer";

import { KartView } from "./kart-view";

type Props = { children: React.ReactNode; params: Promise<{ kartId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
    return { title: (await params).kartId };
}

export default async function KartLayout({ children, params }: Props) {
    await requireViewer();
    const { kartId } = await params;
    // The IDs enroll accepts; anything else could be an MQTT wildcard.
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(kartId)) notFound();
    return <KartView kartId={kartId}>{children}</KartView>;
}
