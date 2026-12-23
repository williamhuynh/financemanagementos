/** Phone screenshots stay readable at this width; long scrolling ones need the height. */
const MAX_SHORT_SIDE = 1400;
const MAX_LONG_SIDE = 5000;

export const isImageFile = (file: File) =>
  file.type.startsWith("image/") || /\.(png|jpe?g|webp|heic|heif)$/i.test(file.name);

/** Make a screenshot small enough to send. Redrawing also drops hidden data such as location. */
export async function shrinkImage(file: File): Promise<File> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This picture could not be opened. Use a PNG or JPEG screenshot.");
  }
  const scale = Math.min(
    1,
    MAX_SHORT_SIDE / Math.min(bitmap.width, bitmap.height),
    MAX_LONG_SIDE / Math.max(bitmap.width, bitmap.height)
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
  if (!blob) throw new Error("This picture could not be opened. Use a PNG or JPEG screenshot.");
  return new File([blob], `${file.name.replace(/\.\w+$/, "")}.jpg`, { type: "image/jpeg" });
}
