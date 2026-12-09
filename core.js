/* Santa tracker core logic (pure functions, shared by browser and Node tests).
   Route data comes from data.js (window.SANTA_STOPS / SANTA_TOTAL in the
   browser, or module globals in Node). */
(function (global) {
  "use strict";
  var HOME = { name: "Rovaniemi", name_ja: "ロヴァニエミ", country: "Finland", lat: 66.54, lon: 25.85, tz: "Europe/Helsinki" };
  var PRESENT_G = 752.32;          // grams per present
  var SLEIGH_KG = 154.09;          // sleigh base weight
  var BAG_FULL_CM = 26.27;         // full bag diameter (sphere)
  var R_EARTH = 6371.0088;         // km
  var MIN_GAP = 55;                // seconds between arrivals

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gcKm(la1, lo1, la2, lo2) {
    var p1 = la1 * Math.PI / 180, p2 = la2 * Math.PI / 180;
    var dl = (lo2 - lo1) * Math.PI / 180;
    var c = Math.sin(p1) * Math.sin(p2) + Math.cos(p1) * Math.cos(p2) * Math.cos(dl);
    return R_EARTH * Math.acos(Math.max(-1, Math.min(1, c)));
  }
  function ll2xyz(lat, lon) {
    var p = lat * Math.PI / 180, l = lon * Math.PI / 180;
    return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
  }
  function xyz2ll(v) {
    var n = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    return [Math.asin(v[2] / n) * 180 / Math.PI, Math.atan2(v[1], v[0]) * 180 / Math.PI];
  }
  function slerp(lat1, lon1, lat2, lon2, f) {
    var a = ll2xyz(lat1, lon1), b = ll2xyz(lat2, lon2);
    var dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    var om = Math.acos(dot);
    if (om < 1e-9) return [lat1, lon1];
    var so = Math.sin(om);
    var k0 = Math.sin((1 - f) * om) / so, k1 = Math.sin(f * om) / so;
    return xyz2ll([a[0] * k0 + b[0] * k1, a[1] * k0 + b[1] * k1, a[2] * k0 + b[2] * k1]);
  }

  /* Build the full run plan for one year: arrival instants (ms), segment
     table, preparation window and the loading curve. */
  function buildPlan(year, stops, total) {
    var rng = mulberry32(year * 7919 + 17);
    var baseMs = Date.UTC(year, 11, 24, 0, 0, 0);
    var n = stops.length;
    // per-stop arrival jitter, smoothed along the route (target about +/-10 min)
    var raw = [], i, s;
    for (i = 0; i < n; i++) raw.push(rng() * 2 - 1);
    var jit = [];
    for (i = 0; i < n; i++) {
      var a = raw[Math.max(0, i - 1)], b = raw[i], c = raw[Math.min(n - 1, i + 1)];
      jit.push((a + 2 * b + c) / 4 * 600); // seconds
    }
    var wob = []; // per-segment wobble amplitude (fraction of segment length) and phase
    for (i = 0; i <= n; i++) wob.push({ amp: (rng() * 2 - 1) * 0.03, ph: rng() * Math.PI * 2 });
    var arr = [];
    var prev = -Infinity;
    for (i = 0; i < n; i++) {
      var t = baseMs + stops[i].off * 1000 + jit[i] * 1000;
      if (t < prev + MIN_GAP * 1000) t = prev + MIN_GAP * 1000;
      arr.push(t); prev = t;
    }
    // segment table: seg 0 = home->stop0, seg i = stop(i-1)->stop i, seg n = last->home
    var norm = stops.map(function (s) {
      return { name: s.n, name_ja: s.j, country: s.c, lat: s.la, lon: s.lo, tz: s.tz };
    });
    var pts = [HOME].concat(norm).concat([HOME]);
    var segs = [];
    var cumDist = [0];
    for (i = 0; i < pts.length - 1; i++) {
      var d = gcKm(pts[i].lat, pts[i].lon, pts[i + 1].lat, pts[i + 1].lon);
      segs.push({ from: pts[i], to: pts[i + 1], distKm: d, wob: wob[i] });
      cumDist.push(cumDist[i] + d);
    }
    // departure: home->stop0 travels at the pace of segment stop0->stop1
    var pace1 = segs[1].distKm / ((arr[1] - arr[0]) / 1000); // km/s
    var dur0 = segs[0].distKm / pace1; // seconds
    var depart = arr[0] - dur0 * 1000;
    // return: last->home at the pace of the final delivery segment
    var paceLast = segs[n - 1].distKm / ((arr[n - 1] - arr[n - 2]) / 1000);
    var durRet = segs[n].distKm / paceLast;
    var retArr = arr[n - 1] + durRet * 1000;
    var segStart = [], segEnd = [];
    segStart.push(depart); segEnd.push(arr[0]);
    for (i = 1; i < n; i++) { segStart.push(arr[i - 1]); segEnd.push(arr[i]); }
    segStart.push(arr[n - 1]); segEnd.push(retArr);
    for (i = 0; i < segs.length; i++) {
      segs[i].startMs = segStart[i]; segs[i].endMs = segEnd[i];
      segs[i].speedKmS = segs[i].distKm / ((segEnd[i] - segStart[i]) / 1000);
    }
    // preparation: 14.0 to 17.5 days before departure, seeded length
    var prepDays = 14 + rng() * 3.5;
    var prepStart = depart - prepDays * 86400000;
    // loading curve: positive seeded rate, integrated and normalised
    var a1 = 0.15 + rng() * 0.25, a2 = 0.1 + rng() * 0.2;
    var f1 = 2 + Math.floor(rng() * 3), f2 = 5 + Math.floor(rng() * 4);
    var ph1 = rng() * Math.PI * 2, ph2 = rng() * Math.PI * 2;
    var STEPS = 2000, cum = [0], k;
    for (k = 1; k <= STEPS; k++) {
      var p = k / STEPS;
      var rate = 1 + a1 * Math.sin(2 * Math.PI * f1 * p + ph1) + a2 * Math.sin(2 * Math.PI * f2 * p + ph2);
      cum.push(cum[k - 1] + Math.max(0.25, rate));
    }
    var ctot = cum[STEPS];
    var loadCurve = function (p) {
      if (p <= 0) return 0; if (p >= 1) return 1;
      var x = p * STEPS, i0 = Math.floor(x), fr = x - i0;
      return (cum[i0] * (1 - fr) + cum[Math.min(STEPS, i0 + 1)] * fr) / ctot;
    };
    // cumulative delivered at each stop arrival
    var cumDel = [], run = 0;
    for (i = 0; i < n; i++) { run += stops[i].d; cumDel.push(run); }
    return {
      year: year, arr: arr, segs: segs, cumDist: cumDist, cumDel: cumDel,
      depart: depart, retArr: retArr, prepStart: prepStart, prepDays: prepDays,
      loadCurve: loadCurve, totalDistKm: cumDist[cumDist.length - 1]
    };
  }

  function segPosition(seg, f) {
    var pos = slerp(seg.from.lat, seg.from.lon, seg.to.lat, seg.to.lon, f);
    if (seg.wob && seg.wob.amp !== 0) {
      // perpendicular wobble: offset along the direction perpendicular to the
      // great circle at the current point, in the tangent plane
      var a = ll2xyz(seg.from.lat, seg.from.lon), b = ll2xyz(seg.to.lat, seg.to.lon);
      var nx = a[1] * b[2] - a[2] * b[1], ny = a[2] * b[0] - a[0] * b[2], nz = a[0] * b[1] - a[1] * b[0];
      var nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      var p = ll2xyz(pos[0], pos[1]);
      var ang = Math.sin(Math.PI * f) * seg.wob.amp * (seg.distKm / R_EARTH);
      var ca = Math.cos(ang), sa = Math.sin(ang);
      // rotate p around axis n by ang (Rodrigues)
      var dot = nx * p[0] + ny * p[1] + nz * p[2];
      var rx = p[0] * ca + (ny * p[2] - nz * p[1]) * sa + nx * dot * (1 - ca);
      var ry = p[1] * ca + (nz * p[0] - nx * p[2]) * sa + ny * dot * (1 - ca);
      var rz = p[2] * ca + (nx * p[1] - ny * p[0]) * sa + nz * dot * (1 - ca);
      pos = xyz2ll([rx, ry, rz]);
    }
    return pos;
  }

  /* Full state at instant nowMs for the run of the given plan. */
  function stateAt(plan, stops, total, nowMs) {
    var st = { phase: "rest", lat: HOME.lat, lon: HOME.lon, delivered: 0, loaded: 0,
      distKm: 0, speedKmS: 0, segIndex: -1, fromName: HOME.name_ja, toName: HOME.name_ja,
      nextTz: HOME.tz, visited: 0 };
    if (nowMs < plan.prepStart) { st.phase = "rest"; return st; }
    if (nowMs < plan.depart) {
      st.phase = "prep";
      var p = (nowMs - plan.prepStart) / (plan.depart - plan.prepStart);
      st.loaded = total * plan.loadCurve(p);
      return st;
    }
    if (nowMs <= plan.retArr) {
      st.phase = "delivery";
      st.loaded = total;
      var segs = plan.segs, n = stops.length, i;
      for (i = 0; i < segs.length; i++) {
        if (nowMs <= segs[i].endMs || i === segs.length - 1) {
          var f = segs[i].endMs > segs[i].startMs ? (nowMs - segs[i].startMs) / (segs[i].endMs - segs[i].startMs) : 1;
          f = Math.max(0, Math.min(1, f));
          var pos = segPosition(segs[i], f);
          st.lat = pos[0]; st.lon = pos[1];
          st.segIndex = i;
          st.fromName = segs[i].from.name_ja; st.toName = segs[i].to.name_ja;
          st.distKm = plan.cumDist[i] + segs[i].distKm * f;
          st.speedKmS = segs[i].speedKmS;
          if (i === 0) st.delivered = stops[0].d * f;
          else if (i < n) st.delivered = plan.cumDel[i - 1] + stops[i].d * f;
          else st.delivered = total;
          st.visited = i === 0 ? 0 : Math.min(n, i);
          st.nextTz = (i < n) ? stops[Math.min(n - 1, i)].tz : HOME.tz;
          return st;
        }
      }
      return st;
    }
    st.phase = "done"; st.delivered = total; st.loaded = total; st.visited = stops.length;
    st.distKm = plan.totalDistKm;
    return st;
  }

  /* Which year's run governs instant nowMs: this year's, unless its delivery
     fully ended before Jan 1 boundary handling in the caller. */
  function planFor(nowMs, stops, total) {
    var y = new Date(nowMs).getUTCFullYear();
    var plan = buildPlan(y, stops, total);
    if (nowMs > plan.retArr && nowMs >= Date.UTC(y + 1, 0, 1)) {
      plan = buildPlan(y + 1, stops, total);
    }
    return plan;
  }

  function fmtWeight(kg) {
    if (kg >= 1000) return (kg / 1000).toLocaleString("ja-JP", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + " t";
    if (kg >= 1) return kg.toLocaleString("ja-JP", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) + " kg";
    if (kg >= 0.001) return (kg * 1000).toLocaleString("ja-JP", { maximumFractionDigits: 1 }) + " g";
    return (kg * 1e6).toLocaleString("ja-JP", { maximumFractionDigits: 0 }) + " mg";
  }
  function bagDiameterM(presentsCount, total) {
    return (BAG_FULL_CM / 100) * Math.cbrt((presentsCount + 1) / total);
  }
  function fmtDiameter(m) {
    if (m >= 1) return m.toFixed(2) + " m";
    if (m >= 0.01) return (m * 100).toFixed(2) + " cm";
    if (m >= 0.001) return (m * 1000).toFixed(2) + " mm";
    return (m * 1e6).toFixed(1) + " µm";
  }
  function fmtCountdown(ms) {
    if (ms < 0) ms = 0;
    var s = Math.floor(ms / 1000);
    var d = Math.floor(s / 86400); s -= d * 86400;
    var h = Math.floor(s / 3600); s -= h * 3600;
    var m = Math.floor(s / 60); s -= m * 60;
    function pad(v, w) { return String(v).padStart(w, "0"); }
    return pad(d, 3) + "日" + pad(h, 2) + "時間" + pad(m, 2) + "分" + pad(s, 2) + "秒";
  }
  function nearestStop(lat, lon, stops) {
    var best = null, bd = Infinity;
    for (var i = 0; i < stops.length; i++) {
      var d = gcKm(lat, lon, stops[i].la, stops[i].lo);
      if (d < bd) { bd = d; best = stops[i]; }
    }
    return { stop: best, km: bd };
  }

  var api = { HOME: HOME, PRESENT_G: PRESENT_G, SLEIGH_KG: SLEIGH_KG, BAG_FULL_CM: BAG_FULL_CM,
    R_EARTH: R_EARTH, mulberry32: mulberry32, gcKm: gcKm, slerp: slerp, buildPlan: buildPlan,
    stateAt: stateAt, planFor: planFor, fmtWeight: fmtWeight, bagDiameterM: bagDiameterM,
    fmtDiameter: fmtDiameter, fmtCountdown: fmtCountdown, nearestStop: nearestStop };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.SantaCore = api;
})(typeof window !== "undefined" ? window : globalThis);
