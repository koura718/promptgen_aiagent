export type ImageInfo = {
  bytes: ArrayBuffer;
  mime: string;
  sha256: string;
  ext: string;
};

const ALLOWED = new Map<string, string>([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"]
]);

export async function readAndValidateImage(file: File, maxBytes: number): Promise<ImageInfo> {
  const mime = file.type || "";
  const ext = ALLOWED.get(mime);
  if (!ext) throw new Response("Unsupported image type", { status: 415 });

  if (file.size > maxBytes) throw new Response("Image too large", { status: 413 });

  const bytes = await file.arrayBuffer();
  const sha256 = await sha256HexBytes(bytes);

  return { bytes, mime, sha256, ext };
}

export async function sha256HexBytes(buf: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", buf);
  const bytes = new Uint8Array(hash);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function normalizeHint(hint: string): string {
  return hint.trim().replace(/\s+/g, " ");
}
