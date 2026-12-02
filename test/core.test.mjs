import { test } from "node:test";
import assert from "node:assert/strict";
import { createApi, cleanup, CHUNK_BYTES, sha256 } from "../netlify/lib/core.mjs";
import { memoryStore } from "../netlify/lib/memory-store.mjs";
import { gzipSync, gunzipSync } from "node:zlib";

const MARK = "https://www.teacherspayteachers.com/store/chalkbox-games";
const gameHtml = (extra = "", pad = 0) =>
  `<!doctype html><html><head><title>Fraction Frenzy &amp; Friends</title></head><body><a href="${MARK}" target="_blank">Follow us on TPT</a>${extra}<!--${"x".repeat(pad)}--></body></html>`;

function rig(extra = {}) {
  const env = { EMAIL_MODE: "off", ...extra };
  const store = memoryStore();
  let t = Date.UTC(2026, 11, 2, 9, 0, 0);
  const handle = createApi({ store, env, now: () => t });
  const call = async (method, path, { json, body, key, admin, ip = "10.0.0.1" } = {}) => {
    const headers = {};
    if (json) headers["content-type"] = "application/json";
    if (key) headers["x-host-key"] = key;
    if (admin) headers["x-admin-key"] = admin;
    const res = await handle(new Request("https://x.test/api" + path, { method, headers, body: json ? JSON.stringify(json) : body }), { ip, country: "US" });
    const type = res.headers.get("content-type") || "";
    return { status: res.status, data: type.includes("json") ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
  };
  const host = async (html, opts = {}) => {
    const { plain, ...rest } = opts;
    const original = new TextEncoder().encode(html);
    // the site sends games gzip-compressed; `plain: true` sends the file as it is
    const bytes = plain ? original : new Uint8Array(gzipSync(original));
    const how = plain ? {} : { enc: "gzip", rawSize: original.length };
    const made = await call("POST", "/games", { json: { fileName: "Fraction_Frenzy.html", size: bytes.length, hours: 24, agree: true, ...how, ...rest } });
    if (made.status !== 201) return { made };
    const { pin, hostKey, chunks } = made.data;
    for (let i = 0; i < chunks; i++) {
      const up = await call("PUT", `/games/${pin}/chunks/${i}`, { body: bytes.slice(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES), key: hostKey });
      assert.equal(up.status, 200);
    }
    const pub = await call("POST", `/games/${pin}/publish`, { key: hostKey });
    return { made, pub, pin, hostKey, bytes, original };
  };
  return { store, call, host, tick: (ms) => { t += ms; }, now: () => t };
}

test("teacher hosts a game, students join with the PIN and get the same file back", async () => {
  const r = rig();
  const html = gameHtml("<p>héllo ✓</p>", CHUNK_BYTES + 5000); // forces 2 parts, with non-ASCII text
  const { made, pub, pin, hostKey, bytes } = await r.host(html, { askNames: true, plain: true, colors: ["#FFD21F", "red", "#9be28a", "#000000"] });
  assert.equal(made.status, 201);
  assert.match(pin, /^\d{6}$/);
  assert.equal(made.data.chunks, 2);
  assert.equal(pub.status, 200);
  assert.equal(pub.data.title, "Fraction Frenzy & Friends");

  const look = await r.call("GET", `/games/${pin}`);
  assert.equal(look.status, 200);
  assert.equal(look.data.askNames, true);
  assert.deepEqual(look.data.colors, ["#ffd21f", "#9be28a"], "only real hex colours are kept, two at most");
  assert.equal(look.data.hostKeyHash, undefined, "host key hash never leaves the server");

  const ask = await r.call("POST", `/games/${pin}/join`, { json: {} });
  assert.equal(ask.status, 200);
  assert.equal(ask.data.needName, true, "first call says a name is wanted and joins nobody");
  assert.equal(ask.data.title, "Fraction Frenzy & Friends");
  assert.equal((await r.call("POST", `/games/${pin}/join`, { json: { name: "   " } })).status, 400);
  const j1 = await r.call("POST", `/games/${pin}/join`, { json: { name: "  Ava <b> " } });
  assert.equal(j1.status, 200);
  r.tick(1000);
  await r.call("POST", `/games/${pin}/join`, { json: { name: "Noé" } });

  const parts = [];
  for (let i = 0; i < look.data.chunks; i++) parts.push((await r.call("GET", `/games/${pin}/chunks/${i}`)).data);
  const back = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { back.set(p, o); o += p.length; }
  assert.equal(await sha256(back.buffer), await sha256(bytes.buffer));
  assert.equal(new TextDecoder().decode(back), html);

  const hv = await r.call("GET", `/games/${pin}/host`, { key: hostKey });
  assert.equal(hv.status, 200);
  assert.equal(hv.data.joined, 2);
  assert.deepEqual(hv.data.players.map((p) => p.name), ["Ava b", "Noé"]);

  const rm = await r.call("POST", `/games/${pin}/host`, { key: hostKey, json: { action: "remove", playerId: hv.data.players[0].id } });
  assert.equal(rm.status, 200);
  assert.equal((await r.call("GET", `/games/${pin}/host`, { key: hostKey })).data.joined, 1);
});

test("only the teacher's key can manage a game", async () => {
  const r = rig();
  const { pin } = await r.host(gameHtml());
  assert.equal((await r.call("GET", `/games/${pin}/host`, { key: "nope" })).status, 403);
  assert.equal((await r.call("GET", `/games/${pin}/host`)).status, 403);
  assert.equal((await r.call("POST", `/games/${pin}/host`, { key: "nope", json: { action: "end" } })).status, 403);
  assert.equal((await r.call("PUT", `/games/${pin}/chunks/0`, { key: "nope", body: new Uint8Array(300) })).status, 403);
});

test("files that are not Chalkbox games are refused and leave nothing behind", async () => {
  const r = rig();
  const other = await r.host("<!doctype html><html><head><title>Other</title></head><body>" + "y".repeat(400) + "</body></html>");
  assert.equal(other.pub.status, 422);
  assert.equal(other.pub.data.error.code, "not_chalkbox");
  assert.equal((await r.store.list({ prefix: "g/" })).blobs.length, 0);
  const notHtml = await r.host("PK\u0003\u0004 this is a zip, not html " + MARK + " ".repeat(300));
  assert.equal(notHtml.pub.data.error.code, "not_html");
  const tiny = await r.call("POST", "/games", { json: { size: 10, agree: true } });
  assert.equal(tiny.status, 400);
  const noAgree = await r.call("POST", "/games", { json: { size: 5000 } });
  assert.equal(noAgree.data.error.code, "agree");
  const big = await r.call("POST", "/games", { json: { size: 16 * 1024 * 1024, agree: true } });
  assert.equal(big.status, 413);
});

test("GAME_HASHES limits hosting to exact official files", async () => {
  const good = gameHtml("<p>official</p>");
  const hash = await sha256(new TextEncoder().encode(good).buffer);
  const r = rig({ GAME_HASHES: `${"0".repeat(64)}, ${hash.toUpperCase()}` });
  assert.equal((await r.host(good)).pub.status, 200);
  const edited = await r.host(gameHtml("<p>edited</p>"));
  assert.equal(edited.pub.data.error.code, "not_official");
});

test("HOST_CODES asks buyers for a hosting code", async () => {
  const r = rig({ HOST_CODES: "CHALK-2026" });
  assert.equal((await r.call("GET", "/config")).data.requireCode, true);
  assert.equal((await r.host(gameHtml())).made.status, 403);
  assert.equal((await r.host(gameHtml(), { code: " chalk-2026 " })).pub.status, 200);
});

test("custom PINs: must be 6 digits, not guessable, not in use", async () => {
  const r = rig();
  assert.equal((await r.host(gameHtml(), { pin: "12345" })).made.status, 400);
  assert.equal((await r.host(gameHtml(), { pin: "111111" })).made.data.error.code, "weak_pin");
  const a = await r.host(gameHtml(), { pin: "482913" });
  assert.equal(a.pin, "482913");
  assert.equal((await r.host(gameHtml(), { pin: "482913" })).made.status, 409);
});

test("ending, extending and expiry", async () => {
  const r = rig();
  const a = await r.host(gameHtml());
  const before = (await r.call("GET", `/games/${a.pin}`)).data.expiresAt;
  const ext = await r.call("POST", `/games/${a.pin}/host`, { key: a.hostKey, json: { action: "extend", hours: 24 } });
  assert.equal(ext.data.expiresAt, before + 24 * 3600e3);
  r.tick(47 * 3600e3);
  assert.equal((await r.call("GET", `/games/${a.pin}`)).status, 200);
  r.tick(2 * 3600e3);
  assert.equal((await r.call("GET", `/games/${a.pin}`)).status, 404, "expired games vanish");
  assert.equal((await r.store.list({ prefix: `g/${a.pin}/` })).blobs.length, 0);

  const b = await r.host(gameHtml());
  await r.call("POST", `/games/${b.pin}/join`, { json: {} });
  const end = await r.call("POST", `/games/${b.pin}/host`, { key: b.hostKey, json: { action: "end" } });
  assert.equal(end.data.status, "ended");
  assert.equal((await r.call("GET", `/games/${b.pin}`)).status, 410);
  assert.equal((await r.call("GET", `/games/${b.pin}/chunks/0`)).status, 410);
  assert.deepEqual((await r.store.list({ prefix: `g/${b.pin}/` })).blobs.map((x) => x.key), [`g/${b.pin}/meta`]);
  r.tick(61 * 60e3);
  assert.equal((await r.call("GET", `/games/${b.pin}`)).status, 404, "the PIN is free again an hour after ending");
});

test("wrong PINs are rate limited per network, and cleanup clears leftovers", async () => {
  const r = rig();
  const live = await r.host(gameHtml());
  for (let i = 0; i < 120; i++) assert.equal((await r.call("GET", "/games/000001", { ip: "9.9.9.9" })).status, 404);
  const blockedTry = await r.call("GET", `/games/${live.pin}`, { ip: "9.9.9.9" });
  assert.equal(blockedTry.status, 429);
  assert.equal((await r.call("GET", `/games/${live.pin}`, { ip: "8.8.8.8" })).status, 200, "other networks are unaffected");

  // an upload that never finished
  const half = await r.call("POST", "/games", { json: { size: 5000, agree: true } });
  r.tick(31 * 60e3);
  const res = await cleanup({ store: r.store, now: r.now });
  assert.equal(res.games, 1);
  assert.equal(await r.store.get(`g/${half.data.pin}/meta`), null);
  assert.ok(await r.store.get(`g/${live.pin}/meta`), "live games are kept");
  assert.equal((await r.call("GET", `/games/${live.pin}`, { ip: "9.9.9.9" })).status, 200, "block lifts after the window");
});

test("games travel gzip-compressed and are checked after unpacking", async () => {
  const r = rig();
  const html = gameHtml("<p>" + "repeat ".repeat(60000) + "</p>");
  const a = await r.host(html);
  assert.equal(a.pub.status, 200);
  assert.ok(a.bytes.length < a.original.length / 20, "compressed on the wire");
  const look = await r.call("GET", `/games/${a.pin}`);
  assert.equal(look.data.enc, "gzip");
  assert.equal(look.data.rawSize, a.original.length);
  const part = (await r.call("GET", `/games/${a.pin}/chunks/0`)).data;
  assert.equal(new TextDecoder().decode(gunzipSync(part)), html);

  // hash allowlist is the hash of the original file, not of the compressed bytes
  const strict = rig({ GAME_HASHES: await sha256(a.original.buffer) });
  assert.equal((await strict.host(html)).pub.status, 200);

  // a small upload that unpacks past the size limit is refused
  const tight = rig({ MAX_FILE_MB: "1" });
  const bomb = await tight.host(gameHtml("", 3 * 1024 * 1024), { rawSize: 5000 });
  assert.equal(bomb.pub.status, 422);
  assert.equal(bomb.pub.data.error.code, "too_big");
  const junk = await r.call("POST", "/games", { json: { size: 600, rawSize: 900, enc: "gzip", agree: true } });
  await r.call("PUT", `/games/${junk.data.pin}/chunks/0`, { body: new Uint8Array(600).fill(7), key: junk.data.hostKey });
  assert.equal((await r.call("POST", `/games/${junk.data.pin}/publish`, { key: junk.data.hostKey })).data.error.code, "bad_file");
});

test("teacher emails: required by default, saved only when the game goes live, owner can list and remove", async () => {
  const r = rig({ EMAIL_MODE: "required", ADMIN_KEY: "owner-secret" });
  assert.equal((await r.call("GET", "/config")).data.emailMode, "required");
  assert.equal((await r.host(gameHtml())).made.data.error.code, "need_email");
  assert.equal((await r.host(gameHtml(), { email: "not-an-email" })).made.data.error.code, "need_email");

  const bad = await r.host("<!doctype html><html><body>" + "n".repeat(400) + "</body></html>", { email: "nope@school.org" });
  assert.equal(bad.pub.status, 422);
  const a = await r.host(gameHtml(), { email: "  Ms.Rivera@School.org " });
  assert.equal(a.pub.status, 200);
  r.tick(5000);
  await r.host(gameHtml("<i>2</i>"), { email: "ms.rivera@school.org" });
  await r.host(gameHtml("<i>3</i>"), { email: "mr.okafor@school.org" });
  assert.equal((await r.store.get(`g/${a.pin}/meta`, { type: "json" })).email, undefined, "email is not kept on the game");
  assert.equal((await r.call("GET", `/games/${a.pin}`)).data.email, undefined);

  assert.equal((await r.call("GET", "/admin/emails")).status, 403);
  assert.equal((await r.call("GET", "/admin/emails", { admin: "guess" })).status, 403);
  const list = await r.call("GET", "/admin/emails", { admin: "owner-secret" });
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 2, "one record per teacher; the rejected file saved nothing");
  assert.equal(list.data.games, 3);
  const rivera = list.data.items.find((x) => x.email === "ms.rivera@school.org");
  assert.equal(rivera.hosts, 2);
  assert.equal(rivera.country, "US");
  assert.equal(rivera.lastGame, "Fraction Frenzy & Friends");
  const paged = await r.call("GET", "/admin/emails?limit=1", { admin: "owner-secret" });
  assert.equal(paged.data.items.length, 1);
  const rest = await r.call("GET", "/admin/emails?limit=1&after=" + encodeURIComponent(paged.data.next), { admin: "owner-secret" });
  assert.equal(rest.data.items.length, 1);
  assert.notEqual(rest.data.items[0].email, paged.data.items[0].email);
  assert.equal(rest.data.next, "");

  assert.equal((await r.call("DELETE", "/admin/emails?email=ms.rivera%40school.org", { admin: "owner-secret" })).status, 200);
  assert.equal((await r.call("GET", "/admin/emails", { admin: "owner-secret" })).data.total, 1);
  for (let i = 0; i < 12; i++) await r.call("GET", "/admin/emails", { admin: "guess" + i, ip: "6.6.6.6" });
  assert.equal((await r.call("GET", "/admin/emails", { admin: "owner-secret", ip: "6.6.6.6" })).status, 429, "key guessing is rate limited");
});

test("teacher emails: optional mode needs the tick, off mode never stores, no ADMIN_KEY means no owner page", async () => {
  const opt = rig({ EMAIL_MODE: "optional", ADMIN_KEY: "k" });
  assert.equal((await opt.host(gameHtml())).pub.status, 200, "no email needed");
  await opt.host(gameHtml("<i>a</i>"), { email: "a@school.org" });
  await opt.host(gameHtml("<i>b</i>"), { email: "b@school.org", subscribe: true });
  const list = await opt.call("GET", "/admin/emails", { admin: "k" });
  assert.deepEqual(list.data.items.map((x) => x.email), ["b@school.org"]);
  assert.equal(list.data.items[0].consent, "host-form:optional");

  const off = rig({ EMAIL_MODE: "off" });
  await off.host(gameHtml(), { email: "c@school.org", subscribe: true });
  assert.equal((await off.store.list({ prefix: "e/" })).blobs.length, 0);
  assert.equal((await off.call("GET", "/admin/emails", { admin: "" })).status, 404);
});
