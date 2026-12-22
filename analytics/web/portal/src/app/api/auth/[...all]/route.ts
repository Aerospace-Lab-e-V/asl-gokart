import { getAuth, SSO_PROVIDER } from "~/server/auth/config";

/**
 * better-auth brings many more endpoints, for example to change one's own name. Only what the
 * sign-in needs is reachable; a list of what to block would miss endpoints added by updates.
 */
const ALLOWED = new Set([
    "POST /api/auth/sign-in/social",
    `GET /api/auth/callback/${SSO_PROVIDER}`,
    "POST /api/auth/sign-out",
]);

async function handle(request: Request): Promise<Response> {
    if (!ALLOWED.has(`${request.method} ${new URL(request.url).pathname}`)) {
        return new Response("Not found", { status: 404 });
    }
    return getAuth().handler(request);
}

export { handle as GET, handle as POST };
