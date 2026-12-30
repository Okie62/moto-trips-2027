/* Group voting. A signed-in rider votes as their account. Anonymous visitors see counts only. */
(function () {
  var API = window.MOTO_API || "https://moto-trips-votes.jay-d31.workers.dev";
  var TRIPS = [["big-bend", "Big Bend"], ["moab-telluride", "Moab–Telluride"], ["italy", "Italy"], ["vietnam", "Vietnam"], ["nepal", "Nepal"], ["great-malle-rally", "Great Malle Rally"], ["lewis-expedition", "Lewis Expedition"]];
  var state = null, me = null, online = true, pending = {}, items = [], cat = "all", voteQueue = Promise.resolve();
  var CAT_LABEL = { motorcycle: "Motorcycle", travel: "Travel", adventure: "Off-Road / Adventure", event: "Events", experience: "Experiences", other: "Other" };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function safeUrl(raw) {
    var url = String(raw || "").trim();
    if (!url) return "";
    try {
      var u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return u.href;
    } catch (e) { return null; }
  }
  function headers() {
    return window.motoHeaders ? motoHeaders(false) : {};
  }
  function rootPrefix() {
    return /\/(roads|great-malle-rally)(\/|$)/.test(location.pathname) ? "../" : "";
  }

  var style = document.createElement("style");
  style.textContent = ".vwho{display:block;font-size:13px;color:#5f5a54;font-weight:500}.vsign{font:inherit;font-size:14px;font-weight:650;border-radius:8px;padding:7px 12px;cursor:pointer;border:1px solid var(--accent,#8a3a1f);background:var(--accent,#8a3a1f);color:#fff;text-decoration:none}.vsign.ghost{background:transparent;color:var(--accent2,#5e2a16);border-color:var(--line,#e6e0d8)}";
  document.head.appendChild(style);

  var bars = [];
  function buildBar(host) {
    var d = host;
    d.classList.add("voterbar");
    d.innerHTML = '<div class="in"><form class="voterform" novalidate>' +
      '<span class="vsession"></span>' +
      '<span class="vhint"></span>' +
      '<span class="vstatus" role="status" aria-live="polite"></span></form></div>';
    bars.push(d);
  }
  function status(msg, bad) {
    bars.forEach(function (b) {
      var s = b.querySelector(".vstatus");
      s.textContent = msg || "";
      s.classList.toggle("bad", !!bad);
    });
  }
  function renderBars() {
    var prefix = rootPrefix();
    bars.forEach(function (b) {
      var slot = b.querySelector(".vsession");
      var hint = b.querySelector(".vhint");
      if (me) {
        slot.innerHTML = '<span class="vname"></span> <button type="button" class="vsignout vsign ghost">Sign out</button>' +
          (me.role === "admin" ? ' <a class="vsign ghost" href="' + prefix + 'admin.html">Admin</a>' : "");
        slot.querySelector(".vname").textContent = "Signed in as " + me.name;
        hint.textContent = "Tap a vote again to take it back.";
      } else {
        slot.innerHTML = '<a class="vsign" href="' + prefix + 'signin.html">Sign in</a>';
        hint.textContent = "Sign in to vote. Signed-in riders can see who voted.";
      }
    });
    document.querySelectorAll(".vsignout").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var token = window.motoToken ? motoToken() : "";
        fetch(API + "/api/auth/sign-out", { method: "POST", headers: window.motoHeaders ? motoHeaders(true) : { "Content-Type": "application/json" }, body: "{}" }).catch(function () {});
        if (window.motoSetToken) motoSetToken("");
        me = null;
        load();
      });
    });
  }

  function item(kind, id) {
    if (state && kind === "bucket") {
      if (!state.bucket) state.bucket = {};
      if (!state.bucket[id]) state.bucket[id] = { count: 0, voters: [], mine: false };
      if (!state.totals) state.totals = {};
      if (state.totals.bucket == null) state.totals.bucket = 0;
      return state.bucket[id];
    }
    return state && state[kind] && state[kind][id] ? state[kind][id] : { count: 0, voters: [] };
  }
  function hasVoted(kind, id) {
    return !!(item(kind, id).mine);
  }
  function applyLocal(kind, id, vote) {
    if (!state || !me) return;
    var it = item(kind, id);
    var had = hasVoted(kind, id);
    if (!it.voters) it.voters = [];
    if (vote && !had) {
      it.count++;
      it.mine = true;
      if (it.voters.indexOf(me.name) < 0) it.voters.push(me.name);
    }
    if (!vote && had) {
      it.count = Math.max(0, it.count - 1);
      it.mine = false;
      it.voters = it.voters.filter(function (n) { return n !== me.name; });
    }
    if (state.totals) state.totals[kind] = Object.keys(state[kind] || {}).reduce(function (a, x) { return a + (state[kind][x].count || 0); }, 0);
  }

  function namesHTML(voters) {
    if (!me || !voters || !voters.length) return "";
    return '<span class="vwho">' + esc(voters.join(", ")) + "</span>";
  }
  function btnHTML(kind, id) {
    return '<div class="votewrap"><button type="button" class="votebtn" data-kind="' + kind + '" data-item="' + id + '" aria-pressed="false"><span class="vico" aria-hidden="true">♡</span><span class="vtxt">Vote</span><span class="vcount">0</span></button></div>';
  }
  function renderButtons() {
    document.querySelectorAll(".votebtn").forEach(function (b) {
      var kind = b.getAttribute("data-kind"), id = b.getAttribute("data-item"), it = item(kind, id), voted = hasVoted(kind, id);
      b.querySelector(".vcount").textContent = state ? String(it.count) : "–";
      b.querySelector(".vico").textContent = voted ? "♥" : "♡";
      b.querySelector(".vtxt").textContent = voted ? "Voted" : "Vote";
      b.classList.toggle("mine", voted);
      b.setAttribute("aria-pressed", String(voted));
      b.disabled = !online && !state;
      b.title = me ? (voted ? "Remove your vote" : "Vote for this") : "Sign in to vote";
      var who = b.parentNode.querySelector(".vwho");
      if (!who) {
        who = document.createElement("span");
        who.className = "vwho";
        b.parentNode.appendChild(who);
      }
      who.textContent = me && it.voters && it.voters.length ? it.voters.join(", ") : "";
      who.hidden = !who.textContent;
    });
  }

  document.addEventListener("click", function (e) {
    var del = e.target.closest && e.target.closest(".bucket-del");
    if (del) {
      if (!me) { status("Sign in to add ideas or vote.", true); return; }
      var id = del.getAttribute("data-id");
      if (!id || pending["del:" + id]) return;
      if (!window.confirm("Delete this idea from The Bucket List?")) return;
      pending["del:" + id] = true;
      del.disabled = true;
      fetch(API + "/items/" + encodeURIComponent(id), { method: "DELETE", headers: headers() })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; }); })
        .then(function () { status(""); return load(); })
        .catch(function (err) { status(err && err.message ? err.message : "Could not delete that idea.", true); del.disabled = false; })
        .then(function () { delete pending["del:" + id]; });
      return;
    }
    var b = e.target.closest && e.target.closest(".votebtn");
    if (!b) return;
    if (!me) {
      status("Sign in to vote.", true);
      var bar = bars.filter(function (x) { return x.offsetParent; })[0] || bars[0];
      if (bar) bar.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    if (!state) { status("Votes are not available right now. Try again in a moment.", true); load(); return; }
    var kind = b.getAttribute("data-kind"), id = b.getAttribute("data-item"), pk = kind + ":" + id;
    if (pending[pk]) return;
    pending[pk] = true;
    voteQueue = voteQueue.then(function () {
      var want = !hasVoted(kind, id);
      applyLocal(kind, id, want);
      renderAll();
      return fetch(API + "/vote", { method: "POST", headers: window.motoHeaders ? motoHeaders(true) : { "Content-Type": "application/json" }, body: JSON.stringify({ kind: kind, item: id, vote: want }) })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; }); })
        .then(function (j) { state = j; online = true; status(""); })
        .catch(function (err) {
          applyLocal(kind, id, !want);
          status("Could not save your vote" + (err && err.message && !/fetch|network/i.test(err.message) ? ": " + err.message : ". The vote service is not reachable right now."), true);
        })
        .then(function () { delete pending[pk]; renderAll(); });
    });
  });

  function renderTotals() {
    document.querySelectorAll(".votetotals").forEach(function (sec) {
      var kind = sec.getAttribute("data-kind"), list = sec.querySelector(".vtlist");
      var items = kind === "trip" ? TRIPS : Object.keys((state && state.road) || {}).map(function (id) { return [id, null]; });
      if (kind === "road") items = roadOrder.map(function (r) { return r; });
      var rows = items.map(function (p, i) {
        var it = item(kind, p[0]);
        return { id: p[0], name: p[1], count: it.count, voters: it.voters || [], order: i };
      });
      rows.sort(function (a, b) { return b.count - a.count || a.order - b.order; });
      var max = Math.max(1, rows.length ? rows[0].count : 0);
      var html = rows.map(function (r, i) {
        return '<li class="vtrow' + (r.count && i === 0 ? " lead" : "") + '"><span class="vtrank">' + (i + 1) + '</span><a class="vtname" href="' + esc(r.href || "#") + '">' + esc(r.name) + "</a>" +
          '<span class="vtbar" aria-hidden="true"><i style="width:' + (r.count / max * 100) + '%"></i></span>' +
          '<span class="vtcount">' + r.count + "<small> " + (r.count === 1 ? "vote" : "votes") + "</small>" + namesHTML(r.voters) + "</span>" +
          btnHTML(kind, r.id).replace('class="votewrap"', 'class="votewrap compact"') + "</li>";
      }).join("");
      list.innerHTML = state ? html : '<li class="vtmsg">' + (online ? "Loading votes…" : "Votes are not available right now. The vote service could not be reached.") + "</li>";
      var t = sec.querySelector(".vttotal");
      t.textContent = state ? String(state.totals[kind]) : "–";
      renderButtons();
    });
  }
  var roadOrder = [];
  function renderGate() {
    var btn = document.getElementById("add-bucket");
    var gate = document.getElementById("bucket-gate");
    if (btn) btn.hidden = !me;
    if (gate) gate.hidden = !!me;
  }
  function bucketCard(it) {
    var label = CAT_LABEL[it.category] || "Other";
    var href = safeUrl(it.url);
    var meta = "";
    if (it.timing) meta += '<span class="meta-chip">' + esc(it.timing) + "</span>";
    if (it.location) meta += '<span class="meta-chip">' + esc(it.location) + "</span>";
    var link = href ? '<a class="btn ghost" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">Open link</a>' : "";
    var canDelete = !!(me && (me.role === "admin" || (it.created_by_user_id && it.created_by_user_id === me.id)));
    var del = canDelete ? '<button type="button" class="btn ghost bucket-del" data-id="' + esc(it.id) + '">Delete</button>' : "";
    var by = me && it.created_by_name ? '<div class="lab">Added by ' + esc(it.created_by_name) + "</div>" : "";
    return '<article class="trip bucket-card" data-category="' + esc(it.category) + '"><div class="body">' +
      '<div class="tagrow"><span class="catpill" data-cat="' + esc(it.category) + '">' + esc(label) + "</span></div>" +
      "<h3>" + esc(it.title) + "</h3><p>" + esc(it.summary) + "</p>" +
      (meta ? '<div class="meta-row">' + meta + "</div>" : "") + by + link +
      btnHTML("bucket", it.id) + del + "</div></article>";
  }
  function applyFilter() {
    document.querySelectorAll("#trips article.trip, #bucket-list article.trip").forEach(function (card) {
      var cats = (card.getAttribute("data-category") || "motorcycle").split(/\s+/);
      card.hidden = cat !== "all" && cats.indexOf(cat) < 0;
    });
    var empty = document.getElementById("filter-empty");
    if (!empty) return;
    var any = document.querySelector("#trips article.trip:not([hidden]), #bucket-list article.trip:not([hidden])");
    empty.hidden = cat === "all" || !!any;
  }
  function renderBucket() {
    var host = document.getElementById("bucket-list");
    if (!host) return;
    host.innerHTML = items.length ? items.map(bucketCard).join("") : '<p class="small bucket-empty">No member ideas yet.</p>';
    applyFilter();
  }
  function renderAll() { renderBars(); renderGate(); renderTotals(); renderBucket(); renderButtons(); }

  function setModal(open) {
    var dlg = document.getElementById("bucket-modal");
    if (!dlg) return;
    dlg.hidden = !open;
    document.body.classList.toggle("modal-open", !!open);
    if (open) {
      var title = dlg.querySelector("input[name=title]");
      if (title) title.focus();
    }
  }
  function modalStatus(msg, bad) {
    var s = document.querySelector("#bucket-form .mstatus");
    if (!s) return;
    s.textContent = msg || "";
    s.classList.toggle("bad", !!bad);
  }

  function load() {
    var h = headers();
    return Promise.all([
      fetch(API + "/votes", { headers: h, cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }),
      fetch(API + "/me", { headers: h, cache: "no-store" }).then(function (r) { return r.json().catch(function () { return {}; }); }),
      fetch(API + "/items", { headers: h, cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }).catch(function () { return { items: items }; }),
    ]).then(function (pair) {
      state = pair[0];
      me = pair[1] && pair[1].user ? pair[1].user : null;
      items = pair[2] && Array.isArray(pair[2].items) ? pair[2].items : [];
      online = true;
      status("");
      renderAll();
    }).catch(function () {
      online = false;
      renderAll();
      status("Votes are not available right now. The vote service could not be reached.", true);
    });
  }

  function totalsSection(kind) {
    var s = document.createElement("section");
    s.className = "votetotals";
    s.id = kind === "trip" ? "trip-votes" : "road-votes";
    s.setAttribute("data-kind", kind);
    var label = kind === "trip" ? "trip" : "road";
    s.innerHTML = "<h2>Vote totals: " + (kind === "trip" ? "the 2027 trips" : "the legendary roads") + "</h2>" +
      '<div class="vtsum"><div class="big vttotal">–</div><div class="lab">Total ' + label + " votes so far. " + (kind === "trip" ? "Trip votes are counted separately from Legendary Roads votes." : "Road votes are counted separately from trip votes.") + "</div></div>" +
      '<ol class="vtlist"><li class="vtmsg">Loading votes…</li></ol>';
    return s;
  }
  function initOverview() {
    var vb = document.getElementById("viewbar");
    var vbar = document.createElement("div");
    vb.parentNode.insertBefore(vbar, vb.nextSibling);
    buildBar(vbar);
    var tv = document.getElementById("view-trips"), rv = document.getElementById("view-roads");
    tv.insertBefore(totalsSection("trip"), tv.firstChild);
    rv.insertBefore(totalsSection("road"), rv.firstChild);
    var map = { "big-bend-moto-2027": "big-bend", "moab-telluride-moto-2027": "moab-telluride", "italy-moto-2027": "italy", "vietnam-moto-2027": "vietnam", "nepal-moto-2027": "nepal" };
    var local = { "great-malle-rally/": "great-malle-rally", "great-malle-rally/index.html": "great-malle-rally", "lewis-expedition/": "lewis-expedition", "lewis-expedition/index.html": "lewis-expedition", "italy/": "italy", "italy/index.html": "italy" };
    tv.querySelectorAll("#trips article.trip").forEach(function (card) {
      var id = null;
      card.querySelectorAll("a[href]").forEach(function (a) {
        var href = a.getAttribute("href") || "";
        for (var k in map) if (!id && href.indexOf("https://" + k + ".onrender.com") === 0) id = map[k];
      });
      if (!id) card.querySelectorAll("a[href]").forEach(function (a) {
        var href = (a.getAttribute("href") || "").replace(/^\.\//, "");
        if (!id && local[href]) id = local[href];
      });
      if (!id) return;
      card.querySelector(".body").insertAdjacentHTML("beforeend", btnHTML("trip", id));
    });
    rv.querySelectorAll("#roads article.trip").forEach(function (card) {
      var a = card.querySelector('a.btn[href^="roads/"]');
      if (!a) return;
      var id = a.getAttribute("href").replace("roads/", "").replace(".html", "");
      var name = card.querySelector("h3").textContent.split(" · ")[0];
      roadOrder.push([id, name, "roads/" + id + ".html"]);
      card.querySelector(".body").insertAdjacentHTML("beforeend", btnHTML("road", id));
    });
    TRIPS.forEach(function (t) {
      t.href = { "big-bend": "https://big-bend-moto-2027.onrender.com", "moab-telluride": "https://moab-telluride-moto-2027.onrender.com", italy: "italy/", vietnam: "https://vietnam-moto-2027.onrender.com", nepal: "https://nepal-moto-2027.onrender.com", "great-malle-rally": "great-malle-rally/", "lewis-expedition": "lewis-expedition/" }[t[0]];
    });
    roadOrder.forEach(function (r) { r.href = r[2]; });
    function roadsWanted() {
      var q = new URLSearchParams(location.search).get("view");
      var h = location.hash;
      return h === "#roads" || h.indexOf("#roads-") === 0 || q === "roads";
    }
    function ensureRoadMap() {
      if (window.__roadsMapLoaded) return;
      window.__roadsMapLoaded = true;
      var s = document.createElement("script");
      s.src = "roads/map.js";
      document.body.appendChild(s);
      setTimeout(function () { window.dispatchEvent(new Event("resize")); }, 400);
    }
    function showRoads(on) {
      document.body.classList.toggle("show-roads", on);
      if (on) ensureRoadMap();
    }
    function pressCat(name) {
      var bar = document.getElementById("catbar");
      if (!bar) return;
      bar.querySelectorAll("button[data-cat]").forEach(function (btn) {
        btn.setAttribute("aria-pressed", String(btn.getAttribute("data-cat") === name));
      });
    }
    function syncView(scroll) {
      var roads = roadsWanted();
      if (roads) cat = "roads";
      else if (cat === "roads") cat = "all";
      showRoads(roads);
      pressCat(cat);
      if (!roads) applyFilter();
      if (scroll) {
        var h = location.hash;
        if (h && h !== "#roads" && h !== "#trips") {
          var el = null;
          try { el = document.querySelector(h); } catch (err) { el = null; }
          if (el) { el.scrollIntoView(); return; }
        }
        window.scrollTo(0, 0);
      }
    }
    syncView(false);
    window.addEventListener("hashchange", function () { syncView(true); });
    window.addEventListener("popstate", function () { syncView(true); });
    var bar = document.getElementById("catbar");
    if (bar) bar.addEventListener("click", function (e) {
      var b = e.target.closest("button[data-cat]");
      if (!b) return;
      cat = b.getAttribute("data-cat");
      pressCat(cat);
      if (cat === "roads") {
        if (location.hash !== "#roads") history.pushState(null, "", location.pathname + location.search + "#roads");
        showRoads(true);
        window.scrollTo(0, 0);
      } else {
        if (roadsWanted()) history.pushState(null, "", location.pathname + location.search);
        showRoads(false);
        applyFilter();
      }
    });
    var add = document.getElementById("add-bucket");
    if (add) add.addEventListener("click", function () {
      if (!me) { status("Sign in to add ideas or vote.", true); return; }
      modalStatus("");
      setModal(true);
    });
    var form = document.getElementById("bucket-form");
    if (form) {
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (!me) { setModal(false); status("Sign in to add ideas or vote.", true); return; }
        var link = safeUrl(form.link.value);
        if (link == null) { modalStatus("Link must start with http:// or https://.", true); return; }
        var payload = {
          title: form.title.value,
          category: form.category.value,
          summary: form.summary.value,
          timing: form.timing.value,
          location: form.location.value,
          url: link,
        };
        var submit = form.querySelector("button[type=submit]");
        submit.disabled = true;
        modalStatus("Saving…");
        fetch(API + "/items", { method: "POST", headers: window.motoHeaders ? motoHeaders(true) : { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; }); })
          .then(function () { form.reset(); setModal(false); modalStatus(""); return load(); })
          .catch(function (err) { modalStatus(err && err.message ? err.message : "Could not save that idea.", true); })
          .then(function () { submit.disabled = false; });
      });
      var cancel = document.getElementById("bucket-cancel");
      if (cancel) cancel.addEventListener("click", function () { setModal(false); });
      var dlg = document.getElementById("bucket-modal");
      if (dlg) dlg.addEventListener("click", function (e) { if (e.target === dlg) setModal(false); });
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && dlg && !dlg.hidden) setModal(false);
      });
    }
  }
  function initRoad() {
    var id = location.pathname.split("/").pop().replace(".html", "");
    var bar = document.createElement("div");
    var nav = document.querySelector("nav");
    nav.parentNode.insertBefore(bar, nav);
    buildBar(bar);
    bar.className = "voterbar roadpage";
    var name = (document.querySelector("h1") || {}).textContent || "this road";
    var box = document.createElement("div");
    box.className = "roadvote";
    box.innerHTML = '<div class="rvtxt"><strong>Like ' + esc(name) + ' for the group?</strong> <span>Vote here or on the Legendary Roads overview.</span></div>' + btnHTML("road", id);
    document.getElementById("glance").appendChild(box);
    roadOrder = [[id, name, location.pathname]];
  }
  function initTrip() {
    var bar = document.createElement("div");
    var nav = document.querySelector("nav");
    nav.parentNode.insertBefore(bar, nav);
    buildBar(bar);
    bar.className = "voterbar roadpage";
    var box = document.createElement("div");
    box.className = "roadvote";
    box.innerHTML = '<div class="rvtxt"><strong>Like The Great Malle Rally for the group?</strong> <span>Vote here or on the trips overview.</span></div>' + btnHTML("trip", "great-malle-rally");
    document.getElementById("glance").appendChild(box);
  }
  function initLewis() {
    var bar = document.createElement("div");
    var nav = document.querySelector("nav");
    nav.parentNode.insertBefore(bar, nav);
    buildBar(bar);
    bar.className = "voterbar roadpage";
    var box = document.createElement("div");
    box.className = "roadvote";
    box.innerHTML = '<div class="rvtxt"><strong>Like the Lewis Expedition for the group?</strong> <span>Vote here or on the bucket list.</span></div>' + btnHTML("trip", "lewis-expedition").replace("<button ", '<button data-vote-kind="trip" data-vote-id="lewis-expedition" ');
    document.getElementById("glance").appendChild(box);
  }
  if (document.getElementById("view-trips")) initOverview();
  else if (document.getElementById("glance") && /\/great-malle-rally(\/|$)/.test(location.pathname)) initTrip();
  else if (document.getElementById("glance") && /\/lewis-expedition(\/|$)/.test(location.pathname)) initLewis();
  else if (document.getElementById("glance") && /\/roads\//.test(location.pathname)) initRoad();
  renderBars();
  load();
  setInterval(function () { if (!document.hidden) load(); }, 60000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
  window.addEventListener("storage", function (e) { if (e.key === "motoAuthToken") load(); });
})();
