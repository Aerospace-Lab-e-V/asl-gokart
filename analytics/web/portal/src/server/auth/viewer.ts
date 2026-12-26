import "server-only";

import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { db } from "~/server/db";
import { profilePicture, user, type Role } from "~/server/db/schema";

import { getAuth } from "./config";

/** The signed-in person, with their rights as they are right now. */
export interface Viewer {
    id: string;
    name: string;
    email: string;
    roles: Role[];
    /** Version of their picture. */
    picture: string | null;
}

/**
 * Reads roles from the database on every request, so a role change or a deactivation applies
 * at once and not only at the next sign-in.
 */
export async function getViewer(requestHeaders: Headers): Promise<Viewer | null> {
    const session = await getAuth().api.getSession({ headers: requestHeaders });
    if (!session) return null;
    const [found] = await db
        .select({
            id: user.id,
            name: user.name,
            email: user.email,
            roles: user.roles,
            picture: profilePicture.version,
            deactivatedAt: user.deactivatedAt,
        })
        .from(user)
        .leftJoin(profilePicture, eq(profilePicture.userId, user.id))
        .where(eq(user.id, session.user.id));
    if (!found) return null;
    const { deactivatedAt, ...viewer } = found;
    return deactivatedAt ? null : viewer;
}

const currentViewer = cache(async () => getViewer(await headers()));

/**
 * For pages. Call it in every page, not only in a layout: layouts are not rendered again when
 * navigating between their pages. `next` is where signing in leads to; see `safeNext`.
 */
export async function requireViewer(role?: Role, next?: string): Promise<Viewer> {
    const viewer = await currentViewer();
    if (!viewer) redirect(next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in");
    if (role && !viewer.roles.includes(role)) redirect("/");
    return viewer;
}
