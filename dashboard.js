const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[c]));
const norm = s => String(s || "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");

const ST = {
  working:  { ar: "شغال",          c: "var(--working)" },
  break:    { ar: "في بريك",       c: "var(--break)" },
  late:     { ar: "متأخر",         c: "var(--late)" },
  starting: { ar: "على وشك البدء", c: "var(--starting)" },
  other:    { ar: "أخرى",          c: "var(--other)" }
};
const ORDER = ["working", "break", "late", "starting", "other"];
const VEH = { bike: "🚲 عجل", moto: "🏍️ ماكينة", tmart: "T_Mart", unknown: "غير معروف" };
const NOZONE = "(بدون زون)", NOSP = "(بدون نقطة بدء)";

/* ---------- قراءة بيانات الرايدر من رد Live ---------- */
function ms(v) {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(n) ? n : null;
}
function classify(r) {
  const test = t => {
    if (/(break|paused|pause|rest|استراحة|بريك)/.test(t)) return "break";
    if (/(late|متأخر)/.test(t)) return "late";
    if (/(starting|upcoming|about to start|not started|هيبدأ|لسه)/.test(t)) return "starting";
    if (/(working|active|on shift|online|in progress|شغال)/.test(t)) return "working";
    return "";
  };
  // الأول حقل status لوحده، وبعدين الـ metadata لو مفيش تطابق
  return test(norm(r?.status)) || test(norm(JSON.stringify(r?.status_metadata || {}))) || "other";
}
function spFrom(v) {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v).trim();
  if (typeof v === "object") return String(v.name ?? v.title ?? v.label ?? v.id ?? "").trim();
  return "";
}
function spName(r) {
  const keys = ["starting_point", "startingPoint", "start_point", "startPoint", "starting_point_name", "startingPointName", "start_point_name"];
  for (const k of keys) { const n = spFrom(r?.[k]); if (n) return n; }
  for (const k of Object.keys(r || {})) if (/start(ing)?[_ ]?point/i.test(k)) { const n = spFrom(r[k]); if (n) return n; }
  for (const k of Object.keys(r || {})) {
    const o = r[k];
    if (o && typeof o === "object" && !Array.isArray(o))
      for (const kk of Object.keys(o)) if (/start(ing)?[_ ]?point/i.test(kk)) { const n = spFrom(o[kk]); if (n) return n; }
  }
  return "";
}
// بيسطّح رد الرايدر لمسارات زي wallet.balance عشان نلاقي الحقول حتى لو متداخلة
function flatten(o, p = "", d = 0, out = []) {
  if (o === null || typeof o !== "object" || Array.isArray(o) || d >= 3) { out.push([p, o]); return out; }
  for (const k of Object.keys(o)) flatten(o[k], p ? p + "." + k : k, d + 1, out);
  return out;
}
const num = v => typeof v === "number" && Number.isFinite(v) ? v : (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : null);
const tm = n => /hybrid|هايبرد/i.test(n || "") ? "T_Mart" : n; // أي اسم فيه Hybrid يتعرض T_Mart

function pickWallet(flat) {
  const bad = /(id|uuid|version|count|status|type|currency|enabled)$/i;
  const rules = [
    p => /wallet/i.test(p) && /(balance|amount|credit|value|cash)/i.test(p),
    p => /balance|رصيد/i.test(p),
    p => /wallet|محفظ/i.test(p) && !bad.test(p),
    p => /cash/i.test(p) && !bad.test(p)
  ];
  for (const rule of rules) for (const [p, v] of flat) if (rule(p)) { const n = num(v); if (n != null) return { v: n, p }; }
  return null;
}
function pickOrders(flat) {
  const no = /(total|complet|done|deliver(ed)|cancel|reject|fail|history|today|lifetime)/i;
  const act = /(active|current|ongoing|in.?progress|assigned|open|pending)/i, ord = /(order|task|deliver|job|shipment)/i;
  const rules = [
    p => act.test(p) && ord.test(p),
    p => /(^|[._])(has|have|is)[_a-z]*(order|task|deliver)/i.test(p),
    p => /(orders?|tasks?|deliveries)(_?(count|number|num))?$/i.test(p)
  ];
  for (const rule of rules) for (const [p, v] of flat) {
    if (!rule(p) || no.test(p)) continue;
    if (/(id|uuid)$/i.test(p)) return { n: v == null || v === "" ? 0 : 1, p };
    if (v == null) return { n: 0, p };
    if (Array.isArray(v)) return { n: v.length, p };
    if (typeof v === "boolean") return { n: v ? 1 : 0, p };
    const n = num(v); if (n != null) return { n, p };
  }
  return null;
}

