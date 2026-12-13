// shmsw AI gateway.
// The Android app calls this instead of any provider. It authenticates the user, enforces
// the limits set in the admin dashboard, calls the configured model, and records token usage
// (numbers only — message content is never stored).
//
// POST /functions/v1/shmsw-gateway   Authorization: Bearer <user access token>
// { "model": "<slug>"?, "messages": [...], "max_tokens"?: n, "temperature"?: n }

import { createClient } from "npm:@supabase/supabase-js@2";
import {
  buildRequest,
  estimateCost,
  estimateInputTokens,
  estimateOutputTokens,
  hasImages,
  InputError,
  type ModelConfig,
  normalizeMessages,
  parseResponse,
  sanitizeError,
} from "./adapters.ts";

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const PROVIDER_TIMEOUT_MS = 100_000;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, apikey, x-client-info",
  "access-control-allow-methods": "POST, OPTIONS",
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json; charset=utf-8" } });

const fail = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { code, message, ...extra } });

const STATUS_FOR_CODE: Record<string, number> = {
  no_profile: 403,
  banned: 403,
  ai_blocked: 403,
  model_not_found: 404,
  daily_token_limit: 429,
  monthly_token_limit: 429,
  daily_request_limit: 429,
};

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return fail(405, "method_not_allowed", "POST only");

  // 1) who is calling
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return fail(401, "unauthorized", "سجّل الدخول أولاً");
  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) return fail(401, "unauthorized", "الجلسة غير صالحة، سجّل الدخول من جديد");
  const userId = userData.user.id;

  // 2) validate the request
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return fail(413, "too_large", "الطلب أكبر من الحد المسموح");
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "bad_request", "JSON غير صالح");
  }
  let messages;
  try {
    messages = normalizeMessages(body?.messages);
  } catch (e) {
    if (e instanceof InputError) return fail(400, "bad_request", e.message);
    throw e;
  }
  const slug = typeof body?.model === "string" ? body.model : null;
  const reqMax = body?.max_tokens;
  if (reqMax !== undefined && (!Number.isInteger(reqMax) || reqMax < 1)) return fail(400, "bad_request", "max_tokens must be a positive integer");
  const temp = body?.temperature;
  if (temp !== undefined && (typeof temp !== "number" || temp < 0 || temp > 2)) return fail(400, "bad_request", "temperature must be between 0 and 2");

  // 3) account, block, model and limits — all decided in the database
  const { data: prep, error: prepErr } = await admin.rpc("gateway_prepare", { p_user_id: userId, p_slug: slug });
  if (prepErr || !prep) {
    console.error("gateway_prepare failed", prepErr?.message);
    return fail(500, "internal", "حصل خطأ داخلي");
  }
  if (!prep.ok) return fail(STATUS_FOR_CODE[prep.code] ?? 403, prep.code, prep.message, prep.quota ? { quota: prep.quota } : {});

  const m = prep.model;
  const model: ModelConfig = {
    provider_type: m.provider_type,
    base_url: m.base_url,
    model_id: m.model_id,
    api_key: m.api_key,
    supports_vision: m.supports_vision,
  };
  if (hasImages(messages) && !model.supports_vision) {
    return fail(400, "vision_not_supported", "هذا النموذج لا يدعم الصور");
  }

  // 4) call the provider
  const maxTokens = Math.min(reqMax ?? m.max_output_tokens, m.max_output_tokens);
  const pr = buildRequest(model, messages, { max_tokens: maxTokens, temperature: temp });
  const started = Date.now();
  const log = (row: Record<string, unknown>) =>
    admin.from("usage_logs").insert({
      user_id: userId,
      model_id: m.id,
      model_slug: m.slug,
      model_name: m.display_name,
      latency_ms: Date.now() - started,
      ...row,
    }).then(({ error }) => {
      if (error) console.error("usage log failed", error.message);
    });

  let res: Response;
  try {
    res = await fetch(pr.url, {
      method: "POST",
      headers: pr.headers,
      body: JSON.stringify(pr.body),
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
  } catch (e) {
    const msg = sanitizeError(e instanceof Error ? e.message : String(e), model.api_key);
    await log({ status: "error", error: `network: ${msg}` });
    return fail(502, "provider_unreachable", "تعذّر الوصول إلى مزود النموذج، حاول مرة أخرى");
  }

  const text = await res.text();
  if (!res.ok) {
    await log({ status: "error", error: sanitizeError(`HTTP ${res.status}: ${text}`, model.api_key) });
    return fail(502, "provider_error", "مزود النموذج رجّع خطأ، حاول مرة أخرى", { provider_status: res.status });
  }
  let parsed;
  try {
    parsed = parseResponse(model.provider_type, JSON.parse(text));
  } catch {
    await log({ status: "error", error: "unparseable provider response" });
    return fail(502, "provider_error", "رد غير مفهوم من مزود النموذج");
  }

  // 5) meter. If the provider sent no usage numbers, estimate so nothing slips through uncounted.
  const estimated = parsed.input_tokens === null || parsed.output_tokens === null;
  const inTok = parsed.input_tokens ?? estimateInputTokens(messages);
  const outTok = parsed.output_tokens ?? estimateOutputTokens(parsed.text);
  const cost = estimateCost(inTok, outTok, Number(m.input_price_per_1m), Number(m.output_price_per_1m));
  await log({ status: "ok", input_tokens: inTok, output_tokens: outTok, est_cost: cost });

  const q = prep.quota;
  const quota = {
    ...q,
    used: {
      daily_tokens: Number(q.used.daily_tokens) + inTok + outTok,
      monthly_tokens: Number(q.used.monthly_tokens) + inTok + outTok,
      daily_requests: Number(q.used.daily_requests) + 1,
    },
  };

  return json(200, {
    id: crypto.randomUUID(),
    model: { slug: m.slug, name: m.display_name },
    message: { role: "assistant", content: parsed.text },
    finish_reason: parsed.finish_reason,
    usage: { input_tokens: inTok, output_tokens: outTok, total_tokens: inTok + outTok, estimated },
    quota,
  });
});
