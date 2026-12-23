import { BatteryMedium, Gauge, LayoutGrid, MapPin, Thermometer, Timer } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { cn } from "~/lib/utils";

const VIEWS = [
    { path: "", label: "Overview", Icon: LayoutGrid },
    { path: "/battery", label: "Battery", Icon: BatteryMedium },
    { path: "/drivetrain", label: "Drivetrain", Icon: Gauge },
    { path: "/thermal", label: "Thermal", Icon: Thermometer },
    { path: "/track", label: "Track", Icon: MapPin },
    { path: "/laps", label: "Laps", Icon: Timer },
];

/** The links keep `?window=`. On a phone the row scrolls sideways. */
export function ViewNav({ kartId }: { kartId: string }) {
    const pathname = usePathname();
    const search = useSearchParams().toString();
    return (
        <nav aria-label="Views" className="flex overflow-x-auto border-b">
            {VIEWS.map(({ path, label, Icon }) => {
                const href = `/live/${kartId}${path}`;
                const current = pathname === href;
                return (
                    <Link
                        key={path}
                        href={search ? `${href}?${search}` : href}
                        aria-current={current ? "page" : undefined}
                        className={cn(
                            "flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm",
                            current
                                ? "border-foreground font-medium"
                                : "text-muted-foreground hover:text-foreground border-transparent"
                        )}
                    >
                        <Icon aria-hidden="true" className="size-4" />
                        {label}
                    </Link>
                );
            })}
        </nav>
    );
}
