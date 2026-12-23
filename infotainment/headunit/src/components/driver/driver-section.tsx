import React, { useState } from "react";
import { toast } from "sonner";
import { LogOut, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection } from "@/components/settings/settings-list";
import { agent } from "@/services/agent";
import { driverLabel } from "@/services/driver-notices";
import { useAgent } from "@/stores/agent";
import log from "@/lib/logger";

/** Who drives, with a way to sign out for those who no longer have their key at hand. */
export const DriverSection = () => {
    const label = useAgent((state) => driverLabel(state.status));
    const signedIn = useAgent((state) => state.status?.driver?.state === "signed_in");
    const [busy, setBusy] = useState(false);
    if (label === null) return null;

    const signOut = async () => {
        setBusy(true);
        try {
            // The agent's notice confirms it (services/driver-notices.ts).
            await agent.signOut();
        } catch (e) {
            log.error(e);
            toast.error("Not signed out", { description: "Stop the kart first, then try again" });
        } finally {
            setBusy(false);
        }
    };

    return (
        <SettingsSection title="Driver">
            <SettingsRow icon={User} title={label} description={signedIn ? "Tap your key again to sign out" : "Tap your key on the reader to sign in"}>
                {signedIn && (
                    <Button variant="outline" className="h-12 px-6 text-lg" disabled={busy} onClick={signOut}>
                        <LogOut className="mr-2 h-5 w-5" />
                        Sign out
                    </Button>
                )}
            </SettingsRow>
        </SettingsSection>
    );
};
