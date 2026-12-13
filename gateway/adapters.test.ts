import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRequest,
  estimateCost,
  estimateInputTokens,
  hasImages,
  InputError,
  normalizeMessages,
  parseResponse,
  sanitizeError,
  type ModelConfig,
} from "./adapters.ts";

const base = { model_id: "m-1", api_key: "sk-secret-123456", supports_vision: true } as const;
const msgs = normalizeMessages([
  { role: "system", content: "كن مختصراً" },
  { role: "user", content: [{ type: "text", text: "ما هذا؟" }, { type: "image", media_type: "image/png", data: "QUJD" }] },
  { role: "assistant", content: "صورة" },
  { role: "user", content: "شكراً" },
]);

test("normalizeMessages rejects bad input", () => {
  assert.throws(() => normalizeMessages([]), InputError);
  assert.throws(() => normalizeMessages("hi"), InputError);
  assert.throws(() => normalizeMessages([{ role: "tool", content: "x" }]), InputError);
  assert.throws(() => normalizeMessages([{ role: "system", content: "only system" }]), InputError);
  assert.throws(() => normalizeMessages([{ role: "user", content: [{ type: "image", media_type: "image/svg+xml", data: "x" }] }]), InputError);
  assert.throws(() => normalizeMessages([{ role: "assistant", content: [{ type: "image", media_type: "image/png", data: "x" }] }]), InputError);
  assert.throws(() => normalizeMessages(Array.from({ length: 101 }, () => ({ role: "user", content: "x" }))), InputError);
});

test("hasImages", () => {
  assert.equal(hasImages(msgs), true);
  assert.equal(hasImages(normalizeMessages([{ role: "user", content: "hi" }])), false);
});

test("openai_compatible request (third-party uses max_tokens)", () => {
  const m: ModelConfig = { ...base, provider_type: "openai_compatible", base_url: "https://api.groq.com/openai/v1/" };
  const r = buildRequest(m, msgs, { max_tokens: 300, temperature: 0.2 });
  assert.equal(r.url, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(r.headers.authorization, "Bearer sk-secret-123456");
  const b = r.body as any;
  assert.equal(b.max_tokens, 300);
  assert.equal(b.max_completion_tokens, undefined);
  assert.equal(b.temperature, 0.2);
  assert.equal(b.messages[0].role, "system");
  assert.equal(b.messages[1].content[1].image_url.url, "data:image/png;base64,QUJD");
});

test("openai_compatible against api.openai.com uses max_completion_tokens", () => {
  const m: ModelConfig = { ...base, provider_type: "openai_compatible", base_url: "https://api.openai.com/v1" };
  const b = buildRequest(m, msgs, { max_tokens: 300 }).body as any;
  assert.equal(b.max_completion_tokens, 300);
  assert.equal(b.max_tokens, undefined);
  assert.equal(b.temperature, undefined);
});

test("anthropic request splits system and maps images", () => {
  const m: ModelConfig = { ...base, provider_type: "anthropic", base_url: null };
  const r = buildRequest(m, msgs, { max_tokens: 500 });
  assert.equal(r.url, "https://api.anthropic.com/v1/messages");
  assert.equal(r.headers["x-api-key"], "sk-secret-123456");
  assert.equal(r.headers["anthropic-version"], "2023-06-01");
  const b = r.body as any;
  assert.equal(b.system, "كن مختصراً");
  assert.equal(b.max_tokens, 500);
  assert.equal(b.messages.length, 3);
  assert.deepEqual(b.messages[0].content[1], { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } });
});

test("gemini request maps roles, system and inline images", () => {
  const m: ModelConfig = { ...base, provider_type: "gemini", base_url: null, model_id: "gemini-2.5-flash" };
  const r = buildRequest(m, msgs, { max_tokens: 400 });
  assert.equal(r.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
  assert.equal(r.headers["x-goog-api-key"], "sk-secret-123456");
  assert.ok(!r.url.includes("sk-secret"), "key must not be in the URL");
  const b = r.body as any;
  assert.equal(b.systemInstruction.parts[0].text, "كن مختصراً");
  assert.equal(b.generationConfig.maxOutputTokens, 400);
  assert.deepEqual(b.contents.map((c: any) => c.role), ["user", "model", "user"]);
  assert.deepEqual(b.contents[0].parts[1], { inlineData: { mimeType: "image/png", data: "QUJD" } });
});

test("parse openai response", () => {
  const r = parseResponse("openai_compatible", {
    choices: [{ message: { content: "مرحبا" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 12, completion_tokens: 3 },
  });
  assert.deepEqual(r, { text: "مرحبا", finish_reason: "stop", input_tokens: 12, output_tokens: 3 });
});

test("parse anthropic response", () => {
  const r = parseResponse("anthropic", {
    content: [{ type: "text", text: "مرحبا " }, { type: "tool_use" }, { type: "text", text: "بك" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 20, output_tokens: 5 },
  });
  assert.deepEqual(r, { text: "مرحبا بك", finish_reason: "end_turn", input_tokens: 20, output_tokens: 5 });
});

test("parse gemini response counts thinking tokens as output and skips thought parts", () => {
  const r = parseResponse("gemini", {
    candidates: [{ content: { parts: [{ text: "internal", thought: true }, { text: "الإجابة" }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 30, totalTokenCount: 44 },
  });
  assert.equal(r.text, "الإجابة");
  assert.equal(r.input_tokens, 10);
  assert.equal(r.output_tokens, 34);
});

test("missing usage yields nulls so the gateway estimates", () => {
  const r = parseResponse("openai_compatible", { choices: [{ message: { content: "x" } }] });
  assert.equal(r.input_tokens, null);
  assert.equal(r.output_tokens, null);
  assert.ok(estimateInputTokens(msgs) >= 1);
});

test("garbage responses do not throw", () => {
  for (const t of ["openai_compatible", "anthropic", "gemini"] as const) {
    assert.equal(parseResponse(t, {}).text, "");
    assert.equal(parseResponse(t, null).text, "");
  }
});

test("sanitizeError strips keys", () => {
  const s = sanitizeError('HTTP 401: Incorrect API key provided: sk-secret-123456. See sk-proj-abcdefghij and AIzaSyA1234567890abcdef, Bearer abcdefghijklmnop', "sk-secret-123456");
  assert.ok(!s.includes("sk-secret-123456"));
  assert.ok(!s.includes("sk-proj-abcdefghij"));
  assert.ok(!s.includes("AIzaSyA1234567890abcdef"));
  assert.ok(!s.includes("abcdefghijklmnop"));
  assert.ok(sanitizeError("x".repeat(5000), "").length <= 600);
});

test("estimateCost", () => {
  assert.equal(estimateCost(1_000_000, 500_000, 2, 10), 7);
  assert.equal(estimateCost(0, 0, 2, 10), 0);
});
