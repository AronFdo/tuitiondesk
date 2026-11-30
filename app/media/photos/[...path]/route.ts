import { storageImage } from "@/lib/media";
import { PHOTO_BUCKET } from "@/lib/student-photos";

// A student photo, for anyone whose session may read it (see lib/media.ts).
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path } = await params;
  return storageImage(PHOTO_BUCKET, path);
}
