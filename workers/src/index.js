// moto-trips-votes. Deploy workers/dist-bundle/moto-trips-votes.js.
// D1 binding: DB. Secret: BETTER_AUTH_SECRET. compatibility_date: 2025-11-01.
// nodejs_compat is not required.
import migrationSql from "../migrations/002_user_management.sql";
import bucketMigrationSql from "../migrations/003_bucket_items.sql";
import { ORIGINS, createAuth } from "./auth.js";

const ITEMS = {
  trip: ["big-bend", "moab-telluride", "italy", "vietnam", "nepal", "great-malle-rally", "lewis-expedition"],
  road: ["tail-of-the-dragon", "blue-ridge-parkway", "beartooth-highway", "million-dollar-highway", "pacific-coast-highway", "cherohala-skyway", "lolo-pass", "utah-scenic-byway", "twisted-sisters", "iron-mountain-road"],
};
const WRITE_MAX = 30;
const READ_MAX = 120;
const RATE_WINDOW = 60_000;
const RATE_KEYS = 5000;
const INVITE_TTL = 7 * 24 * 60 * 60;
const hits = new Map();
const authCache = new Map();
let schemaReady = null;

function hit(bucket, ip, max) {
  const now = Date.now();
  const key = bucket + "\0" + ip;
  let e = hits.get(key);
  if (!e || now - e.start > RATE_WINDOW) e = { start: now, n: 0 };
  e.n++;
  hits.delete(key);
  hits.set(key, e);
  if (hits.size > RATE_KEYS) {
    for (const k of hits.keys()) {
      hits.delete(k);
      if (hits.size <= RATE_KEYS * 0.8) break;
    }
  }
  return e.n > max;
}

function cors(origin) {
  const h = {
    Vary: "Origin",
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "no-store",
    "Access-Control-Expose-Headers": "set-auth-token",
  };
  if (ORIGINS.includes(origin)) {
    h["Access-Control-Allow-Origin"] = origin;
    h["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type, Authorization";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors(origin) },
  });
}

function withCors(res, origin) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(cors(origin))) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function migrate(env) {
  if (!schemaReady) {
    const statements = (migrationSql + "\n" + bucketMigrationSql)
      .split(";")
      .map((part) => part.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n").trim())
      .filter(Boolean);
    schemaReady = (async () => {
      for (const sql of statements) await env.DB.prepare(sql).run();
    })().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

function authFor(env) {
  if (!authCache.has(env.BETTER_AUTH_SECRET)) authCache.set(env.BETTER_AUTH_SECRET, createAuth(env));
  return authCache.get(env.BETTER_AUTH_SECRET);
}

async function readBody(request, origin) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > 4000) return { error: json({ error: "request too large" }, 413, origin) };
  try {
    const t = await request.text();
    if (t.length > 4000) return { error: json({ error: "request too large" }, 413, origin) };
    const body = t ? JSON.parse(t) : {};
    if (!body || typeof body !== "object" || Array.isArray(body)) return { error: json({ error: "invalid body" }, 400, origin) };
    return { body };
  } catch {
    return { error: json({ error: "invalid JSON" }, 400, origin) };
  }
}

function cleanToken(raw) {
  if (typeof raw !== "string") return null;
  const token = raw.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  return token;
}

function cleanName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFKC").replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 48) return null;
  return name;
}

function cleanEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

function cleanPassword(raw) {
  if (typeof raw !== "string") return null;
  if (raw.length < 8 || raw.length > 128) return null;
  return raw;
}

function cleanRole(raw) {
  return raw === "admin" || raw === "rider" ? raw : null;
}

const CATEGORIES = ["motorcycle", "travel", "adventure", "event", "experience", "other"];

function cleanText(raw, min, max) {
  if (typeof raw !== "string") return null;
  const text = raw.normalize("NFKC").replace(/[\u0000-\u001F\u007F]/g, "").replace(/\s+/g, " ").trim();
  if (text.length < min || text.length > max) return null;
  return text;
}

function cleanOptional(raw, max) {
  if (raw == null || raw === "") return "";
  return cleanText(raw, 1, max);
}

function cleanCategory(raw) {
  return typeof raw === "string" && CATEGORIES.includes(raw) ? raw : null;
}

function cleanUrl(raw) {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string") return null;
  const url = raw.trim();
  if (!url || url.length > 500) return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.toString();
}

function cleanId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return id;
}

