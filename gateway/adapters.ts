// Provider adapters for the shmsw AI gateway.
// Pure functions only (no Deno/Node APIs) so they can be unit-tested anywhere.
//
// Wire format the app sends (provider-neutral):
//   messages: [{ role: "system"|"user"|"assistant", content: string | Part[] }]
//   Part:     { type: "text", text } | { type: "image", media_type: "image/jpeg", data: "<base64>" }

export type Part =
  | { type: "text"; text: string }
  | { type: "image"; media_type: string; data: string };

export type Message = { role: "system" | "user" | "assistant"; content: string | Part[] };

export type ModelConfig = {
  provider_type: "openai_compatible" | "anthropic" | "gemini";
  base_url: string | null;
  model_id: string;
  api_key: string;
  supports_vision: boolean;
};

export type CallOptions = { max_tokens: number; temperature?: number };

export type ProviderRequest = { url: string; headers: Record<string, string>; body: unknown };

export type ProviderResult = {
  text: string;
  finish_reason: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
};

export class InputError extends Error {}

const ROLES = new Set(["system", "user", "assistant"]);
const MAX_MESSAGES = 100;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

/** Validate and normalise the client's messages. Throws InputError on bad input. */
export function normalizeMessages(input: unknown): Message[] {
  if (!Array.isArray(input) || input.length === 0) throw new InputError("messages must be a non-empty array");
  if (input.length > MAX_MESSAGES) throw new InputError(`too many messages (max ${MAX_MESSAGES})`);
  const out: Message[] = [];
  for (const m of input) {
    if (!m || typeof m !== "object") throw new InputError("invalid message");
    const role = (m as { role?: unknown }).role;
    const content = (m as { content?: unknown }).content;
    if (typeof role !== "string" || !ROLES.has(role)) throw new InputError("invalid message role");
    if (typeof content === "string") {
      out.push({ role: role as Message["role"], content });
      continue;
    }
    if (!Array.isArray(content) || content.length === 0) throw new InputError("invalid message content");
    const parts: Part[] = [];
    for (const p of content) {
      const t = (p as { type?: unknown })?.type;
      if (t === "text" && typeof (p as { text?: unknown }).text === "string") {
        parts.push({ type: "text", text: (p as { text: string }).text });
      } else if (
        t === "image" &&
        typeof (p as { data?: unknown }).data === "string" &&
        IMAGE_TYPES.has((p as { media_type?: string }).media_type ?? "")
      ) {
        parts.push({ type: "image", media_type: (p as { media_type: string }).media_type, data: (p as { data: string }).data });
      } else {
        throw new InputError("unsupported content part");
      }
    }
    if (role !== "user" && parts.some((p) => p.type === "image")) throw new InputError("images are only allowed in user messages");
    out.push({ role: role as Message["role"], content: parts });
  }
  if (!out.some((m) => m.role !== "system")) throw new InputError("at least one user or assistant message is required");
  return out;
}

export function hasImages(messages: Message[]): boolean {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image"));
}

/** Rough size of the request text, used only when a provider returns no usage numbers. */
export function estimateInputTokens(messages: Message[]): number {
  let chars = 0;
  for (const m of messages) {
    if (typeof m.content === "string") chars += m.content.length;
    else for (const p of m.content) chars += p.type === "text" ? p.text.length : 1500; // images ~ flat cost
  }
  return Math.max(1, Math.ceil(chars / 4));
}

export function estimateOutputTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 3.5));
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");

function textOf(content: string | Part[]): string {
  return typeof content === "string" ? content : content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
}

