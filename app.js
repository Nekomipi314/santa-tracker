/* Santa tracker front end. One 1-second tick updates text nodes and the
   marker only; layers and tiles are never rebuilt by the tick. */
(function () {
  "use strict";
  var C = window.SantaCore;
  var STOPS = window.SANTA_STOPS, TOTAL = window.SANTA_TOTAL;

  // Clock source (a "t" query parameter can pin the starting instant for
  // demonstrations; "x" multiplies the flow of time).
  var qs = new URLSearchParams(location.search);
  var pinned = qs.get("t") ? Date.parse(qs.get("t")) : null;
  var mult = qs.get("x") ? parseFloat(qs.get("x")) : 1;
  var bootReal = Date.now();
  function nowMs() {
    if (pinned !== null && !isNaN(pinned)) return pinned + (Date.now() - bootReal) * mult;
    return Date.now();
  }

  var planCache = {};
  function planFor(now) {
    var pc = C.planFor(now, STOPS, TOTAL);
    return pc;
  }

  var map = L.map("map", { worldCopyJump: true }).setView([30, 20], 2);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 10, attribution: "© OpenStreetMap contributors"
  }).addTo(map);

  var terminator = null;
  var termFactory = window.terminator || L.terminator || null;
  if (termFactory) {
    terminator = termFactory({ fillOpacity: 0.42, color: "#ffd34d", weight: 1.5 }).addTo(map);
  }

  // stop dots on a canvas layer
  var canvas = L.canvas({ padding: 0.5 });
  var dots = [];
  STOPS.forEach(function (s) {
    var m = L.circleMarker([s.la, s.lo], { renderer: canvas, radius: 3, color: "#ffffff", weight: 1, fillColor: "#2e9e5b", fillOpacity: 0.9 });
    m.addTo(map);
    dots.push(m);
  });
  var homeMarker = L.marker([C.HOME.lat, C.HOME.lon], {
    icon: L.divIcon({ className: "", html: "<div style='font-size:22px'>🏠</div>", iconSize: [24, 24] })
  }).addTo(map).bindTooltip("サンタさんのお家（ロヴァニエミ）");

  var trail = L.polyline([], { color: "#ff4040", weight: 2.5, opacity: 0.85 }).addTo(map);
  var trailPts = [];
  var santa = L.marker([C.HOME.lat, C.HOME.lon], {
    icon: L.divIcon({ className: "santa-icon", html: "🎅", iconSize: [38, 38], iconAnchor: [19, 19] }),
    zIndexOffset: 1000
  }).addTo(map);

  var el = {};
  ["utc-clock", "local-clock", "delivered", "remaining", "weight", "loaded-line", "bag",
   "distance", "speed", "route-line", "next-line", "cd-start", "cd-end", "phase-banner",
   "visited-line", "geo-result"].forEach(function (id) { el[id] = document.getElementById(id); });

  function fmtInt(x) { return Math.floor(x).toLocaleString("ja-JP"); }
  function fmtUtc(ms) {
    var d = new Date(ms);
    function p(v, w) { return String(v).padStart(w, "0"); }
    return d.getUTCFullYear() + "/" + p(d.getUTCMonth() + 1, 2) + "/" + p(d.getUTCDate(), 2) +
      " " + p(d.getUTCHours(), 2) + ":" + p(d.getUTCMinutes(), 2) + ":" + p(d.getUTCSeconds(), 2) + " UTC";
  }
  function fmtLocal(ms, tz) {
    try {
      return new Intl.DateTimeFormat("ja-JP", { timeZone: tz, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(ms)) + "（現地）";
    } catch (e) { return ""; }
  }

  var lastTermUpdate = 0, lastVisited = -1, lastPhase = "";
  function tick() {
    var now = nowMs();
    var plan = planFor(now);
    var st = C.stateAt(plan, STOPS, TOTAL, now);

    santa.setLatLng([st.lat, st.lon]);
    if (st.phase === "delivery") {
      var last = trailPts[trailPts.length - 1];
      if (!last || Math.abs(last[0] - st.lat) > 0.05 || Math.abs(last[1] - st.lon) > 0.05) {
        trailPts.push([st.lat, st.lon]);
        if (trailPts.length > 400) trailPts.shift();
        trail.setLatLngs(trailPts);
      }
    }

    el["utc-clock"].textContent = fmtUtc(now);
    var tzHere = st.phase === "delivery" ? st.nextTz : C.HOME.tz;
    el["local-clock"].textContent = "サンタさんの時刻 " + fmtLocal(now, tzHere);

    var phaseText = {
      rest: "💤 おやすみ中（フィンランドのお家にいます）",
      prep: "🧦 準備中！プレゼントをソリに積んでいます",
      delivery: "🎅 配達中！真夜中を追いかけて世界を回っています",
      done: "🎉 配達完了！お家に帰ってきました"
    }[st.phase];
    if (phaseText !== lastPhase) { el["phase-banner"].textContent = phaseText; lastPhase = phaseText; }

    if (st.phase === "prep") {
      el["delivered"].textContent = "積み込み " + fmtInt(st.loaded) + " 個";
      el["remaining"].textContent = "あと " + fmtInt(TOTAL - st.loaded) + " 個で満タン";
      el["weight"].textContent = C.fmtWeight(C.SLEIGH_KG + st.loaded * C.PRESENT_G / 1000);
      el["loaded-line"].textContent = "プレゼントを積むほど重くなります";
      el["bag"].textContent = C.fmtDiameter(C.bagDiameterM(st.loaded, TOTAL));
      el["distance"].textContent = "0 km";
      el["speed"].textContent = "速度 0 km/s";
      el["route-line"].textContent = "🏠 ロヴァニエミ（フィンランド）";
      el["next-line"].textContent = "出発までプレゼントを積み続けます";
    } else if (st.phase === "delivery") {
      var remaining = TOTAL - st.delivered;
      el["delivered"].textContent = fmtInt(st.delivered) + " 人";
      el["remaining"].textContent = "残りのプレゼント " + fmtInt(remaining) + " 個";
      el["weight"].textContent = C.fmtWeight(C.SLEIGH_KG + remaining * C.PRESENT_G / 1000);
      el["loaded-line"].textContent = "配るほど軽くなっていきます";
      el["bag"].textContent = C.fmtDiameter(C.bagDiameterM(remaining, TOTAL));
      el["distance"].textContent = fmtInt(st.distKm) + " km";
      el["speed"].textContent = "速度 " + st.speedKmS.toFixed(2) + " km/s";
      el["route-line"].textContent = st.fromName + " → " + st.toName;
      var idx = Math.min(STOPS.length - 1, Math.max(0, st.segIndex));
      el["next-line"].textContent = "次の町 " + st.toName + "（" + fmtLocal(plan.arr[idx], STOPS[idx].tz) + "ごろ）";
    } else {
      var doneDelivered = st.phase === "done" ? TOTAL : 0;
      el["delivered"].textContent = fmtInt(doneDelivered) + " 人";
      el["remaining"].textContent = st.phase === "done" ? "今夜の配達は全部終わりました 🎉" : "次のクリスマスをお楽しみに 🎄";
      el["weight"].textContent = C.fmtWeight(C.SLEIGH_KG + (st.phase === "done" ? 0 : 0));
      el["loaded-line"].textContent = "ソリだけの重さです";
      el["bag"].textContent = C.fmtDiameter(C.bagDiameterM(st.phase === "done" ? 0 : 0, TOTAL));
      el["distance"].textContent = fmtInt(st.distKm) + " km";
      el["speed"].textContent = "速度 0 km/s";
      el["route-line"].textContent = "🏠 ロヴァニエミ（フィンランド）";
      el["next-line"].textContent = "サンタさんはお家で休んでいます";
    }

    el["cd-start"].textContent = now < plan.depart ? C.fmtCountdown(plan.depart - now) : (st.phase === "delivery" || st.phase === "done" ? "配達は始まっています 🎅" : C.fmtCountdown(0));
    el["cd-end"].textContent = now < plan.retArr ? C.fmtCountdown(plan.retArr - now) : "配達は終わりました 🎉";

    if (st.visited !== lastVisited) {
      for (var i = 0; i < STOPS.length; i++) {
        var visited = i < st.visited;
        dots[i].setStyle({ fillColor: visited ? "#f2c14e" : "#2e9e5b" });
      }
      el["visited-line"].textContent = "🌍 訪れた町：" + st.visited + " / " + STOPS.length;
      lastVisited = st.visited;
    }

    // terminator follows the real current time, refreshed in place at most
    // once a minute (never rebuilt by the 1-second tick)
    if (terminator && now - lastTermUpdate >= 60000) {
      lastTermUpdate = now;
      if (terminator.setTime) terminator.setTime(new Date(now));
    }
  }

  document.getElementById("geo-btn").addEventListener("click", function () {
    if (!navigator.geolocation) { el["geo-result"].textContent = "この機械では位置情報が使えませんでした 🙇"; return; }
    el["geo-result"].textContent = "📡 位置を探しています…";
    navigator.geolocation.getCurrentPosition(function (pos) {
      var near = C.nearestStop(pos.coords.latitude, pos.coords.longitude, STOPS);
      var now = nowMs();
      var plan = planFor(now);
      var idx = STOPS.indexOf(near.stop);
      var when = new Intl.DateTimeFormat("ja-JP", { timeZone: near.stop.tz, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(plan.arr[idx]));
      el["geo-result"].textContent = "📍 いちばん近い町は " + near.stop.j + "（" + near.stop.c + "、約 " + Math.round(near.km) + " km）です。今年は " + when + " ごろに到着予定です 🎅";
    }, function () {
      el["geo-result"].textContent = "位置情報が取れませんでした 🙇 ブラウザの設定で許可すると使えます。";
    }, { timeout: 10000 });
  });

  tick();
  // align the tick to the wall-clock second boundary
  var delay = 1000 - (Date.now() % 1000);
  setTimeout(function () { tick(); setInterval(tick, 1000); }, delay);
})();
