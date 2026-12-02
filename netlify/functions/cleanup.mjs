// Scheduled Netlify Function: once a day, delete finished games and abandoned uploads.
// (Games also disappear the moment someone looks up an expired PIN.)
import { getStore } from "@netlify/blobs";
import { cleanup } from "../lib/core.mjs";

export default async () => {
  const store = getStore({ name: "chalkbox-play", consistency: "strong" });
  const result = await cleanup({ store });
  console.log("chalkbox-play cleanup", result);
};

export const config = { schedule: "@daily" };
