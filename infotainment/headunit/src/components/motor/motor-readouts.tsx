import React from "react";
import { fmt } from "@/components/drive/format";
import { tempTone } from "@/components/drive/lamps";
import { MOTOR_TEMP_HOT_C, MOTOR_TEMP_WARN_C } from "@/data/motor-config";
import { useSmoothed } from "@/hooks/use-smoothed";
import { PATH_LABEL, pathState } from "@/lib/motor/power-path";
import { readSignal, useSignal, useSignals } from "@/stores/signals";
import { cn } from "@/lib/utils";

const TONE_CLASS = { yellow: "text-yellow-600 dark:text-yellow-400", orange: "", red: "text-red-600 dark:text-red-500" };

const Temp = ({ label, value, className }: { label: string; value: number | null; className?: string }) => (
    <div className="text-center">
        <p className={cn("text-2xl font-medium tabular-nums", className)}>{fmt(value)}°C</p>
        <p className="text-muted-foreground text-lg leading-tight">{label}</p>
    </div>
);

/** Wheel speed and temperatures of one side, below its motor. */
export const MotorReadout = ({ side }: { side: "left" | "right" }) => {
    const rpm = useSignal(`drive.rpm_${side}`);
    // Smoothed like on the Drive page: the controllers flip between neighbouring whole °C.
    const motor = useSmoothed(useSignal(`temp.motor_${side}`));
    const controller = useSmoothed(useSignal(`temp.esc_${side}`));
    const tone = tempTone(motor, MOTOR_TEMP_WARN_C, MOTOR_TEMP_HOT_C);
    return (
        <div className="flex flex-col items-center">
            <p className="text-5xl tabular-nums">
                {fmt(rpm)}
                <span className="text-muted-foreground ml-2 text-2xl">RPM</span>
            </p>
            <div className="mt-1 flex gap-x-8">
                <Temp label="Motor" value={motor} className={tone ? TONE_CLASS[tone] : undefined} />
                <Temp label="Controller" value={controller} />
            </div>
        </div>
    );
};

/** Battery power and what it does, below the battery. */
export const PowerReadout = () => {
    const power = useSignal("battery.power");
    const label = useSignals(() => {
        const flow = readSignal("drive.flow_state");
        const state = pathState({ contactors: readSignal("drive.relay_1"), flow, rpmLeft: readSignal("drive.rpm_left"), rpmRight: readSignal("drive.rpm_right") });
        // Contactors closed but no battery current known: the picture rests, but "Idle" would be a guess.
        return state === "idle" && flow === null ? PATH_LABEL.unknown : PATH_LABEL[state];
    });
    return (
        <div className="flex flex-col items-center">
            <p className="text-5xl tabular-nums">
                {fmt(power === null ? null : Math.abs(power), 1)}
                <span className="text-muted-foreground ml-2 text-2xl">kW</span>
            </p>
            <p className="mt-1 text-2xl">{label}</p>
        </div>
    );
};
