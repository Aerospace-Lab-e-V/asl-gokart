/** What stands in for a driver without a picture (ADR-0003). */

/** White text on each of them is easy to read (at least 4.5:1). */
const COLORS = [
    "#b91c1c",
    "#c2410c",
    "#a16207",
    "#4d7c0f",
    "#047857",
    "#0f766e",
    "#0369a1",
    "#1d4ed8",
    "#6d28d9",
    "#a21caf",
    "#be185d",
    "#475569",
] as const;

/** Random, but always the same for one user. */
export function initialsColor(userId: string): string {
    let hash = 0;
    for (const char of userId) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
    return COLORS[hash % COLORS.length]!;
}

/** The first and the last name's first letter. */
export function initials(name: string): string {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const picked = words.length > 1 ? [words[0]!, words.at(-1)!] : words;
    return picked.map((word) => [...word][0]!.toLocaleUpperCase("en")).join("");
}
