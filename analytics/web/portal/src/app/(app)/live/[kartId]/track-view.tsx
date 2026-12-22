"use client";

import dynamic from "next/dynamic";

import { signal } from "~/live/catalog";
import { useTick, useWindowMin } from "~/live/hooks";
import { telemetry } from "~/live/store";
import { binLabel, NO_SPEED_COLOR, SPEED_COLORS } from "~/live/track";

import { Panel } from "./panel";

// Leaflet needs a browser as soon as it is loaded.
const TrackMap = dynamic(() => import("./track-map").then((m) => m.TrackMap), {
    ssr: false,
    loading: () => <div className="h-[60vh] min-h-72" />,
});

export function TrackView() {
    const windowMs = useWindowMin() * 60_000;
    return (
        <Panel title="Track map" aside={<SpeedLegend />}>
            <div className="relative">
                <TrackMap windowMs={windowMs} />
                <NoFix />
            </div>
        </Panel>
    );
}

function SpeedLegend() {
    return (
        <ul
            aria-label="Trail colour: GPS speed in km/h"
            className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
        >
            {SPEED_COLORS.map((color, bin) => (
                <li key={color} className="flex items-center gap-1">
                    <Swatch color={color} />
                    {binLabel(bin)}
                </li>
            ))}
            <li className="flex items-center gap-1">
                <Swatch color={NO_SPEED_COLOR} />
                no speed
            </li>
            <li>km/h</li>
        </ul>
    );
}

/** With the trail's white casing, so the darkest step reads on the dark theme too. */
function Swatch({ color }: { color: string }) {
    return (
        <span className="h-1.5 w-4 rounded-full ring-1 ring-white" style={{ background: color }} />
    );
}

const LAT = signal("gps.lat");
const FIX = signal("gps.fix");
const SATELLITES = signal("gps.satellites");

/** Over the map until the first position arrives. */
function NoFix() {
    useTick();
    if (telemetry.latest(LAT.id)) return null;
    const satellites = telemetry.latest(SATELLITES.id)?.value ?? 0;
    return (
        <div className="bg-background/80 pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-center">
            <p>
                {telemetry.latest(FIX.id)
                    ? `Waiting for a GPS fix (${satellites} satellites)`
                    : "No GPS data from this kart yet"}
            </p>
        </div>
    );
}
