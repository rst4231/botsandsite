function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
function validDateKey(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}
async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(value || ""))));
}
async function secureEqual(a, b) {
  const [da, db] = await Promise.all([digest(a), digest(b)]);
  if (da.length !== db.length) return false;
  let diff = 0;
  for (let i = 0; i < da.length; i += 1) diff |= da[i] ^ db[i];
  return diff === 0;
}
async function authorized(request, env) {
  const expected = String(env.API_KEY || "");
  if (!expected) return false;
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return false;
  return secureEqual(header.slice(7), expected);
}
function normalizeItem(input, dateKeyOverride = null) {
  const dateKey = String(dateKeyOverride || input?.dateKey || "").trim();
  const kind = String(input?.kind || "").trim();
  const format = String(input?.format || "").trim();
  const title = String(input?.title || "").trim();
  const description = String(input?.description || "").trim();
  const body = String(input?.body || "").trim();
  const slides = Array.isArray(input?.slides) ? input.slides.map((slide) => ({
    title: String(slide?.title || "").trim(),
    body: String(slide?.body || "").trim(),
  })) : [];
  if (!validDateKey(dateKey)) throw new Error("Invalid dateKey");
  if (!["practical","team","beginner","events"].includes(kind)) throw new Error("Invalid kind");
  if (!["slides","text"].includes(format)) throw new Error("Invalid format");
  if (!title) throw new Error("Title is required");
  if (format === "slides" && slides.length !== 5) throw new Error("Slides format requires exactly 5 slides");
  if (format === "text" && !body) throw new Error("Text format requires body");
  return { dateKey, kind, format, title, description, body, slides };
}
function rowToItem(row) {
  if (!row) return null;
  let slides = [];
  try { slides = JSON.parse(row.slides_json || "[]"); } catch {}
  return {
    dateKey: row.date_key,
    kind: row.kind,
    format: row.format,
    title: row.title,
    description: row.description || "",
    body: row.body || "",
    slides,
    status: {
      telegram: Boolean(row.telegram_published),
      vk: Boolean(row.vk_published),
      vkStory: Boolean(row.vk_story_published),
      attempts: Number(row.attempts || 0),
      lastError: row.last_error || null,
    },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function upsertStatement(env, item, now) {
  return env.DB.prepare(`
    INSERT INTO content_queue (
      date_key, kind, format, title, description, body, slides_json,
      telegram_published, vk_published, vk_story_published,
      attempts, last_error, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, ?, ?)
    ON CONFLICT(date_key) DO UPDATE SET
      kind=excluded.kind,
      format=excluded.format,
      title=excluded.title,
      description=excluded.description,
      body=excluded.body,
      slides_json=excluded.slides_json,
      updated_at=excluded.updated_at
  `).bind(
    item.dateKey, item.kind, item.format, item.title, item.description, item.body,
    JSON.stringify(item.slides), now, now
  );
}
async function aiConfig(env) {
  const row = await env.DB.prepare("SELECT enabled, model, editorial_prompt FROM content_ai_settings WHERE id=1").first();
  return { enabled: Boolean(row?.enabled), model: row?.model || '@cf/qwen/qwen3.8-27b', editorialPrompt: row?.editorial_prompt || '' };
}
function parseAi(output) {
  const choice = output?.choices?.[0];
  if (choice?.finish_reason === 'length') throw Error('Truncated AI output');
  const value = choice?.message?.content ?? output?.response;
  const parsed = typeof value === 'string' ? JSON.parse(value.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '')) : value;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Invalid JSON');
  return parsed;
}
async function generateAi(request, env) {
  const config = await aiConfig(env);
  if (!config.enabled) return json({ok:false,error:'Automatic generation disabled'},409);
  const raw = await request.text();
  if (raw.length > 90000) return json({ok:false,error:'Request too large'},413);
  const p = JSON.parse(raw);
  if (!['post','review'].includes(p?.purpose) || !Array.isArray(p?.messages) || p.messages.length !== 2 || p.messages[0]?.role !== 'system' || p.messages[1]?.role !== 'user' || p.messages.some(m => typeof m.content !== 'string')) return json({ok:false,error:'Invalid AI request'},400);
  const messages = p.messages.map(m => ({role:m.role,content:m.content}));
  if(p.purpose === 'post' && config.editorialPrompt) messages[0].content += '\n' + config.editorialPrompt;
  try {
    const output = await env.AI.run(config.model,{messages,max_tokens:p.purpose==='review'?350:1600,temperature:p.purpose==='review'?0.1:0.5,chat_template_kwargs:{enable_thinking:false}});
    const result = parseAi(output);
    if(p.purpose==='review' && typeof result.duplicate!=='boolean') throw Error('Invalid review');
    return json({ok:true,result});
  } catch(error) {
    console.error('CONTENT_AI_ERROR',String(error));
    return json({ok:false,error:'Workers AI unavailable or invalid response'},502);
  }
}
function insertOnly(env,item,now) {
  return env.DB.prepare("INSERT INTO content_queue (date_key,kind,format,title,description,body,slides_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(date_key) DO NOTHING").bind(item.dateKey,item.kind,item.format,item.title,item.description,item.body,JSON.stringify(item.slides),now,now);
}
export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health") {
        const result = await env.DB.prepare("SELECT COUNT(*) AS count, MIN(date_key) AS first_date, MAX(date_key) AS last_date FROM content_queue").first();
        return json({ ok: true, queue: result || { count: 0, first_date: null, last_date: null } });
      }
      if (!(await authorized(request, env))) return json({ ok: false, error: "Unauthorized" }, 401);
      if (request.method === "GET" && url.pathname === "/ai/config") return json({ok:true,config:await aiConfig(env)});
      if (request.method === "POST" && url.pathname === "/ai/generate") return await generateAi(request,env);


      if (request.method === "GET" && url.pathname === "/queue") {
        const from = url.searchParams.get("from");
        const to = url.searchParams.get("to");
        let sql = "SELECT * FROM content_queue";
        const params = [];
        const where = [];
        if (from) { if (!validDateKey(from)) return json({ok:false,error:"Invalid from"},400); where.push("date_key >= ?"); params.push(from); }
        if (to) { if (!validDateKey(to)) return json({ok:false,error:"Invalid to"},400); where.push("date_key <= ?"); params.push(to); }
        if (where.length) sql += " WHERE " + where.join(" AND ");
        sql += " ORDER BY date_key";
        const result = await env.DB.prepare(sql).bind(...params).all();
        return json({ ok: true, items: (result.results || []).map(rowToItem) });
      }

      const postMatch = url.pathname.match(/^\/posts\/(\d{4}-\d{2}-\d{2})$/);
      if (postMatch && request.method === "GET") {
        const row = await env.DB.prepare("SELECT * FROM content_queue WHERE date_key = ?").bind(postMatch[1]).first();
        return row ? json({ ok: true, item: rowToItem(row) }) : json({ ok: false, error: "Not found" }, 404);
      }
      if (postMatch && request.method === "PUT") {
        const payload = await request.json();
        const item = normalizeItem(payload, postMatch[1]);
        const now = new Date().toISOString();
        if(request.headers.get('if-none-match') === '*') {
          const result = await insertOnly(env,item,now).run();
          const stored = await env.DB.prepare("SELECT * FROM content_queue WHERE date_key=?").bind(item.dateKey).first();
          return json({ok:true,item:rowToItem(stored),created:Number(result.meta?.changes || 0)===1});
        }
        await upsertStatement(env, item, now).run();
        return json({ ok: true, item });
      }
      if (postMatch && request.method === "PATCH") {
        const payload = await request.json();
        const updates = [];
        const params = [];
        if ("telegram" in payload) { updates.push("telegram_published = ?"); params.push(payload.telegram ? 1 : 0); }
        if ("vk" in payload) { updates.push("vk_published = ?"); params.push(payload.vk ? 1 : 0); }
        if ("vkStory" in payload) { updates.push("vk_story_published = ?"); params.push(payload.vkStory ? 1 : 0); }
        if ("attempts" in payload) { updates.push("attempts = ?"); params.push(Math.max(0, Number(payload.attempts) || 0)); }
        if ("lastError" in payload) { updates.push("last_error = ?"); params.push(payload.lastError ? String(payload.lastError).slice(0, 2000) : null); }
        if (!updates.length) return json({ ok: false, error: "No status fields" }, 400);
        updates.push("updated_at = ?");
        params.push(new Date().toISOString(), postMatch[1]);
        const result = await env.DB.prepare(`UPDATE content_queue SET ${updates.join(", ")} WHERE date_key = ?`).bind(...params).run();
        return json({ ok: true, changed: result.meta?.changes || 0 });
      }
      if (postMatch && request.method === "DELETE") {
        const result = await env.DB.prepare("DELETE FROM content_queue WHERE date_key = ?").bind(postMatch[1]).run();
        return json({ ok: true, deleted: result.meta?.changes || 0 });
      }
      if (request.method === "POST" && url.pathname === "/posts/batch") {
        const payload = await request.json();
        const items = Array.isArray(payload?.items) ? payload.items.map((item) => normalizeItem(item)) : [];
        if (!items.length || items.length > 100) return json({ ok: false, error: "items must contain 1..100 posts" }, 400);
        const now = new Date().toISOString();
        await env.DB.batch(items.map((item) => upsertStatement(env, item, now)));
        return json({ ok: true, count: items.length });
      }
      return json({ ok: false, error: "Not found" }, 404);
    } catch (error) {
      console.error(JSON.stringify({ event: "content_api_error", message: error instanceof Error ? error.message : String(error) }));
      return json({ ok: false, error: error instanceof Error ? error.message : "Internal error" }, 500);
    }
  }
};