// لو Live بيبعت مدة التأخير بنفسه (باسم فيه late/delay ووحدة واضحة ثواني/دقايق) بنستخدمها
function pickLateMs(flat) {
  for (const [p, v] of flat) {
    const last = p.split(".").pop();
    if (!/(late|delay|overdue)/i.test(last) || /(is_?late|count|rate|percent|flag|reason|status)/i.test(last)) continue;
    const n = num(v); if (n == null || n <= 0) continue;
    if (/(ms|millis)/i.test(last)) return n;
    if (/sec/i.test(last)) return n * 1000;
    if (/min/i.test(last)) return n * 60000;
  }
  return null;
}

function vehicleType(r, flat) {
  const vt = norm(flat.filter(([p]) => /vehicle|transport/i.test(p)).map(([, v]) => v !== null && typeof v === "object" ? JSON.stringify(v) : String(v ?? "")).join(" "));
  if (/(hybrid|هايبرد|t ?mart)/i.test(vt)) return "tmart";
  if (/(^|[^a-z])bc([^a-z]|$)/i.test(String(r?.name || ""))) return "bike";
  const test = t => {
    if (/(moto|scooter|engine|ماكين|مكن|موتور|موتوسيكل|دراجة نارية)/i.test(t)) return "moto";
    if (/(bicycle|bike|cycle|pedal|عجل|دراجة)/i.test(t)) return "bike";
    return "";
  };
  let v = test(vt);
  if (!v) { try { v = test(norm(JSON.stringify(r))); } catch (e) {} }
  return v || "unknown";
}
function enrich(r) {
  const flat = flatten(r);
  const start = ms(r?.active_shift_started_at), end = ms(r?.active_shift_ended_at);
  const w = pickWallet(flat), o = pickOrders(flat);
  return {
    id: String(r?.employee_id ?? r?.id ?? ""),
    name: String(r?.name ?? ""),
    zone: r?.zone?.name || NOZONE,
    sp: tm(spName(r)) || NOSP,
    veh: vehicleType(r, flat),
    st: classify(r),
    raw: String(r?.status ?? "—"),
    start, end,
    dur: start && end && end > start ? end - start : null,
    brk: Number(r?.performance?.time_spent?.break_seconds) || 0,
    wal: w ? w.v : null,
    ord: o ? o.n : null,
    lateApi: pickLateMs(flat)
  };
}

/* ---------- الحالة والإعدادات ---------- */
const S = { rows: [], at: 0, left: 0, sort: { k: "name", dir: 1 }, f: { zone: "", veh: "", sp: "", st: "", ord: "", q: "" }, cfg: { refreshSec: 60, breakLimit: 60, cityId: 1 } };

async function loadCfg() {
  let s = {}; try { s = JSON.parse(localStorage.getItem("dashCfg") || "{}"); } catch (_) {}
  Object.assign(S.cfg, s.dashCfg || {});
  $("refreshSec").value = String(S.cfg.refreshSec);
  $("breakLimit").value = String(S.cfg.breakLimit);
  $("cityId").value = S.cfg.cityId;
}
const saveCfg = () => localStorage.setItem("dashCfg", JSON.stringify({dashCfg:S.cfg}));

/* ---------- تنسيق ---------- */
const fmtTime = t => t ? new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "—";
const fmtDur = t => { if (!t) return "—"; const m = Math.round(t / 60000); return `${Math.floor(m / 60)}س ${String(m % 60).padStart(2, "0")}د`; };
const fmtMin = s => s ? `${Math.round(s / 60)} د` : "—";
// مدة التأخير: من حقل Live لو موجود، وإلا من الوقت الحالي ناقص بداية الشيفت
const lateMs = r => r.st !== "late" ? null : (r.lateApi ?? (r.start && Date.now() > r.start ? Date.now() - r.start : null));
const fmtLate = r => {
  const t = lateMs(r); if (t == null) return `<span class="muted">—</span>`;
  const m = Math.max(1, Math.round(t / 60000));
  return `<span class="late-t">${m < 60 ? m + " دقيقة" : Math.floor(m / 60) + "س " + String(m % 60).padStart(2, "0") + "د"}</span>`;
};
const fmtWal = n => n == null ? "—" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ordBadge = r => r.ord == null ? `<span class="muted">—</span>`
  : r.ord > 0 ? `<span class="badge" style="--c:var(--starting)">معاه أوردرات${r.ord > 1 ? " (" + r.ord + ")" : ""}</span>`
  : `<span class="badge" style="--c:var(--other)">من غير أوردرات</span>`;
