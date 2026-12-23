import Link from "next/link";
import { usePathname } from "next/navigation";

import { Button } from "~/components/ui/button";
import { WINDOWS_MIN, type WindowMin } from "~/live/presets";

/** Chart time window, kept in the URL so a view can be shared. */
export function WindowSelect({ value }: { value: WindowMin }) {
    const pathname = usePathname();
    return (
        <div role="group" aria-label="Chart window" className="flex gap-1">
            {WINDOWS_MIN.map((minutes) => (
                <Button
                    key={minutes}
                    asChild
                    size="sm"
                    variant={minutes === value ? "secondary" : "ghost"}
                >
                    <Link
                        href={`${pathname}?window=${minutes}`}
                        replace
                        scroll={false}
                        aria-current={minutes === value ? "true" : undefined}
                    >
                        {minutes} min
                    </Link>
                </Button>
            ))}
        </div>
    );
}
