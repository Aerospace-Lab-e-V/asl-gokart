import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Lock, Nfc } from "lucide-react";
import { toast } from "sonner";
import { Subpage } from "@/components/shared/subpage";
import { CodeInput } from "@/components/admin-mode/code-input";
import { CodeNumberpad } from "@/components/admin-mode/code-numberpad";
import { useAgent } from "@/stores/agent";
import { useSession } from "@/stores/session";
import { admin } from "@/services/admin";
import log from "@/lib/logger";

/**
 * Opens a prompt that an engineer's key can answer, for as long as the page is shown. False without a
 * connection to the server or with an agent that cannot do it: then only the PIN is left.
 */
function useKeyPrompt(onExpired: () => void): boolean {
    const possible = useAgent(({ status, error }) => !error && !!status?.live.connected && status.driver?.approval !== undefined);
    const promptId = useAgent(({ status }) => status?.driver?.approval?.id ?? null);
    const shown = useRef(false);

    useEffect(() => {
        if (!possible) return;
        shown.current = false;
        admin.openPrompt().catch((e) => log.error("[engineering] No prompt:", e));
        return () => {
            admin.closePrompt().catch((e) => log.warn("[engineering] Closing the prompt failed:", e));
        };
    }, [possible]);

    // The agent closes a forgotten prompt, so that the next driver's key signs in again.
    useEffect(() => {
        if (promptId) shown.current = true;
        else if (shown.current && possible) onExpired();
    }, [promptId, possible, onExpired]);

    return possible;
}

/** Engineering mode by key or PIN; returns to Settings as soon as main reports that it is open. */
const AdminUnlockPage = () => {
    const navigate = useNavigate();
    const adminMode = useSession((state) => state.adminMode);
    // Starts empty on every visit, not with a code left over from an earlier attempt.
    const [pin, setPin] = useState("");
    const leave = useCallback(() => navigate("/settings", { replace: true }), [navigate]);
    const byKey = useKeyPrompt(leave);
    const checking = useAgent(({ status }) => status?.driver?.approval?.state === "checking");

    useEffect(() => {
        if (adminMode) leave();
    }, [adminMode, leave]);

    // Main checks the PIN and pushes the new state on success.
    const unlock = async (code: string) => {
        try {
            if (await admin.unlock(code)) return;
            log.error("Wrong PIN!");
            toast.error("Wrong PIN!");
        } catch (e) {
            log.error(e);
            toast.error(`Could not unlock: ${e instanceof Error ? e.message : e}`);
        }
        // Clear the code so the next attempt can be typed right away.
        setPin("");
    };

    return (
        <Subpage title="Engineering mode" backTo="/settings" className="justify-center">
            <div className="flex items-center justify-center gap-16">
                <div className="flex w-96 flex-col items-center gap-5 text-center">
                    {byKey ? <Nfc className="text-muted-foreground h-12 w-12" aria-hidden /> : <Lock className="text-muted-foreground h-12 w-12" aria-hidden />}
                    <div role="status" data-testid="how">
                        <p className="text-xl">{!byKey ? "Enter the PIN" : checking ? "Checking the key…" : "Tap an engineer's key"}</p>
                        <p className="text-muted-foreground text-lg">{byKey ? "or enter the PIN" : "Keys need a connection to the server"}</p>
                    </div>
                    <CodeInput value={pin} onComplete={unlock} />
                </div>
                <div className="w-96">
                    <CodeNumberpad value={pin} onChange={setPin} />
                </div>
            </div>
        </Subpage>
    );
};

export default AdminUnlockPage;
