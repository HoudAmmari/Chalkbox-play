// Chalkbox Play: all hosting logic lives here so it can be unit-tested
// (test/core.test.mjs), run locally (tools/dev-lite.mjs) and run on Netlify
// (netlify/functions/api.mjs) from the same code.
//
// Storage layout (one Netlify Blobs store):
//   g/<pin>/meta        JSON   the hosted game: title, size, expiry, host-key hash
//   g/<pin>/c/<n>       bytes  the game file, split into 2 MB parts
//   g/<pin>/j/<id>~<nm> "1"    one marker per student who joined (name is optional)
//   rl/<kind>/<iphash>  JSON   small rate-limit counters
//   e/<email>           JSON   one record per teacher email (never students)

export const STORE_URL = "https://www.teacherspayteachers.com/store/chalkbox-games";
export const CHUNK_BYTES = 2 * 1024 * 1024;

const DEFAULT_MARKER = "teacherspayteachers.com/store/chalkbox-games";
const HOUR = 3600 * 1000;
const STALE_UPLOAD_MS = 30 * 60 * 1000;
const ENDED_NOTICE_MS = HOUR;
const WEAK_PINS = new Set(["123456", "654321", "012345", "121212", "123123"]);

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (data) =>
  hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
const randomPin = () => {
  const a = crypto.getRandomValues(new Uint32Array(1));
  return String(100000 + (a[0] % 900000));
};
const weakPin = (pin) => /^(\d)\1{5}$/.test(pin) || WEAK_PINS.has(pin);

