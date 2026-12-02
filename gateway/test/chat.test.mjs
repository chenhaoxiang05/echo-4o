import assert from "node:assert/strict";
import test from "node:test";
import { handleRequest } from "../src/index.mjs";

const model = "gpt-4o-2024-11-20";
const origin = "https://example.github.io";
const env = { CHAT_ORIGIN: origin, CHAT_INVITE: "test-only-invite", OPENAI_API_KEY: "test-only-key" };
const messages = [
  { role: "user", content: "我终于学会骑车了！" },
  { role: "assistant", content: "第一次自己骑起来，感觉怎么样？" },
  { role: "user", content: "差点没刹住。😂" },
];

function request(options = {}) {
  const method = options.method ?? "POST";
  const headers = {
    Origin: options.origin ?? origin,
    Authorization: options.authorization ?? "Bearer " + env.CHAT_INVITE,
    "Content-Type": "application/json",
  };
  const body = method === "POST" ? options.body ?? JSON.stringify({ messages }) : null;
  return new Request("https://chat.local" + (options.path || "/chat"), { method, headers, body });
}

test("the default chat sends Maria's persona and the caller's dialogue to the exact snapshot", async () => {
  const response = await handleRequest(request(), env, async (url, init) => {
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.Authorization, "Bearer " + env.OPENAI_API_KEY);
    const body = JSON.parse(init.body);
    const [persona, ...history] = body.messages;
    assert.equal(persona.role, "system");
    assert.match(persona.content, /Maria/);
    assert.deepEqual(history, messages);
    assert.deepEqual(body, { model, messages: [persona, ...messages], max_completion_tokens: 4096, store: false });
    return Response.json({ model, choices: [{ message: { content: "那最后是怎么停下来的？" } }] });
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), origin);
  assert.deepEqual(await response.json(), { model, reply: "那最后是怎么停下来的？" });
});

test("allows preflight from the Pages origin without requiring an invite", async () => {
  const res = await handleRequest(request({ method: "OPTIONS", authorization: "" }), env);
  assert.equal(res.status, 204);
  assert.match(res.headers.get("Access-Control-Allow-Headers"), /Authorization/);
});

test("rejects unrelated browser origins", async () => {
  const res = await handleRequest(request({ origin: "https://unrelated.example" }), env);
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
});

test("requires the invite before reporting the availability of the API key", async () => {
  const noKey = { ...env, OPENAI_API_KEY: "" };
  const wrong = await handleRequest(request({ authorization: "Bearer invalid" }), noKey);
  assert.equal(wrong.status, 401);
  const valid = await handleRequest(request(), noKey);
  assert.equal(valid.status, 503);
  assert.match((await valid.json()).error, /尚未配置 OpenAI API 密钥/);
  const health = await handleRequest(request({ method: "GET", path: "/health" }), noKey);
  assert.deepEqual(await health.json(), { ok: false, model });
  assert.equal(health.status, 503);
});

test("validates payload limits and chat roles before any upstream call", async () => {
  const cases = [
    { body: "{", status: 400 },
    { body: JSON.stringify({ messages: [] }), status: 400 },
    { body: JSON.stringify({ messages: Array(25).fill(messages[0]) }), status: 400 },
    { body: JSON.stringify({ messages: [{ role: "system", content: "test" }, messages[0]] }), status: 400 },
    { body: JSON.stringify({ messages: [{ role: "user", content: "a".repeat(4001) }] }), status: 400 },
    { body: JSON.stringify({ messages: Array(5).fill({ role: "user", content: "a".repeat(3500) }) }), status: 400 },
    { body: "a".repeat(128 * 1024 + 1), status: 413 },
  ];
  for (const { body, status } of cases) {
    let called = false;
    const res = await handleRequest(request({ body }), env, () => { called = true; });
    assert.equal(res.status, status);
    assert.equal(called, false);
  }
});

test("reports upstream access, quota and model mismatches with safe messages", async () => {
  const cases = [
    { status: 429, reply: { error: { code: "insufficient_quota", message: "private text" } }, expected: 503 },
    { status: 307, reply: {}, expected: 502 },
    { status: 429, reply: { error: { code: "rate_limit_exceeded" } }, expected: 429 },
    { status: 403, reply: {}, expected: 503 },
    { status: 500, reply: {}, expected: 502 },
    { status: 200, reply: { model: "unexpected", choices: [{ message: { content: "test" } }] }, expected: 502 },
  ];
  for (const item of cases) {
    const res = await handleRequest(request(), env, async () => Response.json(item.reply, { status: item.status }));
    assert.equal(res.status, item.expected);
    assert.doesNotMatch(await res.text(), /private text|test-only-key/);
  }
});

test("Maria adds one server-defined persona and preserves the same native model and dialogue", async () => {
  let sent;
  const res = await handleRequest(request({ path: "/chat/maria" }), env, async (_, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ model, choices: [{ message: { content: "我叫 Maria。" } }] });
  });
  assert.equal(res.status, 200);
  const [persona, ...history] = sent.messages;
  assert.deepEqual(sent, { model, messages: [persona, ...messages], max_completion_tokens: 4096, store: false });
  assert.deepEqual(history, messages);
  assert.equal(persona.role, "system");
  assert.match(persona.content, /Maria/);
  assert.match(persona.content, /第一人称/);
  assert.deepEqual(await res.json(), { model, reply: "我叫 Maria。" });
});

test("Maria enforces invite, browser origin and caller message roles", async () => {
  let upstreamCalls = 0;
  const call = (opts) => handleRequest(request({ path: "/chat/maria", ...opts }), env, () => { upstreamCalls++; });
  const preflight = await call({ method: "OPTIONS", authorization: "" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal((await call({ authorization: "Bearer wrong" })).status, 401);
  assert.equal((await call({ origin: "https://unrelated.example" })).status, 403);
  assert.equal((await call({ body: JSON.stringify({ messages: [{ role: "system", content: "test" }, messages[0]] }) })).status, 400);
  assert.equal(upstreamCalls, 0);
});
