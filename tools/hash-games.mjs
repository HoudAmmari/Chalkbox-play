// Prints the SHA-256 of each game file, ready to paste into the GAME_HASHES setting.
//   npm run hash -- path/to/Game_One.html path/to/Game_Two.html
// With GAME_HASHES set on Netlify, only these exact files can be hosted.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename } from "node:path";

const files = process.argv.slice(2);
if (!files.length) {
  console.log("Usage: npm run hash -- <game.html> [more.html ...]");
  process.exit(1);
}
const hashes = [];
for (const f of files) {
  const h = createHash("sha256").update(await readFile(f)).digest("hex");
  hashes.push(h);
  console.log(`${h}  ${basename(f)}`);
}
console.log("\nGAME_HASHES value:\n" + hashes.join(","));
