import React, { lazy, Suspense } from "react";
import { HeaderBar } from "@/components/shared/header-bar";
import { ErrorBoundary } from "@/components/shared/error-boundary";
import { ContactorControl } from "@/components/motor/contactor-control";
import { DirectionControl } from "@/components/motor/direction-control";
import { MotorReadout, PowerReadout } from "@/components/motor/motor-readouts";

// Lazy, so three.js is only parsed once this page is opened, and the controls do not wait for it.
const PowerPathScene = lazy(() => import("@/components/motor/power-path-scene"));

/** Arms the kart: a live picture of the power path from the battery to both motors, and the two controls it needs to drive. */
const MotorPage = () => (
    <div className="flex h-full w-full flex-col">
        <HeaderBar />

        <div className="relative min-h-0 flex-1">
            <ErrorBoundary fallback={<></>}>
                <Suspense fallback={null}>
                    <PowerPathScene />
                </Suspense>
            </ErrorBoundary>
        </div>

        {/* The outer columns are centred on the motors (MOTOR_X in scene/power-path.ts). */}
        <div className="grid grid-cols-[30%_1fr_30%]">
            <MotorReadout side="left" />
            <PowerReadout />
            <MotorReadout side="right" />
        </div>

        <div className="grid grid-cols-2 gap-6 px-8 pt-5 pb-6">
            <ContactorControl />
            <DirectionControl />
        </div>
    </div>
);

export default MotorPage;
