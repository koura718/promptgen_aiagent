import { normalizeHint } from "./image";

export type Extracted = {
  subject: string;
  clothing: string[];
  background: string;
  lighting: string;
  camera: string;
  style: string[];
  mood: string[];
  text_elements: string[];
};

export type OpenRouterEnv = {
  OPENROUTER_API_KEY: string;
  OPENROUTER_BASE_URL: string;
  OPENROUTER_DEFAULT_MODEL: string;
  OPENROUTER_FALLBACK_MODEL?: string;
  OPENROUTER_APP_REFERER?: string;
  OPENROUTER_APP_TITLE?: string;
};

type ChatReq = {
  model: string;
  messages: Array<{
    role: "system" | "user" | "assistant";
    content:
      | string
      | Array<
          | { type: "text"; text: string }
          | { type: "image_url"; image_url: { url: string } }
        >;
  }>;
  temperature?: number;
};

type OpenAIChatResp = {
  id: string;
  choices?: Array<{ message?: { role?: string; content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};

function nowMs() {
  return Date.now();
}

function safeErr(s: string) {
  return (s ?? "").slice(0, 500);
}

function shouldFallback(status: number, bodyText: string) {
  if (status === 429) return true;
  if (status >= 500) return true;
  if (bodyText.toLowerCase().includes("rate limit")) return true;
  return false;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean);
}

function parseExtractedStrict(text: string): Extracted {
  const obj = JSON.parse(text) as any;
  if (!obj || typeof obj !== "object") throw new Error("LLM response is not a JSON object");

  const subject = typeof obj.subject === "string" ? obj.subject.trim() : "";
  const background = typeof obj.background === "string" ? obj.background.trim() : "";
  const lighting = typeof obj.lighting === "string" ? obj.lighting.trim() : "";
  const camera = typeof obj.camera === "string" ? obj.camera.trim() : "";
  const clothing = toStringArray(obj.clothing);
  const style = toStringArray(obj.style);
  const mood = toStringArray(obj.mood);
  const textElements = toStringArray(obj.text_elements);

  if (!subject || !background || !lighting || !camera) {
    throw new Error("LLM JSON missing required string fields");
  }

  return {
    subject,
    clothing,
    background,
    lighting,
    camera,
    style,
    mood,
    text_elements: textElements,
  };
}

function buildInstruction(hint: string): string {
  return `
You are an image analyst for prompt engineering.
Return STRICT JSON only (no markdown, no code fences).
Language: English.
Task: Describe the image into the following JSON schema:

{
  "subject": string,
  "clothing": string[],
  "background": string,
  "lighting": string,
  "camera": string,
  "style": string[],
  "mood": string[],
  "text_elements": string[]
}

Rules:
- Be concise but specific.
- If you are unsure, make the best guess without hedging.
- If there is no text in the image, text_elements should be [].
User hint (may be empty): "${normalizeHint(hint)}"
`.trim();
}

async function callOpenRouter(
  env: OpenRouterEnv,
  payload: ChatReq,
  requestId: string
): Promise<{ ok: boolean; status: number; text: string; model: string }> {
  const t0 = nowMs();
  const url = `${env.OPENROUTER_BASE_URL}/chat/completions`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
    "Content-Type": "application/json",
    "X-Request-Id": requestId,
  };
  if (env.OPENROUTER_APP_REFERER) headers["HTTP-Referer"] = env.OPENROUTER_APP_REFERER;
  if (env.OPENROUTER_APP_TITLE) headers["X-OpenRouter-Title"] = env.OPENROUTER_APP_TITLE;

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  const dt = nowMs() - t0;

  console.log(
    JSON.stringify({
      level: "info",
      msg: "openrouter_call",
      requestId,
      model: payload.model,
      status: res.status,
      latencyMs: dt,
    })
  );

  return { ok: res.ok, status: res.status, text, model: payload.model };
}

export async function analyzeImageToJson(
  env: OpenRouterEnv,
  mime: string,
  base64: string,
  hint: string,
  requestId: string
): Promise<{ extracted: Extracted; model: string }> {
  if (!env.OPENROUTER_API_KEY?.trim()) throw new Error("OPENROUTER_API_KEY is not configured (empty)");
  if (!env.OPENROUTER_BASE_URL?.trim()) throw new Error("OPENROUTER_BASE_URL is not configured (empty)");
  if (!env.OPENROUTER_DEFAULT_MODEL?.trim()) throw new Error("OPENROUTER_DEFAULT_MODEL is not configured (empty)");

  const instruction = buildInstruction(hint);
  const dataUrl = `data:${mime};base64,${base64}`;

  const candidates = [env.OPENROUTER_DEFAULT_MODEL, env.OPENROUTER_FALLBACK_MODEL ?? ""]
    .map((x) => x.trim())
    .filter(Boolean);

  let lastError: { status: number; body: string; model: string; reason: string } | null = null;

  for (const model of candidates) {
    const payload: ChatReq = {
      model,
      temperature: 0.2,
      messages: [
        { role: "system", content: "You are a strict JSON formatter." },
        {
          role: "user",
          content: [
            { type: "text", text: instruction },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    };

    const result = await callOpenRouter(env, payload, requestId);

    if (!result.ok) {
      if (shouldFallback(result.status, result.text)) {
        lastError = {
          status: result.status,
          body: safeErr(result.text),
          model,
          reason: "upstream_error",
        };
        continue;
      }
      throw new Error(`OpenRouter upstream error: status=${result.status} model=${model} detail=${safeErr(result.text)}`);
    }

    let data: OpenAIChatResp;
    try {
      data = JSON.parse(result.text) as OpenAIChatResp;
    } catch {
      lastError = {
        status: result.status,
        body: safeErr(result.text),
        model,
        reason: "non_json_upstream",
      };
      continue;
    }

    const usage = data.usage ?? {};
    console.log(
      JSON.stringify({
        level: "info",
        msg: "llm_usage",
        requestId,
        model,
        promptTokens: usage.prompt_tokens,
        completionTokens: usage.completion_tokens,
        totalTokens: usage.total_tokens,
      })
    );

    const content = data.choices?.[0]?.message?.content ?? "";
    if (!content || typeof content !== "string") {
      lastError = {
        status: result.status,
        body: "empty message content",
        model,
        reason: "empty_content",
      };
      continue;
    }

    try {
      const extracted = parseExtractedStrict(content);
      return { extracted, model };
    } catch (e: any) {
      lastError = {
        status: result.status,
        body: safeErr(String(e?.message ?? e)),
        model,
        reason: "invalid_json_schema",
      };
      continue;
    }
  }

  const meta = lastError
    ? `model=${lastError.model}; status=${lastError.status}; reason=${lastError.reason}; detail=${lastError.body}`
    : "unknown";
  throw new Error(`All models failed: ${meta}`);
}
