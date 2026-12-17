/** Generate cache-versioned Cloudinary derivatives without modifying or cropping the uploaded original. */
export function cloudinaryLogoVariant(source: string | null | undefined, size: number): string | null {
  if (!source) return null;
  try {
    const url = new URL(source);
    if (url.protocol !== "https:" || url.hostname !== "res.cloudinary.com" || !url.pathname.includes("/image/upload/")) return null;
    url.pathname = url.pathname.replace("/image/upload/", `/image/upload/c_pad,w_${size},h_${size},b_auto/`);
    return url.toString();
  } catch { return null; }
}
