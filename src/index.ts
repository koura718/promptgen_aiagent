import { requireAccessUser } from "./access";
import { readAndValidateImage, normalizeHint, sha256HexBytes } from "./image";
import { analyzeImageToJson, type Extracted } from "./gemini";
import { buildNanoBananaPrompt } from "./prompts";
import { findCached, insertGeneration } from "./db";
export { GeminiProxy } from "./gemini-do";

export type Env = {
  // Access
  CF_ACCESS_TEAM_DOMAIN: string;
  CF_ACCESS_AUD: string;
  BYPASS_ACCESS?: string;

  // R2 / D1
  R2_IMAGES: R2Bucket;
  DB: D1Database;

  // Gemini
  GEMINI_API_KEY: string;
  GEMINI_MODEL: string;

  // Durable Object for Gemini API calls (region-safe)
  GEMINI_DO: DurableObjectNamespace;

  MAX_IMAGE_BYTES: string;
};

function requireNonEmptyEnv(value: string | undefined, name: string): string {
  const v = (value ?? "").trim();
  if (!v) {
    throw new Error(
      `${name} is not configured. Set it as a Worker secret/variable for the Production environment.`
    );
  }
  return v;
}

function json(data: any, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

function uuid() {
  return crypto.randomUUID();
}

function nowIso() {
  return new Date().toISOString();
}

async function sha256HexText(s: string) {
  const enc = new TextEncoder().encode(s);
  const hash = await crypto.subtle.digest("SHA-256", enc);
  const bytes = new Uint8Array(hash);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function callGeminiViaProxy(
  env: Env,
  mime: string,
  base64: string,
  hint: string
): Promise<Extracted> {
  const doId = env.GEMINI_DO.newUniqueId({ locationHint: "wnam" });
  const stub = env.GEMINI_DO.get(doId);
  const res = await stub.fetch("https://do-internal/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL,
      mime,
      base64,
      hint,
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "DO proxy error" })) as any;
    throw new Error(body.error || `GeminiProxy returned ${res.status}`);
  }
  return (await res.json()) as Extracted;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    // ---- Audit log (minimal) ----
    const rid = crypto.randomUUID();
    const start = Date.now();

    try {
      if (!url.pathname.startsWith("/api/")) return new Response("Not Found", { status: 404 });

      // Auth (Access)
      //const user = await requireAccessUser(req, env);
      // Auth (Access) - local bypass
      const bypass = env.BYPASS_ACCESS === "true";
      const user = bypass
        ? { email: "local@example.com", userKey: "localdev0000000000".slice(0, 16) }
        : await requireAccessUser(req, env);

      if (url.pathname === "/api/analyze" && req.method === "POST") {
        // Fail fast on missing configuration (avoid confusing upstream errors)
        requireNonEmptyEnv(env.GEMINI_MODEL, "GEMINI_MODEL");
        requireNonEmptyEnv(env.GEMINI_API_KEY, "GEMINI_API_KEY");

        const ct = req.headers.get("content-type") ?? "";
        if (!ct.includes("multipart/form-data")) {
          return new Response("Bad Request", { status: 400 });
        }

        const form = await req.formData();
        const file = form.get("file");
        const hintRaw = String(form.get("hint") ?? "");
        const hint = normalizeHint(hintRaw);

        if (!(file instanceof File)) return new Response("file is required", { status: 400 });

        const maxBytes = Number(env.MAX_IMAGE_BYTES || "6291456");
        const img = await readAndValidateImage(file, maxBytes);
        const hintSha = await sha256HexText(hint || "<empty>");

        // Cache lookup (same user + same image + same hint)
        const cached = await findCached(env, user.userKey, img.sha256, hintSha);
        if (cached) {
          console.log(JSON.stringify({
            rid, event: "cache_hit", user: user.userKey, image_sha256: img.sha256, hint_sha256: hintSha,
            path: url.pathname, ms: Date.now() - start
          }));
          return json({
            id: cached.id,
            prompt_en: cached.prompt_en,
            extracted: JSON.parse(cached.extracted_json),
            image_r2_key: cached.image_r2_key,
            created_at: cached.created_at,
            cache: true
          });
        }

        // Store image to R2 (NO public URL)
        const y = new Date();
        const yyyy = String(y.getUTCFullYear());
        const mm = String(y.getUTCMonth() + 1).padStart(2, "0");
        const userKeyPrefix = user.userKey;
        const imageR2Key = `images/${userKeyPrefix}/${yyyy}/${mm}/${img.sha256}.${img.ext}`;

        await env.R2_IMAGES.put(imageR2Key, img.bytes, {
          httpMetadata: { contentType: img.mime },
          customMetadata: {
            user_key: user.userKey,
            image_sha256: img.sha256
          }
        });

        // Gemini analyze (vision -> JSON) via Durable Object in US region
        const uint8 = new Uint8Array(img.bytes);
        let binary = "";
        const chunkSize = 8192;
        for (let i = 0; i < uint8.length; i += chunkSize) {
          binary += String.fromCharCode(...uint8.subarray(i, i + chunkSize));
        }
        const base64 = btoa(binary);
        const extracted = await callGeminiViaProxy(env, img.mime, base64, hint);

        // Build prompt
        const promptEn = buildNanoBananaPrompt(extracted, hint);

        // Save record
        const id = uuid();
        const createdAt = nowIso();
        await insertGeneration(env, {
          id,
          userEmail: user.email,
          userKey: user.userKey,
          imageR2Key,
          imageSha: img.sha256,
          hintSha,
          hintText: hint,
          extracted,
          promptEn,
          createdAt
        });

        console.log(JSON.stringify({
          rid, event: "analyze_ok", user: user.userKey, id, image_sha256: img.sha256,
          hint_sha256: hintSha, path: url.pathname, ms: Date.now() - start
        }));

        return json({
          id,
          prompt_en: promptEn,
          extracted,
          image_r2_key: imageR2Key,
          created_at: createdAt,
          cache: false
        });
      }

      if (url.pathname === "/api/history" && req.method === "GET") {
        const limit = Math.min(Number(url.searchParams.get("limit") ?? "20"), 50);

        const rows = await env.DB.prepare(
          `SELECT id, prompt_en, image_r2_key, created_at
           FROM generations
           WHERE user_key=?
           ORDER BY created_at DESC
           LIMIT ?`
        ).bind(user.userKey, limit).all();

        console.log(JSON.stringify({
          rid, event: "history_ok", user: user.userKey, count: rows.results.length,
          path: url.pathname, ms: Date.now() - start
        }));

        return json({ items: rows.results });
      }

      return new Response("Not Found", { status: 404 });
    } catch (e: any) {
      const errMsg = String(e?.message ?? e);
      const errStack = String(e?.stack ?? "");
      console.log(JSON.stringify({
        rid, event: "error", path: url.pathname, ms: Date.now() - start,
        message: errMsg, stack: errStack
      }));
      if (e instanceof Response) return e;
      return json({ error: "Internal Server Error", detail: errMsg }, 500);
    }
  }
};
