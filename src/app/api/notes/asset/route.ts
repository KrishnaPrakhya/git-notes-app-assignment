import path from "node:path";
import { readFile, realpath } from "node:fs/promises";

import { getNotesRepoRoot } from "@/lib/notes/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MEDIA_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

function validateAssetPath(candidate: string): string {
  if (
    !candidate ||
    candidate.includes("\0") ||
    candidate.includes("\\") ||
    path.posix.isAbsolute(candidate) ||
    candidate.normalize("NFC") !== candidate ||
    path.posix.normalize(candidate) !== candidate ||
    !candidate.startsWith("assets/")
  ) {
    throw new Error("Invalid asset path.");
  }

  if (!MEDIA_TYPES[path.posix.extname(candidate).toLowerCase()]) {
    throw new Error("Unsupported asset type.");
  }

  return candidate;
}

export async function GET(request: Request) {
  const candidate = new URL(request.url).searchParams.get("path");
  if (!candidate) {
    return Response.json({ error: "An asset path is required." }, { status: 400 });
  }

  try {
    const assetPath = validateAssetPath(candidate);
    const repoRoot = await getNotesRepoRoot();
    const assetsRoot = await realpath(path.join(repoRoot, "assets"));
    const absolutePath = path.resolve(repoRoot, ...assetPath.split("/"));
    const realAssetPath = await realpath(absolutePath);
    const relativePath = path.relative(assetsRoot, realAssetPath);

    if (
      relativePath.startsWith(`..${path.sep}`) ||
      relativePath === ".." ||
      path.isAbsolute(relativePath)
    ) {
      return Response.json({ error: "The asset resolves outside assets/." }, { status: 400 });
    }

    const file = await readFile(realAssetPath);
    const mediaType = MEDIA_TYPES[path.extname(realAssetPath).toLowerCase()];
    return new Response(new Uint8Array(file), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
        "Content-Type": mediaType,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return Response.json({ error: "That asset no longer exists." }, { status: 404 });
    }

    if (error instanceof Error && (error.message === "Invalid asset path." || error.message === "Unsupported asset type.")) {
      return Response.json({ error: error.message }, { status: 400 });
    }

    console.error("Failed to read asset", error);
    return Response.json({ error: "The asset could not be read." }, { status: 500 });
  }
}
