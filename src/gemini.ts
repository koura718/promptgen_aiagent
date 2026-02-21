import { normalizeHint } from "./image";

export type GeminiEnv = {
  GEMINI_API_KEY: string;
  GEMINI_MODEL: string;
};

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

export async function analyzeImageToJson(
  env: GeminiEnv,
  mime: string,
  base64: string,
  hint: string
): Promise<Extracted> {
  if (!env.GEMINI_API_KEY || !env.GEMINI_API_KEY.trim()) {
    throw new Error("GEMINI_API_KEY is not configured (empty)");
  }
  if (!env.GEMINI_MODEL || !env.GEMINI_MODEL.trim()) {
    throw new Error("GEMINI_MODEL is not configured (empty)");
  }
  const model = env.GEMINI_MODEL;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  const instruction = `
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

  const body = {
    contents: [
      {
        parts: [
          { text: instruction },
          { inlineData: { mimeType: mime, data: base64 } }
        ]
      }
    ]
  };

  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const t = await res.text().catch(() => "");
    if (res.status === 400 && t.includes("location is not supported")) {
      throw new Error(
        `Gemini API地域制限エラー: このWorkerのエッジロケーションからGemini APIを利用できません。` +
        `Google AI Studioで課金アカウントをリンクするか、再試行してください。`
      );
    }
    throw new Error(`Gemini API error: ${res.status} ${t}`);
  }

  const json = await res.json() as any;
  const text = json?.candidates?.[0]?.content?.parts?.map((p: any) => p.text).filter(Boolean).join("\n") ?? "";
  if (!text) throw new Error("Gemini returned empty response");

  return JSON.parse(text) as Extracted;
}
