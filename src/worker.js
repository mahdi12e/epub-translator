const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function extractJson(text) {
  let value = String(text || "").trim();
  value = value.replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "");
  const first = value.indexOf("[");
  const last = value.lastIndexOf("]");
  if (first < 0 || last < first) throw new Error("مدل خروجی JSON معتبر برنگرداند.");
  return JSON.parse(value.slice(first, last + 1));
}

async function handleTranslate(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const origin = request.headers.get("Origin");
  const url = new URL(request.url);
  if (origin && new URL(origin).host !== url.host) return json({ error: "Origin not allowed" }, 403);

  if (!env.SANDBASE_API_KEY) return json({ error: "کلید SandBase در تنظیمات Worker ثبت نشده است." }, 500);
  if (!env.APP_PASSWORD) return json({ error: "ابتدا Secret با نام APP_PASSWORD را در Cloudflare تنظیم کنید." }, 500);
  if (!safeEqual(request.headers.get("x-app-password") || "", env.APP_PASSWORD)) {
    return json({ error: "رمز دسترسی نادرست است." }, 401);
  }

  const length = Number(request.headers.get("content-length") || 0);
  if (length > 100_000) return json({ error: "درخواست بیش از حد بزرگ است." }, 413);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "بدنه درخواست JSON معتبر نیست." }, 400);
  }

  const items = body.items;
  const targetLanguage = String(body.targetLanguage || "Persian").slice(0, 40);
  const sourceLanguage = String(body.sourceLanguage || "auto").slice(0, 40);
  const maxItems = Math.min(30, Math.max(1, Number(env.MAX_BATCH_ITEMS || 30)));
  const maxChars = Math.min(18000, Math.max(1000, Number(env.MAX_BATCH_CHARS || 18000)));

  if (!Array.isArray(items) || items.length < 1 || items.length > maxItems) {
    return json({ error: "تعداد بخش‌های ارسالی خارج از محدوده مجاز است." }, 400);
  }
  if (items.some(x => !x || typeof x.text !== "string" || x.text.length > maxChars) ||
      items.reduce((n, x) => n + (x?.text?.length || 0), 0) > maxChars) {
    return json({ error: "حجم متن این دسته بیش از حد مجاز است." }, 413);
  }

  const input = items.map((x, i) => ({ id: i, text: x.text }));
  const system = [
    "You are a professional literary translator.",
    "Translate every supplied text item into " + targetLanguage + ".",
    sourceLanguage !== "auto" ? "The source language is " + sourceLanguage + "." : "Detect the source language automatically.",
    "Preserve meaning, tone, names, dialogue, punctuation, and paragraph content.",
    "Do not summarize, omit, explain, or add commentary.",
    "Return ONLY a valid JSON array. Each element must be an object with numeric id and string translation.",
    "Return exactly one result for every input id, in the same order.",
    "Do not wrap the JSON in Markdown fences."
  ].join("\n");

  let upstream;
  try {
    upstream = await fetch((env.SANDBASE_BASE_URL || "https://api.sandbase.ai/v1").replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      headers: {
        "authorization": "Bearer " + env.SANDBASE_API_KEY,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model: env.SANDBASE_MODEL || "deepseek/deepseek-v4.1-flash:free",
        temperature: 0.2,
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(input) }
        ]
      })
    });
  } catch {
    return json({ error: "ارتباط با سرویس SandBase برقرار نشد." }, 502);
  }

  const raw = await upstream.text();
  if (!upstream.ok) {
    return json({ error: "خطای SandBase", status: upstream.status, detail: raw.slice(0, 1200) }, 502);
  }

  try {
    const data = JSON.parse(raw);
    const content = data.choices?.[0]?.message?.content;
    const translated = extractJson(content);
    if (!Array.isArray(translated) || translated.length !== items.length) throw new Error("تعداد ترجمه‌ها با ورودی برابر نیست.");
    const results = translated.map((x, i) => {
      if (x.id !== i || typeof x.translation !== "string") throw new Error("ساختار پاسخ مدل نامعتبر است.");
      return x.translation;
    });
    return json({ translations: results, model: env.SANDBASE_MODEL || "deepseek/deepseek-v4.1-flash:free" });
  } catch (error) {
    return json({ error: "پاسخ مدل قابل پردازش نبود: " + error.message }, 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      return request.method === "GET"
        ? json({ ok: true, model: env.SANDBASE_MODEL || "deepseek/deepseek-v4.1-flash:free" })
        : json({ error: "Method not allowed" }, 405);
    }
    if (url.pathname === "/api/translate") return handleTranslate(request, env);
    return env.ASSETS.fetch(request);
  }
};
