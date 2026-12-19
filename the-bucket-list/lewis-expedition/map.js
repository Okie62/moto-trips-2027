(function () {
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function safeUrl(url) {
    try {
      var u = new URL(url);
      if (u.protocol !== "http:" && u.protocol !== "https:") return "";
      return u.href;
    } catch (e) { return ""; }
  }
  function list(items) {
    return "<ul>" + (items || []).map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>";
  }
  function links(items) {
    return (items || []).map(function (l) {
      var href = safeUrl(l.url);
      if (!href) return "";
      return '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(l.label) + "</a>";
    }).filter(Boolean).join(" · ");
  }
  function phaseOf(n) {
    if (n <= 12) return "caribbean";
    if (n <= 16) return "panama";
    if (n <= 19) return "mexico";
    return "pnw";
  }
  var COLORS = { caribbean: "#1f6f6a", panama: "#2b5f8a", mexico: "#b3281f", pnw: "#6b3f8f" };
  function phaseColor(n) { return COLORS[phaseOf(n)]; }
  function monthLabel(ym) {
    var parts = String(ym || "").split("-");
    var names = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return (names[Number(parts[1])] || "") + " " + (parts[0] || "");
  }
  function photoBlock(photo) {
    if (!photo || !photo.filename) return "";
    return '<img src="photos/' + esc(photo.filename) + '" alt="' + esc(photo.alt || "") + '" loading="lazy">' +
      '<p class="small">' + esc(photo.credit || "") + (photo.license ? " · " + esc(photo.license) : "") + "</p>";
  }
  function stopCard(stop) {
    return '<article class="stopcard" id="' + esc(stop.stop_id) + '">' +
      "<h3>" + esc(stop.stop_name) + "</h3>" +
      '<p class="small">' + esc(stop.country) + " · " + esc(stop.stop_type) + "</p>" +
      "<h4>Highlights (See &amp; Do)</h4>" + list(stop.highlights) +
      "<h4>Eat &amp; Drink</h4>" + list(stop.eat_drink) +
      "<h4>Marina &amp; Stay</h4><p>" + esc(stop.stay_marina) + "</p>" +
      "<h4>Practical Tip</h4><p>" + esc(stop.tip) + "</p>" +
      '<p class="small">' + links(stop.links) + "</p></article>";
  }
  function render(data) {
    var meta = data.meta;
    document.getElementById("stats").innerHTML =
      '<div class="card"><div class="big">24</div><div class="lab">Months, Nov 2026 – Oct 2028</div></div>' +
      '<div class="card"><div class="big">54</div><div class="lab">Stops</div></div>' +
      '<div class="card"><div class="big">10</div><div class="lab">Optional side trips</div></div>' +
      '<div class="card"><div class="big">' + esc(meta.approx_total_nm_range) + '</div><div class="lab">Approximate distance</div></div>';
    document.getElementById("vessel").textContent = meta.vessel_capabilities;
    var hof = safeUrl(meta.hof_link);
    document.getElementById("science").innerHTML = esc(meta.science_program) + (hof ? ' <a href="' + esc(hof) + '" target="_blank" rel="noopener noreferrer">Heartland Ocean Foundation</a>' : "");
    document.getElementById("privacy").textContent = meta.privacy_note;

    document.getElementById("top10-list").innerHTML = data.top_10.map(function (h) {
      return '<article class="hlcard"><span class="badge">#' + esc(h.rank) + "</span><h3>" + esc(h.title) + '</h3><p class="small">' + esc(h.month_range) + "</p><p>" + esc(h.why) + "</p></article>";
    }).join("");
    document.getElementById("flyin-list").innerHTML = data.fly_in_legs.map(function (leg) {
      return '<article class="hlcard"><h3>' + esc(leg.leg_name) + '</h3><p class="small">' + esc(leg.dates) + " · " + esc(leg.airports) + "</p><p>" + esc(leg.why_great_for_guests) + "</p></article>";
    }).join("");
    document.getElementById("reserve-list").innerHTML = data.reserve_ahead.map(function (r) {
      return '<article class="hlcard"><h3>' + esc(r.item) + '</h3><p class="small">' + esc(r.timing) + " · " + esc(r.applies_to) + "</p><p>" + esc(r.details) + "</p></article>";
    }).join("");

    var jump = document.getElementById("month-jump");
    var months = document.getElementById("month-list");
    data.months.forEach(function (m) {
      var a = document.createElement("a");
      a.href = "#month-" + m.month_no;
      a.textContent = "M" + m.month_no;
      a.setAttribute("data-phase", phaseOf(m.month_no));
      jump.appendChild(a);
      var stops = m.stop_ids.map(function (id) { return data.stops[id]; }).filter(Boolean);
      var sec = document.createElement("article");
      sec.className = "month";
      sec.id = "month-" + m.month_no;
      sec.setAttribute("data-phase", phaseOf(m.month_no));
      sec.innerHTML = "<h3>Month " + m.month_no + " · " + esc(monthLabel(m.month)) + "</h3>" +
        '<p class="small">' + esc(m.region) + "</p>" +
        photoBlock(m.photo) +
        "<p><strong>Primary route.</strong> " + esc(m.primary_route) + "</p>" +
        "<p><strong>Approx nm.</strong> " + esc(m.approx_nm_min) + "–" + esc(m.approx_nm_max) + "</p>" +
        "<p><strong>Recommended marinas.</strong> " + esc(m.recommended_marinas) + "</p>" +
        "<p><strong>Why these stops work.</strong> " + esc(m.why_these_stops_work) + "</p>" +
        (m.season_note ? "<p><strong>Season.</strong> " + esc(m.season_note) + "</p>" : "") +
        '<div class="stopgrid">' + stops.map(stopCard).join("") + "</div>";
      months.appendChild(sec);
    });

    document.getElementById("side-list").innerHTML = data.side_trips.map(function (t) {
      var closed = t.id === "T08";
      var badge = closed ? '<span class="badge warn">Not Recommended / Closed to Tourists</span>' : '<span class="badge">' + esc(t.status) + "</span>";
      var link = t.link && safeUrl(t.link.url) ? '<p class="small"><a href="' + esc(safeUrl(t.link.url)) + '" target="_blank" rel="noopener noreferrer">' + esc(t.link.label) + "</a></p>" : "";
      return '<article class="sidecard" id="' + esc(t.id) + '">' + badge +
        "<h3>" + esc(t.id) + " · " + esc(t.name) + "</h3>" +
        photoBlock(t.photo) +
        "<p><strong>Distance.</strong> " + esc(t.straight_line_nm) + "</p>" +
        "<p><strong>Window.</strong> " + esc(t.estimated_window) + "</p>" +
        "<p><strong>Activity.</strong> " + esc(t.activity) + "</p>" +
        "<p><strong>Permits / lead time.</strong> " + esc(t.permits) + " · " + esc(t.lead_time) + "</p>" +
        link + "</article>";
    }).join("");

    document.getElementById("map-legend").innerHTML =
      '<span><i class="swatch" style="background:#1f6f6a"></i>Bahamas &amp; Caribbean</span>' +
      '<span><i class="swatch" style="background:#2b5f8a"></i>Panama &amp; Central America</span>' +
      '<span><i class="swatch" style="background:#b3281f"></i>Mexico &amp; California</span>' +
      '<span><i class="swatch" style="background:#6b3f8f"></i>PNW &amp; Alaska</span>' +
      "<span>Dashed markers: optional side trips</span>";

    document.getElementById("phase-filters").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-phase]");
      if (!b) return;
      var phase = b.getAttribute("data-phase");
      document.querySelectorAll("#phase-filters button").forEach(function (btn) {
        btn.setAttribute("aria-pressed", String(btn === b));
      });
      document.querySelectorAll(".month").forEach(function (sec) {
        sec.hidden = phase !== "all" && sec.getAttribute("data-phase") !== phase;
      });
      document.querySelectorAll("#month-jump a").forEach(function (a) {
        a.hidden = phase !== "all" && a.getAttribute("data-phase") !== phase;
      });
    });

    drawMap(data);
  }

  function icon(label, color, side, closed) {
    return L.divIcon({
      className: "lewis-marker" + (side ? " lewis-side" : "") + (closed ? " closed" : ""),
      html: '<span style="' + (side ? "" : "background:" + color) + '">' + esc(label) + "</span>",
      iconSize: side ? [28, 22] : [26, 26],
      iconAnchor: side ? [14, 11] : [13, 13]
    });
  }

  function drawMap(data) {
    if (!window.L) return;
    var map = L.map("lewis-map", { scrollWheelZoom: false });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 12,
      attribution: "&copy; OpenStreetMap"
    }).addTo(map);
    var order = [];
    var seen = {};
    data.months.forEach(function (m) {
      m.stop_ids.forEach(function (id) {
        if (seen[id] || !data.stops[id]) return;
        seen[id] = true;
        order.push({ stop: data.stops[id], month: m });
      });
    });
    var latlngs = [];
    order.forEach(function (row, i) {
      var s = row.stop;
      var ll = [s.lat, s.lon];
      latlngs.push(ll);
      var highlights = (s.highlights || []).slice(0, 2).map(esc).join(" · ");
      L.marker(ll, { icon: icon(String(i + 1), phaseColor(row.month.month_no), false, false) })
        .bindPopup("<strong>" + esc(s.stop_name) + "</strong><br>" + esc(monthLabel(row.month.month)) + "<br>" + highlights)
        .addTo(map);
    });
    if (latlngs.length) {
      L.polyline(latlngs, { color: "#8a3a1f", weight: 3, opacity: 0.85 }).addTo(map);
      map.fitBounds(latlngs, { padding: [24, 24] });
    }
    var side = L.layerGroup();
    data.side_trips.forEach(function (t) {
      var closed = t.id === "T08";
      L.marker([t.lat, t.lon], { icon: icon(t.id, "#8a3a1f", true, closed) })
        .bindPopup("<strong>" + esc(t.name) + "</strong><br>" + esc(t.estimated_window) + (closed ? "<br>Not Recommended / Closed to Tourists" : ""))
        .addTo(side);
    });
    var toggle = document.getElementById("side-toggle");
    toggle.addEventListener("change", function () {
      if (toggle.checked) side.addTo(map);
      else map.removeLayer(side);
    });
  }

  fetch("data.json", { cache: "no-store" }).then(function (r) {
    if (!r.ok) throw new Error("guide data");
    return r.json();
  }).then(render).catch(function () {
    document.getElementById("stats").innerHTML = '<p class="note">The guide data could not be loaded.</p>';
  });
})();
