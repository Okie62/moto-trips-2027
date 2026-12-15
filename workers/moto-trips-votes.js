// moto-trips-votes: shared voting for the 2027 trip pages.
// Deploy this file as the Cloudflare Worker. D1 binding name: DB.
//
// votes: kind, item, voter_key, voter_name, created_at, UNIQUE(kind, item, voter_key).
// voter_key is a SHA-256 hex digest of the browser token. voter_name is stored empty
// and is never selected.
// voter_ip_tokens: see workers/migrations/001_voter_ip_tokens.sql. The worker creates
// that table if it is missing. ip_hash is a salted SHA-256 of the IP, never the raw IP.
//
// GET / and GET /votes return counts only, with voters: [].
// POST /mine {token} returns {trip:[ids], road:[ids]}.
// POST /vote accepts only {token, kind, item, vote}. A name-only body is 400.
const ORIGINS = ["https://moto-trips-2027.onrender.com", "https://five-moto-trips.apps.grok.bot"];
const IP_SALT = "moto-trips-votes-ip-v1";
const ITEMS = {
  trip: ["big-bend", "moab-telluride", "italy", "vietnam", "nepal"],
  road: ["tail-of-the-dragon", "blue-ridge-parkway", "beartooth-highway", "million-dollar-highway", "pacific-coast-highway", "cherohala-skyway", "lolo-pass", "utah-scenic-byway", "twisted-sisters", "iron-mountain-road"],
};
const WRITE_MAX = 30;         // votes per IP per window
const READ_MAX = 120;         // reads per IP per window
const RATE_WINDOW = 60_000;   // ms
const TOKEN_WINDOW = 86_400;  // seconds
const TOKEN_MAX = 5;          // distinct new tokens per IP per TOKEN_WINDOW
const RATE_KEYS = 5000;       // bounded memory
const hits = new Map();
let schemaReady = null;

function hit(bucket, ip, max) {
  const now = Date.now();
  const key = bucket + "\0" + ip;
  let e = hits.get(key);
  if (!e || now - e.start > RATE_WINDOW) { e = { start: now, n: 0 }; }
  e.n++;
  hits.delete(key);
  hits.set(key, e);
  if (hits.size > RATE_KEYS) {
    for (const k of hits.keys()) { hits.delete(k); if (hits.size <= RATE_KEYS * 0.8) break; }
  }
  return e.n > max;
}

function cors(origin) {
  const h = { "Vary": "Origin", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store" };
  if (ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors(origin) } });
}

function cleanToken(raw) {
  if (typeof raw !== "string") return null;
  const token = raw.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  return token;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = env.DB.prepare(
      "CREATE TABLE IF NOT EXISTS voter_ip_tokens (ip_hash TEXT NOT NULL, token_hash TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')), PRIMARY KEY (ip_hash, token_hash))"
    ).run().catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

async function readBody(request, origin) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > 1000) return { error: json({ error: "request too large" }, 413, origin) };
  try {
    const t = await request.text();
    if (t.length > 1000) return { error: json({ error: "request too large" }, 413, origin) };
    const body = JSON.parse(t);
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: json({ error: "invalid body" }, 400, origin) };
    return { body };
  } catch {
    return { error: json({ error: "invalid JSON" }, 400, origin) };
  }
}

async function totals(env) {
  const { results } = await env.DB.prepare("SELECT kind, item FROM votes").all();
  const out = { trip: {}, road: {}, totals: { trip: 0, road: 0 } };
  for (const k of Object.keys(ITEMS)) for (const id of ITEMS[k]) out[k][id] = { count: 0, voters: [] };
  for (const r of results) {
    if (!out[r.kind] || !out[r.kind][r.item]) continue;
    out[r.kind][r.item].count++;
    out.totals[r.kind]++;
  }
  return out;
}

