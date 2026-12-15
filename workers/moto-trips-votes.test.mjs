// Local tests for workers/moto-trips-votes.js.
// Run: NODE_PATH=/tmp/moto-votes-test/node_modules node workers/moto-trips-votes.test.mjs
// Needs the miniflare and playwright-core packages, and the static site on http://127.0.0.1:8765.
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

function loadDeps() {
  const bases = [new URL("./package.json", import.meta.url).pathname, "/tmp/moto-votes-test/package.json"];
  for (const base of bases) {
    try {
      const req = createRequire(base);
      req.resolve("miniflare");
      req.resolve("playwright-core");
      return req;
    } catch { /* try the next install */ }
  }
  throw new Error("Install miniflare and playwright-core, then point this test at that package.json.");
}
const require = loadDeps();
const { Miniflare } = require("miniflare");
const { chromium } = require("playwright-core");

const lines = [];
const log = (s) => { lines.push(s); console.log(s); };
let failed = 0;
function check(name, cond, extra) {
  if (cond) log("PASS  " + name);
  else { failed++; log("FAIL  " + name + (extra ? " — " + extra : "")); }
}

function token() {
  const bytes = webcrypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function sha256Hex(text) {
  const digest = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function strings(v, acc = []) {
  if (typeof v === "string") acc.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, acc));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, acc));
  return acc;
}
function containsName(payload, name) {
  return strings(payload).some((s) => s.toLowerCase().includes(name.toLowerCase())) || JSON.stringify(payload).includes(name);
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS votes (
  kind TEXT NOT NULL,
  item TEXT NOT NULL,
  voter_key TEXT NOT NULL,
  voter_name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (kind, item, voter_key)
)`;

const mf = new Miniflare({
  modules: true,
  scriptPath: new URL("./moto-trips-votes.js", import.meta.url).pathname,
  d1Databases: ["DB"],
  d1Persist: false,
});

const ALLOWED = ["https://moto-trips-2027.onrender.com", "https://five-moto-trips.apps.grok.bot"];

async function call(path, { method = "GET", origin, body, ip, raw } = {}) {
  const headers = {};
  if (origin !== undefined) headers.Origin = origin;
  if (ip) headers["CF-Connecting-IP"] = ip;
  let payload;
  if (raw !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = raw;
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await mf.dispatchFetch("https://votes.test" + path, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, headers: res.headers, text, json };
}

function emptyVoters(json) {
  if (!json || !json.trip || !json.road || !json.totals) return false;
  for (const kind of ["trip", "road"]) {
    for (const item of Object.values(json[kind])) {
      if (!Array.isArray(item.voters) || item.voters.length !== 0) return false;
      if (typeof item.count !== "number") return false;
    }
  }
  return true;
}

try {
  const db = await mf.getD1Database("DB");
  await db.prepare(SCHEMA).run();
  const migration = readFileSync(new URL("./migrations/001_voter_ip_tokens.sql", import.meta.url), "utf8")
    .split("\n").filter((line) => line.trim() && !line.trim().startsWith("--")).join("\n");
  await db.prepare(migration).run();
  log("schema ready");

  // Existing row with a stored name must stay and must not leak.
  await db.prepare("INSERT INTO votes (kind, item, voter_key, voter_name) VALUES (?, ?, ?, ?)").bind("trip", "nepal", "plaintext-ada", "Ada Lovelace").run();

  const root = await call("/", { origin: ALLOWED[0] });
  check("GET / 200", root.status === 200, String(root.status));
  check("GET / voters empty", emptyVoters(root.json));
  check("GET / counts the existing row", root.json.trip.nepal.count === 1 && root.json.totals.trip === 1, JSON.stringify(root.json.trip.nepal));
  check("GET / has no stored name", !containsName(root.json, "Ada") && !containsName(root.json, "Lovelace") && !root.text.includes("plaintext-ada"));
  check("CORS render origin", root.headers.get("access-control-allow-origin") === ALLOWED[0]);

  const grok = await call("/votes", { origin: ALLOWED[1] });
  check("GET /votes 200", grok.status === 200 && emptyVoters(grok.json));
  check("CORS grok origin", grok.headers.get("access-control-allow-origin") === ALLOWED[1]);
  check("GET /votes has no stored name", !containsName(grok.json, "Ada"));

  const evil = await call("/votes", { origin: "https://evil.example" });
  check("rejected origin 403", evil.status === 403 && evil.json.error === "origin not allowed", evil.text);
  check("rejected origin has no allow-origin", !evil.headers.get("access-control-allow-origin"));

  const bare = await call("/votes");
  check("no-origin GET allowed", bare.status === 200 && emptyVoters(bare.json));

  for (const origin of ALLOWED) {
    const opt = await call("/vote", { method: "OPTIONS", origin });
    check("OPTIONS " + origin, opt.status === 204 && opt.headers.get("access-control-allow-origin") === origin && opt.headers.get("access-control-allow-methods") === "GET, POST, OPTIONS");
  }
  const optEvil = await call("/vote", { method: "OPTIONS", origin: "https://evil.example" });
  check("OPTIONS rejected origin has no allow-origin", optEvil.status === 204 && !optEvil.headers.get("access-control-allow-origin"));

  const health = await call("/health", { origin: ALLOWED[0] });
  check("GET /health", health.status === 200 && health.json.ok === true);

  const missing = await call("/nope", { origin: ALLOWED[0] });
  check("unknown path 404", missing.status === 404);

  const a = token();
  const b = token();
  const voteA = await call("/vote", { method: "POST", origin: ALLOWED[1], ip: "10.0.0.1", body: { token: a, kind: "trip", item: "italy", vote: true, name: "Should Not Store" } });
  check("token vote 200", voteA.status === 200 && voteA.json.trip.italy.count === 1, voteA.text);
  check("token vote response has no name", !containsName(voteA.json, "Should") && !containsName(voteA.json, a) && emptyVoters(voteA.json));
  const stored = await db.prepare("SELECT voter_name, voter_key FROM votes WHERE kind = ? AND item = ? AND voter_key != ?").bind("trip", "italy", "plaintext-ada").all();
  check("token row stores empty name", stored.results.length === 1 && stored.results[0].voter_name === "" && stored.results[0].voter_key !== a && /^[0-9a-f]{64}$/.test(stored.results[0].voter_key), JSON.stringify(stored.results));
  const kept = await db.prepare("SELECT voter_name FROM votes WHERE voter_key = ?").bind("plaintext-ada").first();
  check("existing named row kept", kept && kept.voter_name === "Ada Lovelace");

  const mineA = await call("/mine", { method: "POST", origin: ALLOWED[1], body: { token: a } });
  check("mine lists italy only", mineA.status === 200 && mineA.json.trip.includes("italy") && mineA.json.trip.length === 1 && mineA.json.road.length === 0, mineA.text);
  check("mine has no name", !containsName(mineA.json, "Should") && !containsName(mineA.json, "Ada"));

  const again = await call("/vote", { method: "POST", origin: ALLOWED[1], ip: "10.0.0.1", body: { token: a, kind: "trip", item: "italy", vote: true } });
  check("second vote does not double count", again.json.trip.italy.count === 1, JSON.stringify(again.json.trip.italy));

  const sneak = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.2", body: { token: b, kind: "trip", item: "italy", vote: false } });
  check("other token cannot unvote", sneak.status === 200 && sneak.json.trip.italy.count === 1, JSON.stringify(sneak.json.trip.italy));
  const mineB = await call("/mine", { method: "POST", origin: ALLOWED[0], body: { token: b } });
  check("other token mine is empty", mineB.json.trip.length === 0 && mineB.json.road.length === 0, mineB.text);

  const undo = await call("/vote", { method: "POST", origin: ALLOWED[1], ip: "10.0.0.1", body: { token: a, kind: "trip", item: "italy", vote: false } });
  check("own token can unvote", undo.json.trip.italy.count === 0, JSON.stringify(undo.json.trip.italy));
  const mineAfter = await call("/mine", { method: "POST", origin: ALLOWED[1], body: { token: a } });
  check("mine empty after unvote", mineAfter.json.trip.length === 0, mineAfter.text);

  const leg = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.3", body: { name: "Quinn", kind: "road", item: "lolo-pass", vote: true } });
  check("legacy name vote 400", leg.status === 400 && leg.json.error === "token must be 64 hex characters" && leg.headers.get("access-control-allow-origin") === ALLOWED[0], leg.text);
  const legCounts = await call("/votes", { origin: ALLOWED[0], ip: "10.0.0.31" });
  check("legacy name did not count", legCounts.json.road["lolo-pass"].count === 0, JSON.stringify(legCounts.json.road["lolo-pass"]));

  // Old page functions against a counts-only payload: no throw, counts readable, names not listed.
  const oldState = (await call("/votes", { origin: ALLOWED[0] })).json;
  function oldItem(st, kind, id) { return st && st[kind] && st[kind][id] ? st[kind][id] : { count: 0, voters: [] }; }
  function oldHasVoted(st, name, kind, id) {
    const me = String(name).trim().toLocaleLowerCase("en-US");
    return oldItem(st, kind, id).voters.some((v) => String(v).trim().toLocaleLowerCase("en-US") === me);
  }
  let oldThrew = false;
  try {
    check("old hasVoted is false without names", oldHasVoted(oldState, "Ada Lovelace", "trip", "nepal") === false);
    check("old page reads count", oldItem(oldState, "trip", "nepal").count === 1);
    const voters = oldItem(oldState, "trip", "nepal").voters;
    const label = voters.length ? voters.join(", ") : "No votes yet";
    check("old names column stays empty", label === "No votes yet");
  } catch (e) { oldThrew = true; log(String(e)); }
  check("old page helpers do not throw", !oldThrew);

  const bad = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.5", raw: "{" });
  check("invalid JSON 400", bad.status === 400 && bad.json.error === "invalid JSON");
  const big = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.5", raw: "{" + "a".repeat(1001) });
  check("large body 413", big.status === 413);
  const shapeToken = token();
  const badKind = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.5", body: { token: shapeToken, kind: "nope", item: "italy", vote: true } });
  check("invalid kind 400", badKind.status === 400 && badKind.json.error === "invalid kind");
  const badItem = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.5", body: { token: shapeToken, kind: "trip", item: "atlantis", vote: true } });
  check("unknown item 400", badItem.status === 400 && badItem.json.error === "unknown item");
  const badVote = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.5", body: { token: shapeToken, kind: "trip", item: "italy", vote: "yes" } });
  check("vote must be boolean 400", badVote.status === 400 && badVote.json.error === "vote must be true or false");
  const badToken = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.0.0.5", body: { token: "nope", kind: "trip", item: "italy", vote: true } });
  check("bad token 400", badToken.status === 400 && badToken.json.error === "token must be 64 hex characters");

  const capIp = "10.4.4.4";
  let sixth = null;
  for (let i = 0; i < 6; i++) {
    const r = await call("/vote", { method: "POST", origin: ALLOWED[1], ip: capIp, body: { token: token(), kind: "trip", item: "big-bend", vote: true } });
    if (i < 5) check("new token " + (i + 1) + " accepted", r.status === 200 && r.json.trip["big-bend"].count === i + 1, r.text);
    else sixth = r;
  }
  check("6th new token from one IP rejected", sixth.status === 429 && sixth.headers.get("access-control-allow-origin") === ALLOWED[1] && sixth.json.trip === undefined, sixth.text);
  const capCounts = await call("/votes", { origin: ALLOWED[1], ip: "10.0.0.41" });
  check("6th token did not count", capCounts.json.trip["big-bend"].count === 5, JSON.stringify(capCounts.json.trip["big-bend"]));
  const againToken = (await db.prepare("SELECT token_hash FROM voter_ip_tokens LIMIT 1").first());
  const storedIps = await db.prepare("SELECT ip_hash FROM voter_ip_tokens").all();
  check("IP stored only as a hash", storedIps.results.length > 0 && storedIps.results.every((r) => r.ip_hash !== capIp && /^[0-9a-f]{64}$/.test(r.ip_hash)) && againToken, JSON.stringify(storedIps.results.slice(0, 2)));
  const returnToken = token();
  const firstOfCap = await call("/vote", { method: "POST", origin: ALLOWED[1], ip: capIp, body: { token: returnToken, kind: "road", item: "lolo-pass", vote: true } });
  check("6th token still blocked on another item", firstOfCap.status === 429, firstOfCap.text);
  const salt = readFileSync(new URL("./moto-trips-votes.js", import.meta.url), "utf8").match(/IP_SALT = "([^"]+)"/)[1];
  const oldIp = "10.5.5.5";
  const oldHash = await sha256Hex(salt + ":" + oldIp);
  const oldAt = Math.floor(Date.now() / 1000) - 3 * 86400;
  for (let i = 0; i < 5; i++) {
    await db.prepare("INSERT INTO voter_ip_tokens (ip_hash, token_hash, created_at) VALUES (?, ?, ?)").bind(oldHash, await sha256Hex("old-" + i), oldAt).run();
  }
  const aged = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: oldIp, body: { token: token(), kind: "trip", item: "italy", vote: true } });
  check("tokens older than 24h do not fill the cap", aged.status === 200 && aged.json.trip.italy.count === 1, aged.text);

  let limited = 0;
  for (let i = 0; i < 31; i++) {
    const r = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.9.9.9", body: { token: a, kind: "trip", item: "vietnam", vote: true } });
    if (r.status === 429) limited = i + 1;
  }
  check("rate limit 429 on the 31st write", limited === 31, "first 429 at " + limited);
  const otherIp = await call("/vote", { method: "POST", origin: ALLOWED[0], ip: "10.9.9.10", body: { token: b, kind: "trip", item: "vietnam", vote: true } });
  check("other IP still allowed", otherIp.status === 200 && otherIp.json.trip.vietnam.count === 2, otherIp.text);

  let readLimited = 0;
  for (let i = 0; i < 121; i++) {
    const r = await call("/votes", { origin: ALLOWED[1], ip: "10.6.6.6" });
    if (r.status === 429) {
      readLimited = i + 1;
      check("read 429 has CORS", r.headers.get("access-control-allow-origin") === ALLOWED[1] && r.json.error === "Too many requests. Wait a minute and try again.", r.text);
      break;
    }
  }
  check("read 429 on the 121st request", readLimited === 121, "first 429 at " + readLimited);
  const mineLimited = await call("/mine", { method: "POST", origin: ALLOWED[0], ip: "10.6.6.6", body: { token: a } });
  check("POST /mine shares the read limit", mineLimited.status === 429 && mineLimited.headers.get("access-control-allow-origin") === ALLOWED[0], mineLimited.text);

  // Browser: new vote.js and the Render main vote.js, both against this worker.
  await db.prepare("DELETE FROM votes").run();
  const browser = await chromium.launch({ executablePath: "/usr/local/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  async function attach(page) {
    const seen = [];
    await page.route("https://moto-trips-votes.jay-d31.workers.dev/**", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const headers = { origin: ALLOWED[1], "cf-connecting-ip": "10.8.8.8" };
      const init = { method: req.method(), headers };
      const data = req.postData();
      if (data != null && req.method() !== "GET" && req.method() !== "HEAD") init.body = data;
      if (data) seen.push({ path: u.pathname, body: data });
      const res = await mf.dispatchFetch("https://votes.test" + u.pathname, init);
      const buf = Buffer.from(await res.arrayBuffer());
      const hdrs = { "content-type": res.headers.get("content-type") || "application/json", "access-control-allow-origin": "http://127.0.0.1:8765" };
      await route.fulfill({ status: res.status, headers: hdrs, body: buf });
    });
    return seen;
  }

  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const posts = await attach(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto("http://127.0.0.1:8765/", { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForFunction(() => {
    const el = document.querySelector("#trip-votes .vttotal");
    return el && el.textContent !== "–";
  });
  check("new page has no name field", await page.locator(".vinput").count() === 0);
  check("new page loaded counts", (await page.locator("#trip-votes .vttotal").innerText()) === "0", await page.locator("#trip-votes .vttotal").innerText());
  await page.locator("#trips article.trip .votebtn").first().click();
  await page.waitForFunction(() => document.querySelector("#trips article.trip .votebtn .vtxt").textContent === "Voted");
  const posted = JSON.parse(posts.find((p) => p.path === "/vote").body);
  check("new page posts a token and no name", typeof posted.token === "string" && posted.token.length === 64 && posted.name === undefined && posted.vote === true && posted.item === "big-bend", JSON.stringify(posted));
  check("new page shows voted and a count", (await page.locator("#trips article.trip .votebtn .vcount").first().innerText()) === "1");
  const shown = await page.locator("#trip-votes").innerText();
  check("new page totals do not show the token", !shown.includes(posted.token));
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.querySelector("#trips article.trip .votebtn .vtxt").textContent === "Voted");
  check("reload still knows this browser voted", true);
  await page.locator("#trips article.trip .votebtn").first().click();
  await page.waitForFunction(() => document.querySelector("#trips article.trip .votebtn .vtxt").textContent === "Vote");
  check("second tap takes the vote back", (await page.locator("#trip-votes .vttotal").innerText()) === "0");
  check("new page had no script errors", errors.length === 0, errors.join(" | "));

  const mainJs = execSync("git show origin/main:vote.js", { cwd: "/workspace", encoding: "utf8" });
  const oldPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const oldPosts = await attach(oldPage);
  const oldErrors = [];
  oldPage.on("pageerror", (e) => oldErrors.push(String(e)));
  await oldPage.route("**/vote.js", (route) => route.fulfill({ contentType: "application/javascript", body: mainJs }));
  await oldPage.goto("http://127.0.0.1:8765/", { waitUntil: "networkidle", timeout: 30000 });
  await oldPage.waitForFunction(() => {
    const el = document.querySelector("#trip-votes .vttotal");
    return el && el.textContent !== "–";
  });
  check("main vote.js loads counts", (await oldPage.locator("#trip-votes .vttotal").innerText()) === "0");
  check("main vote.js shows no voter names", (await oldPage.locator("#trip-votes .vtvoters").allInnerTexts()).every((t) => t.includes("No votes yet")));
  await oldPage.locator(".vinput").fill("Quinn");
  await oldPage.locator(".vsave").click();
  await oldPage.locator("#trips article.trip .votebtn").nth(1).click();
  await oldPage.waitForFunction(() => {
    const total = document.querySelector("#trip-votes .vttotal");
    const status = document.querySelector(".vstatus");
    return total && total.textContent === "0" && status && /could not save/i.test(status.textContent);
  });
  const oldBody = JSON.parse(oldPosts.find((p) => p.path === "/vote").body);
  check("main vote.js name vote is rejected", oldBody.name === "Quinn" && oldBody.token === undefined && (await oldPage.locator("#trip-votes .vttotal").innerText()) === "0", JSON.stringify(oldBody));
  const oldTotals = await oldPage.locator("#trip-votes").innerText();
  check("main page does not list Quinn from the worker", !oldTotals.includes("Quinn"), oldTotals.slice(0, 400));
  check("main vote.js has no script errors", oldErrors.length === 0, oldErrors.join(" | "));
  await browser.close();

  log(failed ? "FAILED " + failed : "ALL PASSED");
} catch (err) {
  failed++;
  log("FAIL  crashed — " + (err && err.stack || err));
} finally {
  await mf.dispose();
  writeFileSync(new URL("./test-output.txt", import.meta.url), lines.join("\n") + "\n");
}

process.exit(failed ? 1 : 0);
