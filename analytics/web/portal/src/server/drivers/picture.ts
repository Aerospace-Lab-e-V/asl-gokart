import "server-only";

import sharp from "sharp";

import { UserChangeError } from "~/server/users/service";

/** See `Driver.picture` in commands.proto: a bigger one would keep karts offline. */
export const KART_MAX_BYTES = 6 * 1024;
const KART_SIZE = 128;
const PORTAL_SIZE = 256;
/** The browser sends 512 x 512 (profile-form.tsx). */
const MAX_PIXELS = 1024 * 1024;

/**
 * Both sizes of an uploaded picture. They are drawn anew, so nothing else that was in the file,
 * such as where a photo was taken, is kept or passed on.
 */
export async function renderPicture(upload: Buffer): Promise<{ webp: Buffer; kartJpeg: Buffer }> {
    // Only what the browser sends; the library would open many other formats.
    if (upload.readUIntBE(0, 3) !== 0xffd8ff) throw notAPicture();
    const square = (size: number) =>
        sharp(upload, { limitInputPixels: MAX_PIXELS }).autoOrient().resize(size, size);
    try {
        const webp = await square(PORTAL_SIZE).webp({ quality: 82 }).toBuffer();
        for (const quality of [80, 65, 50, 35, 20, 5]) {
            const kartJpeg = await square(KART_SIZE).jpeg({ quality }).toBuffer();
            if (kartJpeg.length <= KART_MAX_BYTES) return { webp, kartJpeg };
        }
    } catch {
        // Broken or too large.
    }
    throw notAPicture();
}

const notAPicture = () => new UserChangeError("This picture can't be used. Try another one.");
