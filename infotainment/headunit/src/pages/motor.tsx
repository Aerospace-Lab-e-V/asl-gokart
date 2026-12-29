import React, { lazy, Suspense } from "react";
import { HeaderBar } from "@/components/shared/header-bar";
import { ErrorBoundary } from "@/components/shared/error-boundary";
import { ContactorControl } from "@/components/motor/contactor-control";
import { DirectionControl } from "@/components/motor/direction-control";
import { MotorReadout, PowerReadout } from "@/components/motor/motor-readouts";
import { STAGE } from "@/lib/motor/power-path";
import { cn } from "@/lib/utils";

// Lazy, so three.js is only parsed once this page is opened, and the controls do not wait for it.
const PowerPathScene = lazy(() => import("@/components/motor/power-path-scene"));

/** Places the bottom left corner of a label on a point of the picture, in scene units from its middle (y up). */
const OnPicture = ({ x, y, className, children }: { x: number; y: number; className?: string; children: React.ReactNode }) => (
    <div
        className={cn("absolute", className)}
        style={{
            "--unit": `min(100cqw / ${STAGE.w}, 100cqh / ${STAGE.h})`,
            left: `calc(50% + ${x} * var(--unit))`,
            bottom: `calc(50% + ${y} * var(--unit))`,
        } as React.CSSProperties}
    >
        {children}
    </div>
);

/** Arms the kart: a live picture of the power path from the battery to both motors, and the two controls it needs to drive. */
const MotorPage = () => (
    <div className="flex h-full w-full flex-col">
        <HeaderBar />

        <div className="[container-type:size] relative min-h-0 flex-1">
            <ErrorBoundary fallback={<></>}>
                <Suspense fallback={null}>
                    <PowerPathScene />
                </Suspense>
            </ErrorBoundary>
            <OnPicture x={-3.1} y={0.98}>
                <MotorReadout side="left" />
            </OnPicture>
            <OnPicture x={0.15} y={0.72} className="-translate-x-1/2">
                <PowerReadout />
            </OnPicture>
            <OnPicture x={2.0} y={0.25}>
                <MotorReadout side="right" />
            </OnPicture>
        </div>

        <div className="grid grid-cols-2 gap-6 px-8 pt-5 pb-6">
            <ContactorControl />
            <DirectionControl />
        </div>
    </div>
);

export default MotorPage;
