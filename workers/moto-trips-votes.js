// moto-trips-votes: shared voting for the 2027 trip pages.
// Deploy this file as the Cloudflare Worker. D1 binding name: DB.
//
// No schema change. The existing `votes` table already has
// kind, item, voter_key, voter_name, created_at and UNIQUE(kind, item, voter_key).
// New rows store a SHA-256 hex digest in voter_key and an empty voter_name.
// voter_name is never selected and is never returned. Existing rows are left as they are.
//
// GET / and GET /votes return counts only, with voters: [] so the Render page on main
// can still read the payload. POST /vote accepts {token, kind, item, vote} or the
// legacy {name, kind, item, vote}. POST /mine {token} returns the item ids that token voted for.
const ORIGINS = ["https://moto-trips-2027.onrender.com", "https://five-moto-trips.apps.grok.bot"];
const ITEMS = {
  trip: ["big-bend", "moab-telluride", "italy", "vietnam", "nepal"],
  road: ["tail-of-the-dragon", "blue-ridge-parkway", "beartooth-highway", "million-dollar-highway", "pacific-coast-highway", "cherohala-skyway", "lolo-pass", "utah-scenic-byway", "twisted-sisters", "iron-mountain-road"],
};
const MAX_NAME = 24;
const RATE_MAX = 30;          // writes per IP per window
const RATE_WINDOW = 60_000;   // ms
const RATE_KEYS = 5000;       // bounded memory
const hits = new Map();

function limited(ip) {
  const now = Date.now();
  let e = hits.get(ip);
  if (!e || now - e.start > RATE_WINDOW) { e = { start: now, n: 0 }; }
  e.n++;
  hits.delete(ip);
  hits.set(ip, e);
  if (hits.size > RATE_KEYS) { // drop oldest entries
    for (const k of hits.keys()) { hits.delete(k); if (hits.size <= RATE_KEYS * 0.8) break; }
  }
  return e.n > RATE_MAX;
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

function cleanName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > MAX_NAME) return null;
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u.test(name)) return null;
  return name;
}
const keyOf = (name) => name.toLocaleLowerCase("en-US");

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
  // Count rows only. Do not select voter_name or voter_key.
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
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    // Browser calls from other sites are refused; same-origin/no-origin requests (curl) are allowed to read/write but CORS hides responses from other sites.
    if (origin && !ORIGINS.includes(origin)) return json({ error: "origin not allowed" }, 403, origin);

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/votes")) {
      return json(await totals(env), 200, origin);
    }
    if (request.method === "GET" && url.pathname === "/health") return json({ ok: true }, 200, origin);

    if (request.method === "POST" && url.pathname === "/mine") {
      const read = await readBody(request, origin);
      if (read.error) return read.error;
      const token = cleanToken(read.body.token);
      if (!token) return json({ error: "token must be 64 hex characters" }, 400, origin);
      return json(await votesForToken(env, await sha256Hex(token)), 200, origin);
    }

    if (request.method === "POST" && url.pathname === "/vote") {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      if (limited(ip)) return json({ error: "Too many votes just now. Wait a minute and try again." }, 429, origin);
      const read = await readBody(request, origin);
      if (read.error) return read.error;
      const body = read.body;
      const kind = body.kind;
      if (kind !== "trip" && kind !== "road") return json({ error: "invalid kind" }, 400, origin);
      if (typeof body.item !== "string" || !ITEMS[kind].includes(body.item)) return json({ error: "unknown item" }, 400, origin);
      if (typeof body.vote !== "boolean") return json({ error: "vote must be true or false" }, 400, origin);

      let voterKey;
      if (body.token !== undefined && body.token !== null && body.token !== "") {
        const token = cleanToken(body.token);
        if (!token) return json({ error: "token must be 64 hex characters" }, 400, origin);
        voterKey = await sha256Hex(token);
      } else {
        // Legacy Render page: it still posts a first name and no token. Hash the name
        // so the table does not keep it, and do not write voter_name.
        const name = cleanName(body.name);
        if (!name) return json({ error: "Please use a first name of 1 to 24 letters." }, 400, origin);
        voterKey = await sha256Hex("legacy-name:" + keyOf(name));
      }

      if (body.vote) {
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
