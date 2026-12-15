// Print a one-time invite token and write an INSERT for D1.
// Usage: node scripts/make-invite.mjs --role admin --name "Jay Wade"
// The raw token is printed to stdout only. The SQL file contains the hash.
// Pass --verbose to also print the invite path on stderr. That path contains the token.
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
function arg(name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : "";
}
const verbose = args.includes("--verbose");
const role = arg("--role");
const name = arg("--name");
if (role !== "admin" && role !== "rider") {
  console.error("Pass --role admin or --role rider, and --name \"Display Name\".");
  process.exit(1);
}
if (!name || name.trim().length < 1 || name.trim().length > 48) {
  console.error("Pass --name with 1 to 48 characters.");
  process.exit(1);
}
const displayName = name.trim().replace(/\s+/g, " ");
const token = randomBytes(32).toString("hex");
const tokenHash = createHash("sha256").update(token).digest("hex");
const id = crypto.randomUUID();
const now = Math.floor(Date.now() / 1000);
const expires = now + 7 * 24 * 60 * 60;
const sql = `INSERT INTO auth_invite (id, token_hash, kind, role, display_name, expires_at, created_at)
VALUES ('${id}', '${tokenHash}', 'invite', '${role}', '${displayName.replaceAll("'", "''")}', ${expires}, ${now});
`;
const file = join(dirname(fileURLToPath(import.meta.url)), "..", "workers", "invite-insert.sql");
writeFileSync(file, sql);
console.log(token);
console.error("SQL written to workers/invite-insert.sql");
if (verbose) console.error("Link path: /invite.html?t=" + token);
