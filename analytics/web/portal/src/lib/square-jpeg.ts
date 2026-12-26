const SIZE = 512;

/**
 * The middle of a picture as base64 JPEG. Made in the browser, because photos are larger than what
 * the proxies in front of the portal let through. Rejects files the browser can't show.
 */
export async function squareJpeg(file: Blob): Promise<string> {
    const picture = await createImageBitmap(file);
    const side = Math.min(picture.width, picture.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const context = canvas.getContext("2d")!;
    // JPEG has no transparency.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, SIZE, SIZE);
    context.imageSmoothingQuality = "high";
    const [x, y] = [(picture.width - side) / 2, (picture.height - side) / 2];
    context.drawImage(picture, x, y, side, side, 0, 0, SIZE, SIZE);
    picture.close();
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1]!;
}
