/* Static Free Power dashboard.
 * Reads the JSON files that scripts/publish_static.py exports from the
 * dashboard's API into ./data/ and draws the four pages of the Next.js app
 * (market, analytics, history, data status) without any library. */
(function () {
  "use strict";

  // ------------------------------------------------------------ helpers
  const $ = (id) => document.getElementById(id);
  const NF = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const LRI = "⁦", PDI = "⁩";
  const fmt = (v) => (v == null || isNaN(v) ? "—" : NF.format(Math.round(v)));
  const fmt1 = (v) => (v == null || isNaN(v) ? "—" : (+v).toFixed(1));
  function compact(v) {
    if (v == null || isNaN(v)) return "—";
    const a = Math.abs(v);
    const [d, s] = a >= 1e12 ? [1e12, "T"] : a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : a >= 1e3 ? [1e3, "K"] : [1, ""];
    return String(Number((v / d).toPrecision(3))) + s;
  }
  function pct(v, digits = 1) {
    if (v == null || isNaN(v)) return "—";
    const sign = v > 0 ? "+" : v < 0 ? "−" : "";
    return LRI + sign + Math.abs(v).toFixed(digits) + "%" + PDI;
  }
  const MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];
  // Python weekday(): 0 = Monday
  const WEEKDAYS = ["دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه", "یکشنبه"];
  const SERIES = { all: "همه‌ی قراردادهای بار پایه", weekly: "بارپایه هفتگی", monthly: "بارپایه ماهانه" };
  const MODEL = { naive: "بدون تغییر", drift: "روند خطی", temp_only: "فقط دما", season_only: "فقط فصل", temp_season: "دما + فصل" };
  const REASON = {
    price_history: "سابقه‌ی قیمت این سری هنوز کوتاه است.",
    temperature_history: "داده‌ی دما برای این بازه هنوز دریافت نشده است.",
    validation: "داده‌ی کافی برای آزمودن مدل‌ها روی گذشته وجود ندارد.",
    inputs: "شواهد کافی (الگوهای تاریخی) برای این سری وجود ندارد.",
  };
  const reason = (r) => REASON[r] || "داده‌ی کافی وجود ندارد.";
  const monthLabel = (label) => { const [y, m] = String(label).split("/").map(Number); return MONTHS[m - 1] + " " + y; };
  const weekdayOf = (iso) => WEEKDAYS[(new Date(iso + "T00:00:00Z").getUTCDay() + 6) % 7];
  const dateOf = (iso) => new Date(iso + "T00:00:00Z");
  const isoOf = (d) => d.toISOString().slice(0, 10);
  let tehranFmt;
  try {
    tehranFmt = new Intl.DateTimeFormat("fa-IR-u-ca-persian-nu-latn", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Tehran" });
  } catch (e) { tehranFmt = null; }
  const tehranTime = (iso) => { if (!iso) return "—"; const d = new Date(iso); return tehranFmt ? tehranFmt.format(d) : d.toLocaleString(); };
  let jalaliFmt;
  try { jalaliFmt = new Intl.DateTimeFormat("en-US-u-ca-persian-nu-latn", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" }); } catch (e) { jalaliFmt = null; }
  /** "2026-12-09" -> "1405/09/18" (falls back to the Gregorian date). */
  function jalaliOf(iso) {
    if (!iso || !jalaliFmt) return iso || "—";
    const p = {};
    for (const part of jalaliFmt.formatToParts(dateOf(iso))) p[part.type] = part.value;
    return p.year && p.month && p.day ? `${p.year.replace(/\D.*$/, "")}/${p.month}/${p.day}` : iso;
  }

  /** Build an element: h("div", {class, text, style, attrs}, ...children). Text never goes through innerHTML. */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      if (props.class) el.className = props.class;
      if (props.text != null) el.textContent = props.text;
      if (props.style) el.setAttribute("style", props.style);
      if (props.attrs) for (const k in props.attrs) el.setAttribute(k, props.attrs[k]);
      if (props.on) for (const k in props.on) el.addEventListener(k, props.on[k]);
    }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
    return el;
  }
  const num = (v, cls) => h("span", { class: "num" + (cls ? " " + cls : ""), text: v });
  const signCls = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
  const card = (...kids) => h("div", { class: "card" }, ...kids);
  const note = (t) => h("p", { class: "note", text: t });
  const empty = (t) => h("p", { class: "empty", text: t });
  function kpi(label, value, sub) {
    return h("div", { class: "card kpi" }, h("div", { class: "k", text: label }), h("div", { class: "v" }, value), sub ? h("div", { class: "s" }, sub) : null);
  }
  function mini(label, value) { return h("div", { class: "mini" }, h("div", { class: "k", text: label }), h("div", { class: "v" }, value)); }
  /** cols: [{t: header, f: row => string|Node, n: numeric?}] */
  function table(cols, rows) {
    if (!rows.length) return empty("داده‌ای برای نمایش نیست.");
    return h("table", null,
      h("thead", null, h("tr", null, cols.map((c) => h("th", { class: c.n ? "n" : "", text: c.t })))),
      h("tbody", null, rows.map((r) => h("tr", null, cols.map((c) => { const v = c.f(r); return h("td", { class: c.n ? "n" : "" }, v == null ? "—" : v); })))));
  }
  function fill(el, ...kids) { el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false)); }

  // ------------------------------------------------------------ charts
  const SVGNS = "http://www.w3.org/2000/svg";
  function s(tag, attrs, text) {
    const el = document.createElementNS(SVGNS, tag);
    for (const k in attrs || {}) el.setAttribute(k, attrs[k]);
    if (text != null) el.textContent = text;
    return el;
  }
  function niceTicks(max, n) {
    if (!(max > 0)) return { max: 1, ticks: [0, 1] };
    const raw = max / n, p = Math.pow(10, Math.floor(Math.log10(raw))), e = raw / p;
    const step = (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * p;
    const top = Math.ceil(max / step) * step, ticks = [];
    for (let v = 0; v <= top + step / 2; v += step) ticks.push(v);
    return { max: top, ticks };
  }
  const tip = $("tip");
  function showTip(ev, lines) {
    tip.replaceChildren(...lines.map((l, i) => h("div", { style: i === 0 ? "font-weight:600" : "" }, l)));
    tip.hidden = false;
    const w = tip.offsetWidth, hgt = tip.offsetHeight;
    let x = ev.clientX + 14, y = ev.clientY + 14;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - 14;
    if (y + hgt > window.innerHeight - 8) y = ev.clientY - hgt - 14;
    tip.style.left = Math.max(4, x) + "px";
    tip.style.top = Math.max(4, y) + "px";
  }
  const hideTip = () => { tip.hidden = true; };

  // Charts redraw when their box changes width.
  const drawers = new WeakMap();
  const ro = "ResizeObserver" in window ? new ResizeObserver((entries) => {
    for (const e of entries) { const f = drawers.get(e.target); if (f && e.target.dataset.w !== String(Math.round(e.contentRect.width))) f(); }
  }) : null;
  function mount(el, draw) {
    drawers.set(el, draw);
    if (ro) ro.observe(el);
    draw();
  }

  /** series: [{name, color, dash, band, pts: [{iso, jalali, y, lo?, hi?}]}] (points sorted by date). */
  function lineChart(el, series, opts = {}) {
    mount(el, () => {
      const W = Math.max(280, el.clientWidth); el.dataset.w = String(Math.round(el.clientWidth));
      const H = opts.height || 280, m = { t: 12, r: 14, b: 28, l: 58 };
      el.replaceChildren();
      const all = series.flatMap((x) => x.pts);
      if (!all.length) { el.append(empty("داده‌ای برای این بازه نیست.")); return; }
      const t0 = Math.min(...all.map((p) => dateOf(p.iso).getTime())), t1 = Math.max(...all.map((p) => dateOf(p.iso).getTime()));
      const span = Math.max(1, t1 - t0);
      const X = (iso) => m.l + ((dateOf(iso).getTime() - t0) / span) * (W - m.l - m.r);
      const { max, ticks } = niceTicks(Math.max(...all.map((p) => Math.max(p.y, p.hi || 0))) * 1.04, 5);
      const Y = (v) => H - m.b - (v / max) * (H - m.t - m.b);
      const svg = s("svg", { width: W, height: H, role: "img", "aria-label": opts.label || "" });
      for (const v of ticks) {
        svg.append(s("line", { class: "grid-line", x1: m.l, x2: W - m.r, y1: Y(v), y2: Y(v) }));
        svg.append(s("text", { x: m.l - 6, y: Y(v) + 4, "text-anchor": "end" }, compact(v)));
      }
      svg.append(s("line", { class: "axis-line", x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b }));
      // x ticks at the first point of each Jalali month
      const seen = new Map();
      for (const p of all.slice().sort((a, b) => (a.iso < b.iso ? -1 : 1))) { const k = p.jalali.slice(0, 7); if (!seen.has(k)) seen.set(k, p); }
      const months = [...seen.values()];
      const every = Math.max(1, Math.ceil(months.length / Math.max(2, Math.floor((W - m.l) / 80))));
      months.forEach((p, i) => {
        if (i % every) return;
        const [y, mo] = p.jalali.split("/").map(Number);
        const x = X(p.iso);
        svg.append(s("line", { class: "axis-line", x1: x, x2: x, y1: H - m.b, y2: H - m.b + 4 }));
        svg.append(s("text", { x, y: H - m.b + 17, "text-anchor": "middle" }, MONTHS[mo - 1] + " " + String(y).slice(2)));
      });
      for (const sr of series) {
        if (sr.band) {
          const b = sr.pts.filter((p) => p.lo != null);
          if (b.length) {
            const d = b.map((p, i) => (i ? "L" : "M") + X(p.iso) + "," + Y(p.hi)).join("") + b.slice().reverse().map((p) => "L" + X(p.iso) + "," + Y(p.lo)).join("") + "Z";
            svg.append(s("path", { d, fill: sr.color, opacity: 0.16 }));
          }
        }
        const d = sr.pts.map((p, i) => (i ? "L" : "M") + X(p.iso).toFixed(1) + "," + Y(p.y).toFixed(1)).join("");
        svg.append(s("path", { d, fill: "none", stroke: sr.color, "stroke-width": 1.8, "stroke-dasharray": sr.dash ? "5 4" : "none", "stroke-linejoin": "round" }));
        if (sr.pts.length < 3) for (const p of sr.pts) svg.append(s("circle", { cx: X(p.iso), cy: Y(p.y), r: 3, fill: sr.color }));
      }
      const guide = s("line", { x1: 0, x2: 0, y1: m.t, y2: H - m.b, stroke: "var(--base)", opacity: 0 });
      const dots = series.map((sr) => s("circle", { r: 3.5, fill: sr.color, opacity: 0 }));
      svg.append(guide, ...dots);
      const hit = s("rect", { x: m.l, y: m.t, width: W - m.l - m.r, height: H - m.t - m.b, fill: "transparent" });
      svg.append(hit);
      const leave = () => { hideTip(); guide.setAttribute("opacity", 0); dots.forEach((d) => d.setAttribute("opacity", 0)); };
      hit.addEventListener("pointerleave", leave);
      hit.addEventListener("pointermove", (ev) => {
        const r = svg.getBoundingClientRect();
        const px = ev.clientX - r.left;
        let best = null;
        for (const p of all) if (!best || Math.abs(X(p.iso) - px) < Math.abs(X(best.iso) - px)) best = p;
        if (!best) return leave();
        const lines = [best.jalali + " · " + weekdayOf(best.iso)];
        series.forEach((sr, i) => {
          const p = sr.pts.find((q) => q.iso === best.iso);
          if (!p) { dots[i].setAttribute("opacity", 0); return; }
          dots[i].setAttribute("cx", X(p.iso)); dots[i].setAttribute("cy", Y(p.y)); dots[i].setAttribute("opacity", 1);
          lines.push(sr.name + ": " + fmt(p.y) + (p.lo != null && p.hi != null && p.lo !== p.hi ? "  (" + fmt(p.lo) + " تا " + fmt(p.hi) + ")" : ""));
        });
        guide.setAttribute("x1", X(best.iso)); guide.setAttribute("x2", X(best.iso)); guide.setAttribute("opacity", 1);
        showTip(ev, lines);
      });
      el.append(svg);
    });
  }

  /** Horizontal diverging bars: rows [{label, value, tip?}], value in %. */
  function barChart(el, rows, label) {
    mount(el, () => {
      const W = Math.max(260, el.clientWidth); el.dataset.w = String(Math.round(el.clientWidth));
      el.replaceChildren();
      if (!rows.length) { el.append(empty("داده‌ای برای نمایش نیست.")); return; }
      const bh = 26, H = rows.length * bh + 8, lw = 84, padL = 52, padR = lw + 10;
      const lo = Math.min(0, ...rows.map((r) => r.value)), hi = Math.max(0, ...rows.map((r) => r.value));
      const X = (v) => padL + ((v - lo) / (hi - lo || 1)) * (W - padL - padR);
      const svg = s("svg", { width: W, height: H, role: "img", "aria-label": label });
      svg.append(s("line", { class: "axis-line", x1: X(0), x2: X(0), y1: 0, y2: H }));
      rows.forEach((r, i) => {
        const y = 4 + i * bh, x0 = X(0), x1 = X(r.value);
        const rect = s("rect", { x: Math.min(x0, x1), y: y + 4, width: Math.max(1, Math.abs(x1 - x0)), height: bh - 10, rx: 2, fill: r.value < 0 ? "var(--c2)" : "var(--c1)" });
        if (r.tip) {
          rect.addEventListener("pointermove", (ev) => showTip(ev, r.tip));
          rect.addEventListener("pointerleave", hideTip);
        }
        svg.append(rect);
        svg.append(s("text", { x: W - 4, y: y + bh / 2 + 3, "text-anchor": "end", style: "fill:var(--fg2)" }, r.label));
        const out = r.value < 0;
        svg.append(s("text", { x: out ? x1 - 4 : x1 + 4, y: y + bh / 2 + 3, "text-anchor": out ? "end" : "start" }, (r.value > 0 ? "+" : "") + r.value.toFixed(1) + "%"));
      });
      el.append(svg);
    });
  }

  // ------------------------------------------------------------ data
  let VERSION = String(Date.now());
  const cache = {};
  function load(name) {
    if (!cache[name]) {
      cache[name] = fetch("data/" + name + ".json?v=" + encodeURIComponent(VERSION), { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(name + ": HTTP " + r.status);
        return r.json();
      });
    }
    return cache[name];
  }
  function failed(el, err) {
    fill(el, h("div", { class: "error", text: "بارگیری این بخش ناموفق بود (" + (err && err.message ? err.message : err) + ")." }));
  }

  // ------------------------------------------------------------ market
  async function renderMarket() {
    const [board, history, live, fc, rc] = await Promise.all([load("board"), load("history"), load("live").catch(() => null), load("forecast_all").catch(() => null), load("recs_all").catch(() => null)]);
    const sm = board.summary || {};
    const kp = (key, title) => {
      const x = sm[key];
      if (!x || x.price == null) return kpi(title, "—", "بدون معامله");
      const chg = x.previous_price ? (x.price / x.previous_price - 1) * 100 : null;
      return kpi(title, num(fmt(x.price)), [
        x.price_jalali, x.provisional ? h("span", { class: "badge prov", text: " لحظه‌ای " }) : null,
        chg != null ? [" · ", num(pct(chg), signCls(chg)), " نسبت به " + x.previous_jalali] : null,
      ]);
    };
    const all = sm.all || {};
    fill($("kpis"),
      kp("weekly", "بارپایه هفتگی — آخرین قیمت"),
      kp("monthly", "بارپایه ماهانه — آخرین قیمت"),
      kp("all", "همه‌ی قراردادها — میانگین وزنی"),
      kpi("ارزش معاملات " + (board.jalali || ""), num(compact(all.value || 0)), ["ریال · ", num(fmt(all.trades || 0)), " معامله در ", num(fmt(all.contracts || 0)), " قرارداد"]));

    // outlook
    const out = $("outlook");
    const pts = fc && fc.daily && fc.daily.status === "ok" ? fc.daily.points : [];
    const lastP = pts[pts.length - 1];
    fill(out,
      h("div", { class: "card-head" }, h("h2", { text: "چشم‌انداز برق آزاد (همه‌ی قراردادها)" }), h("a", { class: "link", href: "#analytics", text: "جزئیات پیش‌بینی، الگوها و پیشنهادها" })),
      lastP ? h("p", null, "بازه‌ی ۸۰٪ قیمت تا " + lastP.jalali + ": ", num(fmt(lastP.low)), " تا ", num(fmt(lastP.high)), " ریال/کیلووات‌ساعت") : null,
      rc && rc.status === "ok" ? h("p", null, "سیگنال ۱ تا ۳ ماه: ", h("strong", { text: SIGNAL[rc.signal] || rc.signal })) : null,
      !lastP && !(rc && rc.status === "ok") ? empty("پیش‌بینی در دسترس نیست.") : null);

    // trend (180 days)
    const d = history.daily || {};
    const end = dateOf(history.end || board.day);
    const from = isoOf(new Date(end.getTime() - 180 * 864e5));
    const mk = (rows) => (rows || []).filter((r) => r.day >= from).map((r) => ({ iso: r.day, jalali: r.jalali, y: r.price }));
    lineChart($("trend-chart"), [
      { name: "هفتگی", color: "var(--c1)", pts: mk(d.weekly) },
      { name: "ماهانه", color: "var(--c2)", pts: mk(d.monthly) },
    ], { label: "روند قیمت روزانه‌ی بارپایه هفتگی و ماهانه در ۱۸۰ روز اخیر" });

    // last-day contracts
    $("lastday-title").textContent = "قراردادهای معامله‌شده در " + (board.jalali || "آخرین روز");
    fill($("lastday-table"), table(contractCols(false), board.rows || []));

    // glance + order book (TSETMC live board as captured)
    const ov = live && live.overview;
    fill($("glance"), ov ? [
      mini("وضعیت بازار", ov.marketStateTitle || "—"),
      mini("ارزش معاملات بازار فیزیکی", num(compact(ov.totalValue))),
      mini("تعداد معاملات بازار فیزیکی", num(fmt(ov.totalCount))),
      mini("ارزش معاملات مازاد", num(compact(ov.mazadValue))),
      mini("تعداد معاملات مازاد", num(fmt(ov.mazadCount))),
      mini("ارزش معاملات سلف برق آزاد", num(compact(ov.f60_MarketActivityQTotCap))),
      mini("تعداد معاملات سلف برق آزاد", num(fmt(ov.f60_MarketActivityZTotTran))),
      mini("ارزش کل معاملات برق آزاد", num(compact(ov.dggPlus60_MarketActivityQTotCap))),
    ] : empty("خلاصه‌ی بازار در این به‌روزرسانی ثبت نشد."));
    const bookCols = [
      { t: "قرارداد", f: (r) => r.title },
      { t: "قیمت", f: (r) => num(fmt(r.price)), n: true },
      { t: "حجم", f: (r) => num(fmt(r.volume)), n: true },
      { t: "سفارش‌ها", f: (r) => num(fmt(r.orders)), n: true },
    ];
    fill($("book-demand"), live && live.demand && live.demand.length ? table(bookCols, live.demand) : empty("سفارشی ثبت نشده است."));
    fill($("book-supply"), live && live.supply && live.supply.length ? table(bookCols, live.supply) : empty("سفارشی ثبت نشده است."));
  }

  function contractCols(withDate) {
    return [
      withDate ? { t: "تاریخ", f: (r) => r.jalali } : null,
      { t: "قرارداد", f: (r) => r.contract_name || r.symbol },
      { t: "دوره‌ی تحویل", f: (r) => (r.delivery_start_jalali ? r.delivery_start_jalali + " – " + r.delivery_end_jalali : "—") },
      { t: "میانگین وزنی", f: (r) => num(fmt(r.price)), n: true },
      { t: "کمینه – بیشینه", f: (r) => num(fmt(r.min_price) + " – " + fmt(r.max_price)), n: true },
      { t: "حجم", f: (r) => num(fmt(r.volume)), n: true },
      { t: "معاملات", f: (r) => num(fmt(r.trades)), n: true },
      { t: "ارزش (ریال)", f: (r) => num(compact(r.value)), n: true },
      { t: "منبع", f: (r) => (r.source === "iee" ? h("span", { class: "badge final", text: "✓ نهایی" }) : h("span", { class: "badge prov", text: "لحظه‌ای" })) },
    ].filter(Boolean);
  }

  // ------------------------------------------------------------ analytics
  const SIGNAL = { upward_pressure: "فشار افزایشی", downward_pressure: "فشار کاهشی", mixed: "شواهد ناهمسو، بدون جهت روشن" };
  const BUYER = {
    upward_pressure: "در شرایط مشابه گذشته، تأمین زودتر حجم موردنیاز معمولاً با قیمت بهتری همراه بوده است.",
    downward_pressure: "در شرایط مشابه گذشته، عجله در خرید مزیتی نداشته و قیمت‌ها معمولاً پایین‌تر رفته‌اند.",
    mixed: "شواهد جهت روشنی ندارند؛ برای زمان‌بندی خرید مزیت تاریخی دیده نمی‌شود.",
  };
  const SELLER = {
    upward_pressure: "در شرایط مشابه گذشته، عرضه‌ی دیرتر معمولاً با قیمت بالاتری روبه‌رو شده است.",
    downward_pressure: "در شرایط مشابه گذشته، عرضه‌ی زودتر معمولاً قیمت بهتری داشته است.",
    mixed: "شواهد جهت روشنی ندارند؛ برای زمان‌بندی عرضه مزیت تاریخی دیده نمی‌شود.",
  };
  const CAUTION = {
    high_volatility: "نوسان فعلی در دهک بالای سابقه‌ی تاریخی است.",
    temperature_from_normals: "دمای ماه آینده از نرمال بلندمدت آمده، نه پیش‌بینی هواشناسی.",
    current_month_partial: "میانگین ماه جاری هنوز کامل نشده است.",
    nowruz_reset_ahead: "نوروز در افق است؛ سقف قیمت سال جدید را تنظیم‌گر تعیین می‌کند و ممکن است با الگوی گذشته فرق کند.",
    short_history: "این سری سابقه‌ی کوتاهی دارد؛ پیش‌بینی ماهانه‌ی آزموده‌شده در دسترس نیست و سیگنال فقط بر شواهد موجود تکیه دارد.",
  };
  const FEATURES = {
    momentum_20d_pct: ["تغییر ۲۰ روز اخیر", "pct"],
    volatility_20d_pct: ["نوسان روزانه (۲۰ روز)", "pct"],
    level_vs_year_pct: ["سطح نسبت به میانگین یک‌ساله", "pct"],
    temperature_7d: ["دمای ۷ روزه", "temp"],
    temperature_change_14d: ["تغییر دما در ۱۴ روز", "temp"],
  };
  const featVal = (k, v) => (FEATURES[k] && FEATURES[k][1] === "temp" ? LRI + (v > 0 && k.includes("change") ? "+" : "") + fmt1(v) + "°" + PDI : pct(v));

  let anSeries = "all", anTab = "overview";
  async function renderAnalytics() {
    const body = $("an-body");
    fill(body, empty("در حال بارگذاری…"));
    try {
      const s = anSeries;
      const view = { overview: viewOverview, anomalies: viewAnomalies, forecast: viewForecast, patterns: viewPatterns, recs: viewRecs }[anTab];
      const nodes = await view(s);
      if (s === anSeries) fill(body, nodes);
    } catch (e) { failed(body, e); }
  }

  async function viewOverview(s) {
    const ov = await load("overview_" + s);
    if (ov.status !== "ok") return [card(empty("برای این سری هنوز داده‌ی کافی نیست."))];
    const st = ov.stats, last = ov.last;
    const chartEl = h("div", { class: "chart" });
    const nodes = [
      h("p", { class: "note", text: SERIES[s] + " · " + ov.days.length + " روز معاملاتی در " + ov.window_days + " روز اخیر (از " + (ov.days[0] ? ov.days[0].jalali : "—") + ")" }),
      h("div", { class: "grid kpis" },
        kpi("آخرین قیمت", num(fmt(last.price)), [last.jalali, " · ", num(pct(last.change_pct), signCls(last.change_pct)), " نسبت به روز معاملاتی قبل"]),
        kpi("میانگین وزنی بازه", num(fmt(st.vwap)), "ریال/کیلووات‌ساعت"),
        kpi("کمترین قیمت روزانه", num(fmt(st.low.price)), st.low.jalali),
        kpi("بیشترین قیمت روزانه", num(fmt(st.high.price)), st.high.jalali),
        kpi("نوسان روزانه", num(pct(st.daily_volatility_pct)), "انحراف معیار تغییر روزبه‌روز"),
        kpi("تغییر در طول بازه", num(pct(st.trend_pct), signCls(st.trend_pct)), "از اولین تا آخرین روز بازه"),
        kpi("جایگاه قیمت فعلی", num(fmt(st.last_percentile) + "%"), "درصد روزهای بازه که ارزان‌تر بوده‌اند"),
        kpi("ارزش کل معاملات", num(compact(st.total_value)), ["ریال · ", num(fmt(st.total_trades)), " معامله"])),
      card(h("h2", { text: "قیمت روزانه و محدوده‌ی کمینه تا بیشینه" }), chartEl),
      card(h("h2", { text: "خلاصه‌ی ماهانه" }), h("div", { class: "table-wrap" }, table([
        { t: "ماه", f: (r) => monthLabel(r.label) },
        { t: "میانگین وزنی", f: (r) => num(fmt(r.vwap)), n: true },
        { t: "کمینه", f: (r) => num(fmt(r.low)), n: true },
        { t: "بیشینه", f: (r) => num(fmt(r.high)), n: true },
        { t: "اول ماه", f: (r) => num(fmt(r.first_price)), n: true },
        { t: "آخر ماه", f: (r) => num(fmt(r.last_price)), n: true },
        { t: "روز معاملاتی", f: (r) => num(fmt(r.trading_days)), n: true },
        { t: "معاملات", f: (r) => num(fmt(r.trades)), n: true },
        { t: "ارزش (ریال)", f: (r) => num(compact(r.value)), n: true },
      ], ov.months.slice().reverse()))),
    ];
    queueMicrotask(() => lineChart(chartEl, [{ name: "میانگین وزنی", color: "var(--c1)", band: true, pts: ov.days.map((d) => ({ iso: d.day, jalali: d.jalali, y: d.price, lo: d.min_price, hi: d.max_price })) }], { label: "قیمت روزانه در بازه" }));
    return nodes;
  }

  async function viewAnomalies(s) {
    const an = await load("anomalies_" + s);
    if (an.status !== "ok") return [card(empty("برای این سری هنوز داده‌ی کافی نیست."))];
    const jumps = an.anomalies.filter((a) => a.kind === "price_jump").length;
    const vols = an.anomalies.length - jumps;
    const sev = { high: "زیاد", medium: "متوسط", low: "کم" };
    return [
      card(
        h("h2", { text: SERIES[s] + ": " + an.checked_days + " روز معاملاتی بررسی شد — " + jumps + " جهش قیمت و " + vols + " روز با حجم غیرعادی." }),
        note("هر روز با " + an.baseline_days + " روز معاملاتی پیش از خودش مقایسه می‌شود (میانه و پراکندگی مقاوم)، نه با آینده؛ پس فقط چیزی غیرعادی شمرده می‌شود که در همان زمان غیرمنتظره بوده است. بازه: " + an.window_days + " روز اخیر.")),
      card(an.anomalies.length ? an.anomalies.map((a) => h("div", { class: "anom" },
        h("div", { class: "head" },
          h("strong", { class: "sev-" + a.severity, text: "● " + (sev[a.severity] || a.severity) }),
          h("span", { class: "badge", text: a.kind === "price_jump" ? "جهش قیمت" : "حجم غیرعادی" }),
          h("span", { text: weekdayOf(a.day) + " " + a.jalali })),
        a.kind === "price_jump"
          ? h("div", null, "قیمت از ", num(fmt(a.prev_price)), " به ", num(fmt(a.price)), " رسید (", num(pct(a.value), signCls(a.value)), " نسبت به روز معاملاتی قبل).")
          : h("div", null, "حجم معاملات غیرعادی بود: ", num(fmt(a.energy_kwh)), " کیلووات‌ساعت در ", num(fmt(a.trades)), " معامله؛ قیمت ", num(fmt(a.price)), "."),
        a.typical_low != null ? h("div", { class: "note" }, "تغییر معمول در " + an.baseline_days + " روز معاملاتی قبل: ", num(pct(a.typical_low))," تا ", num(pct(a.typical_high))) : null))
        : empty("در این بازه روز غیرعادی‌ای دیده نشد.")),
    ];
  }

  let fcModel = null;
  async function viewForecast(s) {
    const fc = await load("forecast_" + s);
    const d = fc.daily || {}, m = fc.monthly || {};
    const nodes = [];
    if (fc.status !== "ok" && d.status !== "ok") return [card(empty(reason(d.reason || m.reason)))];
    if (d.status === "ok") {
      const models = d.models || {};
      const sel = d.validation && d.validation.selected_model;
      if (!fcModel || !models[fcModel]) fcModel = sel && models[sel] ? sel : Object.keys(models)[0];
      const scores = (d.validation && d.validation.scores) || [];
      const pts = models[fcModel] || d.points;
      const lastP = pts[pts.length - 1];
      const chartEl = h("div", { class: "chart" });
      const seg = h("div", { class: "seg" }, h("span", { class: "seg-label", text: "مدل:" }), Object.keys(models).map((k) => {
        const sc = scores.find((x) => x.model === k);
        return h("button", { class: k === fcModel ? "on" : "", text: (MODEL[k] || k) + (sc ? " · " + fmt1(sc.mape) + "%" : "") + (k === sel ? " ★" : ""), on: { click: () => { fcModel = k; renderAnalytics(); } } });
      }));
      nodes.push(
        h("h2", { text: "کوتاه‌مدت: ۱۴ روز آینده" }),
        h("div", { class: "grid kpis" },
          kpi("آخرین قیمت روزانه", num(fmt(fc.last_price)), fc.series && fc.series.last_day ? "بر پایه‌ی داده تا " + (fc.history.length ? fc.history[fc.history.length - 1].jalali : "") : null),
          lastP ? kpi("بازه‌ی " + (fc.interval_pct || 80) + "٪ قیمت تا " + lastP.jalali, [num(fmt(lastP.low)), " – ", num(fmt(lastP.high))], ["برآورد میانی: ", num(fmt(lastP.price))]) : null,
          scores.length ? kpi("خطای میانگین مدل منتخب", num(fmt1((scores.find((x) => x.model === sel) || scores[0]).mape) + "%"), "در آزمون روی " + (d.validation.origins || "") + " مبدأ گذشته") : null),
        card(note("عدد کنار هر مدل، خطای میانگین آن در اعتبارسنجی روی گذشته است. ★ = مدل با کمترین خطا (پیش‌فرض)."), seg,
          h("div", { class: "legend" }, h("span", null, h("i", { style: "background:var(--c1)" }), "قیمت روزانه"), h("span", null, h("i", { style: "background:var(--c2)" }), "پیش‌بینی و بازه‌ی " + (fc.interval_pct || 80) + "٪")),
          chartEl),
        card(h("h3", { text: "دقت مدل‌ها در اعتبارسنجی گذشته" }), h("div", { class: "table-wrap" }, table([
          { t: "مدل", f: (r) => (MODEL[r.model] || r.model) + (r.model === sel ? " ★" : "") },
          { t: "خطای درصدی (MAPE)", f: (r) => num(fmt1(r.mape) + "%"), n: true },
          { t: "خطای مطلق (ریال)", f: (r) => num(fmt(r.mae)), n: true },
          { t: "تعداد آزمون", f: (r) => num(fmt(r.n)), n: true },
          { t: "دقت جهت", f: (r) => (r.directional_accuracy == null ? "—" : num(fmt1(r.directional_accuracy) + "%")), n: true },
        ], scores))));
      const hist = (fc.history || []).map((p) => ({ iso: p.day, jalali: p.jalali, y: p.price }));
      const lastH = hist[hist.length - 1];
      const fpts = pts.map((p) => ({ iso: p.day, jalali: p.jalali, y: p.price, lo: p.low, hi: p.high }));
      queueMicrotask(() => lineChart(chartEl, [
        { name: "قیمت", color: "var(--c1)", pts: hist },
        { name: "پیش‌بینی", color: "var(--c2)", dash: true, band: true, pts: lastH ? [{ ...lastH, lo: lastH.y, hi: lastH.y }, ...fpts] : fpts },
      ], { label: "قیمت روزانه و پیش‌بینی ۱۴ روز آینده" }));
    } else {
      nodes.push(card(h("h2", { text: "کوتاه‌مدت: ۱۴ روز آینده" }), empty(reason(d.reason))));
    }
    // monthly
    if (m.status === "ok" && m.points && m.points.length) {
      nodes.push(card(h("h2", { text: "پیش‌بینی ماهانه" }), note("ماه جاری: " + monthLabel(m.origin_label) + " · میانگین " + fmt(m.origin_price)), h("div", { class: "table-wrap" }, table([
        { t: "ماه", f: (r) => monthLabel(r.label) },
        { t: "برآورد میانی", f: (r) => num(fmt(r.price)), n: true },
        { t: "از", f: (r) => num(fmt(r.low)), n: true },
        { t: "تا", f: (r) => num(fmt(r.high)), n: true },
        { t: "دمای میانگین", f: (r) => num(fmt1(r.t_mean) + "°"), n: true },
      ], m.points))));
    } else {
      nodes.push(card(h("h2", { text: "پیش‌بینی ماهانه" }), h("p", { text: reason(m.reason) }),
        m.reason === "price_history" ? note("پیش‌بینی ماهانه باید اثر فصل را یاد بگیرد و روی گذشته آزموده شود: " + (m.months_used || 0) + " ماه داده موجود است و دست‌کم ۳۶ ماه لازم است. تا آن زمان، پیش‌بینی ۱۴ روزه‌ی بالا معیار است.") : null));
    }
    return nodes;
  }

  async function viewPatterns(s) {
    const p = await load("patterns_" + s);
    if (p.status !== "ok") return [card(empty(reason(p.reason)))];
    const f = p.current_features || {};
    const seasEl = h("div", { class: "chart short" }), wdEl = h("div", { class: "chart short" });
    const sum = p.analogue_summary || {};
    const nodes = [
      card(h("h2", { text: "شرایط امروز (" + (p.current_day ? weekdayOf(p.current_day) + " " + jalaliOf(p.current_day) : "—") + ")" }),
        h("div", { class: "grid glance" }, Object.keys(FEATURES).filter((k) => f[k] != null).map((k) => mini(FEATURES[k][0], num(featVal(k, f[k]), k.endsWith("pct") ? signCls(f[k]) : ""))))),
      h("div", { class: "grid two" },
        card(h("h3", { text: "الگوی فصلی: قیمت هر ماه نسبت به میانگین همان سال" }), seasEl,
          note("بر اساس " + Math.max(0, ...(p.seasonal || []).map((x) => x.years)) + " سال داده. با یک سال، این هنوز «الگوی» تکرارشونده نیست.")),
        card(h("h3", { text: "اثر روز هفته" }), wdEl, note("میانگین تغییر نسبت به روز معاملاتی قبل" + (p.weekday_since ? "، از " + jalaliOf(p.weekday_since) : "") + "."))),
      card(h("h3", { text: "دما و قیمت" }),
        h("p", null, "همبستگی دمای هفت‌روزه با انحراف قیمت از میانگین سال: ", num(p.temperature_correlation == null ? "—" : (+p.temperature_correlation).toFixed(2)), " (روی " + (p.temperature_points || 0) + " روز)"),
        (p.temperature_bins || []).length ? h("div", { class: "table-wrap" }, table([
          { t: "بازه‌ی دما", f: (r) => num((r.low <= -50 ? "کمتر از " : fmt1(r.low) + "° تا ") + (r.high >= 50 ? "" : fmt1(r.high) + "°") + (r.high >= 50 ? " و بیشتر" : "")) },
          { t: "انحراف قیمت از میانگین سال", f: (r) => num(pct(r.mean_deviation_pct), signCls(r.mean_deviation_pct)), n: true },
          { t: "روز", f: (r) => num(fmt(r.n)), n: true },
        ], p.temperature_bins)) : null),
      card(h("h3", { text: "روزهای مشابه در گذشته و آنچه پس از آن رخ داد" }),
        note("روزهایی که شرایطشان (تغییر و نوسان اخیر، سطح قیمت نسبت به یک سال گذشته، دما و روند آن، زمان سال) به امروز نزدیک‌تر بود. شاهد تاریخی است، نه پیش‌بینی."),
        sum.n ? h("p", null, "در " + sum.n + " روز مشابه: ۲۰ روز بعد در ", num(fmt((sum.share_up_20d || 0) * 100) + "%"), " موارد قیمت بالاتر بود (تغییر میانه ", num(pct(sum.median_20d_pct), signCls(sum.median_20d_pct)), ").") : null,
        h("div", { class: "table-wrap" }, table([
          { t: "تاریخ", f: (r) => r.jalali },
          { t: "شباهت", f: (r) => num(fmt(r.similarity) + "%"), n: true },
          { t: "قیمت", f: (r) => num(fmt(r.price)), n: true },
          { t: "۱ روز بعد", f: (r) => num(pct(r.outcomes_pct["1d"]), signCls(r.outcomes_pct["1d"])), n: true },
          { t: "۵ روز بعد", f: (r) => num(pct(r.outcomes_pct["5d"]), signCls(r.outcomes_pct["5d"])), n: true },
          { t: "۲۰ روز بعد", f: (r) => num(pct(r.outcomes_pct["20d"]), signCls(r.outcomes_pct["20d"])), n: true },
        ], p.analogues || []))),
    ];
    queueMicrotask(() => {
      barChart(seasEl, (p.seasonal || []).map((x) => ({ label: MONTHS[x.month - 1], value: x.mean_deviation_pct, tip: [MONTHS[x.month - 1], "انحراف میانگین: " + pct(x.mean_deviation_pct), x.trading_days + " روز معاملاتی در " + x.years + " سال"] })), "الگوی فصلی");
      const order = [5, 6, 0, 1, 2, 3, 4];
      barChart(wdEl, (p.weekday || []).slice().sort((a, b) => order.indexOf(a.weekday) - order.indexOf(b.weekday)).map((x) => ({ label: WEEKDAYS[x.weekday], value: x.mean_change_pct, tip: [WEEKDAYS[x.weekday], "میانگین تغییر: " + pct(x.mean_change_pct), "سهم روزهای افزایشی: " + fmt(x.share_up * 100) + "%", x.n + " روز"] })), "اثر روز هفته");
    });
    return nodes;
  }

  function evidenceText(e) {
    const d = e.detail || {};
    switch (e.key) {
      case "outlook_next_month": return "پیش‌بینی " + monthLabel(String(d.month)) + ": " + pct(e.value) + " نسبت به میانگین ماه جاری";
      case "outlook_3_months": return "پیش‌بینی " + monthLabel(String(d.month)) + " (۳ ماه بعد): " + pct(e.value);
      case "seasonal_transition": return "در گذشته از " + MONTHS[d.from_month - 1] + " به " + MONTHS[d.to_month - 1] + "، قیمت به طور میانگین " + pct(e.value) + " تغییر کرده است (" + d.years_up + " از " + d.years + " سال افزایش)";
      case "analogues_20d": return "در " + LRI + Math.round(e.value || 0) + "%" + PDI + " از موقعیت‌های مشابه گذشته، قیمت ۲۰ روز بعد بالاتر بود (تغییر میانه " + pct(d.median_change_pct) + ")";
      case "short_term": return d.model === "naive" ? "کوتاه‌مدت: مدل «بدون تغییر» دقیق‌تر بود، پس رأی جهت‌دار نمی‌دهد" : "کوتاه‌مدت (۱۴ روز): " + pct(e.value) + " با مدل «" + (MODEL[d.model] || d.model) + "»";
      default: return e.key;
    }
  }
  async function viewRecs(s) {
    const r = await load("recs_" + s);
    if (r.status !== "ok") return [card(empty(reason(r.reason)))];
    const icon = r.signal === "upward_pressure" ? "↑" : r.signal === "downward_pressure" ? "↓" : "↔";
    return [
      card(h("div", { class: "note", text: "افق: ۱ تا ۳ ماه آینده · بر اساس داده‌های تا " + (r.as_of ? weekdayOf(r.as_of) + " " + jalaliOf(r.as_of) : "—") }),
        h("div", { class: "signal", text: icon + "  " + (SIGNAL[r.signal] || r.signal) }),
        r.agreement_pct != null ? h("p", { class: "note" }, "هم‌جهتی شواهد: ", num(fmt(r.agreement_pct) + "%"), " — سهم وزن شواهدی که با سیگنال هم‌جهت‌اند؛ معیار سازگاری شواهد است، نه احتمال وقوع.") : null,
        r.volatility_percentile != null ? h("p", { class: "note" }, "جایگاه نوسان فعلی در سابقه: صدک ", num(fmt(r.volatility_percentile))) : null),
      (r.caution || []).length ? h("div", { class: "card caution" }, h("h3", { text: "⚠ احتیاط" }), (r.caution || []).map((c) => h("p", { class: "note", text: "• " + (CAUTION[c] || c) }))) : null,
      card(h("h3", { text: "برداشت برای فعالان بازار" }), h("div", { class: "grid two" },
        h("div", null, h("strong", { text: "خریدار (مصرف‌کننده)" }), h("p", { class: "note", text: BUYER[r.signal] || "" })),
        h("div", null, h("strong", { text: "فروشنده (نیروگاه)" }), h("p", { class: "note", text: SELLER[r.signal] || "" })))),
      card(h("h3", { text: "چرا؟" }), note("وزن هر شاهد از سابقه‌ی خود آن می‌آید: دقت جهت در اعتبارسنجی برای مدل‌ها، و ثبات تاریخی برای الگوها."),
        (r.evidence || []).map((e) => h("div", { class: "ev" },
          h("div", { class: "dir " + (e.direction > 0 ? "up" : e.direction < 0 ? "down" : ""), text: e.direction > 0 ? "↑" : e.direction < 0 ? "↓" : "–" }),
          h("div", null, h("div", { text: evidenceText(e) }),
            h("div", { class: "meta" }, (e.kind === "model" ? "مدل" : "مشاهده‌شده") + " · " + (e.direction > 0 ? "افزایشی" : e.direction < 0 ? "کاهشی" : "بی‌جهت") + " · وزن ", num(fmt((e.strength || 0) * 100) + "%"), h("span", { class: "bar-bg" }, h("b", { style: "width:" + Math.round((e.strength || 0) * 100) + "%" }))))))),
      note("این ابزار تصمیم‌یار مبتنی بر شواهد تاریخی است، نه توصیه‌ی مالی. هیچ نتیجه‌ای تضمین‌شده نیست."),
    ];
  }

  // ------------------------------------------------------------ history
  let hType = "all", hDays = 90;
  async function renderHistory() {
    const hist = await load("history");
    const last = hist.end, first = (hist.daily && hist.daily.all && hist.daily.all[0] && hist.daily.all[0].day) || hist.start;
    const startEl = $("h-start"), endEl = $("h-end");
    if (!endEl.value) { endEl.value = last; endEl.max = last; endEl.min = first; startEl.min = first; startEl.max = last; }
    // hDays: a preset range back from the end date; 0 = all; null = dates picked by hand
    if (hDays) startEl.value = isoOf(new Date(dateOf(endEl.value || last).getTime() - hDays * 864e5));
    else if (hDays === 0) startEl.value = first;
    const a = startEl.value || first, b = endEl.value || last;
    const rows = (hist.rows || []).filter((r) => r.trade_date >= a && r.trade_date <= b && (hType === "all" || r.contract_type === hType))
      .sort((x, y) => (x.trade_date < y.trade_date ? 1 : x.trade_date > y.trade_date ? -1 : (x.symbol < y.symbol ? -1 : 1)));
    const days = new Set(rows.map((r) => r.trade_date));
    const value = rows.reduce((t, r) => t + (r.value || 0), 0), energy = rows.reduce((t, r) => t + (r.energy_kwh || 0), 0);
    const prices = rows.map((r) => r.price).filter((v) => v != null);
    fill($("h-kpis"),
      kpi("روزهای معاملاتی", num(fmt(days.size)), [num(fmt(rows.length)), " ردیف قرارداد-روز"]),
      kpi("میانگین وزنی بازه", num(energy ? fmt(value / energy) : "—"), "ریال/کیلووات‌ساعت"),
      kpi("دامنه‌ی قیمت روزانه", prices.length ? num(fmt(Math.min(...prices)) + " – " + fmt(Math.max(...prices))) : "—", "کمینه تا بیشینه‌ی میانگین قراردادها"),
      kpi("ارزش کل معاملات", num(compact(value)), "ریال"));
    const d = hist.daily || {};
    const mk = (list) => (list || []).filter((r) => r.day >= a && r.day <= b).map((r) => ({ iso: r.day, jalali: r.jalali, y: r.price }));
    const series = hType === "all"
      ? [{ name: "هفتگی", color: "var(--c1)", pts: mk(d.weekly) }, { name: "ماهانه", color: "var(--c2)", pts: mk(d.monthly) }]
      : [{ name: SERIES[hType], color: hType === "weekly" ? "var(--c1)" : "var(--c2)", pts: mk(d[hType]) }];
    fill($("h-legend"), series.map((x) => h("span", null, h("i", { style: "background:" + x.color }), x.name)));
    lineChart($("h-chart"), series, { label: "قیمت روزانه در بازه‌ی انتخاب‌شده" });
    fill($("h-table"), table(contractCols(true), rows));
  }

  // ------------------------------------------------------------ status
  const SRC_NAME = { tsetmc: "TSETMC (لحظه‌ای)", iee_new: "بورس انرژی ایران (سابقه)" };
  const SRC_DESC = { tsetmc: "تابلوی لحظه‌ای: معاملات امروز، دفتر سفارش و خلاصه‌ی بازار", iee_new: "سابقه‌ی نهایی همه‌ی قراردادها (با کمی تأخیر منتشر می‌شود)" };
  const STATUS = { healthy: ["سالم", "good"], degraded: ["ناپایدار", ""], down: ["از دسترس خارج", "bad"], stale: ["قدیمی", ""], unknown: ["نامشخص", ""] };
  async function renderStatus() {
    const st = await load("status");
    const ok = (st.provisional_days || []).length === 0 && (!st.agreement || st.agreement.mismatched === 0) && (st.sources || []).every((x) => x.status === "healthy");
    const ag = st.agreement || { items: [] };
    const RES = { matched: "یکسان", incomplete: "پیگیری ناقص", mismatched: "اختلاف" };
    fill($("status-body"),
      h("div", { class: "card", style: "border-color:" + (ok ? "var(--good)" : "var(--warn)") },
        h("strong", { class: ok ? "good" : "", text: ok ? "✓ همه‌چیز به‌روز است و دو منبع با هم سازگارند." : "برخی موارد نیاز به توجه دارند." }),
        h("p", { class: "note", text: "آخرین روز معاملاتی ذخیره‌شده: " + jalaliOf(st.latest_day) + " · آخرین روز نهایی (IEE): " + jalaliOf(st.latest_final_day) + " · زمان ثبت این وضعیت: " + tehranTime(st.server_time) })),
      h("div", { class: "grid kpis" },
        (st.sources || []).map((x) => {
          const [label, cls] = STATUS[x.status] || [x.status, ""];
          return h("div", { class: "card kpi" },
            h("div", { class: "card-head" }, h("strong", { text: SRC_NAME[x.source_id] || x.name }), h("span", { class: "badge " + (cls === "good" ? "final" : ""), text: "● " + label })),
            h("div", { class: "note", text: SRC_DESC[x.source_id] || "" }),
            h("div", { class: "s" }, "آخرین دریافت موفق: ", tehranTime(x.last_success_at)),
            h("div", { class: "s" }, "تناوب دریافت: هر ", num(fmt(x.poll_interval_seconds)), " ثانیه · زمان پاسخ: ", num(x.latency_ms != null ? (x.latency_ms / 1000).toFixed(1) + "s" : "—")));
        }),
        st.weather ? h("div", { class: "card kpi" },
          h("strong", { text: "دما (Open-Meteo)" }),
          h("div", { class: "note", text: "دمای روزانه‌ی کشور برای مدل پیش‌بینی" }),
          h("div", { class: "s" }, "آخرین دریافت: ", tehranTime(st.weather.last_fetched_at)),
          h("div", { class: "s", text: "آخرین روز مشاهده‌شده: " + jalaliOf(st.weather.last_observed_day) + " · پیش‌بینی تا: " + jalaliOf(st.weather.forecast_until) })) : null),
      card(h("h2", { text: "داده‌ی ذخیره‌شده" }), note("هر ردیف = معاملات یک قرارداد در یک روز. «منتظر نهایی» یعنی رقم از TSETMC آمده و هنوز در گزارش IEE منتشر نشده است."),
        h("div", { class: "table-wrap" }, table([
          { t: "نوع قرارداد", f: (r) => SERIES[r.k] || r.k },
          { t: "از", f: (r) => jalaliOf(r.first_day) },
          { t: "تا", f: (r) => jalaliOf(r.last_day) },
          { t: "روز معاملاتی", f: (r) => num(fmt(r.trading_days)), n: true },
          { t: "تعداد قرارداد", f: (r) => num(fmt(r.contracts)), n: true },
          { t: "آخرین روز نهایی", f: (r) => jalaliOf(r.last_final_day) },
          { t: "منتظر نهایی", f: (r) => num(fmt(r.provisional_rows)), n: true },
        ], Object.keys(st.coverage || {}).map((k) => ({ k, ...st.coverage[k] }))))),
      card(h("h2", { text: "مقایسه‌ی TSETMC با IEE" }),
        note("برای هر قرارداد-روز در " + (ag.days || 30) + " روز اخیر که هر دو منبع دارند: آخرین رقم لحظه‌ای TSETMC در برابر رقم نهایی IEE. عدد داخل پرانتز تعداد معاملات است."),
        h("p", { class: "note", text: "یکسان: " + (ag.matched || 0) + " · پیگیری ناقص: " + (ag.incomplete || 0) + " · اختلاف: " + (ag.mismatched || 0) }),
        h("div", { class: "table-wrap" }, table([
          { t: "تاریخ", f: (r) => r.jalali },
          { t: "قرارداد", f: (r) => r.contract_name },
          { t: "TSETMC", f: (r) => num(fmt(r.tsetmc_price) + " (" + r.tsetmc_trades + ")"), n: true },
          { t: "IEE", f: (r) => num(fmt(r.iee_price) + " (" + r.iee_trades + ")"), n: true },
          { t: "اختلاف قیمت", f: (r) => num(pct(r.diff_pct, 2)), n: true },
          { t: "نتیجه", f: (r) => RES[r.status] || r.status },
        ], ag.items || []))),
      card(h("h2", { text: "خطاهای اخیر" }),
        h("p", { class: "note", text: (st.cycles_24h || []).map((c) => (SRC_NAME[c.source_id] || c.source_id) + ": " + c.success + " موفق، " + c.error + " خطا (۲۴ ساعت)").join(" · ") }),
        (st.problems || []).length ? h("div", { class: "table-wrap" }, table([
          { t: "منبع", f: (r) => SRC_NAME[r.source_id] || r.source_id },
          { t: "زمان", f: (r) => tehranTime(r.at) },
          { t: "پیام", f: (r) => r.message || (r.http_status ? "HTTP " + r.http_status : "—") },
        ], st.problems)) : empty("خطایی ثبت نشده است.")));
  }

  // ------------------------------------------------------------ routing
  const PAGES = { market: renderMarket, analytics: renderAnalytics, history: renderHistory, status: renderStatus };
  const done = {};
  function route() {
    const id = (location.hash || "#market").slice(1);
    const page = PAGES[id] ? id : "market";
    document.querySelectorAll(".page").forEach((p) => (p.hidden = p.id !== page));
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("on", t.dataset.tab === page));
    hideTip();
    if (!done[page]) {
      done[page] = true;
      Promise.resolve(PAGES[page]()).catch((e) => failed(document.getElementById(page), e));
    } else {
      // charts drawn while hidden had no width
      document.querySelectorAll("#" + page + " .chart").forEach((c) => { const f = drawers.get(c); if (f) f(); });
    }
  }

  function wire() {
    $("series-seg").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-series]"); if (!b) return;
      anSeries = b.dataset.series; fcModel = null;
      $("series-seg").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      renderAnalytics();
    });
    $("an-tabs").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-an]"); if (!b) return;
      anTab = b.dataset.an;
      $("an-tabs").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      renderAnalytics();
    });
    $("h-type").addEventListener("change", (e) => { hType = e.target.value; renderHistory(); });
    $("h-range").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-days]"); if (!b) return;
      hDays = +b.dataset.days;
      $("h-range").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      renderHistory();
    });
    const custom = () => { hDays = null; $("h-range").querySelectorAll("button").forEach((x) => x.classList.remove("on")); renderHistory(); };
    $("h-start").addEventListener("change", custom);
    $("h-end").addEventListener("change", () => { if (hDays === null) custom(); else renderHistory(); });
    window.addEventListener("hashchange", route);
    window.addEventListener("scroll", hideTip, { passive: true });
  }

  async function start() {
    wire();
    try {
      const meta = await fetch("data/meta.json?t=" + Date.now(), { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error("meta.json: HTTP " + r.status); return r.json(); });
      VERSION = meta.generated_at || VERSION;
      $("updated").textContent = "آخرین به‌روزرسانی: " + tehranTime(meta.generated_at) + " (به وقت تهران) · آخرین روز معاملاتی: " + (meta.last_jalali || "—");
    } catch (e) {
      $("updated").textContent = "";
      const er = $("load-error"); er.hidden = false; er.textContent = "داده‌های داشبورد پیدا نشد. پوشه‌ی data کنار index.html آپلود شده است؟ (" + e.message + ")";
      return;
    }
    route();
  }
  start();
})();
