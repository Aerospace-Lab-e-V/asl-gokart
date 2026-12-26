import { cn } from "cn";

import { initials, initialsColor } from "~/lib/initials";

/** A driver's picture or initials. Always next to the name, so screen readers skip it. */
export function Avatar({
    userId,
    name,
    picture,
    className,
}: {
    userId: string;
    name: string;
    /** Its version, or `null` if there is none. */
    picture: string | null;
    className?: string;
}) {
    const shape = cn("size-7 shrink-0 rounded-full text-xs", className);
    if (picture) {
        return (
            // Already small, and only for signed-in users: nothing for the image optimizer.
            // eslint-disable-next-line @next/next/no-img-element
            <img
                src={`/api/pictures/${encodeURIComponent(userId)}?v=${picture}`}
                alt=""
                className={cn(shape, "object-cover")}
            />
        );
    }
    return (
        <span
            aria-hidden
            className={cn(
                shape,
                "inline-flex items-center justify-center font-medium text-white select-none"
            )}
            style={{ backgroundColor: initialsColor(userId) }}
        >
            {initials(name)}
        </span>
    );
}
