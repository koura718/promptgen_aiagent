import { analyzeImageToJson, type Extracted } from "./gemini";

export interface GeminiProxyRequest {
  apiKey: string;
  model: string;
  mime: string;
  base64: string;
  hint: string;
}

function requireNonEmpty(value: unknown, name: string): string {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v) throw new Error(`${name} is required`);
  return v;
}

export class GeminiProxy implements DurableObject {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: unknown
  ) {}

  async fetch(request: Request): Promise<Response> {
    try {
      const params: GeminiProxyRequest = await request.json();
      const apiKey = requireNonEmpty((params as any).apiKey, "apiKey");
      const model = requireNonEmpty((params as any).model, "model");
      const result: Extracted = await analyzeImageToJson(
        { GEMINI_API_KEY: apiKey, GEMINI_MODEL: model },
        params.mime,
        params.base64,
        params.hint
      );
      return new Response(JSON.stringify(result), {
        headers: { "content-type": "application/json" },
      });
    } catch (e: any) {
      return new Response(
        JSON.stringify({ error: e.message || "GeminiProxy error" }),
        { status: 500, headers: { "content-type": "application/json" } }
      );
    }
  }
}
