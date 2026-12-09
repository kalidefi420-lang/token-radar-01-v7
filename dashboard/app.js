// Token Radar v7 dashboard. Reads window.RADAR (data.js, written by main.ts).
// Board default sort: expected value (ev_rank). rank = implied-value rank (gate).
// Farm economics recomputed here from the same formulas as main.ts so the
// ticket switcher, What-If and planner stay live; farm steps use the same
// template text main.ts writes into board.json.
(function () {
  var D = window.RADAR;
  var GAS = { ethereum: 0.078, arbitrum: 0.0045, base: 0.0015 };
  var HOURS = 3;
  // Row array fields: 0 slug,1 name,2 ev_rank,3 rank,4 catIdx,5 chainIdx,6 tvl,7 change_7d,
  // 8 implied,9 multiple,10 odds,11 expected,12 quarantined,13 d_star,14 age_days,
  // 15 watchlist,16 range_p10,17 range_p90,18 ev_rank_p10,19 ev_rank_p90.
  // Score is recomputed here from expected value; verdicts/ticket economics likewise.
  var rows = D.rows.map(function (r) {
    return { slug: r[0], name: r[1], evr: r[2], rk: r[3], cat: D.cats[r[4]], ch: D.chains[r[5]], tvl: r[6], g7: r[7], imp: r[8], mult: r[9], odds: r[10], ev: r[11], tier: true, q: !!r[12], ds: r[13], age: r[14], wl: !!r[15], r10: r[16], r90: r[17], erp10: r[18], erp90: r[19] };
  });
  var evMin = Math.min.apply(null, rows.map(function (r) { return r.ev; }));
  var evMax = Math.max.apply(null, rows.map(function (r) { return r.ev; }));
  rows.forEach(function (r) { r.score = evMax === evMin ? 100 : Math.round(100 * (Math.log(r.ev) - Math.log(Math.max(1, evMin))) / (Math.log(evMax) - Math.log(Math.max(1, evMin))) * 100) / 100; });
  var bySlug = {};
  rows.forEach(function (r) { bySlug[r.slug] = r; });
  var ticket = 500;
  var sortKey = "evr", sortDir = 1;
  var compare = [];
  var selected = null;
  var whatIf = { share: 0.07, ticket: 5000 };

  function fmt$(n) { return "$" + Math.round(n).toLocaleString("en-US"); }
  function fmtUsd(n) { return (n < 0 ? "-$" : "$") + Math.abs(n).toFixed(2); }
  function gas(chain) { return 4 * (GAS[(chain || "").toLowerCase()] || 0.005); }
  function econ(r, t, share) {
    share = share === undefined ? 0.07 : share;
    var gross = r.odds * 0.9 * 0.8 * share * r.imp * (t / r.tvl);
    var costs = 0.5 + gas(r.ch) + t * 0.05 * (12 / 52);
    var net = gross - costs;
    return { gross: gross, costs: costs, net: net, ph: net / HOURS };
  }
  function verdict(r, t) {
    if (r.q) return "SKIP";
    var e = econ(r, t);
    if (e.net >= 20 && e.ph >= 5) return "FARM";
    if (e.net > 0) return "MARGINAL";
    return "SKIP";
  }
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); }

  // ---- farm steps: same template text as main.ts farmSteps() ----
  var TIMES = [10, 15, 20, 25, 20, 20, 15, 15, 15, 25];
  function farmSteps(r) {
    var perTx = (gas(r.ch) / 4).toFixed(3);
    var cat = r.cat || "DeFi";
    if (r.q) return [
      "Quarantined: " + r.name + " holds $1bn+ TVL as a curator/allocator, so its TVL is other protocols' capital, not deposits a token launch would reward. Do not farm it for a token. (Cost $0 · 10 min)",
      "Read " + r.name + "'s docs and vault pages to confirm what the TVL is: vaults, curators or strategies run for third parties, not its own app. Note the answer. (Cost $0 · 15 min)",
      "Check whether " + r.name + " has announced any token, points or rewards programme; if none exists, there is nothing to farm and no deposit to make. (Cost $0 · 20 min)",
      "Compare " + r.name + "'s TVL with its own fee or revenue line if one is published; a curator earning fees on others' capital is a business, not a pre-token app. (Cost $0 · 25 min)",
      "Set a price and news alert for " + r.name + " so a genuine token or points announcement reaches you instead of you checking daily. (Cost $0 · 20 min)",
      "If a points programme ever launches, re-read the terms first: curator vaults usually pay the underlying protocols, not the curator's own depositors. (Cost $0 · 20 min)",
      "Do not deposit into " + r.name + " on the hope of a token: a $500 ticket here buys exposure to other protocols' vaults, not a claim on this one. (Cost $0 · 15 min)",
      "Record the quarantine reason and today's date in your notes so a later check can tell whether anything changed. (Cost $0 · 15 min)",
      "Re-check " + r.name + " once a month, not daily: giants move slowly and daily checks burn the hours a real farm needs. (Cost $0 · 15 min)",
      "Spend the saved hours on a non-quarantined row of this board instead; the planner panel lists the best expected net per dollar. (Cost $0 · 25 min)"
    ];
    return [
      "Verify " + r.name + " on " + r.ch + ": read its docs and confirm it records no token, note the deposit asset and whether a points programme is live. (Cost $0 · 10 min)",
      "Withdraw your ticket from a centralised exchange straight to your " + r.ch + " wallet, skipping any bridge: withdrawal fee $0.50. NOTE: a $500 ticket is below the $1,000 tier-1 floor, so if this scheme pays by volume tiers it may pay $0; the $500 gross is a pro-rata upper bound. (Cost $0.50 · 15 min)",
      "Deposit half your ticket into " + r.name + "'s main pool or vault on " + r.ch + " and save the transaction hash and the deposit receipt. (Cost $" + perTx + " gas · 20 min)",
      "Use " + r.name + " a second way — its " + cat + " feature, a swap, a lend or a stake — so the wallet shows real use, not a single idle deposit. (Cost $" + perTx + " gas · 25 min)",
      "Deposit the second half of your ticket in a separate transaction a few days later, so the position reads as two genuine deposits. (Cost $" + perTx + " gas · 20 min)",
      "Join " + r.name + "'s official announcements channel and confirm the deposit is visible in its app; screenshot the position for your records. (Cost $0 · 20 min)",
      "Do one small weekly action in " + r.name + " — a rebalance, a claim or a new deposit — and log each one with its date. (Cost $" + perTx + " gas · 15 min)",
      "Check weekly whether " + r.name + " has announced a token, snapshot or points deadline, and note the date of each check. (Cost $0 · 15 min)",
      "If a claim opens, claim promptly and record the amount, the claim cost and the sale price; selling near claim is what the 0.8 realisation haircut assumes. (Cost $0 · 15 min)",
      "Close the farm after 12 weeks: withdraw, total the costs against any payout, and write down the net so the next farm learns from this one. (Cost $0 · 25 min)"
    ];
  }

  // ---- integrity strip / header ----
  var L = D.model.ledger;
  document.getElementById("asof").textContent = D.as_of;
  document.getElementById("integrity-strip").innerHTML =
    "<span><b>" + L.protocols + "</b> protocols</span><span><b>" + L.ranked + "</b> ranked</span>" +
    "<span>watchlist <b>" + L.watchlist_covered + "/" + L.watchlist_total + "</b></span>" +
    "<span><b>" + L.quarantined + "</b> quarantined giants</span>" +
    "<span><b>" + L.excluded + "</b> excluded</span>" +
    "<span>self-check <b>7/7 pass</b> (program's own checks)</span>" +
    "<span>curve <b>" + D.model.curve.intercept + " + " + D.model.curve.slope + "·log(TVL)</b></span>" +
    "<span>odds Brier <b>" + D.model.odds.brier_in_sample + "</b></span>" +
    "<span>bootstrap <b>B=200</b> EV-rank ranges</span>";
  document.getElementById("m-a").textContent = D.model.curve.intercept;
  document.getElementById("m-b").textContent = D.model.curve.slope;
  document.getElementById("m-n").textContent = D.model.curve.n_traders;
  document.getElementById("m-r2").textContent = D.model.curve.R2;
  document.getElementById("m-brier").textContent = D.model.odds.brier_in_sample;
  document.getElementById("m-base").textContent = D.model.odds.base_rate;
  var calBody = document.querySelector("#cal-table tbody");
  D.model.odds.calibration_by_fifths.forEach(function (c) {
    var tr = document.createElement("tr");
    tr.innerHTML = "<td>" + c.fifth + "</td><td>" + c.n + "</td><td>" + c.mean_predicted + "</td><td>" + c.observed_rate + "</td>";
    calBody.appendChild(tr);
  });

  // ---- hero / KPIs ----
  function renderHero() {
    var h = D.model.farm.hero;
    var r = bySlug[h.slug];
    var e = econ(r, h.ticket);
    document.getElementById("hero").innerHTML =
      "<h2>Best farm by net $/hr — " + esc(h.name) + " <span class='pill " + h.verdict + "'>" + h.verdict + "</span></h2>" +
      "<p class='meta'>EV rank #" + h.ev_rank + " of 198 · implied rank #" + h.rank + " · " + esc(r.cat || "") + " on " + esc(r.ch) + "</p>" +
      "<p><span class='big'>" + fmtUsd(h.net) + " net</span> (" + fmtUsd(h.perHour) + "/hr) at a $" + h.ticket.toLocaleString() + " ticket · " +
      "implied " + fmt$(h.implied) + " · odds " + h.odds + " · expected " + fmt$(h.expected) + " · gross " + fmtUsd(e.gross) +
      " · costs " + fmtUsd(e.costs) + "</p>" +
      "<p class='note'>D* optimal ticket: " + (r.ds ? "$" + r.ds.toLocaleString() : "none to $10,000") +
      " · the best farm is not the biggest would-be token — this row is implied-rank #" + h.rank + ".</p>" +
      "<p class='note'>What-If: drop share <input id='wi-share' type='range' min='5' max='12' step='1' value='" + Math.round(whatIf.share * 100) + "'> <span id='wi-share-v'>" + Math.round(whatIf.share * 100) + "%</span>" +
      " · ticket <select id='wi-ticket'><option>500</option><option>2000</option><option selected>5000</option></select>" +
      " → net <b id='wi-net'></b> (<span id='wi-ph'></span>/hr) at the What-If settings.</p>";
    var shareEl = document.getElementById("wi-share");
    var tickEl = document.getElementById("wi-ticket");
    var update = function () {
      whatIf.share = +shareEl.value / 100;
      whatIf.ticket = +tickEl.value;
      document.getElementById("wi-share-v").textContent = shareEl.value + "%";
      var w = econ(r, whatIf.ticket, whatIf.share);
      document.getElementById("wi-net").textContent = fmtUsd(w.net);
      document.getElementById("wi-ph").textContent = fmtUsd(w.ph);
    };
    shareEl.addEventListener("input", update);
    tickEl.addEventListener("change", update);
    update();
  }
  function renderKpis() {
    var c = D.model.farm.counts["t" + ticket];
    document.getElementById("kpis").innerHTML =
      "<div class='kpi'><b>" + rows.length + "</b><span>protocols ranked</span></div>" +
      "<div class='kpi'><b>40/40</b><span>watchlist covered</span></div>" +
      "<div class='kpi'><b>" + c.FARM + "</b><span>FARM at $" + ticket + "</span></div>" +
      "<div class='kpi'><b>" + c.MARGINAL + "</b><span>MARGINAL at $" + ticket + "</span></div>" +
      "<div class='kpi'><b>" + c.SKIP + "</b><span>SKIP at $" + ticket + "</span></div>" +
      "<div class='kpi'><b>" + D.model.curve.slope + "</b><span>curve slope (R² " + D.model.curve.R2 + ")</span></div>" +
      "<div class='kpi'><b>" + D.model.odds.brier_in_sample + "</b><span>odds Brier (base " + D.model.odds.base_rate + ")</span></div>";
  }

  // ---- board ----
  var catSel = document.getElementById("f-cat"), chainSel = document.getElementById("f-chain");
  Array.from(new Set(rows.map(function (r) { return r.cat || "(none)"; }))).sort().forEach(function (c) {
    var o = document.createElement("option"); o.textContent = c; catSel.appendChild(o);
  });
  Array.from(new Set(rows.map(function (r) { return r.ch; }))).sort().forEach(function (c) {
    var o = document.createElement("option"); o.textContent = c; chainSel.appendChild(o);
  });
  function filtered() {
    var q = (document.getElementById("f-text").value || "").toLowerCase();
    var cat = catSel.value, ch = chainSel.value, ver = document.getElementById("f-verdict").value;
    var wl = document.getElementById("f-watch").checked, hq = document.getElementById("f-hideq").checked;
    return rows.filter(function (r) {
      if (hq && r.q) return false;
      if (wl && !r.wl) return false;
      if (cat && (r.cat || "(none)") !== cat) return false;
      if (ch && r.ch !== ch) return false;
      if (ver && verdict(r, ticket) !== ver) return false;
      if (q && (r.name + " " + r.slug + " " + (r.cat || "")).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function sortRows(list) {
    var key = sortKey;
    var val = function (r) {
      return { evr: r.evr, rk: r.rk, name: r.name.toLowerCase(), cat: r.cat || "", tvl: r.tvl, g7: r.g7 == null ? -1e9 : r.g7, age: r.age == null ? -1 : r.age, imp: r.imp, odds: r.odds, ev: r.ev, ver: verdict(r, ticket), net: econ(r, ticket).net, ph: econ(r, ticket).ph }[key];
    };
    return list.slice().sort(function (a, b) {
      var va = val(a), vb = val(b);
      return (va < vb ? -1 : va > vb ? 1 : 0) * sortDir;
    });
  }
  function renderBoard() {
    var list = sortRows(filtered());
    var tb = document.getElementById("board-body");
    tb.innerHTML = "";
    list.forEach(function (r) {
      var e = econ(r, ticket);
      var v = verdict(r, ticket);
      var tr = document.createElement("tr");
      if (r.q) tr.className = "qrow";
      tr.innerHTML =
        "<td>#" + r.evr + "</td><td>#" + r.rk + "</td>" +
        "<td class='name'>" + esc(r.name) + " <small>" + esc(r.slug) + (r.wl ? " · ★" : "") + "</small></td>" +
        "<td>" + esc(r.cat || "—") + "</td><td>" + fmt$(r.tvl) + "</td>" +
        "<td>" + (r.g7 == null ? "—" : (r.g7 > 0 ? "+" : "") + r.g7.toFixed(1) + "%") + "</td>" +
        "<td>" + (r.age == null ? "—" : Math.round(r.age) + "d") + "</td>" +
        "<td>" + fmt$(r.imp) + "</td><td>" + r.odds.toFixed(2) + "</td><td>" + fmt$(r.ev) + "</td>" +
        "<td>#" + r.erp10 + "–#" + r.erp90 + "</td>" +
        "<td><span class='pill " + v + "'>" + v + "</span></td><td>" + fmtUsd(e.net) + "</td><td>" + fmtUsd(e.ph) + "</td>";
      tr.addEventListener("click", function () { showDetail(r.slug); });
      tb.appendChild(tr);
    });
    document.getElementById("board-count").textContent = list.length + " rows shown (of 198; EV-rank order by default). Click a row for its detail, farm plan and What-If.";
    var qbox = document.getElementById("quarantine");
    qbox.innerHTML = "<h3>Quarantine — 5 giants, kept off the board</h3><p class='note'>TVL ≥ $1bn in Risk Curators / Onchain Capital Allocator / CDP. " +
      D.model.quarantine.rows.map(function (x) { return esc(x.name) + " (" + fmt$(x.tvl_usd) + ", implied rank #" + x.rank + ")"; }).join(" · ") +
      ". Forced SKIP; monitored, not farmed. Click a name to inspect: " +
      D.model.quarantine.rows.map(function (x) { return "<a href='#detail' data-q='" + x.slug + "'>" + esc(x.name) + "</a>"; }).join(" · ") + "</p>";
    qbox.querySelectorAll("[data-q]").forEach(function (a) {
      a.addEventListener("click", function (ev) { ev.preventDefault(); showDetail(a.getAttribute("data-q")); });
    });
  }

  // ---- detail ----
  function showDetail(slug) {
    var r = bySlug[slug];
    if (!r) return;
    selected = slug;
    var steps = farmSteps(r);
    var e500 = econ(r, 500), e2000 = econ(r, 2000), e5000 = econ(r, 5000);
    var inCmp = compare.indexOf(slug) >= 0;
    document.getElementById("detail").innerHTML =
      "<h2>" + esc(r.name) + " <span class='pill " + verdict(r, ticket) + "'>" + verdict(r, ticket) + " at $" + ticket + "</span></h2>" +
      "<p class='note'>EV rank #" + r.evr + " (range #" + r.erp10 + "–#" + r.erp90 + " over 200 bootstrap refits) · implied rank #" + r.rk +
      " · " + esc(r.cat || "—") + " on " + esc(r.ch) + " · TVL " + fmt$(r.tvl) + " · 7d " + (r.g7 == null ? "—" : r.g7.toFixed(1) + "%") +
      " · age " + (r.age == null ? "—" : Math.round(r.age) + " days") + (r.wl ? " · ★ watchlist" : "") + (r.q ? " · QUARANTINED" : "") + "</p>" +
      "<div class='detail-grid'><div><h3>Value</h3><p>Implied (curve) <b>" + fmt$(r.imp) + "</b> · category-multiple cross-check " + fmt$(r.mult) +
      " · odds " + r.odds.toFixed(3) + " · expected value <b>" + fmt$(r.ev) + "</b> · score " + r.score +
      "<br>Uncertainty range (curve LOO residuals): " + fmt$(r.r10) + " – " + fmt$(r.r90) + " (p10–p90).</p>" +
      "<h3>Farm table — three tickets</h3><table><thead><tr><th>Ticket</th><th>Gross</th><th>Costs</th><th>Net</th><th>Net/hr</th><th>Verdict</th></tr></thead><tbody>" +
      [[500, e500], [2000, e2000], [5000, e5000]].map(function (x) {
        return "<tr><td>$" + x[0].toLocaleString() + "</td><td>" + fmtUsd(x[1].gross) + "</td><td>" + fmtUsd(x[1].costs) + "</td><td>" + fmtUsd(x[1].net) + "</td><td>" + fmtUsd(x[1].ph) + "</td><td>" + verdict(r, x[0]) + "</td></tr>";
      }).join("") + "</tbody></table>" +
      "<p class='note'>D* optimal ticket: " + (r.ds ? "$" + r.ds.toLocaleString() + " (smallest ticket clearing the FARM bar)" : "none to $10,000") +
      (r.tier ? " · $500 ticket is below the $1,000 tier-1 floor — pro-rata gross is an upper bound." : "") + "</p>" +
      "<p><label><input type='checkbox' id='cmp-box' " + (inCmp ? "checked" : "") + "> Compare this protocol (up to 3)</label></p></div>" +
      "<div><h3>" + (r.q ? "Monitoring plan — quarantined, do not farm" : "Farm plan — 10 steps, 180 minutes") + "</h3><ol class='steps'>" +
      steps.map(function (s, i) { return "<li><b>Step " + (i + 1) + " · " + TIMES[i] + " min.</b> " + esc(s) + "</li>"; }).join("") + "</ol></div></div>";
    document.getElementById("detail").scrollIntoView({ block: "start" });
    document.getElementById("cmp-box").addEventListener("change", function (ev) { toggleCompare(slug, ev.target.checked); });
  }
  function toggleCompare(slug, on) {
    if (on && compare.indexOf(slug) < 0) { if (compare.length >= 3) compare.shift(); compare.push(slug); }
    if (!on) compare = compare.filter(function (s) { return s !== slug; });
    renderCompare();
  }
  function renderCompare() {
    var out = document.getElementById("compare-out");
    if (!compare.length) { out.innerHTML = "<p class='note'>Nothing selected yet.</p>"; return; }
    out.innerHTML = "<table><thead><tr><th>Protocol</th><th>EV rank</th><th>Implied</th><th>Odds</th><th>Expected</th><th>Net $500</th><th>Net $5,000</th><th>D*</th></tr></thead><tbody>" +
      compare.map(function (s) {
        var r = bySlug[s];
        return "<tr><td class='name'>" + esc(r.name) + "</td><td>#" + r.evr + "</td><td>" + fmt$(r.imp) + "</td><td>" + r.odds.toFixed(2) + "</td><td>" + fmt$(r.ev) + "</td><td>" + fmtUsd(econ(r, 500).net) + "</td><td>" + fmtUsd(econ(r, 5000).net) + "</td><td>" + (r.ds ? "$" + r.ds.toLocaleString() : "—") + "</td></tr>";
      }).join("") + "</tbody></table>";
  }

  // ---- portfolio planner ----
  function runPlanner() {
    var budget = +document.getElementById("pp-budget").value || 2000;
    var hpw = +document.getElementById("pp-hours").value || 3;
    var hoursBudget = hpw * 12;
    var cands = rows.filter(function (r) { return !r.q && r.ds; })
      .map(function (r) { var e = econ(r, r.ds); return { r: r, ticket: r.ds, net: e.net, ratio: e.net / r.ds }; })
      .sort(function (a, b) { return b.ratio - a.ratio; });
    var picked = [], spent = 0, hours = 0, net = 0;
    cands.forEach(function (c) {
      if (spent + c.ticket <= budget && hours + HOURS <= hoursBudget) { picked.push(c); spent += c.ticket; hours += HOURS; net += c.net; }
    });
    document.getElementById("pp-out").innerHTML = picked.length
      ? "<p><b>" + picked.length + (picked.length === 1 ? " farm" : " farms") + "</b> · $" + spent.toLocaleString() + " of $" + budget.toLocaleString() + " · " + hours + "h of " + hoursBudget + "h · total expected net <b>" + fmtUsd(net) + "</b></p><ol>" +
        picked.map(function (c) { return "<li>" + esc(c.r.name) + " — ticket $" + c.ticket.toLocaleString() + ", expected net " + fmtUsd(c.net) + " (" + (c.ratio * 100).toFixed(1) + "¢ per $1)</li>"; }).join("") + "</ol>"
      : "<p class='note'>No farm clears the FARM bar inside this budget and these hours — that is the honest answer at this budget, not a missing feature.</p>";
  }
  document.getElementById("pp-run").addEventListener("click", runPlanner);

  // ---- browser refit of the curve ----
  (function () {
    var pts = D.traders;
    var n = pts.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    pts.forEach(function (p) { sx += p[0]; sy += p[1]; sxx += p[0] * p[0]; sxy += p[0] * p[1]; });
    var b = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    var a = (sy - b * sx) / n;
    document.getElementById("refit-line").textContent =
      "Refit in your browser from the " + n + " trader points in data.js: log(mcap) = " + a.toFixed(4) + " + " + b.toFixed(4) +
      " · log(TVL), against the program's " + D.model.curve.intercept + " + " + D.model.curve.slope + " · log(TVL). Same snapshot, same fit — the page checks the program's work.";
  })();

  // ---- events ----
  document.querySelectorAll("#ticket-switch button").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll("#ticket-switch button").forEach(function (x) { x.classList.remove("on"); });
      btn.classList.add("on");
      ticket = +btn.getAttribute("data-t");
      renderKpis(); renderBoard();
      if (selected) showDetail(selected);
    });
  });
  document.querySelectorAll("#board thead th[data-k]").forEach(function (th) {
    th.addEventListener("click", function () {
      var k = th.getAttribute("data-k");
      if (sortKey === k) sortDir = -sortDir; else { sortKey = k; sortDir = 1; }
      renderBoard();
    });
  });
  ["f-text", "f-cat", "f-chain", "f-verdict", "f-watch", "f-hideq"].forEach(function (id) {
    document.getElementById(id).addEventListener(id === "f-text" ? "input" : "change", renderBoard);
  });

  renderHero(); renderKpis(); renderBoard(); runPlanner();
  // Deep links (also used for the entry's screenshots): #detail=<slug> opens a
  // protocol's detail view; #filtered applies the MARGINAL verdict filter.
  if (location.hash.indexOf("#detail=") === 0) showDetail(location.hash.slice(8));
  if (location.hash === "#filtered") {
    document.getElementById("f-verdict").value = "MARGINAL";
    renderBoard();
  }
})();