export function buildRequest(model: ModelConfig, messages: Message[], opts: CallOptions): ProviderRequest {
  switch (model.provider_type) {
    case "openai_compatible": {
      const base = trimSlash(model.base_url ?? "");
      const isOpenAI = /^https:\/\/api\.openai\.com(\/|$)/i.test(base);
      const body: Record<string, unknown> = {
        model: model.model_id,
        messages: messages.map((m) => ({
          role: m.role,
          content: typeof m.content === "string"
            ? m.content
            : m.content.map((p) =>
              p.type === "text"
                ? { type: "text", text: p.text }
                : { type: "image_url", image_url: { url: `data:${p.media_type};base64,${p.data}` } }
            ),
        })),
      };
      // Current OpenAI models reject max_tokens; most other compatible providers still expect it.
      body[isOpenAI ? "max_completion_tokens" : "max_tokens"] = opts.max_tokens;
      if (opts.temperature !== undefined) body.temperature = opts.temperature;
      return {
        url: `${base}/chat/completions`,
        headers: { "content-type": "application/json", authorization: `Bearer ${model.api_key}` },
        body,
      };
    }
    case "anthropic": {
      const base = trimSlash(model.base_url ?? "https://api.anthropic.com");
      const system = messages.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n\n");
      const body: Record<string, unknown> = {
        model: model.model_id,
        max_tokens: opts.max_tokens,
        messages: messages.filter((m) => m.role !== "system").map((m) => ({
          role: m.role,
          content: typeof m.content === "string"
            ? m.content
            : m.content.map((p) =>
              p.type === "text"
                ? { type: "text", text: p.text }
                : { type: "image", source: { type: "base64", media_type: p.media_type, data: p.data } }
            ),
        })),
      };
      if (system) body.system = system;
      if (opts.temperature !== undefined) body.temperature = opts.temperature;
      return {
        url: `${base}/v1/messages`,
        headers: { "content-type": "application/json", "x-api-key": model.api_key, "anthropic-version": "2023-06-01" },
        body,
      };
    }
    case "gemini": {
      const base = trimSlash(model.base_url ?? "https://generativelanguage.googleapis.com");
      const system = messages.filter((m) => m.role === "system").map((m) => textOf(m.content)).join("\n\n");
      const generationConfig: Record<string, unknown> = { maxOutputTokens: opts.max_tokens };
      if (opts.temperature !== undefined) generationConfig.temperature = opts.temperature;
      const body: Record<string, unknown> = {
        contents: messages.filter((m) => m.role !== "system").map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: typeof m.content === "string"
            ? [{ text: m.content }]
            : m.content.map((p) =>
              p.type === "text" ? { text: p.text } : { inlineData: { mimeType: p.media_type, data: p.data } }
            ),
        })),
        generationConfig,
      };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      return {
        url: `${base}/v1beta/models/${encodeURIComponent(model.model_id)}:generateContent`,
        headers: { "content-type": "application/json", "x-goog-api-key": model.api_key },
        body,
      };
    }
  }
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

export function parseResponse(type: ModelConfig["provider_type"], json: any): ProviderResult {
  switch (type) {
    case "openai_compatible": {
      const choice = json?.choices?.[0];
      const c = choice?.message?.content;
      const text = typeof c === "string"
        ? c
        : Array.isArray(c)
        ? c.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("")
        : "";
      return {
        text,
        finish_reason: choice?.finish_reason ?? null,
        input_tokens: num(json?.usage?.prompt_tokens),
        output_tokens: num(json?.usage?.completion_tokens),
      };
    }
    case "anthropic": {
      const text = Array.isArray(json?.content)
        ? json.content.filter((b: any) => b?.type === "text").map((b: any) => b.text ?? "").join("")
        : "";
      return {
        text,
        finish_reason: json?.stop_reason ?? null,
        input_tokens: num(json?.usage?.input_tokens),
        output_tokens: num(json?.usage?.output_tokens),
      };
    }
    case "gemini": {
      const cand = json?.candidates?.[0];
      const text = Array.isArray(cand?.content?.parts)
        ? cand.content.parts.filter((p: any) => typeof p?.text === "string" && !p?.thought).map((p: any) => p.text).join("")
        : "";
      const u = json?.usageMetadata;
      const prompt = num(u?.promptTokenCount);
      const total = num(u?.totalTokenCount);
      // Output = total - prompt, so hidden "thinking" tokens (which Gemini bills as output) are counted too.
      const output = total !== null && prompt !== null ? Math.max(0, total - prompt) : num(u?.candidatesTokenCount);
      return { text, finish_reason: cand?.finishReason ?? null, input_tokens: prompt, output_tokens: output };
    }
  }
}

/** Remove anything that looks like a credential from a provider error before it is stored or shown. */
export function sanitizeError(raw: string, apiKey: string): string {
  let s = raw.slice(0, 600);
  if (apiKey && apiKey.length >= 6) s = s.split(apiKey).join("[redacted]");
  s = s.replace(/\b(sk|rk|pk)-[A-Za-z0-9_-]{6,}/g, "[redacted]")
    .replace(/\bAIza[0-9A-Za-z_-]{10,}/g, "[redacted]")
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+\/-]{8,}/gi, "$1 [redacted]");
  return s.replace(/\s+/g, " ").trim();
}

export function estimateCost(inputTokens: number, outputTokens: number, inPer1m: number, outPer1m: number): number {
  return (inputTokens * inPer1m + outputTokens * outPer1m) / 1_000_000;
}
