/* Shared client for the moto-trips vote worker. Bearer token stays in localStorage. */
var MOTO_API = "https://moto-trips-votes.jay-d31.workers.dev";
var MOTO_AUTH_KEY = "motoAuthToken";

function motoToken() {
  try { return localStorage.getItem(MOTO_AUTH_KEY) || ""; } catch (e) { return ""; }
}
function motoSetToken(token) {
  try {
    if (token) localStorage.setItem(MOTO_AUTH_KEY, token);
    else localStorage.removeItem(MOTO_AUTH_KEY);
  } catch (e) {}
}
function motoHeaders(json) {
  var headers = {};
  if (json) headers["Content-Type"] = "application/json";
  var token = motoToken();
  if (token) headers.Authorization = "Bearer " + token;
  return headers;
}
function motoFetch(path, options) {
  options = options || {};
  return fetch(MOTO_API + path, {
    method: options.method || "GET",
    headers: motoHeaders(options.body != null),
    body: options.body != null ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  }).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (body) {
      return { ok: r.ok, status: r.status, body: body, token: r.headers.get("set-auth-token") };
    });
  });
}
function motoRemember(res) {
  if (res && res.token) motoSetToken(res.token);
  return res;
}