const pct = (n, t) => t ? (n / t * 100).toFixed(1) + "%" : "0%";

/* ---------- الفلاتر ---------- */
// الفلاتر العامة (زون / مركبة / نقطة بدء) بتأثر على كل الداش بورد
const scoped = (skipZone = false) => S.rows.filter(r =>
  (skipZone || !S.f.zone || r.zone === S.f.zone) &&
  (!S.f.veh || r.veh === S.f.veh) &&
  (!S.f.sp || r.sp === S.f.sp));

function counts(rows) {
  const c = { total: rows.length, working: 0, break: 0, late: 0, starting: 0, other: 0 };
  rows.forEach(r => c[r.st]++);
  return c;
}

/* ---------- الرسم ---------- */
function renderHero(rows) {
  const c = counts(rows);
  $("kTotal").textContent = c.total;
  $("bar").innerHTML = ORDER.map(k => c[k] ? `<i style="flex-grow:${c[k]};background:${ST[k].c}" title="${ST[k].ar}: ${c[k]}"></i>` : "").join("");
  $("legend").innerHTML = ORDER.map(k => `
    <button class="leg ${S.f.st === k ? "on" : ""}${k === "late" && c.late ? " is-late" : ""}" data-st="${k}" style="--c:${ST[k].c}">
      <span class="n">${c[k]}<small>${pct(c[k], c.total)}</small></span>
      <span class="l">${ST[k].ar}</span>
    </button>`).join("");
}

function renderZones() {
  const by = {};
  scoped(true).forEach(r => { (by[r.zone] ||= []).push(r); });
  const list = Object.entries(by).map(([z, rows]) => ({ z, c: counts(rows) })).sort((a, b) => b.c.total - a.c.total);
  $("zonesTbl").tBodies[0].innerHTML = list.length ? list.map(({ z, c }) => `
    <tr data-zone="${esc(z)}" class="${S.f.zone === z ? "sel" : ""}" tabindex="0">
      <td>${esc(z)}</td><td><b>${c.total}</b></td><td>${c.working}</td>
      <td class="${c.break ? "num-break" : ""}">${c.break}</td><td class="${c.late ? "num-late" : ""}">${c.late}</td>
      <td>${c.starting}</td><td>${c.other}</td>
      <td><div class="pct"><i style="width:${c.total ? c.working / c.total * 90 : 0}px"></i><span>${pct(c.working, c.total)}</span></div></td>
    </tr>`).join("") : `<tr><td colspan="8" class="muted">مفيش بيانات</td></tr>`;
}

function renderSide(rows) {
  const limit = S.cfg.breakLimit * 60;
  const over = rows.filter(r => r.brk > limit);
  $("kOver").textContent = over.length;
  $("overNote").textContent = `رايدرز إجمالي بريكاتهم أكتر من ${S.cfg.breakLimit} دقيقة في الشيفت الحالي.`;

  const oc = { yes: 0, no: 0, unk: 0 };
  rows.forEach(r => r.ord == null ? oc.unk++ : r.ord > 0 ? oc.yes++ : oc.no++);
  $("ordList").innerHTML = `<li><span>معاه أوردرات</span><b>${oc.yes}</b></li><li><span>من غير أوردرات</span><b>${oc.no}</b></li>`
    + (oc.unk ? `<li class="muted"><span>غير معروف (الحقل مش موجود)</span><b>${oc.unk}</b></li>` : "");

  const list = (map, key) => Object.entries(map).sort((a, b) => b[1] - a[1])
    .map(([n, v]) => `<li ${key ? `class="pick" data-${key}="${esc(n)}"` : ""}><span>${esc(n)}</span><b>${v}</b></li>`).join("");
  const tally = fn => rows.reduce((m, r) => { const k = fn(r); m[k] = (m[k] || 0) + 1; return m; }, {});

  const veh = tally(r => VEH[r.veh]);
  $("vehList").innerHTML = list(veh) || `<li class="muted">—</li>`;

  const sp = tally(r => r.sp);
  const onlyNone = Object.keys(sp).length === 1 && sp[NOSP];
  $("spList").innerHTML = onlyNone
    ? `<li class="muted">حقل نقطة البدء مش موجود في بيانات Live (راجع الاسم الحقيقي من تاب Network)</li>`
    : list(sp, "sp");

  $("rawList").innerHTML = list(tally(r => r.raw));
}

