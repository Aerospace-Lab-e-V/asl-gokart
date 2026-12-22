"use client";

import { useEffect } from "react";

import { live } from "~/live/connection";
import { useKartStatus, useWindowMin } from "~/live/hooks";
import { laps } from "~/live/laps";
import { telemetry } from "~/live/store";
import { api } from "~/trpc/react";

import { StatusBar } from "./status-bar";
import { ViewNav } from "./view-nav";
import { WindowSelect } from "./window-select";

/** Fetched once; live data takes over from there. Not cached, or coming back would show old data. */
const SEED = { staleTime: Infinity, gcTime: 0, retry: 2 };

export function KartView({ kartId, children }: { kartId: string; children: React.ReactNode }) {
    const minutes = useWindowMin();
    const sessionId = useKartStatus(kartId)?.sessionId;
    const session = { kartId, sessionId: sessionId ?? "" };
    const enabled = Boolean(sessionId);

    useEffect(() => {
        live.watch(kartId);
        return () => live.watch(null);
    }, [kartId]);

    // Fill the charts with the session's recent past; live data appends from there.
    const samples = api.live.samples.useQuery({ ...session, minutes }, { ...SEED, enabled });
    useEffect(() => {
        if (samples.data && sessionId) telemetry.seed(sessionId, samples.data);
    }, [samples.data, sessionId]);

    // Laps of the whole session so far; new crossings arrive over MQTT.
    const crossings = api.live.laps.useQuery(session, { ...SEED, enabled });
    useEffect(() => {
        if (!sessionId) return;
        if (crossings.data) laps.seed(sessionId, crossings.data);
        else if (laps.sessionId !== sessionId) laps.reset(sessionId);
    }, [crossings.data, sessionId]);

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-2xl font-semibold">{kartId}</h1>
                <WindowSelect value={minutes} />
            </div>
            <StatusBar kartId={kartId} historyError={samples.isError || crossings.isError} />
            <ViewNav kartId={kartId} />
            {children}
        </div>
    );
}
