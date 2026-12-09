/**
 * A photo scaled down in the browser before it is uploaded: the longest side
 * to `maxSide` pixels, as JPEG. Recipe pictures were refused over 5 MB, and a
 * phone photo is often more; the server keeps remote pictures at 1600 px
 * (lib/recipe-image-keep.ts), so that is what an upload gets too.
 *
 * A picture already small enough, or one the browser cannot decode, goes up
 * as it is: the server still checks type and size.
 */
export async function scaleImageForUpload(file: File, maxSide = 1600, quality = 0.85): Promise<File> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= 1.5 * 1024 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    // JPEG has no transparency: without a fill, a transparent PNG's
    // background would come out black.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
