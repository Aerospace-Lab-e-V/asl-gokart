import React, { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useMoving } from "@/hooks/use-moving";
import { useApp } from "@/stores/app";
import { setStableUpdateOffer, useSession } from "@/stores/session";

/** Shown each time a signed-in engineer opens engineering mode while a newer stable version exists. */
export const StableUpdateDialog = () => {
    const navigate = useNavigate();
    const tag = useSession((state) => state.stableUpdateOffer);
    const adminMode = useSession((state) => state.adminMode);
    const version = useApp((state) => state.version);
    const moving = useMoving();
    const outdated = tag !== null && (moving || !adminMode);

    useEffect(() => {
        if (outdated) setStableUpdateOffer(null);
    }, [outdated]);

    if (tag === null || outdated) return null;
    const close = () => setStableUpdateOffer(null);
    const update = () => {
        close();
        navigate("/settings/update");
    };
    return (
        <Dialog open onOpenChange={(open) => !open && close()}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="text-2xl">New stable version available</DialogTitle>
                    <DialogDescription className="text-lg">
                        <span className="text-foreground font-mono">{tag}</span> can be installed. This headunit runs{" "}
                        <span className="text-foreground font-mono">v{version}</span>.
                    </DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-2 gap-4 pt-2">
                    <Button variant="outline" className="h-20 text-xl" onClick={close}>
                        Later
                    </Button>
                    <Button className="h-20 text-xl" onClick={update}>
                        <Download className="mr-3 h-7 w-7" />
                        Update
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
};
