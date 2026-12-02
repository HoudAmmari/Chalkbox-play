// A tiny in-memory stand-in for a Netlify Blobs store. Used by the unit tests
// and by tools/dev-lite.mjs so the site can run on a laptop without Netlify.
// It mirrors only the calls core.mjs makes.
const enc = new TextEncoder();
const dec = new TextDecoder();

async function toBuffer(value) {
  if (typeof value === "string") return enc.encode(value).buffer;
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (ArrayBuffer.isView(value)) return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
  return await value.arrayBuffer();
}

export function memoryStore() {
  const map = new Map();
  return {
    async get(key, { type = "text" } = {}) {
      const buf = map.get(key);
      if (!buf) return null;
      if (type === "arrayBuffer") return buf.slice(0);
      const text = dec.decode(buf);
      return type === "json" ? JSON.parse(text) : text;
    },
    async set(key, value, { onlyIfNew } = {}) {
      if (onlyIfNew && map.has(key)) return { modified: false };
      map.set(key, await toBuffer(value));
      return { modified: true, etag: String(map.size) };
    },
    async setJSON(key, value, options) {
      return this.set(key, JSON.stringify(value), options);
    },
    async delete(key) {
      map.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const blobs = [...map.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, etag: "m" }));
      return { blobs, directories: [] };
    },
    _map: map,
  };
}
