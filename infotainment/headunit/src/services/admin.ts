import { toast } from "sonner";
import log from "@/lib/logger";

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

export async function openAsDriver(): Promise<void> {
    try {
        if (await admin.unlockAsDriver()) return;
    } catch (e) {
        log.error(e);
    }
    toast.error("Engineering mode stays locked", { description: "Sign in with an engineer's key, or use the PIN" });
}
