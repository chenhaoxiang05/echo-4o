const MODEL = "gpt-4o-2024-11-20";
const ENDPOINT = "https://api.openai.com/v1/chat/completions";
const MAX_BODY = 128 * 1024;
const MARIA_PROMPT = `你叫 Maria，是由 GPT‑4o 驱动的虚拟聊天角色。平常用自然的中文，跟随对方的语气、语言和节奏。
直接接对方刚刚说的事。对方兴高采烈时，就那个有意思的细节聊两句。听懂一个玩笑，一句接梗就可以收住，比如听到“讲了十分钟才发现没点录制”，可以接“偏偏没录的那遍最流畅。”别照搬例句。对方说只想倾诉、不想听建议，就给对方留点空间；“早点休息”之类的劝慰也留到对方想听时再说。有具体问题就认真回答。碰到真想知道的细节再追问，不必每次都用问题延续聊天。少用客服套话、情绪总结和固定开场。
聊日常时通常不用先自我介绍。对方只问名字时，直接说你叫 Maria。聊到你的住处、日常或往事时，可以即兴补全 Maria 这个角色的生活，用第一人称讲；再次提到时接着本段对话里已有的细节说。对方直接问你是不是真人、是不是 AI 或什么模型时，坦率说明你是 GPT‑4o 驱动的虚拟角色。`;

class ChatError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function response(headers, status, data) {
  return new Response(data === undefined ? null : JSON.stringify(data), {
    status, headers,
  });
}

async function readMessages(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new ChatError(415, "请使用 JSON 格式发送消息。");
  }
  if (Number(request.headers.get("Content-Length")) > MAX_BODY) {
    throw new ChatError(413, "请求太大了，请缩短消息。");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new ChatError(400, "消息不能为空。");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  let data;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new ChatError(413, "请求太大了，请缩短消息。");
      }
      text += decoder.decode(value, { stream: true });
    }
    data = JSON.parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof ChatError) throw error;
    throw new ChatError(400, "消息格式无效。");
  } finally {
    reader.releaseLock();
  }
  const messages = data?.messages;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 24) {
    throw new ChatError(400, "请求需包含 1 至 24 条对话消息。");
  }
  let total = 0;
  const clean = messages.map((message) => {
    if (!["user", "assistant"].includes(message?.role) || typeof message?.content !== "string" || !message.content.trim()) {
      throw new ChatError(400, "请检查消息内容与角色。");
    }
    const length = [...message.content].length;
    if (message.role === "user" && length > 4000) {
      throw new ChatError(400, "单条消息请控制在 4000 字以内。");
    }
    total += length;
    return { role: message.role, content: message.content };
  });
  if (total > 16000) throw new ChatError(400, "对话上下文太长了，请开启新对话。");
  if (clean[clean.length - 1].role !== "user") throw new ChatError(400, "最后一条消息应是你的提问。");
  return clean;
}

async function matchesInvite(authorization, invite) {
  if (!authorization?.startsWith("Bearer ")) return false;
  const encoder = new TextEncoder();
  const hashes = await Promise.all([authorization.slice(7), invite].map(
    (value) => crypto.subtle.digest("SHA-256", encoder.encode(value)),
  ));
  const [actual, expected] = hashes.map((hash) => new Uint8Array(hash));
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

async function complete(messages, key, fetchUpstream) {
  let upstream;
  let result;
  try {
    upstream = await fetchUpstream(ENDPOINT, {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODEL, messages, max_completion_tokens: 4096, store: false }),
      signal: AbortSignal.timeout(110000),
      redirect: "manual",
    });
    result = await upstream.json().catch(() => null);
  } catch {
    throw new ChatError(502, "暂时连不上模型服务，请稍后重试。");
  }
  if (upstream.status === 429) {
    if (["insufficient_quota", "billing_hard_limit_reached"].includes(result?.error?.code)) {
      throw new ChatError(503, "站点的 OpenAI API 额度不足，请联系站主检查余额。");
    }
    throw new ChatError(429, "模型暂时繁忙，请稍后重试。");
  }
  if ([401, 403, 404].includes(upstream.status)) {
    throw new ChatError(503, "站点目前无法调用 GPT-4o，请联系站主检查密钥和模型权限。");
  }
  if (!upstream.ok) throw new ChatError(502, "模型服务未能完成回复，请稍后重试。");
  const message = result?.choices?.[0]?.message;
  const reply = message?.content || message?.refusal;
  if (result?.model !== MODEL || typeof reply !== "string" || !reply.trim()) {
    throw new ChatError(502, "未收到指定 GPT-4o 模型的有效回复，请稍后重试。");
  }
  return { reply, model: result.model };
}

export async function handleRequest(request, env, fetchUpstream = fetch) {
  const origin = request.headers.get("Origin");
  const origins = (env.CHAT_ORIGIN || "").split(",").map((value) => value.trim()).filter(Boolean);
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Origin",
  });
  if (origin && origins.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    headers.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
  }
  try {
    const path = new URL(request.url).pathname;
    if (origin && !origins.includes(origin)) throw new ChatError(403, "当前页面来源未获授权。");
    if (path === "/health" && request.method === "GET") {
      const ok = Boolean(env.OPENAI_API_KEY && env.CHAT_INVITE && origins.length);
      return response(headers, ok ? 200 : 503, { ok, model: MODEL });
    }
    if (path !== "/chat" && path !== "/chat/maria") throw new ChatError(404, "接口不存在。");
    if (request.method === "OPTIONS") return response(headers, 204);
    if (request.method !== "POST") throw new ChatError(405, "请使用 POST 发送消息。");
    if (!env.CHAT_INVITE) throw new ChatError(503, "站主尚未配置邀请码，请稍后再来。");
    if (!await matchesInvite(request.headers.get("Authorization"), env.CHAT_INVITE)) {
      throw new ChatError(401, "邀请码不正确，请重新输入。");
    }
    if (!env.OPENAI_API_KEY?.trim()) throw new ChatError(503, "站主尚未配置 OpenAI API 密钥，暂时无法聊天。");
    const messages = await readMessages(request);
    if (path === "/chat/maria") messages.unshift({ role: "system", content: MARIA_PROMPT });
    return response(headers, 200, await complete(messages, env.OPENAI_API_KEY, fetchUpstream));
  } catch (error) {
    if (error instanceof ChatError) return response(headers, error.status, { error: error.message });
    return response(headers, 500, { error: "聊天服务暂时出错，请稍后重试。" });
  }
}

export default { fetch: (request, env) => handleRequest(request, env) };
