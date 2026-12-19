// Miniflare tests for the bundled vote worker.
// Run from the repo root after `node scripts/build-worker.mjs`:
// node workers/moto-trips-votes.test.mjs
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

function loadDeps() {
  const bases = [new URL("./package.json", import.meta.url).pathname, "/tmp/moto-votes-test/package.json"];
  for (const base of bases) {
    try {
      const req = createRequire(base);
      req.resolve("miniflare");
      req.resolve("playwright-core");
      return req;
    } catch { /* next */ }
  }
  throw new Error("Install miniflare and playwright-core where this test can resolve them.");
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

const SECRET = "test-secret-at-least-32-characters-long";
const ORIGIN = "https://five-moto-trips.apps.grok.bot";
const BUCKET = "https://the-bucket-list.apps.grok.bot";
const RENDER = "https://moto-trips-2027.onrender.com";
const mf = new Miniflare({
  modules: true,
  scriptPath: new URL("./dist-bundle/moto-trips-votes.js", import.meta.url).pathname,
  d1Databases: ["DB"],
  d1Persist: false,
  bindings: { BETTER_AUTH_SECRET: SECRET },
});

async function call(path, { method = "GET", origin = ORIGIN, body, ip, token: auth } = {}) {
  const headers = {};
  if (origin !== undefined) headers.Origin = origin;
  if (ip) headers["CF-Connecting-IP"] = ip;
  if (auth) headers.Authorization = "Bearer " + auth;
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await mf.dispatchFetch("https://votes.test" + path, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, headers: res.headers, text, json };
}

async function insertInvite(db, { role = "rider", name = "Rider", kind = "invite", userId = null, expiresIn = 86400 } = {}) {
  const raw = token();
  const now = Math.floor(Date.now() / 1000);
  await db.prepare(
    "INSERT INTO auth_invite (id, token_hash, kind, role, display_name, user_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(crypto.randomUUID(), await sha256Hex(raw), kind, role, name, userId, now + expiresIn, now).run();
  return raw;
}

try {
  const db = await mf.getD1Database("DB");
  const health = await call("/health", { ip: "10.0.0.1" });
  check("health", health.status === 200 && health.json.ok === true, health.text);

  const signup = await call("/api/auth/sign-up/email", {
    method: "POST", ip: "10.0.0.2",
    body: { name: "Stranger", email: "stranger@example.com", password: "password123" },
  });
  check("public sign-up rejected", signup.status >= 400 && signup.status < 500, signup.text);

  const adminInvite = await insertInvite(db, { role: "admin", name: "Ada Admin" });
  const accept = await call("/invite/accept", {
    method: "POST", ip: "10.0.0.3",
    body: { token: adminInvite, name: "Ada Admin", email: "ada@example.com", password: "password123" },
  });
  const adminToken = accept.headers.get("set-auth-token");
  check("invite accept signs in", accept.status === 200 && !!adminToken, accept.text);
  const reuse = await call("/invite/accept", {
    method: "POST", ip: "10.0.0.4",
    body: { token: adminInvite, name: "Ada Two", email: "ada2@example.com", password: "password123" },
  });
  check("reused invite rejected", reuse.status === 400, reuse.text);
  const expired = await insertInvite(db, { name: "Old", expiresIn: -10 });
  const expiredRes = await call("/invite/accept", {
    method: "POST", ip: "10.0.0.5",
    body: { token: expired, name: "Old", email: "old@example.com", password: "password123" },
  });
  check("expired invite rejected", expiredRes.status === 400, expiredRes.text);

  const me = await call("/me", { ip: "10.0.0.6", token: adminToken });
  check("signed-in /me", me.status === 200 && me.json.user && me.json.user.role === "admin" && me.json.user.email === "ada@example.com", me.text);
  const signedOut = await call("/api/auth/sign-out", { method: "POST", ip: "10.0.0.7", token: adminToken, body: {} });
  check("sign-out", signedOut.status < 400, signedOut.text);
  const signIn = await call("/api/auth/sign-in/email", {
    method: "POST", ip: "10.0.0.8",
    body: { email: "ada@example.com", password: "password123" },
  });
  const adminToken2 = signIn.headers.get("set-auth-token");
  check("sign-in", signIn.status === 200 && !!adminToken2, signIn.text);

  const noSession = await call("/vote", { method: "POST", ip: "10.0.0.9", body: { kind: "trip", item: "italy", vote: true } });
  check("vote without session is 401", noSession.status === 401, noSession.text);
  const voted = await call("/vote", { method: "POST", ip: "10.0.0.10", token: adminToken2, body: { kind: "trip", item: "italy", vote: true } });
  check("vote with session", voted.status === 200 && voted.json.trip.italy.count === 1 && voted.json.trip.italy.mine === true, voted.text);
  const again = await call("/vote", { method: "POST", ip: "10.0.0.11", token: adminToken2, body: { kind: "trip", item: "italy", vote: true } });
  check("duplicate vote is a no-op", again.status === 200 && again.json.trip.italy.count === 1, JSON.stringify(again.json.trip.italy));
  const anon = await call("/votes", { ip: "10.0.0.12" });
  check("anonymous GET has no names", anon.status === 200 && anon.json.trip.italy.count === 1 && anon.json.trip.italy.voters.length === 0 && !anon.text.includes("Ada"), anon.text.slice(0, 180));
  const named = await call("/votes", { ip: "10.0.0.13", token: adminToken2 });
  check("signed-in GET shows names", named.json.trip.italy.voters.includes("Ada Admin"), JSON.stringify(named.json.trip.italy));
  const removed = await call("/vote", { method: "POST", ip: "10.0.0.14", token: adminToken2, body: { kind: "trip", item: "italy", vote: false } });
  check("unvote", removed.status === 200 && removed.json.trip.italy.count === 0, JSON.stringify(removed.json.trip.italy));

  const riderInvite = await insertInvite(db, { role: "rider", name: "Sam Rider" });
  const riderAccept = await call("/invite/accept", {
    method: "POST", ip: "10.0.0.15",
    body: { token: riderInvite, name: "Sam Rider", email: "sam@example.com", password: "password123" },
  });
  const riderToken = riderAccept.headers.get("set-auth-token");
  const forbidden = await call("/admin/users", { ip: "10.0.0.16", token: riderToken });
  check("non-admin gets 403", forbidden.status === 403, forbidden.text);
  const adminList = await call("/admin/users", { ip: "10.0.0.17", token: adminToken2 });
  check("admin lists users", adminList.status === 200 && adminList.json.users.length === 2, adminList.text.slice(0, 200));

  const riderRow = await db.prepare("SELECT id FROM user WHERE email = ?").bind("sam@example.com").first();
  const disabled = await call("/admin/users/disable", { method: "POST", ip: "10.0.0.18", token: adminToken2, body: { userId: riderRow.id, disabled: true } });
  check("disable user", disabled.status === 200, disabled.text);
  const blocked = await call("/api/auth/sign-in/email", { method: "POST", ip: "10.0.0.19", body: { email: "sam@example.com", password: "password123" } });
  check("disabled user cannot sign in", blocked.status >= 400, blocked.text);

  const otherInvite = await insertInvite(db, { role: "rider", name: "Quinn" });
  const otherAccept = await call("/invite/accept", {
    method: "POST", ip: "10.0.0.20",
    body: { token: otherInvite, name: "Quinn", email: "quinn@example.com", password: "password123" },
  });
  const quinnToken = otherAccept.headers.get("set-auth-token");
  await call("/vote", { method: "POST", ip: "10.0.0.21", token: quinnToken, body: { kind: "road", item: "lolo-pass", vote: true } });
  const quinn = await db.prepare("SELECT id FROM user WHERE email = ?").bind("quinn@example.com").first();
  const deleted = await call("/admin/users/delete", { method: "POST", ip: "10.0.0.22", token: adminToken2, body: { userId: quinn.id } });
  const afterDelete = await call("/votes", { ip: "10.0.0.23" });
  const gone = await db.prepare("SELECT id FROM user WHERE email = ?").bind("quinn@example.com").first();
  check("delete user removes votes", deleted.status === 200 && afterDelete.json.road["lolo-pass"].count === 0 && !gone, deleted.text);

  const reset = await call("/admin/users/reset", { method: "POST", ip: "10.0.0.24", token: adminToken2, body: { userId: riderRow.id } });
  check("reset link issued once in the response", reset.status === 200 && reset.json.link.includes("reset.html?t="), reset.text);
  const resetToken = new URL(reset.json.link).searchParams.get("t");
  await call("/admin/users/disable", { method: "POST", ip: "10.0.0.25", token: adminToken2, body: { userId: riderRow.id, disabled: false } });
  const resetOk = await call("/reset/accept", { method: "POST", ip: "10.0.0.26", body: { token: resetToken, password: "newpassword123" } });
  check("password reset link works", resetOk.status === 200 && !!resetOk.headers.get("set-auth-token"), resetOk.text);
  const resetAgain = await call("/reset/accept", { method: "POST", ip: "10.0.0.27", body: { token: resetToken, password: "anotherpassword" } });
  check("password reset link works only once", resetAgain.status === 400, resetAgain.text);
  const newSignIn = await call("/api/auth/sign-in/email", { method: "POST", ip: "10.0.0.28", body: { email: "sam@example.com", password: "newpassword123" } });
  check("new password signs in", newSignIn.status === 200 && !!newSignIn.headers.get("set-auth-token"), newSignIn.text);

  const opt = await call("/vote", { method: "OPTIONS", origin: ORIGIN, ip: "10.0.0.29" });
  check("CORS allows Authorization", opt.status === 204 && opt.headers.get("access-control-allow-origin") === ORIGIN && opt.headers.get("access-control-allow-headers").includes("Authorization"), [...opt.headers.entries()].join(";"));
  const renderOpt = await call("/votes", { origin: RENDER, ip: "10.0.0.30" });
  check("Render origin allowed", renderOpt.status === 200 && renderOpt.headers.get("access-control-allow-origin") === RENDER);
  const evil = await call("/votes", { origin: "https://evil.example", ip: "10.0.0.31" });
  check("bad origin 403", evil.status === 403 && !evil.headers.get("access-control-allow-origin"), evil.text);

  let readLimited = 0;
  for (let i = 0; i < 121; i++) {
    const r = await call("/votes", { ip: "10.6.6.6" });
    if (r.status === 429) { readLimited = i + 1; break; }
  }
  check("read 429 on the 121st request", readLimited === 121, "first 429 at " + readLimited);
  let writeLimited = 0;
  for (let i = 0; i < 31; i++) {
    const r = await call("/vote", { method: "POST", ip: "10.9.9.9", token: adminToken2, body: { kind: "trip", item: "nepal", vote: true } });
    if (r.status === 429) { writeLimited = i + 1; break; }
  }
  check("write 429 on the 31st request", writeLimited === 31, "first 429 at " + writeLimited);

  const burstIp = "10.3.3.3";
  const goodBurst = await call("/api/auth/sign-in/email", { method: "POST", ip: burstIp, body: { email: "ada@example.com", password: "password123" } });
  check("good sign-in works before the limit", goodBurst.status === 200 && !!goodBurst.headers.get("set-auth-token"), goodBurst.text);
  let signinLimited = 0;
  for (let i = 0; i < 5; i++) {
    const r = await call("/api/auth/sign-in/email", { method: "POST", ip: burstIp, body: { email: "ada@example.com", password: "wrong-password" } });
    if (r.status === 429) { signinLimited = i + 2; break; }
  }
  check("6th sign-in within a minute returns 429", signinLimited === 6, "first 429 at request " + signinLimited);
  const blockedSignIn = await call("/api/auth/sign-in/email", { method: "POST", ip: burstIp, body: { email: "ada@example.com", password: "wrong-password" } });
  check("sign-in 429 has CORS", blockedSignIn.status === 429 && blockedSignIn.headers.get("access-control-allow-origin") === ORIGIN, blockedSignIn.text);

  const inviteIp = "10.4.4.4";
  let inviteLimited = 0;
  for (let i = 0; i < 6; i++) {
    const r = await call("/invite/accept", { method: "POST", ip: inviteIp, body: { token: token(), name: "Nope", email: "nope" + i + "@example.com", password: "password123" } });
    if (r.status === 429) inviteLimited = i + 1;
    else if (i < 5) check("invite accept " + (i + 1) + " under the cap", r.status === 400, r.text);
  }
  check("6th invite accept returns 429", inviteLimited === 6, "first 429 at " + inviteLimited);
  const inviteBlocked = await call("/invite/accept", { method: "POST", ip: inviteIp, body: { token: token(), name: "Nope", email: "still@example.com", password: "password123" } });
  check("invite accept 429 has CORS", inviteBlocked.status === 429 && inviteBlocked.headers.get("access-control-allow-origin") === ORIGIN, inviteBlocked.text);

  const samToken = newSignIn.headers.get("set-auth-token");
  const anonCreate = await call("/items", { method: "POST", ip: "10.11.0.1", body: { title: "Nope", category: "travel", summary: "No" } });
  check("POST /items without session is 401", anonCreate.status === 401, anonCreate.text);
  const badUrl = await call("/items", {
    method: "POST", ip: "10.11.0.2", token: samToken,
    body: { title: "Bad link", category: "travel", summary: "A pitch for the group.", url: "javascript:alert(1)" },
  });
  check("POST /items rejects a javascript URL", badUrl.status === 400, badUrl.text);
  const badCat = await call("/items", {
    method: "POST", ip: "10.11.0.3", token: samToken,
    body: { title: "Bad category", category: "skiing", summary: "A pitch for the group." },
  });
  check("POST /items rejects an unknown category", badCat.status === 400, badCat.text);
  const missing = await call("/items", {
    method: "POST", ip: "10.11.0.4", token: samToken,
    body: { title: " ", category: "travel", summary: "A pitch for the group." },
  });
  check("POST /items requires a title", missing.status === 400, missing.text);
  const created = await call("/items", {
    method: "POST", ip: "10.11.0.5", token: samToken,
    body: {
      title: "Hot air balloon over Cappadocia",
      category: "experience",
      summary: "Sunrise flight above the valleys.",
      timing: "Someday",
      location: "Cappadocia",
      url: "https://example.com/balloon",
    },
  });
  check(
    "POST /items creates a member idea",
    created.status === 201 && created.json.item && created.json.item.category === "experience" && created.json.item.created_by_name === "Sam Rider" && String(created.json.item.url).startsWith("https://example.com/balloon"),
    created.text,
  );
  const itemId = created.json.item.id;
  const anonItems = await call("/items", { ip: "10.11.0.6" });
  check(
    "anonymous GET /items hides the creator",
    anonItems.status === 200 && anonItems.json.items.length === 1 && anonItems.json.items[0].title === "Hot air balloon over Cappadocia" && anonItems.json.items[0].created_by_name === undefined && anonItems.json.items[0].created_by_user_id === undefined && !anonItems.text.includes("Sam Rider"),
    anonItems.text,
  );
  const namedItems = await call("/items", { ip: "10.11.0.7", token: adminToken2 });
  check("signed-in GET /items shows the creator", namedItems.status === 200 && namedItems.json.items[0].created_by_name === "Sam Rider" && namedItems.json.items[0].id === itemId, namedItems.text);
  const rileyInvite = await insertInvite(db, { role: "rider", name: "Riley" });
  const rileyAccept = await call("/invite/accept", {
    method: "POST", ip: "10.11.0.8",
    body: { token: rileyInvite, name: "Riley", email: "riley@example.com", password: "password123" },
  });
  const rileyToken = rileyAccept.headers.get("set-auth-token");
  check("second rider can sign up", rileyAccept.status === 200 && !!rileyToken, rileyAccept.text);
  const forbiddenDel = await call("/items/" + itemId, { method: "DELETE", ip: "10.11.0.9", token: rileyToken });
  check("non-owner DELETE /items is 403", forbiddenDel.status === 403, forbiddenDel.text);
  const anonDel = await call("/items/" + itemId, { method: "DELETE", ip: "10.11.0.10" });
  check("anonymous DELETE /items is 401", anonDel.status === 401, anonDel.text);
  const unknownVote = await call("/vote", {
    method: "POST", ip: "10.11.0.11", token: samToken,
    body: { kind: "bucket", item: "00000000-0000-4000-8000-000000000000", vote: true },
  });
  check("vote on an unknown bucket item is 400", unknownVote.status === 400, unknownVote.text);
  const bucketVote = await call("/vote", { method: "POST", ip: "10.11.0.12", token: samToken, body: { kind: "bucket", item: itemId, vote: true } });
  check("vote on a bucket item", bucketVote.status === 200 && bucketVote.json.bucket[itemId].count === 1 && bucketVote.json.bucket[itemId].mine === true && bucketVote.json.trip["big-bend"], JSON.stringify(bucketVote.json.bucket[itemId]));
  const bucketAgain = await call("/vote", { method: "POST", ip: "10.11.0.13", token: rileyToken, body: { kind: "bucket", item: itemId, vote: true } });
  check("second rider can vote on a bucket item", bucketAgain.status === 200 && bucketAgain.json.bucket[itemId].count === 2, JSON.stringify(bucketAgain.json.bucket[itemId]));
  const anonBucket = await call("/votes", { ip: "10.11.0.14" });
  check(
    "anonymous bucket votes hide names",
    anonBucket.json.bucket[itemId].count === 2 && anonBucket.json.bucket[itemId].voters.length === 0 && !anonBucket.text.includes("Sam Rider") && !anonBucket.text.includes("Riley"),
    JSON.stringify(anonBucket.json.bucket[itemId]),
  );
  const namedBucket = await call("/votes", { ip: "10.11.0.15", token: adminToken2 });
  check(
    "signed-in bucket votes show names",
    namedBucket.json.bucket[itemId].voters.includes("Sam Rider") && namedBucket.json.bucket[itemId].voters.includes("Riley") && namedBucket.json.bucket[itemId].mine === false,
    JSON.stringify(namedBucket.json.bucket[itemId]),
  );
  const unvote = await call("/vote", { method: "POST", ip: "10.11.0.16", token: rileyToken, body: { kind: "bucket", item: itemId, vote: false } });
  check("unvote a bucket item", unvote.status === 200 && unvote.json.bucket[itemId].count === 1 && unvote.json.bucket[itemId].mine === false, JSON.stringify(unvote.json.bucket[itemId]));
  const ownerDel = await call("/items/" + itemId, { method: "DELETE", ip: "10.11.0.18", token: samToken });
  const afterOwnerVotes = await call("/votes", { ip: "10.11.0.19", token: samToken });
  const afterOwnerItems = await call("/items", { ip: "10.11.0.20" });
  check("creator DELETE removes the item and its votes", ownerDel.status === 200 && afterOwnerItems.json.items.length === 0 && !afterOwnerVotes.json.bucket[itemId], ownerDel.text + " " + afterOwnerItems.text);
  const adminItem = await call("/items", {
    method: "POST", ip: "10.11.0.21", token: adminToken2,
    body: { title: "Group dinner", category: "event", summary: "A long table after a ride." },
  });
  const adminId = adminItem.json.item.id;
  await call("/vote", { method: "POST", ip: "10.11.0.22", token: samToken, body: { kind: "bucket", item: adminId, vote: true } });
  const riderDelAdmin = await call("/items/" + adminId, { method: "DELETE", ip: "10.11.0.23", token: samToken });
  check("rider cannot delete another member's idea", riderDelAdmin.status === 403, riderDelAdmin.text);
  const adminDel = await call("/items/" + adminId, { method: "DELETE", ip: "10.11.0.24", token: adminToken2 });
  const votesAfterAdmin = await call("/votes", { ip: "10.11.0.25" });
  check("admin DELETE removes another member's idea and its votes", adminDel.status === 200 && !votesAfterAdmin.json.bucket[adminId] && votesAfterAdmin.json.totals.bucket === 0, adminDel.text);
  const tripStill = await call("/vote", { method: "POST", ip: "10.11.0.26", token: samToken, body: { kind: "trip", item: "nepal", vote: true } });
  check("built-in trips and roads still vote", tripStill.status === 200 && tripStill.json.trip.nepal.count >= 1 && tripStill.json.trip["great-malle-rally"] && tripStill.json.road["iron-mountain-road"], tripStill.text.slice(0, 160));
  const bucketOrigin = await call("/items", { origin: BUCKET, ip: "10.11.0.27" });
  check("Bucket List origin allowed", bucketOrigin.status === 200 && bucketOrigin.headers.get("access-control-allow-origin") === BUCKET, bucketOrigin.text);
  const delOpt = await call("/items/placeholder", { method: "OPTIONS", origin: BUCKET, ip: "10.11.0.28" });
  check("DELETE preflight allows the Bucket List origin", delOpt.status === 204 && (delOpt.headers.get("access-control-allow-methods") || "").includes("DELETE"), [...delOpt.headers.entries()].join(";"));
  let itemLimited = 0;
  for (let i = 0; i < 31; i++) {
    const r = await call("/items", { method: "POST", ip: "10.11.1.1", token: samToken, body: { title: "", category: "nope", summary: "" } });
    if (r.status === 429) { itemLimited = i + 1; break; }
  }
  check("POST /items hits the write rate limit on the 31st request", itemLimited === 31, "first 429 at " + itemLimited);

  const browser = await chromium.launch({ executablePath: "/usr/local/bin/google-chrome", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const raw = await insertInvite(db, { role: "rider", name: "Casey" });
  async function attach(page) {
    await page.route("https://moto-trips-votes.jay-d31.workers.dev/**", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const headers = { origin: ORIGIN, "cf-connecting-ip": "10.8.8.8" };
      const auth = req.headers().authorization;
      if (auth) headers.authorization = auth;
      const init = { method: req.method(), headers };
      const data = req.postData();
      if (data != null && req.method() !== "GET" && req.method() !== "HEAD") init.body = data;
      const res = await mf.dispatchFetch("https://votes.test" + u.pathname + u.search, init);
      const buf = Buffer.from(await res.arrayBuffer());
      const hdrs = {
        "content-type": res.headers.get("content-type") || "application/json",
        "access-control-allow-origin": "http://127.0.0.1:8765",
        "access-control-expose-headers": "set-auth-token",
      };
      const issued = res.headers.get("set-auth-token");
      if (issued) hdrs["set-auth-token"] = issued;
      await route.fulfill({ status: res.status, headers: hdrs, body: buf });
    });
  }
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await attach(page);
  await page.goto("http://127.0.0.1:8765/the-bucket-list/invite.html?t=" + raw, { waitUntil: "domcontentloaded" });
  await page.locator("input[name=email]").fill("casey@example.com");
  await page.locator("input[name=password]").fill("password123");
  await page.locator("button[type=submit]").click();
  await page.waitForURL("**/index.html");
  await page.waitForFunction(() => {
    const el = document.querySelector(".vname");
    return el && el.textContent.includes("Casey");
  });
  check("page is branded The Bucket List", await page.title() === "The Bucket List");
  check("six trips are tagged Motorcycle", await page.locator('#trips article.trip[data-category="motorcycle"] .catpill').count() === 6);
  check("Lewis Expedition is not a motorcycle card", await page.locator('#trips article.trip[data-category="travel yacht"]').count() === 1);
  check("add button shows for a signed-in member", await page.locator("#add-bucket").isVisible() && await page.locator("#bucket-gate").isHidden());
  await page.locator("#add-bucket").click();
  await page.locator("#bucket-title").fill("Sunrise balloon");
  await page.locator("#bucket-category").selectOption("experience");
  await page.locator("#bucket-summary").fill("A quiet flight at dawn.");
  await page.locator("#bucket-timing").fill("Someday");
  await page.locator("#bucket-location").fill("Cappadocia");
  await page.locator("#bucket-link").fill("https://example.com/balloon");
  await page.locator("#bucket-form button[type=submit]").click();
  await page.waitForFunction(() => {
    const card = document.querySelector("#bucket-list article.trip");
    return card && card.textContent.includes("Sunrise balloon") && card.textContent.includes("Experiences");
  });
  const cardRel = await page.locator("#bucket-list a.btn").getAttribute("rel");
  const cardTarget = await page.locator("#bucket-list a.btn").getAttribute("target");
  check("member card link opens safely", cardTarget === "_blank" && cardRel.includes("noopener") && cardRel.includes("noreferrer"));
  await page.locator("#bucket-list .votebtn").click();
  await page.waitForFunction(() => {
    const b = document.querySelector("#bucket-list .votebtn");
    return b && b.getAttribute("aria-pressed") === "true" && b.querySelector(".vcount").textContent === "1";
  });
  await page.locator("#catbar button[data-cat=travel]").click();
  check("travel filter hides motorcycle trips and other ideas", await page.locator("#trips article.trip").first().isHidden() && await page.locator("#bucket-list article.trip").isHidden());
  await page.locator("#catbar button[data-cat=experience]").click();
  await page.locator("#bucket-list article.trip").waitFor({ state: "visible" });
  await page.locator("#catbar button[data-cat=all]").click();
  await page.locator("#view-trips > section#trips > div.trips > article.trip .votebtn").first().click();
  await page.waitForFunction(() => {
    return [...document.querySelectorAll("#trip-votes .vwho")].some((who) => who.textContent.includes("Casey"));
  });
  const wideOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  check("desktop has no horizontal overflow", wideOverflow === false);
  await page.locator('#catbar button[data-cat="roads"]').click();
  await page.waitForFunction(() => document.body.classList.contains("show-roads"));
  check("legendary roads stay tagged Motorcycle", await page.locator("#roads .catpill").count() === 10);
  check("category filters stay available on Legendary Roads", await page.locator("#catbar").isVisible());
  await page.locator('#catbar button[data-cat="all"]').click();
  await page.waitForFunction(() => !document.body.classList.contains("show-roads"));
  page.once("dialog", (d) => d.accept());
  await page.locator("#bucket-list .bucket-del").click();
  await page.waitForFunction(() => !document.querySelector("#bucket-list article.trip"));
  await page.locator("#trips article.trip .votebtn").first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/opt/cursor/artifacts/auth-signed-in-1440.png", fullPage: false });
  check("browser signed in and shows the voter name", true);
  await page.setViewportSize({ width: 390, height: 844 });
  const narrowOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  check("mobile has no horizontal overflow", narrowOverflow === false);
  await page.locator("#trips article.trip .votebtn").first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/opt/cursor/artifacts/auth-signed-in-390.png", fullPage: false });
  await page.locator(".vsignout").click();
  await page.waitForFunction(() => !document.querySelector(".vname") && !!document.querySelector("a.vsign"));
  const hidden = await page.locator("#trip-votes").innerText();
  const gate = await page.locator("#bucket-gate").innerText();
  check("browser sign-out hides names", !hidden.includes("Casey") && gate.includes("Sign in to add ideas or vote") && await page.locator("#add-bucket").isHidden() && errors.length === 0, hidden.slice(0, 180) + " " + gate + " " + errors.join("|"));
  await page.screenshot({ path: "/opt/cursor/artifacts/auth-signed-out-1440.png" });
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
