import { randomInt } from "node:crypto";

import { eq, lt, or } from "drizzle-orm";

import type { Tx } from "~/server/db";
import { keyLinkCode } from "~/server/db/schema";

/** Long enough to find the phone and sign in, short enough that nobody finds the code later. */
const VALID_MS = 10 * 60_000;
/** Tapping the key again shows the same code, unless it is about to expire. */
const REUSE_MS = 2 * 60_000;

/** Without characters that look alike on a screen. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const LENGTH = 8;

export interface LinkCode {
    code: string;
    expiresAt: Date;
}

/** For a key that belongs to nobody. */
export async function issueLinkCode(
    tx: Tx,
    { keyUid, kartId, signInId }: { keyUid: string; kartId: string; signInId: string }
): Promise<LinkCode> {
    const now = Date.now();
    const [open] = await tx.select().from(keyLinkCode).where(eq(keyLinkCode.uid, keyUid));
    if (open && open.kartId === kartId && open.expiresAt.getTime() > now + REUSE_MS) {
        await tx.update(keyLinkCode).set({ signInId }).where(eq(keyLinkCode.code, open.code));
        return { code: open.code, expiresAt: open.expiresAt };
    }
    await tx
        .delete(keyLinkCode)
        .where(or(eq(keyLinkCode.uid, keyUid), lt(keyLinkCode.expiresAt, new Date(now))));
    const link = { code: randomCode(), expiresAt: new Date(now + VALID_MS) };
    await tx.insert(keyLinkCode).values({ ...link, uid: keyUid, kartId, signInId });
    return link;
}

function randomCode(): string {
    const chars = Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]);
    chars.splice(LENGTH / 2, 0, "-");
    return chars.join("");
}
