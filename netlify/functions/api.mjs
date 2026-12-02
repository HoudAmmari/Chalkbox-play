// Netlify Function (v2). Every /api/* request lands here; the logic is in ../lib/core.mjs.
import { getStore } from "@netlify/blobs";
import { createApi } from "../lib/core.mjs";

export default async (req, context) => {
  // Strong consistency: a student can join the second after the teacher's PIN appears.
  const store = getStore({ name: "chalkbox-play", consistency: "strong" });
  const handle = createApi({ store, env: process.env });
  return handle(req, {
    ip: context?.ip,
    country: context?.geo?.country?.code || "",
    waitUntil: typeof context?.waitUntil === "function" ? (p) => context.waitUntil(p) : undefined,
  });
};

export const config = { path: "/api/*" };
