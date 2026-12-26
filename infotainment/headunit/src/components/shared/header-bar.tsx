import { Lock, Unlock, Cloud, CloudCheck, CloudAlert, CloudOff, EthernetPort, Unplug } from "lucide-react";
import DigitalClock from "./clock";
import BatteryIndicator from "./battery-indicator";
import React from "react";
import { useNavigate } from "react-router-dom";
import { overall } from "@/services/kart-agent/health";
import { useSignal } from "@/stores/signals";
import { useSession } from "@/stores/session";
import { useApp } from "@/stores/app";
import { useAgent } from "@/stores/agent";
import { DriverAvatar } from "@/components/driver/driver-avatar";
import { driverLabel } from "@/services/driver-notices";

export const HeaderBar = () => {

    const navigate = useNavigate();
    const telemetry = useAgent((state) => overall(state.status, state.error));
    const driver = useAgent((state) => driverLabel(state.status));
    const signedIn = useAgent((state) => (state.status?.driver?.state === "signed_in" ? state.status.driver.driver : null));
    const adminMode = useSession((state) => state.adminMode);
    const lanConnected = useApp((state) => state.lanConnected);
    const soc = useSignal("battery.soc");

    // Equal side columns keep the clock centred whatever the sides hold.
    return (
        <div className="grid grid-cols-[1fr_auto_1fr] items-center px-4 py-2">
            {/* TODO(firmware): no ECU publishes the drive mode (A7); re-mount <DriveModeIndicator driveMode=... /> when one does. */}
            <div className="flex min-w-0 flex-row items-center gap-3 justify-self-start text-muted-foreground">
                {lanConnected === null ? <EthernetPort className="w-6 h-6" /> : lanConnected ? <EthernetPort className="w-6 h-6 text-green-600 dark:text-green-500" /> : <Unplug className="w-6 h-6 text-red-500" />}
                {/* Telemetry: red when nothing is recorded, otherwise the live uplink. */}
                <button type="button" aria-label="Telemetry" className="-m-2 p-2" onClick={() => navigate("/telemetry")}>
                    {telemetry === "ok" && <CloudCheck className="w-6 h-6 text-green-600 dark:text-green-500" />}
                    {telemetry === "warn" && <CloudAlert className="w-6 h-6 text-yellow-500" />}
                    {telemetry === "fault" && <CloudAlert className="w-6 h-6 text-red-500" />}
                    {telemetry === "off" && <CloudOff className="w-6 h-6" />}
                    {telemetry === "unknown" && <Cloud className="w-6 h-6" />}
                </button>
                {driver && (
                    <button type="button" aria-label={`Driver: ${driver}`} className="-my-2 flex min-w-0 items-center gap-2 py-2 text-lg" onClick={() => navigate("/settings")}>
                        {signedIn && <DriverAvatar driver={signedIn} />}
                        <span className="truncate">{driver}</span>
                    </button>
                )}
            </div>
            <DigitalClock />
            <div className="flex flex-row items-center gap-3 justify-self-end">
                {adminMode ? <Unlock className="w-6 h-6 text-red-500" /> : <Lock className="w-6 h-6 text-muted-foreground" />}
                <BatteryIndicator batteryLevel={soc} />
            </div>
        </div>
    );
}
