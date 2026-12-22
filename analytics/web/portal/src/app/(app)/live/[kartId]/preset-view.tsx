"use client";

import { signal, type SignalName } from "~/live/catalog";
import { formatValue, label, unit } from "~/live/format";
import { useTick, useWindowMin } from "~/live/hooks";
import { PRESETS, type PresetId } from "~/live/presets";
import { telemetry } from "~/live/store";

import { LiveChart } from "./live-chart";
import { Stat } from "./stat";

/** Value tiles and rolling charts of one preset. */
export function PresetView({ id }: { id: PresetId }) {
    const preset = PRESETS[id];
    const windowMs = useWindowMin() * 60_000;
    return (
        <div className="space-y-4">
            <section
                aria-label="Current values"
                className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
            >
                {preset.tiles.map((name) => (
                    <SignalValue key={name} name={name} />
                ))}
            </section>
            <section aria-label="Charts" className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                {preset.charts.map((chart) => (
                    <LiveChart key={chart.title} chart={chart} windowMs={windowMs} />
                ))}
            </section>
        </div>
    );
}

/** Latest value of one signal, refreshed on the shared 10 Hz tick. */
function SignalValue({ name }: { name: SignalName }) {
    useTick();
    const def = signal(name);
    const latest = telemetry.latest(def.id);
    return (
        <Stat title={label(def)} unit={latest ? unit(def) : undefined}>
            {formatValue(def, latest?.value)}
        </Stat>
    );
}
