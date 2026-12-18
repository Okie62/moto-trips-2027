# User management

A small pattern for a static site plus a Cloudflare Worker: email and password accounts, bearer sessions, invite-only sign-up, and an admin page. The moto trips site is the first use. Copy the shape, not the trip names.

## Architecture

The site is static HTML. It never sees the database. The Worker `moto-trips-votes` owns accounts and votes.

- Auth library: [Better Auth](https://www.better-auth.com) with the bearer plugin.
- Database: the Worker's D1 binding `DB`.
- Sessions: after sign-in, Better Auth returns a `set-auth-token` header. The browser stores that value in `localStorage` under `motoAuthToken` and sends `Authorization: Bearer …` on later requests. Cookies are not used, because Safari blocks cross-site cookies and the site and the Worker are different origins.
- Public sign-up is off (`emailAndPassword.disableSignUp`). The only way to create an account is a one-time invite link.

Allowed browser origins are `https://moto-trips-2027.onrender.com`, `https://five-moto-trips.apps.grok.bot`, `https://moto-trips-2027.apps.grok.bot`, and `https://the-bucket-list.apps.grok.bot`. Any other `Origin` gets 403. CORS allows `Content-Type` and `Authorization`, and exposes `set-auth-token`.

## Tables

Better Auth tables, plus two of our own. All statements are idempotent (`CREATE TABLE IF NOT EXISTS`). The Worker runs `workers/migrations/002_user_management.sql` on startup. Older `votes` and `voter_ip_tokens` tables are left in place and are no longer used.

`user`, `session`, `account`, and `verification` are Better Auth's tables. `user.role` is `admin` or `rider`. `user.disabled` is `1` when an admin has turned the account off.

`auth_invite` stores only the SHA-256 of the raw token, the role, the intended display name, `expires_at` (7 days), and `used_at`. `kind` is `invite` or `reset`. A reset row also has `user_id`.

`ride_vote` is one row per rider per trip or road: `UNIQUE(kind, item, user_id)`.

## Invite flow

1. An admin opens `/admin.html` and creates an invite, or you bootstrap the first admin with the script below. The raw token is shown once.
2. The link is `/invite.html?t=<64 hex chars>`.
3. The page calls `GET /invite/preview` and then `POST /invite/accept` with the token, name, email, and password.
4. The Worker creates the Better Auth user, marks the invite used, and signs the person in.

A password reset is the same table with `kind = reset`. The admin issues it from the account row. The person opens `/reset.html?t=…` and chooses a new password. The link works once.

## Bootstrap the first admin

There is no open "create admin" endpoint.

```bash
node scripts/make-invite.mjs --role admin --name "Jay Wade"
```

Stdout is the raw token and nothing else. The SQL `INSERT`, which contains only the hash, is written to `workers/invite-insert.sql` (gitignored). Run that statement on D1, then open:

`https://five-moto-trips.apps.grok.bot/invite.html?t=<token from stdout>`

## Voting

`POST /vote` requires a signed-in session. A missing or disabled session is 401. Voting again for the same item does not add a second row. `vote: false` removes that rider's row.

`GET /votes` with no session returns counts and `voters: []`. With a valid session it includes each rider's display name and `mine` for the signed-in rider. `GET /me` returns the current user or `{ "user": null }`.

Writes are limited to 30 requests per IP per minute, in memory, for the life of one Worker isolate. Reads of `/`, `/votes`, `/me`, and `/admin/users` are limited to 120 per IP per minute the same way. Both return 429 with CORS headers.

Better Auth keeps its own limit in the D1 `rateLimit` table, so it is shared by every isolate. The default is 100 requests per IP per 60 seconds. Sign-in is 5 per minute and sign-up is 3 per minute. The address comes from `CF-Connecting-IP`. `POST /invite/accept` and `POST /reset/accept` do not pass through that limiter, so each of those routes has its own 5-per-minute cap in the same table.

## Admin page

`/admin.html` is for `role = admin` only. Anyone else gets 403. From there an admin can list accounts, create an invite (the link is shown once), revoke an unused invite, disable or re-enable an account, delete an account (which also deletes that account's votes), and issue a one-time password reset link. Nothing is emailed.

## Deploy

Build the single module:

```bash
cd workers && npm install
node ../scripts/build-worker.mjs
```

Deploy `workers/dist-bundle/moto-trips-votes.js`. Compatibility date: `2025-11-01`. `nodejs_compat` is not required; password hashing uses `@noble/hashes` and the database uses `kysely-d1`.

Bindings:

- `DB` — the existing D1 database
- `BETTER_AUTH_SECRET` — a Worker secret you set yourself, at least 32 characters. It is never written into the repo.

Optional `BETTER_AUTH_URL` overrides the default base URL `https://moto-trips-votes.jay-d31.workers.dev`.

The static site does not publish `workers/` or `docs/`. `node scripts/export-site.mjs` writes `site/`, and a request for `/workers/moto-trips-votes.js` on that folder is 404.

## Security notes

- Invite and reset tokens are 32 random bytes. Only the SHA-256 is stored.
- The bearer token is a Better Auth session token. Clearing site data signs that browser out; it does not create another vote.
- Disabled accounts cannot start a session, and disabling deletes existing sessions.
- Do not log request bodies. They contain passwords and raw invite tokens.
- The fixed IP salt from the old anonymous voter cap is gone. The in-memory write and read caps are still per IP and last only as long as one isolate. Sign-in, sign-up, invite accept, and password reset are also capped in D1, keyed by `CF-Connecting-IP`, so a new isolate does not reset those counters.
