import React, { useEffect } from "react";
import { Gauge, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DriverAvatar } from "@/components/driver/driver-avatar";
import { useMoving } from "@/hooks/use-moving";
import { openAsDriver } from "@/services/admin";
import { useAgent } from "@/stores/agent";
import { setEngineeringOffer, useSession } from "@/stores/session";

/** Asked once at each sign-in of an engineer. Both answers leave them signed in as the driver. */
export const EngineeringChoice = () => {
    const offer = useSession((state) => state.engineeringOffer);
    const open = useSession((state) => state.adminMode);
    const since = useAgent((state) => state.status?.driver?.since_us ?? null);
    const driver = useAgent((state) => state.status?.driver?.driver);
    const moving = useMoving();
    const outdated = offer !== null && (moving || open || offer !== since);

    useEffect(() => {
        if (outdated) setEngineeringOffer(null);
    }, [outdated]);

    if (offer === null || outdated) return null;
    const drive = () => setEngineeringOffer(null);
    const engineer = () => {
        setEngineeringOffer(null);
        void openAsDriver();
    };
    return (
        <Dialog open onOpenChange={(stays) => !stays && drive()}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-4 text-2xl">
                        {driver && <DriverAvatar driver={driver} className="h-14 w-14 text-xl" />}
                        Hello, {driver?.name}
                    </DialogTitle>
                    <DialogDescription className="text-lg">Engineering mode unlocks the engineer settings until you sign out. Your drive counts either way.</DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-2 gap-4 pt-2">
                    <Button className="h-20 text-xl" onClick={drive}>
                        <Gauge className="mr-3 h-7 w-7" />
                        Just drive
                    </Button>
                    <Button variant="outline" className="h-20 text-xl" onClick={engineer}>
                        <Wrench className="mr-3 h-7 w-7" />
                        Engineering mode
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
};
