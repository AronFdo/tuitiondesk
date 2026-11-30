import { createClient } from "@/lib/supabase/server";

// Student photos and the institute logo are served from our own routes
// (app/media) instead of signed storage links. A signed link is different
// every time it is made, so the browser could never reuse a downloaded image
// and every list load re-signed every photo. These links only change when the
// image does, so the browser keeps each image for a year.
//
// The routes download with the signed-in person's own session, so storage row
// security decides who may see each image, exactly as it did for signing.

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function encodePath(path: string) {
  return path.split("/").map(encodeURIComponent).join("/");
}

// Photo paths get a new random name on every upload, so the path itself
// identifies the version.
export function photoUrl(path: string) {
  return `/media/photos/${encodePath(path)}`;
}

// The same photos keyed by storage path, for loaders that map rows to links.
export function photoUrls(paths: (string | null)[]): Map<string, string> {
  const urls = new Map<string, string>();
  for (const path of paths) {
    if (path) {
      urls.set(path, photoUrl(path));
    }
  }
  return urls;
}

// The logo is replaced in place, so the institute's updated_at marks the
// version (any institute edit bumps it, which only costs one re-download).
export function logoUrl(institute: { logo_path: string | null; updated_at: string }) {
  if (!institute.logo_path) {
    return null;
  }
  return `/media/logo/${encodePath(institute.logo_path)}?v=${encodeURIComponent(institute.updated_at)}`;
}

// The image at path in bucket, if the signed-in person may read it.
export async function storageImage(bucket: string, segments: string[]) {
  const path = segments.join("/");
  if (segments.length < 2 || segments.some((part) => part === "" || part === "." || part === "..")) {
    return notFound();
  }

  const supabase = await createClient();
  const { data, error } = await supabase.storage.from(bucket).download(path);
  // Only plain raster images: anything else (an SVG, say) could run script
  // when opened directly on this origin.
  if (error || !data || !IMAGE_TYPES.has(data.type)) {
    return notFound();
  }

  return new Response(data, {
    headers: {
      "Content-Type": data.type,
      "Content-Length": String(data.size),
      // private: per-person access, so shared caches must not keep it.
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

function notFound() {
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  });
}