function publicItem(row, signedIn) {
  const item = {
    id: row.id,
    title: row.title,
    category: row.category,
    summary: row.summary,
    timing: row.timing || "",
    location: row.location || "",
    url: row.url || "",
    created_at: row.created_at,
  };
  if (signedIn) {
    item.created_by_user_id = row.created_by_user_id;
    item.created_by_name = row.created_by_name;
  }
  return item;
}

async function sessionUser(auth, request) {
  const probe = new Request(new URL("/api/auth/get-session", request.url), { method: "GET", headers: request.headers });
  const res = await auth.handler(probe);
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data?.user || data.user.disabled) return null;
  return data.user;
}

function publicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role || "rider" };
}

async function totals(env, userId) {
  const { results } = await env.DB.prepare(
    "SELECT v.kind, v.item, v.user_id, u.name AS name FROM ride_vote v JOIN user u ON u.id = v.user_id"
  ).all();
  const buckets = await env.DB.prepare("SELECT id FROM bucket_item").all();
  const out = { trip: {}, road: {}, bucket: {}, totals: { trip: 0, road: 0, bucket: 0 } };
  for (const k of Object.keys(ITEMS)) for (const id of ITEMS[k]) out[k][id] = { count: 0, voters: [] };
  for (const row of buckets.results || []) out.bucket[row.id] = { count: 0, voters: [] };
  for (const r of results || []) {
    if (!out[r.kind] || !out[r.kind][r.item]) continue;
    const item = out[r.kind][r.item];
    item.count++;
    out.totals[r.kind]++;
    if (userId) {
      item.voters.push(r.name);
      if (r.user_id === userId) item.mine = true;
    }
  }
  if (userId) {
    const kinds = Object.keys(ITEMS).concat("bucket");
    for (const k of kinds) for (const id of Object.keys(out[k])) {
      out[k][id].voters.sort((a, b) => a.localeCompare(b));
      if (!out[k][id].mine) out[k][id].mine = false;
    }
  }
  return out;
}

async function loadInvite(env, raw) {
  const token = cleanToken(raw);
  if (!token) return { error: "This link is not valid." };
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare("SELECT * FROM auth_invite WHERE token_hash = ?").bind(hash).first();
  if (!row) return { error: "This link is not valid." };
  if (row.used_at) return { error: "This link has already been used." };
  if (Number(row.expires_at) < Math.floor(Date.now() / 1000)) return { error: "This link has expired." };
  return { row, hash };
}

async function strictAcceptLimited(env, ip, bucket) {
  const key = bucket + ":" + ip;
  const now = Date.now();
  const windowMs = 60_000;
  const max = 5;
  const row = await env.DB.prepare('SELECT count, lastRequest FROM "rateLimit" WHERE key = ?').bind(key).first();
  if (!row) {
    await env.DB.prepare('INSERT INTO "rateLimit" (id, key, count, lastRequest) VALUES (?, ?, 1, ?)').bind(crypto.randomUUID(), key, now).run();
    return false;
  }
  const last = Number(row.lastRequest);
  if (now - last >= windowMs) {
    await env.DB.prepare('UPDATE "rateLimit" SET count = 1, lastRequest = ? WHERE key = ?').bind(now, key).run();
    return false;
  }
  if (Number(row.count) >= max) return true;
  await env.DB.prepare('UPDATE "rateLimit" SET count = ?, lastRequest = ? WHERE key = ?').bind(Number(row.count) + 1, now, key).run();
  return false;
}

async function signInResponse(auth, request, email, password, origin) {
  const res = await auth.api.signInEmail({
    body: { email, password },
    headers: request.headers,
    asResponse: true,
  });
  return withCors(res, origin);
}

