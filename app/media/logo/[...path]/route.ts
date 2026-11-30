import { storageImage } from "@/lib/media";

// The institute logo, for staff and parents of that institute (see lib/media.ts).
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path } = await params;
  return storageImage("institute-logos", path);
}
