import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useCommand } from "@/services/commands";
import { useSignal, useSignals } from "@/stores/signals";
import { cn } from "@/lib/utils";

/** From this speed (km/h) opening the contactors takes a hold; same limit as main's standstill.ts. */
const MOVING_KMH = 0.5;
/** Matches the duration of the fill below. */
export const HOLD_MS = 1000;

/** The high-voltage sign (ISO 7010 W012). Keeps its own colours on every theme, like the real one next to the contactors. */
const HighVoltageSign = ({ className }: { className?: string }) => (
    <svg viewBox="0 0 48 43" aria-hidden className={className}>
        <path d="M24 3 45 39.5H3Z" fill="#facc15" stroke="#facc15" strokeWidth={5} strokeLinejoin="round" />
        <path d="M24 6.5 42 37.7H6Z" fill="none" stroke="#0a0a0a" strokeWidth={2.4} strokeLinejoin="round" />
        <path d="M26.5 13.5 18.5 26h5l-2.2 8.8L30 22.6h-5.2Z" fill="#0a0a0a" />
    </svg>
);

/**
 * Opens and closes the main contactors (relay 1) and shows what zc_motor reports, never what was tapped. While the
 * kart moves, or its speed is unknown, opening takes a hold: a stray touch must not cut the power under load, but
 * cutting it has to stay possible.
 */
export const ContactorControl = () => {
    const contactors = useSignal("drive.relay_1");
    const maybeMoving = useSignals(({ "drive.speed": speed }) => !speed || speed.stale || Math.abs(speed.value) >= MOVING_KMH);
    const { run, pending } = useCommand();
    const [holding, setHolding] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    /** This press is a hold, so the click at its end does nothing, even if the kart has stopped by then. */
    const pressIsHold = useRef(false);
    useEffect(() => () => clearTimeout(timer.current), []);

    const closed = contactors === 1;
    const needsHold = closed && maybeMoving;

    const switchTo = async (on: boolean) => {
        const result = await run({ type: "motor.setRelay", relay: 0, on });
        if (!result.ok) toast.error(`Could not ${on ? "close" : "open"} the main contactors: ${result.error}`);
    };

    const press = () => {
        pressIsHold.current = needsHold;
        if (!needsHold) return;
        setHolding(true);
        timer.current = setTimeout(() => {
            setHolding(false);
            void switchTo(false);
        }, HOLD_MS);
    };
    const release = () => {
        clearTimeout(timer.current);
        setHolding(false);
    };
    const click = () => {
        const wasHold = pressIsHold.current;
        pressIsHold.current = false;
        if (!wasHold && !needsHold) void switchTo(!closed);
    };

    return (
        <button
            type="button"
            aria-label="Main contactors"
            aria-pressed={closed}
            disabled={contactors === null || pending}
            onPointerDown={press}
            onPointerUp={release}
            onPointerLeave={release}
            onPointerCancel={release}
            // A long touch would otherwise open the context menu.
            onContextMenu={(e) => e.preventDefault()}
            onClick={click}
            className={cn(
                "border-muted relative flex h-20 touch-none items-center gap-4 overflow-hidden rounded-2xl border-4 px-4 text-left whitespace-nowrap transition-colors",
                // Filled like the selected direction next to it.
                closed ? "bg-foreground text-background" : "bg-muted text-foreground"
            )}
        >
            <span
                aria-hidden
                className={cn("absolute inset-0 origin-left bg-red-600 ease-linear dark:bg-red-500", holding ? "scale-x-100 transition-transform duration-1000" : "scale-x-0")}
            />
            <HighVoltageSign className={cn("relative h-11 shrink-0", contactors === null && "opacity-40")} />
            <span className="relative flex-1">
                <span className="block text-2xl font-semibold">Main contactors</span>
                <span className={cn("block text-lg", closed ? "text-background/75" : "text-muted-foreground")}>
                    {contactors === null ? "No data from zc_motor" : needsHold ? "Hold to open" : closed ? "Tap to open" : "Tap to close"}
                </span>
            </span>
            <span className="relative text-3xl font-semibold">{contactors === null ? "--" : closed ? "Closed" : "Open"}</span>
        </button>
    );
};
