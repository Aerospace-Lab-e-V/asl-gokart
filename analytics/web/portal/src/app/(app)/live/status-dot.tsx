import { cn } from "~/lib/utils";

/** Always next to the state in words, so the colour is never the only sign. */
export function StatusDot({ on }: { on: boolean }) {
    return (
        <span
            aria-hidden="true"
            className={cn(
                "inline-block size-2 shrink-0 rounded-full",
                on ? "bg-green-600 dark:bg-green-500" : "bg-muted-foreground/50"
            )}
        />
    );
}
