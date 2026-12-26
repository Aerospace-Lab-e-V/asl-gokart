import { getViewer } from "~/server/auth/viewer";
import { db } from "~/server/db";
import { getPicture } from "~/server/drivers/profile";

/** A driver's picture, for everyone signed in. Pages add its version, so it can be kept forever. */
export async function GET(
    request: Request,
    { params }: { params: Promise<{ userId: string }> }
): Promise<Response> {
    if (!(await getViewer(request.headers))) return new Response(null, { status: 401 });
    const picture = await getPicture(db, (await params).userId);
    if (!picture) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(picture), {
        headers: {
            "Content-Type": "image/webp",
            "Cache-Control": "private, max-age=31536000, immutable",
        },
    });
}
