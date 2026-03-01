export interface Env {
  OPENROUTER_API_KEY: string;
  OPENROUTER_BASE_URL: string; // "https://openrouter.ai/api/v1"
  APP_REFERER: string;         // "https://kora.win"
  APP_TITLE: string;           // "workers-llm-api"
  DEFAULT_MODEL: string;       // e.g. "openai/gpt-4.1-mini"
  FALLBACK_MODEL: string;      // e.g. "mistral/mistral-small"
  MAX_BUDGET_USD_SOFT: string; // e.g. "5.00"
  LOG_LEVEL: string;           // "info"
}

type ChatReq = {
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  model?: string;
  temperature?: number;
  max_tokens?: number;
  // OpenRouter/OpenAI互換の追加フィールドを必要に応じて
  // provider?: {...}
};

type OpenAIChatResp = {
  id: string;
  choices: Array<{ message: { role: string; content: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  // OpenRouterが返す追加情報があればここに
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function nowMs() { return Date.now(); }
function uuid() { return crypto.randomUUID(); }

async function getKeyInfo(env: Env) {
  // OpenRouter: GET /api/v1/key で残クレジット/レート制限等を取得可能 :contentReference[oaicite:7]{index=7}
  const r = await fetch("https://openrouter.ai/api/v1/key", {
    method: "GET",
    headers: {
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "HTTP-Referer": env.APP_REFERER,          // 任意ヘッダ :contentReference[oaicite:8]{index=8}
      "X-OpenRouter-Title": env.APP_TITLE,      // 任意ヘッダ :contentReference[oaicite:9]{index=9}
    },
  });
  if (!r.ok) return null;
  return await r.json();
}

function shouldFallback(status: number, bodyText: string) {
  // あなたのSLOに合わせて条件調整
  if (status === 429) return true;
  if (status >= 500) return true;
  // 例：特定エラー文字列で切替（必要なら）
  if (bodyText.includes("rate limit")) return true;
  return false;
}

async function callOpenRouter(env: Env, payload: ChatReq & { model: string }, requestId: string) {
  const t0 = nowMs();
  const url = `${env.OPENROUTER_BASE_URL}/chat/completions`;

  const r = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,  // Bearer認証 :contentReference[oaicite:10]{index=10}
      "Content-Type": "application/json",
      "HTTP-Referer": env.APP_REFERER,                    // 任意ヘッダ :contentReference[oaicite:11]{index=11}
      "X-OpenRouter-Title": env.APP_TITLE,                // 任意ヘッダ :contentReference[oaicite:12]{index=12}
      "X-Request-Id": requestId,
    },
    body: JSON.stringify(payload),
  });

  const text = await r.text();
  const dt = nowMs() - t0;

  // ログ（本文は残さない）
  console.log(JSON.stringify({
    level: "info",
    msg: "openrouter_call",
    requestId,
    model: payload.model,
    status: r.status,
    latencyMs: dt,
  }));

  return { r, text, latencyMs: dt };
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const requestId = req.headers.get("x-request-id") ?? uuid();

    if (req.method !== "POST") return json(405, { error: "Method Not Allowed", requestId });

    let input: ChatReq;
    try {
      input = await req.json();
    } catch {
      return json(400, { error: "Invalid JSON", requestId });
    }

    // ---- コスト上限（ソフト）: 残高/制限の確認（任意、重いならキャッシュ推奨） ----
    // GET /api/v1/key が使える :contentReference[oaicite:13]{index=13}
    // ※ keyInfo のスキーマは将来変更の可能性があるので、必要なフィールドだけ防御的に参照する
    const softBudget = Number(env.MAX_BUDGET_USD_SOFT || "0");
    if (softBudget > 0) {
      const keyInfo = await getKeyInfo(env);
      // ここで「残クレジットが少ないなら安いモデルへ」などを実装
      // keyInfo の具体フィールドは環境で確認し、存在チェックして使う
      // 例: if (keyInfo?.data?.credits_remaining < 0.5) { ... }
      void keyInfo;
    }

    // ---- モデル切替（ユーザ指定があれば尊重、なければDEFAULT） ----
    const primaryModel = input.model ?? env.DEFAULT_MODEL;
    const fallbackModel = env.FALLBACK_MODEL;

    // ---- フォールバック順 ----
    const candidates = [primaryModel, fallbackModel].filter(Boolean);

    let lastError: any = null;

    for (const model of candidates) {
      const payload: ChatReq & { model: string } = {
        ...input,
        model,
      };

      const { r, text } = await callOpenRouter(env, payload, requestId);

      if (r.ok) {
        let data: OpenAIChatResp;
        try {
          data = JSON.parse(text);
        } catch {
          return json(502, { error: "Upstream returned non-JSON", requestId, model });
        }

        // usageをメトリクス化（あれば）
        const usage = data.usage ?? {};
        console.log(JSON.stringify({
          level: "info",
          msg: "llm_usage",
          requestId,
          model,
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
          totalTokens: usage.total_tokens,
        }));

        return json(200, { requestId, model, data });
      }

      // 失敗 → フォールバックするか判定
      if (shouldFallback(r.status, text)) {
        lastError = { status: r.status, body: text, model };
        continue;
      }

      // フォールバックしない失敗はそのまま返す
      return json(r.status, { error: "Upstream error", requestId, model, detail: safeErr(text) });
    }

    // 全滅
    return json(502, { error: "All models failed", requestId, lastError });

    function safeErr(s: string) {
      // エラー本文をそのまま返すと情報漏洩リスクがあるので短縮
      return (s ?? "").slice(0, 500);
    }
  },
};