async function createCredentialUser(auth, env, { email, password, name, role }) {
  const ctx = await auth.$context;
  const hash = await ctx.password.hash(password);
  const user = await ctx.internalAdapter.createUser({
    email,
    name,
    emailVerified: true,
  });
  await ctx.internalAdapter.linkAccount({
    accountId: user.id,
    providerId: "credential",
    userId: user.id,
    password: hash,
  });
  if (role && role !== "rider") {
    await env.DB.prepare("UPDATE user SET role = ? WHERE id = ?").bind(role, user.id).run();
  }
  return user.id;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (origin && !ORIGINS.includes(origin)) return json({ error: "origin not allowed" }, 403, origin);
    if (!env.BETTER_AUTH_SECRET) return json({ error: "server is missing its auth secret" }, 500, origin);

    try {
      await migrate(env);
      const auth = authFor(env);
      const isRead = request.method === "GET" && (url.pathname === "/" || url.pathname === "/votes" || url.pathname === "/items" || url.pathname === "/me" || url.pathname === "/admin/users");
      const isWrite = request.method === "POST" || request.method === "DELETE";
      if (isRead && hit("read", ip, READ_MAX)) return json({ error: "Too many requests. Wait a minute and try again." }, 429, origin);
      if (isWrite && url.pathname !== "/api/auth/sign-out" && hit("write", ip, WRITE_MAX)) {
        return json({ error: "Too many requests. Wait a minute and try again." }, 429, origin);
      }

      if (url.pathname === "/health" && request.method === "GET") return json({ ok: true }, 200, origin);

      if (url.pathname.startsWith("/api/auth/")) {
        const res = await auth.handler(request);
        return withCors(res, origin);
      }

      if (request.method === "GET" && url.pathname === "/me") {
        const user = await sessionUser(auth, request);
        if (!user) return json({ user: null }, 200, origin);
        return json({ user: publicUser(user) }, 200, origin);
      }

      if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/votes")) {
        const user = await sessionUser(auth, request);
        return json(await totals(env, user ? user.id : null), 200, origin);
      }

      if (request.method === "GET" && url.pathname === "/invite/preview") {
        const found = await loadInvite(env, url.searchParams.get("t"));
        if (found.error) return json({ error: found.error }, 400, origin);
        const row = found.row;
        return json({
          kind: row.kind,
          role: row.role,
          displayName: row.display_name || "",
        }, 200, origin);
      }

      if (request.method === "POST" && (url.pathname === "/invite/accept" || url.pathname === "/reset/accept")) {
        if (await strictAcceptLimited(env, ip, url.pathname)) {
          return json({ error: "Too many requests. Wait a minute and try again." }, 429, origin);
        }
      }

      if (request.method === "POST" && url.pathname === "/invite/accept") {
        const read = await readBody(request, origin);
        if (read.error) return read.error;
        const found = await loadInvite(env, read.body.token);
        if (found.error) return json({ error: found.error }, 400, origin);
        if (found.row.kind !== "invite") return json({ error: "This link is not an invite." }, 400, origin);
        const email = cleanEmail(read.body.email);
        const name = cleanName(read.body.name);
        const password = cleanPassword(read.body.password);
        if (!email) return json({ error: "Enter a valid email." }, 400, origin);
        if (!name) return json({ error: "Enter a name, up to 48 characters." }, 400, origin);
        if (!password) return json({ error: "Use a password of 8 to 128 characters." }, 400, origin);
        const existing = await env.DB.prepare("SELECT id FROM user WHERE email = ?").bind(email).first();
        if (existing) return json({ error: "That email already has an account. Sign in instead." }, 400, origin);
        await createCredentialUser(auth, env, { email, password, name, role: found.row.role || "rider" });
        await env.DB.prepare("UPDATE auth_invite SET used_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000), found.row.id).run();
        return signInResponse(auth, request, email, password, origin);
      }

      if (request.method === "POST" && url.pathname === "/reset/accept") {
        const read = await readBody(request, origin);
        if (read.error) return read.error;
        const found = await loadInvite(env, read.body.token);
        if (found.error) return json({ error: found.error }, 400, origin);
        if (found.row.kind !== "reset" || !found.row.user_id) return json({ error: "This link is not a password reset." }, 400, origin);
        const password = cleanPassword(read.body.password);
        if (!password) return json({ error: "Use a password of 8 to 128 characters." }, 400, origin);
        const account = await env.DB.prepare("SELECT id FROM user WHERE id = ? AND disabled = 0").bind(found.row.user_id).first();
        if (!account) return json({ error: "This account is not active." }, 400, origin);
        const ctx = await auth.$context;
        await ctx.internalAdapter.updatePassword(found.row.user_id, await ctx.password.hash(password));
        await env.DB.prepare("UPDATE auth_invite SET used_at = ? WHERE id = ?").bind(Math.floor(Date.now() / 1000), found.row.id).run();
        const person = await env.DB.prepare("SELECT email FROM user WHERE id = ?").bind(found.row.user_id).first();
        return signInResponse(auth, request, person.email, password, origin);
      }

      if (request.method === "GET" && url.pathname === "/items") {
        const user = await sessionUser(auth, request);
        const rows = await env.DB.prepare(
          "SELECT id, title, category, summary, timing, location, url, created_by_user_id, created_by_name, created_at FROM bucket_item ORDER BY created_at DESC, title ASC"
        ).all();
        return json({ items: (rows.results || []).map((row) => publicItem(row, !!user)) }, 200, origin);
      }

      if (request.method === "POST" && url.pathname === "/items") {
        const user = await sessionUser(auth, request);
        if (!user) return json({ error: "Sign in to add ideas or vote." }, 401, origin);
        const read = await readBody(request, origin);
        if (read.error) return read.error;
        const title = cleanText(read.body.title, 1, 80);
        const category = cleanCategory(read.body.category);
        const summary = cleanText(read.body.summary, 1, 600);
        const timing = cleanOptional(read.body.timing, 60);
        const location = cleanOptional(read.body.location, 80);
        const link = cleanUrl(read.body.url);
        if (!title) return json({ error: "Enter a title, up to 80 characters." }, 400, origin);
        if (!category) return json({ error: "Choose a category." }, 400, origin);
        if (!summary) return json({ error: "Enter a summary, up to 600 characters." }, 400, origin);
        if (timing == null) return json({ error: "Timing must be 60 characters or fewer." }, 400, origin);
        if (location == null) return json({ error: "Location must be 80 characters or fewer." }, 400, origin);
        if (link == null) return json({ error: "Link must be an http or https URL." }, 400, origin);
        const id = crypto.randomUUID();
        const now = Math.floor(Date.now() / 1000);
        const creator = cleanName(user.name) || "Member";
        await env.DB.prepare(
          "INSERT INTO bucket_item (id, title, category, summary, timing, location, url, created_by_user_id, created_by_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        ).bind(id, title, category, summary, timing || null, location || null, link || null, user.id, creator, now).run();
        const row = await env.DB.prepare("SELECT * FROM bucket_item WHERE id = ?").bind(id).first();
        return json({ item: publicItem(row, true) }, 201, origin);
      }

      const itemPath = url.pathname.match(/^\/items\/([^/]+)$/);
      if (request.method === "DELETE" && itemPath) {
        const user = await sessionUser(auth, request);
        if (!user) return json({ error: "Sign in to add ideas or vote." }, 401, origin);
        const id = cleanId(decodeURIComponent(itemPath[1]));
        if (!id) return json({ error: "unknown item" }, 400, origin);
        const row = await env.DB.prepare("SELECT id, created_by_user_id FROM bucket_item WHERE id = ?").bind(id).first();
        if (!row) return json({ error: "unknown item" }, 404, origin);
        if (row.created_by_user_id !== user.id && user.role !== "admin") return json({ error: "You can only delete your own ideas." }, 403, origin);
        await env.DB.prepare("DELETE FROM ride_vote WHERE kind = 'bucket' AND item = ?").bind(id).run();
        await env.DB.prepare("DELETE FROM bucket_item WHERE id = ?").bind(id).run();
        return json({ ok: true }, 200, origin);
      }

      if (request.method === "POST" && url.pathname === "/vote") {
        const user = await sessionUser(auth, request);
        if (!user) return json({ error: "Sign in to vote." }, 401, origin);
        const read = await readBody(request, origin);
        if (read.error) return read.error;
        const kind = read.body.kind;
        if (kind !== "trip" && kind !== "road" && kind !== "bucket") return json({ error: "invalid kind" }, 400, origin);
        if (typeof read.body.item !== "string") return json({ error: "unknown item" }, 400, origin);
        if (kind === "bucket") {
          const id = cleanId(read.body.item);
          if (!id) return json({ error: "unknown item" }, 400, origin);
          const row = await env.DB.prepare("SELECT id FROM bucket_item WHERE id = ?").bind(id).first();
          if (!row) return json({ error: "unknown item" }, 400, origin);
          read.body.item = id;
        } else if (!ITEMS[kind].includes(read.body.item)) {
          return json({ error: "unknown item" }, 400, origin);
        }
        if (typeof read.body.vote !== "boolean") return json({ error: "vote must be true or false" }, 400, origin);
        if (read.body.vote) {
          await env.DB.prepare(
            "INSERT INTO ride_vote (id, kind, item, user_id) VALUES (?, ?, ?, ?) ON CONFLICT(kind, item, user_id) DO NOTHING"
          ).bind(crypto.randomUUID(), kind, read.body.item, user.id).run();
        } else {
          await env.DB.prepare("DELETE FROM ride_vote WHERE kind = ? AND item = ? AND user_id = ?").bind(kind, read.body.item, user.id).run();
        }
        return json(await totals(env, user.id), 200, origin);
      }

      const adminPaths = url.pathname.startsWith("/admin/");
      if (adminPaths) {
        const user = await sessionUser(auth, request);
        if (!user) return json({ error: "Sign in to vote." }, 401, origin);
        if (user.role !== "admin") return json({ error: "Admins only." }, 403, origin);

        if (request.method === "GET" && url.pathname === "/admin/users") {
          const users = await env.DB.prepare("SELECT id, name, email, role, disabled, createdAt FROM user ORDER BY createdAt").all();
          const invites = await env.DB.prepare(
            "SELECT id, kind, role, display_name, user_id, expires_at, created_at FROM auth_invite WHERE used_at IS NULL ORDER BY created_at DESC"
          ).all();
          return json({
            users: (users.results || []).map((u) => ({ ...u, disabled: Number(u.disabled) === 1 })),
            invites: invites.results || [],
          }, 200, origin);
        }

        const read = request.method === "POST" ? await readBody(request, origin) : null;
        if (read?.error) return read.error;

        if (request.method === "POST" && url.pathname === "/admin/invites") {
          const role = cleanRole(read.body.role);
          const displayName = cleanName(read.body.name);
          if (!role) return json({ error: "Role must be admin or rider." }, 400, origin);
          if (!displayName) return json({ error: "Enter a name, up to 48 characters." }, 400, origin);
          const raw = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
          const id = crypto.randomUUID();
          const now = Math.floor(Date.now() / 1000);
          await env.DB.prepare(
            "INSERT INTO auth_invite (id, token_hash, kind, role, display_name, expires_at, created_at) VALUES (?, ?, 'invite', ?, ?, ?, ?)"
          ).bind(id, await sha256Hex(raw), role, displayName, now + INVITE_TTL, now).run();
          const link = origin.replace(/\/$/, "") + "/invite.html?t=" + raw;
          return json({ id, link, role, displayName, expiresAt: now + INVITE_TTL }, 200, origin);
        }

        if (request.method === "POST" && url.pathname === "/admin/invites/revoke") {
          const id = typeof read.body.id === "string" ? read.body.id : "";
          const result = await env.DB.prepare("DELETE FROM auth_invite WHERE id = ? AND used_at IS NULL").bind(id).run();
          return json({ ok: true, removed: result.meta?.changes || 0 }, 200, origin);
        }

        if (request.method === "POST" && url.pathname === "/admin/users/disable") {
          const id = typeof read.body.userId === "string" ? read.body.userId : "";
          if (!id || id === user.id) return json({ error: "Choose another account." }, 400, origin);
          const disabled = read.body.disabled === false ? 0 : 1;
          await env.DB.prepare("UPDATE user SET disabled = ? WHERE id = ?").bind(disabled, id).run();
          if (disabled) await env.DB.prepare("DELETE FROM session WHERE userId = ?").bind(id).run();
          return json({ ok: true }, 200, origin);
        }

        if (request.method === "POST" && url.pathname === "/admin/users/delete") {
          const id = typeof read.body.userId === "string" ? read.body.userId : "";
          if (!id || id === user.id) return json({ error: "Choose another account." }, 400, origin);
          await env.DB.prepare("DELETE FROM ride_vote WHERE user_id = ?").bind(id).run();
          await env.DB.prepare("DELETE FROM session WHERE userId = ?").bind(id).run();
          await env.DB.prepare("DELETE FROM account WHERE userId = ?").bind(id).run();
          await env.DB.prepare("DELETE FROM user WHERE id = ?").bind(id).run();
          return json({ ok: true }, 200, origin);
        }

        if (request.method === "POST" && url.pathname === "/admin/users/reset") {
          const id = typeof read.body.userId === "string" ? read.body.userId : "";
          const person = await env.DB.prepare("SELECT id, name FROM user WHERE id = ?").bind(id).first();
          if (!person) return json({ error: "No such account." }, 404, origin);
          const raw = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
          const now = Math.floor(Date.now() / 1000);
          const inviteId = crypto.randomUUID();
          await env.DB.prepare(
            "INSERT INTO auth_invite (id, token_hash, kind, display_name, user_id, expires_at, created_at) VALUES (?, ?, 'reset', ?, ?, ?, ?)"
          ).bind(inviteId, await sha256Hex(raw), person.name, person.id, now + INVITE_TTL, now).run();
          const link = origin.replace(/\/$/, "") + "/reset.html?t=" + raw;
          return json({ id: inviteId, link, expiresAt: now + INVITE_TTL }, 200, origin);
        }
      }

      return json({ error: "not found" }, 404, origin);
    } catch (err) {
      const message = err && err.message ? String(err.message) : "request failed";
      const status = err && err.status ? Number(err.status) : 500;
      return json({ error: status >= 400 && status < 500 ? message : "request failed" }, status >= 400 && status < 600 ? status : 500, origin);
    }
  },
};