const ordOk = r => !S.f.ord || (S.f.ord === "yes" ? r.ord > 0 : r.ord === 0);
function ridersView() {
  const q = norm(S.f.q), { k, dir } = S.sort;
  let rows = scoped().filter(r => (!S.f.st || r.st === S.f.st) && ordOk(r) && (!q || norm(r.name).includes(q) || r.id.includes(q)));
  const val = r => ({ id: Number(r.id) || r.id, name: r.name, zone: r.zone, sp: r.sp, veh: r.veh, st: ORDER.indexOf(r.st), start: r.start ?? 0, end: r.end ?? 0, dur: r.dur ?? 0, brk: r.brk, ord: r.ord ?? -1, wal: r.wal ?? -Infinity, late: lateMs(r) ?? -1 }[k]);
  rows.sort((a, b) => { const x = val(a), y = val(b); return (x > y ? 1 : x < y ? -1 : 0) * dir; });
  return rows;
}
function renderRiders() {
  const rows = ridersView(), limit = S.cfg.breakLimit * 60, MAX = 1000;
  $("rowsCount").textContent = `${rows.length} رايدر` + (rows.length > MAX ? ` (معروض أول ${MAX})` : "");
  $("ridersTbl").tBodies[0].innerHTML = rows.slice(0, MAX).map(r => `
    <tr class="${r.st === "late" ? "row-late" : ""}"><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td>${esc(r.zone)}</td><td>${esc(r.sp)}</td>
    <td>${VEH[r.veh]}</td><td><span class="badge ${r.st === "late" ? "b-late" : ""}" style="--c:${ST[r.st].c}" title="${esc(r.raw)}">${ST[r.st].ar}</span></td><td>${fmtLate(r)}</td>
    <td>${fmtTime(r.start)}</td><td>${fmtTime(r.end)}</td><td>${fmtDur(r.dur)}</td>
    <td class="${r.brk > limit ? "over" : ""}">${fmtMin(r.brk)}</td><td>${ordBadge(r)}</td><td class="${r.wal < 0 ? "over" : ""}">${fmtWal(r.wal)}</td></tr>`).join("") || `<tr><td colspan="13" class="muted">مفيش رايدرز بالفلاتر دي</td></tr>`;
  document.querySelectorAll("#ridersTbl th").forEach(th => {
    th.classList.toggle("s-asc", th.dataset.k === S.sort.k && S.sort.dir === 1);
    th.classList.toggle("s-desc", th.dataset.k === S.sort.k && S.sort.dir === -1);
  });
}

