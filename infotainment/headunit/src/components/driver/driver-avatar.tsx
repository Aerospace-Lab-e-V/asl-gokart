import React from "react";
import { cn } from "@/lib/utils";
import type { DriverInfo } from "@/services/kart-agent/schema";

/** The first and the last name's first letter, as in the portal (web/portal/src/lib/initials.ts). */
export function initials(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words;
    return picked.map((word) => [...word][0].toLocaleUpperCase("en")).join("");
}

/** The driver's picture or initials. Always next to the name, so it has no text of its own. */
export const DriverAvatar = ({ driver, className }: { driver: DriverInfo; className?: string }) => {
    const shape = cn("h-8 w-8 shrink-0 rounded-full text-sm", className);
    if (driver.picture) return <img src={driver.picture} alt="" className={cn(shape, "object-cover")} />;
    return (
        <span
            aria-hidden
            className={cn(shape, "inline-flex items-center justify-center bg-neutral-600 font-semibold text-white")}
            style={driver.color ? { backgroundColor: driver.color } : undefined}
        >
            {initials(driver.name)}
        </span>
    );
};
