import { toast } from "sonner";
import log from "@/lib/logger";
import { checkForUpdate } from "@/services/updater";
import { setStableUpdateOffer, useSession } from "@/stores/session";

/** Engineering mode is checked and held by main; the new state arrives in `stores/session.ts`. */
export const admin = {
    /** Resolves to whether the PIN was right. */
    unlock: (pin: string) => window.api.admin.unlock(pin),
    /** Without the PIN, for a signed-in engineer. Resolves to whether the driver is one. */
    unlockAsDriver: () => window.api.admin.unlockAsDriver(),
    lock: () => window.api.admin.lock(),
    /** While the prompt is open, a tap at the key reader asks for engineering mode instead of signing in. */
    openPrompt: () => window.api.admin.openPrompt(),
    closePrompt: () => window.api.admin.closePrompt(),
};

/** Opens engineering mode for a signed-in engineer, and offers them a newer stable version of the app. */
export async function openAsDriver(): Promise<void> {
    try {
        if (await admin.unlockAsDriver()) {
            const tag = await checkForUpdate();
            // The check can take a while without a connection; by then it may have ended again.
            if (tag && useSession.getState().adminMode) setStableUpdateOffer(tag);
            return;
        }
    } catch (e) {
        log.error(e);
    }
    toast.error("Engineering mode stays locked", { description: "Sign in with an engineer's key, or use the PIN" });
}