async function votesForToken(env, tokenHash) {
  const { results } = await env.DB.prepare("SELECT kind, item FROM votes WHERE voter_key = ?").bind(tokenHash).all();
  const out = { trip: [], road: [] };
  for (const r of results) {
    if (!out[r.kind] || !ITEMS[r.kind].includes(r.item)) continue;
    out[r.kind].push(r.item);
  }
  return out;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    // Browser calls from other sites are refused; same-origin/no-origin requests (curl) are allowed to read/write but CORS hides responses from other sites.
    if (origin && !ORIGINS.includes(origin)) return json({ error: "origin not allowed" }, 403, origin);

    if (request.method === "GET" && url.pathname === "/health") return json({ ok: true }, 200, origin);

    const isRead = (request.method === "GET" && (url.pathname === "/" || url.pathname === "/votes")) || (request.method === "POST" && url.pathname === "/mine");
    if (isRead && hit("read", ip, READ_MAX)) {
      return json({ error: "Too many requests. Wait a minute and try again." }, 429, origin);
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/votes")) {
      return json(await totals(env), 200, origin);
    }

    if (request.method === "POST" && url.pathname === "/mine") {
      const read = await readBody(request, origin);
      if (read.error) return read.error;
      const token = cleanToken(read.body.token);
      if (!token) return json({ error: "token must be 64 hex characters" }, 400, origin);
      return json(await votesForToken(env, await sha256Hex(token)), 200, origin);
    }

    if (request.method === "POST" && url.pathname === "/vote") {
      if (hit("write", ip, WRITE_MAX)) return json({ error: "Too many votes just now. Wait a minute and try again." }, 429, origin);
      const read = await readBody(request, origin);
      if (read.error) return read.error;
      const body = read.body;
      const token = cleanToken(body.token);
      if (!token) return json({ error: "token must be 64 hex characters" }, 400, origin);
      const kind = body.kind;
      if (kind !== "trip" && kind !== "road") return json({ error: "invalid kind" }, 400, origin);
      if (typeof body.item !== "string" || !ITEMS[kind].includes(body.item)) return json({ error: "unknown item" }, 400, origin);
      if (typeof body.vote !== "boolean") return json({ error: "vote must be true or false" }, 400, origin);

      await ensureSchema(env);
      const voterKey = await sha256Hex(token);
      const ipHash = await sha256Hex(IP_SALT + ":" + ip);
      if (body.vote) {
        const cutoff = Math.floor(Date.now() / 1000) - TOKEN_WINDOW;
        const knownVote = await env.DB.prepare("SELECT 1 AS x FROM votes WHERE voter_key = ? LIMIT 1").bind(voterKey).first();
        const knownIp = await env.DB.prepare("SELECT 1 AS x FROM voter_ip_tokens WHERE ip_hash = ? AND token_hash = ? AND created_at >= ? LIMIT 1").bind(ipHash, voterKey, cutoff).first();
        if (!knownVote && !knownIp) {
          const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM voter_ip_tokens WHERE ip_hash = ? AND created_at >= ?").bind(ipHash, cutoff).first();
          if (Number(row && row.n) >= TOKEN_MAX) {
            return json({ error: "Too many new voters from this network today. Try again tomorrow." }, 429, origin);
          }
          await env.DB.prepare("INSERT INTO voter_ip_tokens (ip_hash, token_hash) VALUES (?, ?) ON CONFLICT(ip_hash, token_hash) DO UPDATE SET created_at = strftime('%s','now')").bind(ipHash, voterKey).run();
        }
        await env.DB.prepare(
          "INSERT INTO votes (kind, item, voter_key, voter_name) VALUES (?, ?, ?, '') ON CONFLICT(kind, item, voter_key) DO NOTHING"
        ).bind(kind, body.item, voterKey).run();
      } else {
        await env.DB.prepare("DELETE FROM votes WHERE kind = ? AND item = ? AND voter_key = ?").bind(kind, body.item, voterKey).run();
      }
      return json(await totals(env), 200, origin);
    }
    return json({ error: "not found" }, 404, origin);
  },
};
