import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { REVERSE_MAX_KMH } from "@/data/motor-config";
import { useCommand } from "@/services/commands";
import { useSignal, useSignals } from "@/stores/signals";
import { cn } from "@/lib/utils";

/** The Kelly controllers normally follow the reverse input within a few telemetry samples. */
export const CONFIRM_MS = 1000;

/** True once `active` has held for `ms`. */
function useLasting(active: boolean, ms: number): boolean {
    const [lasted, setLasted] = useState(false);
    useEffect(() => {
        if (!active) return;
        const id = setTimeout(() => setLasted(true), ms);
        return () => {
            clearTimeout(id);
            setLasted(false);
        };
    }, [active, ms]);
    return active && lasted;
}

/**
 * Selects the direction with relay 2, the controllers' reverse input. The button on the steering wheel switches the
 * same relay, so the selection follows it. Forward is always possible, reverse only near standstill (zc_motor refuses it).
 */
export const DirectionControl = () => {
    const relay = useSignal("drive.relay_2");
    const contactors = useSignal("drive.relay_1");
    const actual = useSignal("drive.reverse");
    const tooFast = useSignals(({ "drive.speed": speed }) => !!speed && !speed.stale && Math.abs(speed.value) > REVERSE_MAX_KMH);
    const { run, pending } = useCommand();
    const waiting = useLasting(contactors === 1 && relay !== null && actual !== null && relay !== actual, CONFIRM_MS);

    const select = async (reverse: boolean) => {
        const result = await run({ type: "motor.setRelay", relay: 1, on: reverse });
        if (!result.ok) toast.error(`Could not select ${reverse ? "reverse" : "forward"}: ${result.error}`);
    };

    const option = (reverse: boolean) => {
        const selected = relay === (reverse ? 1 : 0);
        const blocked = reverse && !selected && tooFast;
        const hint = selected && waiting ? "Waiting for the controllers" : blocked ? "Stop to select reverse" : null;
        return (
            <button
                type="button"
                aria-pressed={selected}
                disabled={relay === null || pending || blocked}
                onClick={() => !selected && void select(reverse)}
                className={cn(
                    "flex flex-1 flex-col items-center justify-center rounded-xl transition-colors",
                    selected ? "bg-foreground text-background" : "text-muted-foreground"
                )}
            >
                <span className="text-2xl font-semibold">{reverse ? "Reverse" : "Forward"}</span>
                {hint && <span className="text-lg leading-tight">{hint}</span>}
            </button>
        );
    };

    return (
        <div role="group" aria-label="Direction" className="bg-muted flex h-20 gap-1 rounded-2xl p-1">
            {option(false)}
            {option(true)}
        </div>
    );
};
