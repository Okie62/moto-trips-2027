// Bundle the vote worker into one ES module for Cloudflare.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../workers/package.json", import.meta.url));
const { build } = require("esbuild");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(root, "workers/dist-bundle/moto-trips-votes.js");

await build({
  absWorkingDir: join(root, "workers"),
  entryPoints: ["src/index.js"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  outfile,
  banner: { js: "/* moto-trips-votes. Source: workers/src. compatibility_date 2025-11-01. nodejs_compat is not required. */" },
  loader: { ".sql": "text" },
  legalComments: "none",
});

let source = readFileSync(outfile, "utf8");
source = source.replace(
  /await import\(\s*\/\* @vite-ignore \*\/\s*\/\* webpackIgnore: true \*\/\s*nodeSqlite\s*\)/g,
  "await Promise.reject(Object.assign(new Error('node:sqlite is not used'),{code:'ERR_UNKNOWN_BUILTIN_MODULE'}))"
);
writeFileSync(outfile, source);
const bytes = Buffer.from(source);
const sha = createHash("sha256").update(bytes).digest("hex");
console.log(`${outfile}`);
console.log(`bytes ${bytes.length}`);
console.log(`sha256 ${sha}`);
