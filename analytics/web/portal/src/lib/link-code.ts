/**
 * Where to go after signing in, if it is a page that can be opened from a kart's QR code. Anything
 * else could be a link that uses our sign-in page to lead people somewhere else.
 */
export const safeNext = (next: unknown): string | undefined =>
    typeof next === "string" && /^\/link(\/[A-Z0-9-]{1,16})?$/.test(next) ? next : undefined;

/** However someone types a code from the headunit: `abcd efgh`, `ABCDEFGH`, `ABCD-EFGH`. */
export function normalizeCode(input: string): string {
    const chars = input.toUpperCase().replace(/[^0-9A-Z]/g, "");
    return chars.length > 4 ? `${chars.slice(0, 4)}-${chars.slice(4)}` : chars;
}
