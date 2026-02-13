import { analyzeImageToJson, type Extracted } from "./gemini";

export interface GeminiProxyRequest {
  apiKey: string;
  model: string;
  mime: string;
  base64: string;
  hint: string;
}

export class GeminiProxy implements DurableObject {
  constructor(
    private readonly state: DurableObjectState,
    private readonly env: unknown
  ) {}

  async fetch(request: Request): Promise<Response> {
    try {
      const params: GeminiProxyRequest = await request.json();
      const result: Extracted = await analyzeImageToJson(
        { GEMINI_API_KEY: params.apiKey, GEMINI_MODEL: params.model },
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
