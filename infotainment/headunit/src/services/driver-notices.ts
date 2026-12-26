import { createElement } from "react";
import { toast } from "sonner";
import { DriverAvatar } from "@/components/driver/driver-avatar";
import { setEngineeringOffer } from "@/stores/session";
import type { AgentStatus, DriverInfo, DriverNotice } from "@/services/kart-agent/schema";

/** The driver's name for the header; null for agents that cannot sign drivers in. */
export function driverLabel(status: AgentStatus | null): string | null {
    if (!status?.driver) return null;
    if (status.driver.state === "signing_in") return "Signing in…";
    return status.driver.driver?.name ?? "Guest";
}

/** Same id as the "Key read" toast, so the outcome of a tap replaces it. */
const ID = "key-tap";

const NOTICES: Record<string, (name: string) => { level: "success" | "info" | "warning"; title: string; description?: string }> = {
    signed_in: (name) => ({ level: "success", title: `Signed in: ${name}` }),
    signed_out: (name) => ({ level: "info", title: `Signed out: ${name}` }),
    signed_out_idle: (name) => ({ level: "info", title: `Signed out: ${name}`, description: "10 minutes without driving" }),
    signed_out_remotely: (name) => ({ level: "info", title: `Signed out: ${name}`, description: "In the portal or on another kart" }),
    key_linked: (name) => ({ level: "success", title: `Key linked to ${name}`, description: "Tap it again to sign in" }),
    deactivated: () => ({ level: "warning", title: "This account is deactivated", description: "An admin can reactivate it" }),
    refused: () => ({ level: "warning", title: "Signing in was refused" }),
    offline: () => ({ level: "warning", title: "No connection to the server", description: "You can drive as a guest" }),
    no_answer: () => ({ level: "warning", title: "No answer from the server", description: "You can drive as a guest, or tap again" }),
    approval_refused: () => ({ level: "warning", title: "This key can't open engineering mode", description: "It takes an engineer's key, or the PIN" }),
    approval_offline: () => ({ level: "warning", title: "No connection to the server", description: "Use the PIN" }),
    approval_no_answer: () => ({ level: "warning", title: "No answer from the server", description: "Tap again or use the PIN" }),
    moving: () => ({ level: "warning", title: "Stop the kart first", description: "Drivers only change at standstill" }),
};

function show({ kind, name }: DriverNotice, driver: DriverInfo | null): void {
    // Kinds this headunit does not know yet are left out; the header still shows who drives.
    const notice = NOTICES[kind]?.(name ?? "");
    // Sonner keeps what the toast before it had, unless it is overwritten.
    const icon = kind === "signed_in" && driver ? createElement(DriverAvatar, { driver, className: "h-12 w-12 text-lg" }) : undefined;
    if (notice) toast[notice.level](notice.title, { id: ID, description: notice.description, icon });
}

/** Shows each notice once. The first status after a start may carry an old one, which is not news. */
export function driverNews(): (status: AgentStatus | null) => void {
    let seen: number | null | undefined;
    return (status) => {
        if (!status?.driver) return;
        const { notice, driver, since_us } = status.driver;
        const isNews = seen !== undefined && notice !== null && notice.t_us !== seen;
        seen = notice?.t_us ?? null;
        if (!isNews) return;
        show(notice, driver);
        if (notice.kind === "signed_in" && driver?.roles.includes("ENGINEER")) setEngineeringOffer(since_us);
    };
}