function fillSelect(el, first, values, cur) {
  el.innerHTML = `<option value="">${first}</option>` + values.map(v => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(v)}</option>`).join("");
}
function renderFilters() {
  const uniq = k => [...new Set(S.rows.map(r => r[k]))].sort((a, b) => a.localeCompare(b, "ar"));
  fillSelect($("fZone"), "كل الزونات", uniq("zone"), S.f.zone);
  fillSelect($("fSp"), "كل نقاط البدء", uniq("sp"), S.f.sp);
  $("fVeh").value = S.f.veh; $("fSt").value = S.f.st; $("fOrd").value = S.f.ord;
}
function renderAll() {
  const rows = scoped();
  renderHero(rows); renderZones(); renderSide(rows); renderRiders();
  $("fZone").value = S.f.zone; $("fSp").value = S.f.sp; $("fVeh").value = S.f.veh; $("fSt").value = S.f.st; $("fOrd").value = S.f.ord;
}

/* ---------- جلب البيانات ---------- */
function banner(msg, withLive) {
  const b = $("banner");
  b.hidden = !msg;
  b.innerHTML = msg ? `<span>${esc(msg)}</span>${withLive ? `<button class="ghost" id="bnLive">فتح اللايف</button>` : ""}` : "";
}
let busy = false;
async function fetchLive(city) {
  const endpoint = localStorage.getItem("liveEndpoint");
  if (!endpoint) throw new Error("مصدر البيانات غير مربوط بعد. اضغط ربط مصدر البيانات بعد تجهيز السيرفر المؤمّن.");
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("رابط السيرفر يجب أن يكون HTTPS بدون بيانات سرية.");
  url.searchParams.set("city", String(city));
  const response = await fetch(url, {credentials:"include",cache:"no-store",headers:{accept:"application/json"}});
  if (!response.ok) throw new Error("تعذر الاتصال بمصدر البيانات: " + response.status);
  const data = await response.json();
  if (data.ok !== true || !Array.isArray(data.riders) || !Number.isFinite(data.at)) throw new Error("رد مصدر البيانات غير صالح.");
  return data;
}
$("connect").onclick = () => {
  const v = prompt("رابط API المؤمّن (HTTPS) — بدون توكن أو باسورد", localStorage.getItem("liveEndpoint") || "");
  if (v === null) return;
  if (!v.trim()) { localStorage.removeItem("liveEndpoint"); S.rows=[]; S.raw=[]; S.at=0; renderFilters(); renderAll(); refresh(); return; }
  try { const u=new URL(v.trim()); if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash) throw Error(); localStorage.setItem("liveEndpoint",u.href); S.rows=[]; S.raw=[]; S.at=0; renderFilters(); renderAll(); refresh(); } catch (_) { alert("أدخل رابط HTTPS بدون بيانات سرية."); }
};
async function refresh() {
  if (busy) return; busy = true;
  $("refresh").disabled = true; $("stamp").textContent = "جاري التحديث...";
  try {
    const r = await fetchLive(S.cfg.cityId);
    if (!r?.ok) {
      const noTab = r?.error === "NO_LIVE_TAB";
      banner(noTab ? "مفيش تاب لايف مفتوح. افتح اللايف وسجّل دخول في نفس Chrome Profile وارجع هنا." : "فشل الجلب: " + (r?.error || ""), noTab);
      $("stamp").textContent = S.at ? "آخر تحديث ناجح " + new Date(S.at).toLocaleTimeString("en-GB") : "لسه ما اتحدثتش";
    } else {
      banner("");
      S.raw = r.riders; S.rows = r.riders.map(enrich); S.at = r.at;
      $("stamp").textContent = "آخر تحديث " + new Date(S.at).toLocaleTimeString("en-GB");
      renderFilters(); renderAll();
    }
  } catch (e) { banner("خطأ: " + e.message); $("stamp").textContent = S.at ? "آخر تحديث ناجح " + new Date(S.at).toLocaleTimeString("en-GB") : "غير متصل بمصدر البيانات"; }
  busy = false; $("refresh").disabled = false; S.left = S.cfg.refreshSec;
}
setInterval(() => {
  if (!S.cfg.refreshSec || busy) return;
  if (--S.left <= 0) refresh();
}, 1000);

/* ---------- تصدير CSV ---------- */
function exportCsv() {
  const head = ["ID", "الاسم", "الزون", "نقطة البدء", "المركبة", "الحالة", "الحالة الأصلية", "بداية الشيفت", "نهاية الشيفت", "المدة (ساعة)", "إجمالي البريك (دقيقة)", "الأوردرات", "رصيد المحفظة", "مدة التأخير (دقيقة)"];
  const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = ridersView().map(r => [r.id, r.name, r.zone, r.sp, VEH[r.veh], ST[r.st].ar, r.raw,
    r.start ? new Date(r.start).toLocaleString("en-GB") : "", r.end ? new Date(r.end).toLocaleString("en-GB") : "",
    r.dur ? (r.dur / 3600000).toFixed(2) : "", Math.round(r.brk / 60), r.ord ?? "", r.wal ?? "", lateMs(r) != null ? Math.round(lateMs(r) / 60000) : ""].map(q).join(","));
  const blob = new Blob(["\ufeff" + [head.map(q).join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `live-riders-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`;
  a.click(); URL.revokeObjectURL(a.href);
}

/* ---------- فحص الحقول (عشان نظبط أسماء الحقول) ---------- */
function inspect() {
  const r = S.raw?.[0];
  if (!r) return;
  const flat = flatten(r), w = pickWallet(flat), o = pickOrders(flat);
  const vp = flat.filter(([p]) => /vehicle|transport/i.test(p)).map(([p, v]) => `${p} = ${JSON.stringify(v)}`);
  $("dlgPre").textContent = [
    `المحفظة: ${w ? w.p + " = " + w.v : "مش لاقي حقل مناسب"}`,
    `الأوردرات: ${o ? o.p + " ← " + o.n : "مش لاقي حقل مناسب"}`,
    `نوع المركبة: ${vp.join(" | ") || "مش لاقي حقل مناسب"}`,
    `نقطة البدء: ${spName(r) || "مش لاقي حقل مناسب"}`,
    `مدة التأخير: ${pickLateMs(flat) != null ? "من حقل في Live" : "محسوبة (الوقت الحالي - بداية الشيفت) لأن Live مش بيبعتها بوحدة واضحة"}`,
    "", "---- كل حقول أول رايدر ----",
    ...flat.map(([p, v]) => `${p} = ${String(JSON.stringify(v)).slice(0, 120)}`)
  ].join("\n");
  $("dlg").showModal();
}
$("inspect").hidden = true;
$("dlgClose").onclick = () => $("dlg").close();
$("dlgCopy").onclick = () => navigator.clipboard.writeText($("dlgPre").textContent);

/* ---------- الأحداث ---------- */
// تحديث عدّاد التأخير كل 30 ثانية من غير ما نكلّم Live
setInterval(() => { if (S.rows.some(r => r.st === "late")) renderRiders(); }, 30000);
$("refresh").onclick = refresh;
$("openLive").onclick = () => window.open("https://eg.me.logisticsbackoffice.com/dashboard/rooster/live-3pl", "_blank", "noopener,noreferrer");
$("exportCsv").onclick = exportCsv;
$("banner").onclick = e => { if (e.target.id === "bnLive") window.open("https://eg.me.logisticsbackoffice.com/dashboard/rooster/live-3pl", "_blank", "noopener,noreferrer"); };
$("refreshSec").onchange = () => { S.cfg.refreshSec = Number($("refreshSec").value); S.left = S.cfg.refreshSec; saveCfg(); };
$("breakLimit").onchange = () => { S.cfg.breakLimit = Number($("breakLimit").value); saveCfg(); renderAll(); };
$("cityId").onchange = () => { S.cfg.cityId = Math.max(1, Number($("cityId").value) || 1); saveCfg(); refresh(); };
$("q").oninput = e => { S.f.q = e.target.value; renderRiders(); };
for (const [id, k] of [["fZone", "zone"], ["fVeh", "veh"], ["fSp", "sp"], ["fSt", "st"], ["fOrd", "ord"]])
  $(id).onchange = e => { S.f[k] = e.target.value; renderAll(); };
$("resetF").onclick = () => { S.f = { zone: "", veh: "", sp: "", st: "", ord: "", q: "" }; $("q").value = ""; renderAll(); };
$("legend").onclick = e => { const b = e.target.closest("[data-st]"); if (!b) return; S.f.st = S.f.st === b.dataset.st ? "" : b.dataset.st; renderAll(); };
const pickZone = tr => { const z = tr?.dataset.zone; if (z == null) return; S.f.zone = S.f.zone === z ? "" : z; renderAll(); };
$("zonesTbl").onclick = e => pickZone(e.target.closest("tr"));
$("zonesTbl").onkeydown = e => { if (e.key === "Enter") pickZone(e.target.closest("tr")); };
$("spList").onclick = e => { const n = e.target.closest("[data-sp]")?.dataset.sp; if (n == null || n === NOSP) return; S.f.sp = S.f.sp === n ? "" : n; renderAll(); };
$("ridersTbl").tHead.onclick = e => {
  const k = e.target.closest("th")?.dataset.k; if (!k) return;
  S.sort = { k, dir: S.sort.k === k ? -S.sort.dir : 1 }; renderRiders();
};

(async () => { await loadCfg(); refresh(); })();
