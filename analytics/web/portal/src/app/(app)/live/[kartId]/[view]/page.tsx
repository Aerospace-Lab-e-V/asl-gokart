import { notFound } from "next/navigation";

import { requireViewer } from "~/server/auth/viewer";

import { LapsView } from "../laps-view";
import { PresetView } from "../preset-view";
import { TrackView } from "../track-view";

export default async function ViewPage({ params }: { params: Promise<{ view: string }> }) {
    await requireViewer();
    const { view } = await params;
    switch (view) {
        case "battery":
        case "drivetrain":
        case "thermal":
            return <PresetView id={view} />;
        case "track":
            return <TrackView />;
        case "laps":
            return <LapsView />;
        default:
            notFound();
    }
}
