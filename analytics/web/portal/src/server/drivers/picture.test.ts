import { randomBytes } from "node:crypto";

import sharp from "sharp";
import { expect, it, vi } from "vitest";

import { KART_MAX_BYTES, renderPicture } from "./picture";

vi.mock("server-only", () => ({}));
vi.mock("~/server/db", () => ({}));

const SIZE = { width: 512, height: 512 };
const plain = () => sharp({ create: { ...SIZE, channels: 3, background: "#0369a1" } });

it("makes both sizes and drops where the photo was taken", async () => {
    const upload = await plain()
        .withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "48/1 35/1 0/1" } })
        .jpeg()
        .toBuffer();
    expect((await sharp(upload).metadata()).exif).toBeDefined();
    const { webp, kartJpeg } = await renderPicture(upload);
    const portal = await sharp(webp).metadata();
    const kart = await sharp(kartJpeg).metadata();
    expect(portal).toMatchObject({ format: "webp", width: 256, height: 256 });
    expect(kart).toMatchObject({ format: "jpeg", width: 128, height: 128 });
    expect([portal.exif, kart.exif]).toEqual([undefined, undefined]);
});

it("keeps even noise small enough for the kart", async () => {
    // Coarse noise survives the scaling, which makes it the hardest picture to compress.
    const noise = await sharp(randomBytes(128 * 128 * 3), {
        raw: { width: 128, height: 128, channels: 3 },
    })
        .resize(512, 512, { kernel: "nearest" })
        .jpeg({ quality: 100 })
        .toBuffer();
    const { kartJpeg } = await renderPicture(noise);
    expect(kartJpeg.length).toBeLessThanOrEqual(KART_MAX_BYTES);
});

it("refuses anything but a picture from the browser", async () => {
    const refused = (upload: Buffer) =>
        expect(renderPicture(upload)).rejects.toThrow("This picture can't be used");
    await refused(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"));
    await refused(await plain().png().toBuffer());
    await refused(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(200)]));
    const huge = sharp({
        create: { width: 4000, height: 4000, channels: 3, background: "#ffffff" },
    });
    await refused(await huge.jpeg().toBuffer());
});