export function readConfig(env = {}) {
  const num = (k, d) => {
    const v = Number(env[k]);
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  const list = (k) => String(env[k] || "").split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  return {
    maxBytes: Math.round(num("MAX_FILE_MB", 15) * 1024 * 1024),
    maxHours: num("MAX_HOURS", 720),
    // Text every genuine game contains. Set GAME_MARKER="" to switch the check off.
    marker: (env.GAME_MARKER === undefined ? DEFAULT_MARKER : String(env.GAME_MARKER)).toLowerCase(),
    // Optional: SHA-256 of each official game file. When set, nothing else can be hosted.
    hashes: list("GAME_HASHES").map((s) => s.toLowerCase()),
    // Optional: hosting codes you print in START_HERE.txt for buyers.
    codes: list("HOST_CODES").map((s) => s.toLowerCase()),
    salt: env.RATE_SALT || "chalkbox-play",
    // Teacher emails. "required" (default): an email is needed to host. "optional": a tick box. "off": never ask.
    emailMode: ["required", "optional", "off"].includes(String(env.EMAIL_MODE || "").toLowerCase()) ? String(env.EMAIL_MODE).toLowerCase() : "required",
    adminKey: String(env.ADMIN_KEY || "").trim(), // opens the owner page at /admin
    webhook: String(env.SUBSCRIBE_WEBHOOK || "").trim(), // optional: each new email is also POSTed here
    contact: String(env.CONTACT_EMAIL || "").trim(), // optional: shown in the footer for "remove my email" requests
  };
}

class ApiError extends Error {
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const fail = (status, code, message, extra) => {
  throw new ApiError(status, code, message, extra);
};
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

function cleanTitle(raw, fallback) {
  const t = String(raw || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim();
  return (t || fallback || "Chalkbox game").slice(0, 80);
}
function cleanEmail(raw) {
  const e = String(raw || "").trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/.test(e) ? e : "";
}
function cleanColors(raw) {
  return (Array.isArray(raw) ? raw : []).filter((c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)).slice(0, 2).map((c) => c.toLowerCase());
}
// Games travel gzip-compressed (less bandwidth, so lower hosting cost). Returns null if it unpacks past the size cap.
async function gunzip(bytes, cap) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const part of parts) { out.set(part, o); o += part.length; }
  return out;
}
function cleanName(raw) {
  return String(raw || "").replace(/[\u0000-\u001f<>~/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 20);
}

export function createApi({ store, env = {}, now = () => Date.now() }) {
  const cfg = readConfig(env);
  const metaKey = (pin) => `g/${pin}/meta`;

  async function ipKey(kind, ip) {
    return `rl/${kind}/${(await sha256(`${cfg.salt}|${ip || "unknown"}`)).slice(0, 24)}`;
  }
  async function blocked(kind, ip, limit) {
    const rec = await store.get(await ipKey(kind, ip), { type: "json" });
    if (rec && rec.reset > now() && rec.n >= limit) return Math.ceil((rec.reset - now()) / 1000);
    return 0;
  }
  async function hit(kind, ip, windowMs) {
    const key = await ipKey(kind, ip);
    const cur = await store.get(key, { type: "json" });
    const rec = cur && cur.reset > now() ? cur : { n: 0, reset: now() + windowMs };
    rec.n += 1;
    await store.setJSON(key, rec);
  }
  async function guard(kind, ip, limit, message) {
    const wait = await blocked(kind, ip, limit);
    if (wait) fail(429, "slow_down", message, { retryAfter: wait });
  }

  async function wipe(pin, { keepMeta = false } = {}) {
    const { blobs } = await store.list({ prefix: `g/${pin}/` });
    for (const b of blobs) {
      if (keepMeta && b.key === metaKey(pin)) continue;
      await store.delete(b.key);
    }
  }

  // Returns the game, or null when the PIN is free (expired and abandoned games are cleared here).
  async function load(pin) {
    if (!/^\d{6}$/.test(pin)) return null;
    const meta = await store.get(metaKey(pin), { type: "json" });
    if (!meta) return null;
    const stale = meta.status === "uploading" && now() - meta.createdAt > STALE_UPLOAD_MS;
    if (meta.expiresAt <= now() || stale) {
      await wipe(pin);
      return null;
    }
    return meta;
  }

  async function requireHost(req, pin, ip) {
    await guard("host", ip, 30, "Too many tries. Wait a few minutes and try again.");
    const meta = await load(pin);
    const key = req.headers.get("x-host-key") || "";
    if (!meta || !key || (await sha256(key)) !== meta.hostKeyHash) {
      await hit("host", ip, 10 * 60 * 1000);
      fail(403, "not_host", "This device doesn't hold the teacher key for that game.");
    }
    return meta;
  }

  const publicView = (m) => ({
    pin: m.pin, title: m.title, size: m.size, chunks: m.chunks, askNames: !!m.askNames,
    expiresAt: m.expiresAt, id: (m.sha256 || "").slice(0, 16),
    enc: m.enc || "", rawSize: m.rawSize || m.size, colors: m.colors || [],
  });

  async function players(pin) {
    const { blobs } = await store.list({ prefix: `g/${pin}/j/` });
    return blobs.map((b) => {
      const rest = b.key.slice(`g/${pin}/j/`.length);
      const cut = rest.indexOf("~");
      const id = cut < 0 ? rest : rest.slice(0, cut);
      let name = "";
      try { name = cut < 0 ? "" : decodeURIComponent(rest.slice(cut + 1)); } catch { name = ""; }
      return { id, name, at: parseInt(id.split("-")[0], 36) || 0 };
    }).sort((a, b) => a.at - b.at);
  }

  // ---- routes -------------------------------------------------------------

  async function createGame(req, ip) {
    await guard("create", ip, 40, "That's a lot of games in one hour. Try again a little later.");
    const body = await req.json().catch(() => ({}));
    if (body.agree !== true) fail(400, "agree", "Tick the box to confirm this is your purchased game.");
    if (cfg.codes.length && !cfg.codes.includes(String(body.code || "").trim().toLowerCase())) {
      await hit("create", ip, HOUR);
      fail(403, "bad_code", "That hosting code isn't right. You'll find it in the START_HERE file that came with your game.");
    }
    const size = Number(body.size);
    if (!Number.isInteger(size) || size < 20) fail(400, "bad_file", "That file is empty or isn't a game.");
    const enc = body.enc === "gzip" ? "gzip" : "";
    const rawSize = enc ? Number(body.rawSize) : size;
    if (!Number.isInteger(rawSize) || rawSize < 200) fail(400, "bad_file", "That file is empty or isn't a game.");
    if (Math.max(size, rawSize) > cfg.maxBytes) {
      fail(413, "too_big", `That file is bigger than ${Math.round(cfg.maxBytes / 1048576)} MB, the most this site can host.`);
    }
    const email = cleanEmail(body.email);
    if (cfg.emailMode === "required" && !email) fail(400, "need_email", "Type your email address to host your game.");
    const subscribe = cfg.emailMode === "required" ? !!email : cfg.emailMode === "optional" && !!email && body.subscribe === true;
    const chunks = Math.ceil(size / CHUNK_BYTES);
    const hours = Math.min(Math.max(Number(body.hours) || 24, 1), cfg.maxHours);
    const custom = body.pin ? String(body.pin).trim() : "";
    if (custom && !/^\d{6}$/.test(custom)) fail(400, "bad_pin", "A PIN is exactly 6 digits.");
    if (custom && weakPin(custom)) fail(400, "weak_pin", "That PIN is too easy to guess. Pick another, or let us pick one.");

    const hostKey = randomHex(24);
    const meta = {
      pin: "", status: "uploading", title: cleanTitle("", String(body.fileName || "").replace(/\.[a-z0-9]+$/i, "")),
      fileName: String(body.fileName || "game.html").slice(0, 120), size, chunks,
      askNames: !!body.askNames, createdAt: now(), expiresAt: now() + hours * HOUR,
      hostKeyHash: await sha256(hostKey), sha256: "",
      enc, rawSize, colors: cleanColors(body.colors),
      email: subscribe ? email : "", // moved to the email list when the game goes live, then removed from here
    };
    for (let attempt = 0; attempt < 12; attempt++) {
      const pin = custom || randomPin();
      if (!custom && weakPin(pin)) continue;
      if (!(await load(pin))) {
        meta.pin = pin;
        const { modified } = await store.setJSON(metaKey(pin), meta, { onlyIfNew: true });
        if (modified) {
          await hit("create", ip, HOUR);
          return json({ pin, hostKey, expiresAt: meta.expiresAt, chunks, chunkBytes: CHUNK_BYTES }, 201);
        }
      }
      if (custom) fail(409, "pin_taken", "Another class is using that PIN right now. Pick a different one.");
    }
    fail(503, "busy", "We couldn't find a free PIN. Try again.");
  }

  async function putChunk(req, pin, n, ip) {
    const meta = await requireHost(req, pin, ip);
    if (meta.status !== "uploading") fail(409, "not_uploading", "This game is already live.");
    const index = Number(n);
    if (!Number.isInteger(index) || index < 0 || index >= meta.chunks) fail(400, "bad_part", "Unknown part number.");
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > CHUNK_BYTES) fail(413, "bad_part", "That part is the wrong size.");
    await store.set(`g/${pin}/c/${index}`, buf);
    return json({ ok: true, part: index });
  }

  async function saveSubscriber(email, game, ctx) {
    const key = `e/${encodeURIComponent(email)}`;
    const old = await store.get(key, { type: "json" });
    const rec = old || { email, firstAt: now(), hosts: 0, country: ctx.country || "", consent: `host-form:${cfg.emailMode}` };
    rec.lastAt = now();
    rec.hosts += 1;
    rec.lastGame = game;
    await store.setJSON(key, rec);
    if (!old && cfg.webhook) {
      const send = fetch(cfg.webhook, {
        method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(4000),
        body: JSON.stringify({ email, source: "chalkbox-play", game, country: rec.country, at: new Date(now()).toISOString() }),
      }).catch((err) => console.error("subscribe webhook failed:", err?.message));
      if (ctx.waitUntil) ctx.waitUntil(send);
      else await send;
    }
  }

  async function publish(req, pin, ip, ctx = {}) {
    const meta = await requireHost(req, pin, ip);
    if (meta.status === "live") return json({ ok: true, ...publicView(meta) });
    if (meta.status !== "uploading") fail(409, "ended", "This game has ended.");
    const all = new Uint8Array(meta.size);
    let offset = 0;
    for (let i = 0; i < meta.chunks; i++) {
      const part = await store.get(`g/${pin}/c/${i}`, { type: "arrayBuffer" });
      if (!part) fail(409, "missing_part", `Part ${i + 1} of the file didn't arrive. Try hosting it again.`);
      if (offset + part.byteLength > meta.size) { offset = -1; break; }
      all.set(new Uint8Array(part), offset);
      offset += part.byteLength;
    }
    const reject = async (code, message) => {
      await wipe(pin);
      fail(422, code, message);
    };
    if (offset !== meta.size) await reject("bad_file", "The file changed while it was uploading. Try hosting it again.");
    let raw = all;
    if (meta.enc === "gzip") {
      raw = await gunzip(all, cfg.maxBytes).catch(() => undefined);
      if (raw === undefined) await reject("bad_file", "The file didn't arrive in one piece. Try hosting it again.");
      if (raw === null) await reject("too_big", `That game is bigger than ${Math.round(cfg.maxBytes / 1048576)} MB, the most this site can host.`);
    }
    const text = new TextDecoder("utf-8").decode(raw);
    const head = text.slice(0, 4000).toLowerCase();
    if (!head.includes("<!doctype html") && !head.includes("<html")) {
      await reject("not_html", "That isn't a game file. Use the .html file from your Chalkbox download.");
    }
    const digest = await sha256(raw.buffer);
    if (cfg.hashes.length && !cfg.hashes.includes(digest)) {
      await reject("not_official", "This file doesn't match an official Chalkbox game. Download it again from your TPT purchases, and host it unedited.");
    }
    if (cfg.marker && !text.toLowerCase().includes(cfg.marker)) {
      await reject("not_chalkbox", "This doesn't look like a Chalkbox game. Only games from the Chalkbox Games store can be hosted here.");
    }
    const m = /<title[^>]*>([\s\S]{0,200}?)<\/title>/i.exec(text.slice(0, 200000));
    meta.title = cleanTitle(m && m[1], meta.title);
    meta.sha256 = digest;
    meta.status = "live";
    meta.publishedAt = now();
    meta.rawSize = raw.length;
    const email = meta.email;
    delete meta.email;
    await store.setJSON(metaKey(pin), meta);
    if (email) await saveSubscriber(email, meta.title, ctx).catch((err) => console.error("could not save email:", err?.message));
    return json({ ok: true, ...publicView(meta) });
  }

  async function lookup(pin, ip, { count = true } = {}) {
    await guard("pin", ip, 120, "Too many wrong PINs from this network. Wait a few minutes, then try again.");
    const meta = await load(pin);
    if (!meta || meta.status === "uploading") {
      if (count) await hit("pin", ip, 10 * 60 * 1000);
      fail(404, "no_game", "We can't find a game with that PIN. Check it with your teacher.");
    }
    if (meta.status === "ended") fail(410, "ended", "Your teacher has ended this game.");
    return meta;
  }

  async function getChunk(pin, n, ip) {
    const meta = await lookup(pin, ip);
    const index = Number(n);
    if (!Number.isInteger(index) || index < 0 || index >= meta.chunks) fail(404, "bad_part", "Unknown part number.");
    const part = await store.get(`g/${pin}/c/${index}`, { type: "arrayBuffer" });
    if (!part) fail(404, "bad_part", "That part of the game is missing.");
    return new Response(part, {
      headers: { "content-type": "application/octet-stream", "cache-control": "private, max-age=600" },
    });
  }

  async function join(req, pin, ip) {
    const meta = await lookup(pin, ip);
    await guard("join", ip, 400, "Too many joins from this network. Wait a few minutes.");
    const body = await req.json().catch(() => ({}));
    const name = meta.askNames ? cleanName(body.name) : "";
    if (meta.askNames && !name) {
      // One request tells the page both "this game asks for a first name" and what the game is.
      if (body.name === undefined) return json({ needName: true, ...publicView(meta) });
      fail(400, "need_name", "Type your first name to join.");
    }
    const id = `${now().toString(36)}-${randomHex(4)}`;
    await store.set(`g/${pin}/j/${id}~${encodeURIComponent(name)}`, "1");
    await hit("join", ip, 10 * 60 * 1000);
    return json({ ok: true, playerId: id, ...publicView(meta) });
  }

  async function hostView(req, pin, ip) {
    const meta = await requireHost(req, pin, ip);
    const list = meta.status === "live" ? await players(pin) : [];
    return json({ ...publicView(meta), status: meta.status, createdAt: meta.createdAt, joined: list.length, players: list });
  }

  async function hostAction(req, pin, ip) {
    const meta = await requireHost(req, pin, ip);
    const body = await req.json().catch(() => ({}));
    if (body.action === "end") {
      await wipe(pin, { keepMeta: true });
      meta.status = "ended";
      meta.expiresAt = now() + ENDED_NOTICE_MS; // students see "ended" for an hour, then the PIN is free again
      await store.setJSON(metaKey(pin), meta);
      return json({ ok: true, status: "ended" });
    }
    if (meta.status !== "live") fail(409, "not_live", "This game isn't live.");
    if (body.action === "extend") {
      const hours = Math.min(Math.max(Number(body.hours) || 24, 1), cfg.maxHours);
      meta.expiresAt = Math.min(meta.expiresAt + hours * HOUR, now() + cfg.maxHours * HOUR);
      await store.setJSON(metaKey(pin), meta);
      return json({ ok: true, expiresAt: meta.expiresAt });
    }
    if (body.action === "remove") {
      const id = String(body.playerId || "");
      if (!/^[a-z0-9]+-[a-f0-9]+$/.test(id)) fail(400, "bad_player", "Unknown student.");
      const { blobs } = await store.list({ prefix: `g/${pin}/j/${id}~` });
      for (const b of blobs) await store.delete(b.key);
      return json({ ok: true });
    }
    fail(400, "bad_action", "Unknown action.");
  }

  // ---- owner page (/admin): the teacher email list ----
  async function requireAdmin(req, ip) {
    if (!cfg.adminKey) fail(404, "admin_off", "The owner page is switched off. Set ADMIN_KEY on Netlify to use it.");
    await guard("admin", ip, 10, "Too many tries. Wait a few minutes and try again.");
    if ((await sha256(req.headers.get("x-admin-key") || "")) !== (await sha256(cfg.adminKey))) {
      await hit("admin", ip, 10 * 60 * 1000);
      fail(403, "not_admin", "That owner key isn't right.");
    }
  }
  async function adminEmails(req, ip) {
    await requireAdmin(req, ip);
    const url = new URL(req.url);
    const after = url.searchParams.get("after") || "";
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 500, 1), 1000);
    const { blobs } = await store.list({ prefix: "e/" });
    const keys = blobs.map((b) => b.key).filter((k) => k > after);
    const page = keys.slice(0, limit);
    const items = [];
    for (let i = 0; i < page.length; i += 25) {
      const got = await Promise.all(page.slice(i, i + 25).map((k) => store.get(k, { type: "json" })));
      for (const rec of got) if (rec) items.push(rec);
    }
    const out = { total: blobs.length, items, next: keys.length > limit ? page[page.length - 1] : "" };
    if (!after) out.games = (await store.list({ prefix: "g/" })).blobs.filter((b) => b.key.endsWith("/meta")).length;
    return json(out);
  }
  async function adminRemove(req, ip) {
    await requireAdmin(req, ip);
    const email = cleanEmail(new URL(req.url).searchParams.get("email"));
    if (!email) fail(400, "bad_email", "That isn't an email address.");
    await store.delete(`e/${encodeURIComponent(email)}`);
    return json({ ok: true });
  }

  return async function handle(req, ctx = {}) {
    const ip = ctx.ip || req.headers.get("x-nf-client-connection-ip") || "unknown";
    const path = new URL(req.url).pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
    const method = req.method.toUpperCase();
    try {
      let m;
      if (path === "/config" && method === "GET") {
        return json({
          ok: true, maxBytes: cfg.maxBytes, chunkBytes: CHUNK_BYTES, maxHours: cfg.maxHours,
          requireCode: cfg.codes.length > 0, marker: cfg.marker, storeUrl: STORE_URL,
          emailMode: cfg.emailMode, contact: cfg.contact,
        });
      }
      if (path === "/games" && method === "POST") return await createGame(req, ip);
      if ((m = /^\/games\/(\d{6})$/.exec(path)) && method === "GET") return json(publicView(await lookup(m[1], ip)));
      if ((m = /^\/games\/(\d{6})\/chunks\/(\d{1,3})$/.exec(path))) {
        if (method === "PUT") return await putChunk(req, m[1], m[2], ip);
        if (method === "GET") return await getChunk(m[1], m[2], ip);
      }
      if ((m = /^\/games\/(\d{6})\/publish$/.exec(path)) && method === "POST") return await publish(req, m[1], ip, ctx);
      if ((m = /^\/games\/(\d{6})\/join$/.exec(path)) && method === "POST") return await join(req, m[1], ip);
      if ((m = /^\/games\/(\d{6})\/host$/.exec(path))) {
        if (method === "GET") return await hostView(req, m[1], ip);
        if (method === "POST") return await hostAction(req, m[1], ip);
      }
      if (path === "/admin/emails") {
        if (method === "GET") return await adminEmails(req, ip);
        if (method === "DELETE") return await adminRemove(req, ip);
      }
      return json({ error: { code: "not_found", message: "Nothing here." } }, 404);
    } catch (err) {
      if (err instanceof ApiError) {
        const headers = err.extra?.retryAfter ? { "retry-after": String(err.extra.retryAfter) } : {};
        return json({ error: { code: err.code, message: err.message, ...err.extra } }, err.status, headers);
      }
      console.error("chalkbox-play api error", err);
      return json({ error: { code: "server", message: "Something went wrong on our side. Try again." } }, 500);
    }
  };
}

// Daily tidy-up: removes finished games, abandoned uploads and old rate-limit counters.
export async function cleanup({ store, now = () => Date.now() }) {
  const out = { games: 0, counters: 0 };
  const { blobs } = await store.list({ prefix: "g/" });
  for (const b of blobs) {
    if (!b.key.endsWith("/meta")) continue;
    const meta = await store.get(b.key, { type: "json" });
    if (!meta) continue;
    const stale = meta.status === "uploading" && now() - meta.createdAt > STALE_UPLOAD_MS;
    if (meta.expiresAt <= now() || stale) {
      const pin = b.key.split("/")[1];
      const all = await store.list({ prefix: `g/${pin}/` });
      for (const k of all.blobs) await store.delete(k.key);
      out.games += 1;
    }
  }
  const rl = await store.list({ prefix: "rl/" });
  for (const b of rl.blobs) {
    const rec = await store.get(b.key, { type: "json" });
    if (!rec || rec.reset <= now()) {
      await store.delete(b.key);
      out.counters += 1;
    }
  }
  return out;
}
