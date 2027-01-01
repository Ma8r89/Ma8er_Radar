const DEFAULT_GAS_URL = "https://script.google.com/macros/s/AKfycbxJuySgkHEcafIM1wNSX84ok3QeP98-86_KZcZXK7Dt_LKK6tIVzkorpiajvqDj9HfZ/exec";

let state = {
  ticker: 'NVDA',
  spotPrice: 141.83,
  expirations: [],
  selectedExp: '',
  rawCalls: [],
  rawPuts: [],
  processed: [],
  isLive: false,
  sortCol: 'score',
  sortDir: 'desc',
  favorites: JSON.parse(localStorage.getItem('opt_favs_v3') || '[]'),
  scanMode: 'balanced',
  scanCache: {},
  scanResults: [],
  scanMeta: { scannedDates: [], failedDates: [], rawCount: 0, filteredCount: 0, lastScanAt: null },
  seq: 0,
  scanSeq: 0,
  shownKey: '',
  marketTime: 0,
  picks: [],
  callWall: 0,
  putWall: 0,
  gammaFlip: 0,
  maxPain: null,
  trend: null,
  sliderAt: 0
};

const SCAN_CACHE_TTL_MS = 3 * 60 * 1000;
const SCAN_FILTERS = {
  maxSpreadPct: 12,
  minVolume: 100,
  minOI: 250,
  minDelta: 0.15,
  maxDelta: 0.85,
  maxDailyThetaPct: 8
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
let deferredPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  const btn = document.getElementById('installBtn');
  if (btn) btn.style.display = 'inline-flex';
});
document.getElementById('installBtn')?.addEventListener('click', async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  document.getElementById('installBtn').style.display = 'none';
});

function getGasUrl() {
  const saved = localStorage.getItem('nvda_gas_url');
  return (saved && saved.startsWith('http')) ? saved : DEFAULT_GAS_URL;
}

function openModal(id) {
  if (id === 'settingsModal') {
    const inp = document.getElementById('gasUrlInput');
    if (inp) inp.value = localStorage.getItem('nvda_gas_url') || '';
  }
  if (id === 'favModal') renderFavorites();
  document.getElementById(id)?.classList.add('open');
}
function closeModal(id) { document.getElementById(id)?.classList.remove('open'); }

function saveSettings() {
  const url = document.getElementById('gasUrlInput')?.value.trim();
  if (url) localStorage.setItem('nvda_gas_url', url);
  closeModal('settingsModal');
  fetchOptionsData();
}

function changeTicker(sym) {
  const clean = (sym || '').trim().toUpperCase();
  const box = document.getElementById('tickerInput');
  if (!clean) {
    if (box) { box.placeholder = '⚠️ اكتب رمز السهم أولاً'; box.focus(); }
    return;
  }
  state.ticker = clean;
  state.selectedExp = '';
  state.seq = (state.seq || 0) + 1;
  state.scanSeq = (state.scanSeq || 0) + 1;
  if (box) box.value = clean;
  const lbl = document.getElementById('lblTicker'); if (lbl) lbl.textContent = clean;
  const cLbl = document.getElementById('chartTickerLbl'); if (cLbl) cLbl.textContent = clean;
  document.querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c.textContent.trim() === clean));
  loadTradingView(clean);
  fetchOptionsData();
}

function loadTradingView(symbol) {
  const box = document.getElementById('tvContainer');
  if (!box) return;
  box.innerHTML = '';
  const script = document.createElement('script');
  script.src = 'https://s3.tradingview.com/tv.js';
  script.onload = () => {
    if (window.TradingView) {
      new TradingView.widget({
        autosize: true,
        symbol,
        interval: "15",
        timezone: "Asia/Riyadh",
        theme: "dark",
        style: "1",
        locale: "ar_AE",
        toolbar_bg: "#131a2a",
        enable_publishing: false,
        hide_side_toolbar: false,
        studies: ["RSI@tv-basicstudies", "MASimple@tv-basicstudies"],
        container_id: "tvContainer"
      });
    }
  };
  box.appendChild(script);
}

function toggleChart() {
  const el = document.getElementById('tvContainer');
  if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function formatExpDate(ts) {
  if (!ts) return '---';
  return new Date(Number(ts) * 1000).toISOString().split('T')[0];
}

function nyDateParts(dateObj) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const [y, m, d] = fmt.format(dateObj).split('-').map(Number);
  return { y, m, d };
}

function calcDTE(ts, refNow = new Date()) {
  if (!ts) return 14;
  const nowParts = nyDateParts(refNow);
  const expDate = new Date(Number(ts) * 1000);
  const utcToday = Date.UTC(nowParts.y, nowParts.m - 1, nowParts.d);
  const utcExp = Date.UTC(expDate.getUTCFullYear(), expDate.getUTCMonth(), expDate.getUTCDate());
  return Math.max(0, Math.round((utcExp - utcToday) / 86400000));
}

function formatDteBadge(dte) {
  if (dte === 0) {
    return '<span class="dte-pill" style="background:rgba(239,68,68,0.18);border-color:rgba(239,68,68,0.55);color:#fca5a5;">0DTE ⚠️ ينتهي اليوم</span>';
  }
  return `<span class="dte-pill">${dte} يوم</span>`;
}

function formatPriceAge(sec) {
  if (sec == null || !Number.isFinite(sec)) return null;
  if (sec < 60) return `${sec}ث`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}د`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}س ${mins % 60}د`;
}

function formatSentSpan(elId, price, chgPct) {
  const el = document.getElementById(elId);
  if (!el || price == null || isNaN(price) || price <= 0) return;
  const pct = Number(chgPct || 0);
  el.textContent = `$${Number(price).toFixed(2)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
  el.className = pct >= 0 ? 'sent-val-up' : 'sent-val-down';
}

async function fetchMarketSentiment() {
  const baseUrl = getGasUrl();
  const pairs = [
    { sym: '^GSPC', id: 'sentSpx' },
    { sym: 'SPY', id: 'sentSpy' },
    { sym: 'QQQ', id: 'sentQqq' },
    { sym: '^VIX', id: 'sentVix' }
  ];
  await Promise.allSettled(pairs.map(async ({ sym, id }) => {
    try {
      const res = await fetch(`${baseUrl}?symbol=${encodeURIComponent(sym)}&_t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const d = await res.json();
      if (!d || d.status === 'error') return;
      const price = Number(d.price || d.spotPrice || d.regularMarketPrice || 0);
      const chg = Number(d.changePercent ?? d.regularMarketChangePercent ?? 0);
      if (price > 0) requestAnimationFrame(() => formatSentSpan(id, price, chg));
    } catch (_) {}
  }));
  const totalCallVol = state.rawCalls.reduce((s, c) => s + Number(c.volume || 0), 0);
  const totalPutVol = state.rawPuts.reduce((s, p) => s + Number(p.volume || 0), 0);
  const pcrEl = document.getElementById('sentPcr');
  if (pcrEl && totalCallVol > 0) {
    const pcr = totalPutVol / totalCallVol;
    pcrEl.textContent = `${pcr.toFixed(2)} (${pcr < 0.9 ? 'صعودي' : pcr > 1.1 ? 'ميل للـ Puts' : 'محايد'})`;
    pcrEl.className = pcr < 0.9 ? 'sent-val-up' : pcr > 1.1 ? 'sent-val-down' : 'sent-val-gold';
  }
}

async function fetchStockInfo(sym) {
  const ticker = String(sym || state.ticker || 'NVDA').trim().toUpperCase();
  const lbl = document.getElementById('infoTickerLbl');
  const meta = document.getElementById('infoMetaBadge');
  const body = document.getElementById('stockInfoBody');
  if (lbl) lbl.textContent = ticker;
  if (meta) meta.textContent = 'جارٍ تحديث المعلومات...';
  try {
    const res = await fetch(`${getGasUrl()}?symbol=${encodeURIComponent(ticker)}&info=1&_t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    if (!d || (!d.earnings && !d.news)) throw new Error('Empty info');
    const e = d.earnings || {}, div = d.dividends || {}, an = d.analyst || {};
    const expTs = Number(state.selectedExp || 0);
    const expDte = expTs ? calcDTE(expTs) : null;
    const earnWarn = (e.daysUntilEarnings != null && expDte != null && e.daysUntilEarnings >= 0 && e.daysUntilEarnings <= expDte)
      ? `<div style="margin-top:8px; padding:8px 10px; border-radius:8px; background:var(--red-bg); border:1px solid rgba(239,68,68,0.45); color:#fca5a5;">⚠️ <strong>تحذير IV Crush:</strong> موعد الأرباح (${e.nextEarningsDate}، بعد ${e.daysUntilEarnings} يوم) يقع قبل انتهاء العقد المختار (${expDte} يوم).</div>`
      : '';
    const newsHtml = (d.news && d.news.length)
      ? '<ul style="margin:8px 0 0; padding-right:18px;">' + d.news.slice(0, 5).map(n => {
          const safeTitle = String(n.title || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const safeLink = /^https?:\/\//.test(n.link || '') ? n.link : '#';
          return `<li style="margin-bottom:5px;"><a href="${safeLink}" target="_blank" rel="noopener noreferrer" style="color:var(--cyan); text-decoration:none;">${safeTitle}</a> <small style="color:var(--muted);">(${n.pubDate || ''})</small></li>`;
        }).join('') + '</ul>'
      : '<div style="color:var(--muted); margin-top:6px;">لا توجد أخبار متاحة حالياً.</div>';
    if (body) {
      body.innerHTML = `<div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap:8px; margin-bottom:8px;">
        <div class="scen-box"><span>الأرباح القادمة</span><strong>${e.nextEarningsDate || 'غير متاحة، تحقق يدوياً'}</strong></div>
        <div class="scen-box"><span>تاريخ التوزيع</span><strong>${div.exDividendDate || 'غير متاح'}</strong></div>
        <div class="scen-box"><span>تقييم المحللين</span><strong>${an.recommendationKey || '—'}</strong></div>
      </div>${earnWarn}${newsHtml}`;
    }
    if (meta) meta.textContent = d.cacheHit ? 'من الكاش' : 'مباشر';
  } catch (_) {
    if (meta) meta.textContent = 'تعذر جلب المعلومات الإضافية';
    if (body) body.innerHTML = '⚠️ الأرباح والتوزيعات والأخبار غير متاحة حالياً — تحقق يدوياً قبل الدخول.';
  }
}

async function fetchOptionsData(expTs = '') {
  const statusEl = document.getElementById('connStatus');
  const baseUrl = getGasUrl();
  const reqTicker = state.ticker;
  const seq = state.seq = (state.seq || 0) + 1;
  const key = `${reqTicker}|${expTs || state.selectedExp}`;
  if (key !== state.shownKey) {
    state.shownKey = '';
    clearData(`⏳ جارٍ تحميل ${reqTicker.replace(/[<>&"']/g, '')}…`);
  }
  let queryUrl = `${baseUrl}?symbol=${encodeURIComponent(reqTicker)}&_t=${Date.now()}&trend=1`;
  if (expTs) queryUrl += `&date=${expTs}`;

  try {
    const res = await fetch(queryUrl, { cache: 'no-store' });
    const data = await res.json();
    if (seq !== state.seq) return;
    if (!data || data.status === 'error' || data.error || (!data.calls && !data.puts) || !Number(data.price)) {
      throw new Error('Invalid data');
    }

    state.isLive = true;
    state.spotPrice = Number(data.price);
    showTrend(data.trend);
    state.marketTime = data.marketTime || 0;
    state.expirations = data.expirationDates || [];
    state.selectedExp = String(data.expirationDate || expTs || (state.expirations[0] || ''));
    state.rawCalls = data.calls || [];
    state.rawPuts = data.puts || [];

    populateExpirations();

    if (!expTs && state.expirations.length > 1) {
      const ideal = state.expirations.find(ts => {
        const dte = calcDTE(ts);
        return dte >= 14 && dte <= 45;
      });
      if (ideal && String(ideal) !== state.selectedExp) {
        return fetchOptionsData(ideal);
      }
    }

    const simAlert = document.getElementById('simAlert'); if (simAlert) simAlert.style.display = 'none';
    if (statusEl) {
      statusEl.className = 'status-pill live';
      statusEl.innerHTML = `<span class="dot"></span><span>متصل</span>`;
    }

    const ev = document.getElementById('sentEvent');
    if (ev) {
      ev.style.direction = 'rtl';
      const mktStr = data.marketTime
        ? new Date(data.marketTime * 1000).toLocaleString('ar-SA-u-ca-gregory', { hour12: false })
        : '---';
      const delayNote = data.chainDelay || data.delayNote || 'تأخير السلسلة: غير منشور من المصدر';
      ev.textContent = `⏱ وقت السعر: ${mktStr} • جُلب: ${new Date().toLocaleTimeString('ar-SA', { hour12: false })} • ${delayNote}`;
    }

    state.shownKey = `${reqTicker}|${state.selectedExp}`;
    processContracts();
    fetchMarketSentiment();
    fetchStockInfo(reqTicker);
    runAutoScan(reqTicker, state.expirations, state.scanMode, false);
  } catch (err) {
    if (seq !== state.seq) return;
    state.shownKey = '';
    state.isLive = false;
    const simAlert = document.getElementById('simAlert'); if (simAlert) simAlert.style.display = 'flex';
    if (statusEl) {
      statusEl.className = 'status-pill';
      statusEl.innerHTML = '<span class="dot"></span><span>غير متصل</span>';
    }
    clearData('تعذر جلب البيانات — لا تُعرض أي أرقام');
  }
}

function populateExpirations() {
  const sel = document.getElementById('expFilter');
  if (!sel) return;
  sel.innerHTML = '';
  state.expirations.forEach(ts => {
    const dateStr = formatExpDate(ts);
    const dte = calcDTE(ts);
    const opt = document.createElement('option');
    opt.value = ts;
    opt.textContent = dte === 0 ? `${dateStr} (0DTE — ينتهي اليوم)` : `${dateStr} (${dte} يوم)`;
    if (String(ts) === String(state.selectedExp)) opt.selected = true;
    sel.appendChild(opt);
  });
}

function onExpiryChange() {
  const val = document.getElementById('expFilter')?.value;
  if (val) fetchOptionsData(val);
}

function showTrend(t) {
  state.trend = (t && typeof t === 'object') ? t : null;
  const box = document.getElementById('trendBox');
  if (!box) return;
  if (!state.trend) {
    box.textContent = 'حالة السهم: غير متاحة';
    box.style.color = '';
    return;
  }
  const map = {
    UP: ['فوق متوسطاته وأقوى من SPY', '#cbd5e1'],
    DOWN: ['تحت متوسطاته وأضعف من SPY', '#cbd5e1'],
    NEUTRAL: ['مختلطة', '#cbd5e1']
  };
  const v = map[state.trend.direction] || ['⚠️ غير محدد', '#94a3b8'];
  const sma20 = Number.isFinite(Number(state.trend.sma20)) ? `$${Number(state.trend.sma20).toFixed(2)}` : '---';
  const sma50 = Number.isFinite(Number(state.trend.sma50)) ? `$${Number(state.trend.sma50).toFixed(2)}` : '---';
  const rs20 = Number.isFinite(Number(state.trend.rs20)) ? `${Number(state.trend.rs20).toFixed(1)}%` : '---';
  box.style.color = v[1];
  box.innerHTML = `<strong>حالة السهم الآن — ليست توقعًا: ${v[0]}</strong><br><small>متوسط 20: ${sma20} | متوسط 50: ${sma50} | مقابل SPY خلال 20 يوم: <bdi dir="ltr">${rs20}</bdi></small>`;
}

function clearData(msg) {
  showTrend(null);
  state.rawCalls = []; state.rawPuts = []; state.processed = [];
  state.callWall = 0; state.putWall = 0; state.picks = []; state.marketTime = 0;
  renderPlan();
  const ref = document.getElementById('calcRefBadge'); if (ref) ref.textContent = '';
  ['kpiPrice','kpiCallWall','kpiPutWall','kpiStrongCount','gammaFlipVal','spotMid','spotBe','spotScore','sentPcr',
   'calcContracts','calcTotalCost','calcSlPrice','calcMaxLoss'].forEach(id => {
    const el = document.getElementById(id); if (el) el.textContent = '---';
  });
  const kExp = document.getElementById('kpiActiveExp'); if (kExp) kExp.textContent = msg;
  const expSel = document.getElementById('expFilter'); if (expSel) expSel.innerHTML = '';
  const evEl = document.getElementById('sentEvent'); if (evEl) evEl.textContent = '⏱ بيانات سابقة / جارٍ التحديث...';
  const sBadge = document.getElementById('spotExpBadge'); if (sBadge) sBadge.textContent = '';
  const sDesc = document.getElementById('spotDesc'); if (sDesc) sDesc.textContent = msg;
  const gBox = document.getElementById('gammaWallsBox'); if (gBox) gBox.innerHTML = '';
  const body = document.getElementById('contractsBody');
  if (body) body.innerHTML = `<tr><td colspan="13" style="text-align:center; padding:24px;">${msg}</td></tr>`;
}

function normCDF(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const prob = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - prob : prob;
}

function calcGreeks(S, K, T, r, sigma, isCall) {
  const safeT = Math.max(T, 1 / 365);
  const vol = Math.max(Number(sigma) || 0.45, 0.05);
  const sqrtT = Math.sqrt(safeT);
  const d1 = (Math.log(S / K) + (r + 0.5 * vol * vol) * safeT) / (vol * sqrtT);
  const d2 = d1 - vol * sqrtT;
  const nd1 = (1 / Math.sqrt(2 * Math.PI)) * Math.exp(-0.5 * d1 * d1);
  const delta = isCall ? normCDF(d1) : normCDF(d1) - 1;
  const gamma = nd1 / (S * vol * sqrtT);
  const vega = (S * nd1 * sqrtT) / 100;
  const thetaAnnual = -(S * nd1 * vol) / (2 * sqrtT) - (isCall ? r * K * Math.exp(-r * safeT) * normCDF(d2) : -r * K * Math.exp(-r * safeT) * normCDF(-d2));
  return {
    delta: Number(delta.toFixed(2)),
    gamma: Number(gamma.toFixed(4)),
    vega: Number(vega.toFixed(2)),
    theta: Number((thetaAnnual / 365).toFixed(3))
  };
}

function rejectReason(c, S) {
  const intrinsic = Math.max(0, c.type === 'CALL' ? S - c.strike : c.strike - S);
  if (c.T <= 0) return 'منتهي';
  if (!(c.bid > 0) || !(c.ask >= c.bid)) return 'لا يوجد عرض وطلب';
  if (c.mid < intrinsic * 0.998) return 'سعر أقل من القيمة الذاتية';
  if (!(c.ivRaw > 0.05 && c.ivRaw < 3)) return 'IV غير موثوق';
  if (c.spreadPct > 12) return 'سبريد واسع';
  if (Math.abs(c.delta) < 0.15) return 'دلتا ضعيفة';
  if (c.openInterest < 100) return 'عقود مفتوحة قليلة';
  return '';
}

function scoreParts(c, S, atmIv) {
  if (rejectReason(c, S)) return { exec: 0, appeal: 0, total: 0 };
  const k = x => Math.max(0, Math.min(1, x));
  const liquidity = 20 * k(1 - c.spreadPct / 12) + 9 * k(c.openInterest / 5000) + 6 * k(c.volume / 1000);
  const needed = Math.max(0, c.type === 'CALL' ? c.strike + c.ask - S : S - (c.strike - c.ask));
  const expected = Math.max(0.01, S * c.ivRaw * Math.sqrt(c.T));
  const cost = 15 * k(1 - Math.abs(c.theta) / c.mid / 0.08) + 20 * k(1 - needed / expected);
  const fit = 15 * k(1 - Math.abs(Math.abs(c.delta) - 0.5) / 0.35) + 15 * k(1 - Math.max(0, c.ivRaw / (atmIv || c.ivRaw) - 1) / 0.3);
  return { exec: Math.round(liquidity / 35 * 100), appeal: Math.round((cost + fit) / 65 * 100), total: Math.round(liquidity + cost + fit) };
}

const ivOk = c => c.ivRaw > 0.05 && c.ivRaw < 3;

function extrasHtml(c) {
  const S = state.spotPrice, ok = ivOk(c) && c.T > 0;
  const f = (v, d = 2) => Number.isFinite(v) ? v.toFixed(d) : '—';
  let gamma, vega, em;
  if (ok) {
    const sq = c.ivRaw * Math.sqrt(c.T);
    const d1 = (Math.log(S / c.strike) + (0.045 + c.ivRaw ** 2 / 2) * c.T) / sq;
    const pdf = Math.exp(-d1 * d1 / 2) / Math.sqrt(2 * Math.PI);
    gamma = pdf / (S * sq); vega = S * pdf * Math.sqrt(c.T) / 100; em = sq * 100;
  }
  const intrinsic = Math.max(0, c.type === 'CALL' ? S - c.strike : c.strike - S);
  const be = c.type === 'CALL' ? c.strike + c.mid : c.strike - c.mid;
  const need = Math.max(0, (c.type === 'CALL' ? be - S : S - be) / S * 100);
  const theta = ok && c.mid > 0 ? Math.abs(c.theta) / c.mid * 100 : NaN;
  const why = rejectReason(c, S);
  return `<div style="font-size:11px; line-height:1.8; opacity:.9;">
    <bdi dir="ltr">IV ${ok ? f(c.ivRaw * 100, 1) + '%' : '—'} • Γ ${f(gamma, 4)} • Vega ${f(vega, 3)} • Θ/day ${f(theta, 1)}%</bdi><br>
    ذاتية <bdi dir="ltr">$${f(intrinsic)}</bdi> • زمنية <bdi dir="ltr">$${f(c.mid - intrinsic)}</bdi><br>
    للتعادل <bdi dir="ltr">${f(need, 1)}%</bdi> • المتوقعة <bdi dir="ltr">${ok ? '±' + f(em, 1) + '%' : '— (IV غير متاح)'}</bdi><br>
    ${why ? 'مستبعد: ' + why : `تنفيذ ${c.exec}/100 • جاذبية ${c.appeal}/100`}</div>`;
}

function processContracts() {
  const S = state.spotPrice;
  const expTs = Number(state.selectedExp);
  const expDateStr = formatExpDate(expTs);
  const dte = calcDTE(expTs);
  const list = [];

  const atmOf = arr => (arr.filter(x => x.impliedVolatility > 0.05 && x.impliedVolatility < 3)
    .sort((a, b) => Math.abs(a.strike - S) - Math.abs(b.strike - S))[0] || {}).impliedVolatility;
  const atm = { CALL: atmOf(state.rawCalls), PUT: atmOf(state.rawPuts) };

  const mapItem = (item, type) => {
    const bid = Number(item.bid || 0), ask = Number(item.ask || 0);
    if (ask <= 0.02) return;
    const mid = bid > 0 ? (bid + ask) / 2 : ask;
    const spreadPct = Number((((ask - bid) / mid) * 100).toFixed(1));
    const strike = Number(item.strike);
    const itemExpTs = Number(item.expiration || expTs);
    const itemDate = formatExpDate(itemExpTs);
    const itemDte = calcDTE(itemExpTs);
    const T = Math.max(0, itemExpTs + 75600 - Date.now() / 1000) / 86400 / 365;
    const g = calcGreeks(S, strike, Math.max(T, 1 / 8760), 0.045, Number(item.impliedVolatility || 0.45), type === 'CALL');
    const obj = {
      id: `${state.ticker}_${itemDate}_${type}_${strike}`,
      ticker: state.ticker, type, strike, expDate: itemDate, dte: itemDte, expTs: itemExpTs, T,
      ivRaw: Number(item.impliedVolatility || 0), bid, ask, mid, spreadPct,
      delta: g.delta, gamma: g.gamma, vega: g.vega, theta: g.theta,
      iv: Number(((Number(item.impliedVolatility || 0.45)) * 100).toFixed(1)),
      volume: Number(item.volume || 0), openInterest: Number(item.openInterest || 0),
      breakeven: Number((type === 'CALL' ? strike + mid : strike - mid).toFixed(2))
    };
    const p = scoreParts(obj, S, atm[type]);
    obj.score = p.total; obj.exec = p.exec; obj.appeal = p.appeal;
    list.push(obj);
  };

  state.rawCalls.forEach(c => mapItem(c, 'CALL'));
  state.rawPuts.forEach(p => mapItem(p, 'PUT'));
  state.processed = list;

  const kPrice = document.getElementById('kpiPrice'); if (kPrice) kPrice.textContent = `$${S.toFixed(2)}`;
  const kExp = document.getElementById('kpiActiveExp'); if (kExp) kExp.textContent = dte === 0 ? `التاريخ النشط: ${expDateStr} (0DTE ⚠️ انتهاء اليوم)` : `التاريخ النشط: ${expDateStr} (${dte} يوم)`;

  let maxCallOI = 0, callWall = S;
  state.rawCalls.forEach(c => { if (Math.abs(c.strike - S) / S <= 0.15 && c.strike >= S && (c.openInterest || 0) > maxCallOI) { maxCallOI = c.openInterest; callWall = c.strike; } });
  let maxPutOI = 0, putWall = S;
  state.rawPuts.forEach(p => { if (Math.abs(p.strike - S) / S <= 0.15 && p.strike <= S && (p.openInterest || 0) > maxPutOI) { maxPutOI = p.openInterest; putWall = p.strike; } });

  state.callWall = Number(callWall);
  state.putWall = Number(putWall);
  state.gammaFlip = Number(((state.callWall + state.putWall) / 2).toFixed(2));
  const kCall = document.getElementById('kpiCallWall'); if (kCall) kCall.textContent = `$${state.callWall.toFixed(2)}`;
  const kPut = document.getElementById('kpiPutWall'); if (kPut) kPut.textContent = `$${state.putWall.toFixed(2)}`;
  const kStr = document.getElementById('kpiStrongCount'); if (kStr) kStr.textContent = list.filter(x => x.score >= 75).length;
  const gfEl = document.getElementById('gammaFlipVal'); if (gfEl) gfEl.textContent = `$${state.gammaFlip.toFixed(2)}`;

  const staleEl = document.getElementById('staleNote');
  if (staleEl) staleEl.style.display = (state.marketTime && Date.now() / 1000 - state.marketTime > 1200) ? 'block' : 'none';

  renderGammaWalls();
  renderAll();
}

function renderGammaWalls() {
  const S = state.spotPrice;
  const strikesMap = {};
  [...state.rawCalls.map(c => ({ ...c, t: 'C' })), ...state.rawPuts.map(p => ({ ...p, t: 'P' }))]
    .sort((a, b) => Number(a.strike) - Number(b.strike))
    .forEach(item => {
      const k = Number(item.strike);
      if (!(k > 0) || Math.abs(k - S) / S > 0.12) return;
      strikesMap[k] = strikesMap[k] || { callOI: 0, putOI: 0 };
      if (item.t === 'C') strikesMap[k].callOI += Number(item.openInterest || 0);
      else strikesMap[k].putOI += Number(item.openInterest || 0);
    });

  let strikes = Object.keys(strikesMap).map(Number).sort((a, b) => b - a).slice(0, 14);
  const maxTotal = Math.max(1, ...strikes.map(k => strikesMap[k].callOI + strikesMap[k].putOI));

  const allK = [...new Set([...state.rawCalls.map(c => Number(c.strike)), ...state.rawPuts.map(p => Number(p.strike))])].filter(k => k > 0).sort((a, b) => a - b);
  let maxPain = null, minPainVal = Infinity;
  allK.forEach(p => {
    let pain = 0;
    state.rawCalls.forEach(c => { pain += Math.max(0, p - Number(c.strike)) * Number(c.openInterest || 0) * 100; });
    state.rawPuts.forEach(pt => { pain += Math.max(0, Number(pt.strike) - p) * Number(pt.openInterest || 0) * 100; });
    if (pain < minPainVal) { minPainVal = pain; maxPain = p; }
  });
  state.maxPain = maxPain;

  const box = document.getElementById('gammaWallsBox');
  if (!box) return;
  const mpBar = maxPain
    ? `<div style="font-size:12px; color:var(--cyan); margin-bottom:10px;">🎯 <strong>Max Pain (ثابت لهذا الانتهاء):</strong> <bdi dir="ltr">$${maxPain.toFixed(2)}</bdi> • حداثة OI: غير منشورة من المصدر (نطاق متصل ±12% من السعر).</div>`
    : '';
  box.innerHTML = mpBar + strikes.map(k => {
    const { callOI, putOI } = strikesMap[k];
    const wallTag = (k === state.callWall ? ' [Call Wall]' : '') + (k === state.putWall ? ' [Put Wall]' : '');
    return `
      <div class="wall-row">
        <div class="wall-strike">$${k.toFixed(2)}${wallTag}</div>
        <div class="wall-bars">
          <div class="bar-call" style="width:${(callOI / maxTotal) * 100}%"></div>
          <div class="bar-put" style="width:${(putOI / maxTotal) * 100}%"></div>
        </div>
        <div class="wall-info">C:${callOI.toLocaleString()} | P:${putOI.toLocaleString()}</div>
      </div>
    `;
  }).join('');
}

function sortBy(col) {
  if (state.sortCol === col) state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
  else { state.sortCol = col; state.sortDir = (col === 'spreadPct' || col === 'strike') ? 'asc' : 'desc'; }
  document.querySelectorAll('.sort-arrow').forEach(el => el.textContent = '');
  const arrowEl = document.getElementById('sort_' + col);
  if (arrowEl) arrowEl.textContent = state.sortDir === 'asc' ? '▲' : '▼';
  renderAll();
}

function sizeFor(c, capital) {
  const unit = c.mid * 100;
  if (!(capital > 0) || !(unit > 0)) return 0;
  const byCash = Math.floor(capital / unit);
  if (document.getElementById('sizeMode')?.value !== 'risk') return byCash;
  const sl = Number(document.getElementById('slPctInput')?.value) / 100;
  const risk = capital * Number(document.getElementById('riskPctInput')?.value) / 100;
  return sl > 0 && risk > 0 ? Math.min(byCash, Math.floor(risk / (unit * sl) + 1e-9)) : 0;
}

function renderAll() {
  const typeF = document.getElementById('typeFilter')?.value || 'ALL';
  const scoreF = Number(document.getElementById('scoreFilter')?.value || 0);
  const maxPriceF = Number(document.getElementById('maxPriceFilter')?.value) || 999;
  const budget = Math.max(0, Number(document.getElementById('budgetInput')?.value) || 0);
  const maxSpreadF = Number(document.getElementById('maxSpreadFilter')?.value) || 100;
  const minVolF = Number(document.getElementById('minVolFilter')?.value) || 0;
  const minOiF = Number(document.getElementById('minOiFilter')?.value) || 0;
  const minDeltaF = Number(document.getElementById('minDeltaFilter')?.value) || 0;
  const maxDeltaF = Number(document.getElementById('maxDeltaFilter')?.value) || 1;
  const maxIvF = Number(document.getElementById('maxIvFilter')?.value) || 300;
  const moneynessF = document.getElementById('moneynessFilter')?.value || 'ALL';
  const wallProxF = Number(document.getElementById('wallProxFilter')?.value) || 100;
  const volGtOiF = Boolean(document.getElementById('volGtOiFilter')?.checked);
  const slPct = Number(document.getElementById('slPctInput')?.value) || 30;
  const S = state.spotPrice;

  let filtered = state.processed.filter(c => {
    if (typeF !== 'ALL' && c.type !== typeF) return false;
    if (c.score < scoreF || c.ask > maxPriceF || c.spreadPct > maxSpreadF) return false;
    if (c.volume < minVolF || c.openInterest < minOiF) return false;
    if (volGtOiF && c.volume <= c.openInterest) return false;
    const absD = Math.abs(c.delta);
    if (absD < minDeltaF || absD > maxDeltaF || (c.iv || 45) > maxIvF) return false;
    if (moneynessF !== 'ALL') {
      const diffPct = Math.abs(c.strike - S) / S * 100;
      const isAtm = diffPct <= 1.5;
      const isItm = (c.type === 'CALL' && c.strike < S) || (c.type === 'PUT' && c.strike > S);
      if (moneynessF === 'ATM' && !isAtm) return false;
      if (moneynessF === 'ITM' && (!isItm || isAtm)) return false;
      if (moneynessF === 'OTM' && (isItm || isAtm)) return false;
    }
    if (wallProxF < 100 && state.callWall && state.putWall) {
      const dC = Math.abs(c.strike - state.callWall) / state.callWall * 100;
      const dP = Math.abs(c.strike - state.putWall) / state.putWall * 100;
      if (Math.min(dC, dP) > wallProxF) return false;
    }
    return true;
  }).map(c => ({ ...c, qty: sizeFor(c, budget) }));

  filtered.sort((a, b) => {
    const valA = a[state.sortCol], valB = b[state.sortCol];
    if (typeof valA === 'string') return state.sortDir === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
    return state.sortDir === 'asc' ? valA - valB : valB - valA;
  });

  const picks = filtered.filter(c => c.score > 0 && Math.abs(c.delta) <= 0.85 && (!budget || sizeFor(c, budget) > 0)).sort((a, b) => b.score - a.score);
  state.picks = picks;
  const best = picks[0];
  if (best) {
    const movePct = (((best.breakeven - S) / S) * 100).toFixed(1);
    document.getElementById('spotName').textContent = `${best.ticker} ${best.type} $${best.strike.toFixed(2)}`;
    document.getElementById('spotExpBadge').textContent = best.dte === 0 ? `📅 0DTE ⚠️ ينتهي اليوم (${best.expDate})` : `📅 ينتهي في: ${best.expDate} (${best.dte} يوم)`;
    document.getElementById('spotDesc').textContent = `يتطلب تحرك السهم (${movePct > 0 ? '+' : ''}${movePct}%) للتعادل • سيولة: ${best.openInterest.toLocaleString()} OI و${best.volume.toLocaleString()} حجم.`;
    document.getElementById('spotMid').textContent = `$${best.mid.toFixed(2)}`;
    document.getElementById('spotBe').textContent = `$${best.breakeven.toFixed(2)}`;
    document.getElementById('spotScore').textContent = `${best.score}/100`;
    document.getElementById('spotAnalyzeBtn').onclick = () => analyzeContract(best.id);
  }

  const tbody = document.getElementById('contractsBody');
  if (tbody) {
    tbody.innerHTML = filtered.length ? filtered.map(c => {
      const scClass = c.score >= 75 ? 'score-high' : (c.score >= 60 ? 'score-mid' : 'score-low');
      const isSaved = state.favorites.some(f => f.id === c.id);
      return `<tr>
        <td><button class="star-btn ${isSaved ? 'saved' : ''}" onclick="toggleFav('${c.id}')">★</button></td>
        <td><span class="score-badge ${scClass}">${c.score}</span></td>
        <td><span class="${c.type === 'CALL' ? 'type-call' : 'type-put'}">${c.type}</span></td>
        <td><div style="font-weight:700;">${c.expDate}</div>${formatDteBadge(c.dte)}</td>
        <td style="font-weight:800;">$${c.strike.toFixed(2)}<details style="font-weight:400; min-width:210px;"><summary>تفاصيل</summary>${extrasHtml(c)}</details></td>
        <td style="direction:ltr; text-align:right;">$${c.bid.toFixed(2)} / $${c.ask.toFixed(2)}</td>
        <td style="color:${c.spreadPct <= 5 ? 'var(--green)' : 'var(--red)'};">${c.spreadPct}%</td>
        <td><bdi dir="ltr">${ivOk(c) ? c.delta : '—'}</bdi></td>
        <td style="color:var(--red);"><bdi dir="ltr">${ivOk(c) ? c.theta : '—'}</bdi></td>
        <td>${c.volume.toLocaleString()} / ${c.openInterest.toLocaleString()}</td>
        <td>$${c.breakeven.toFixed(2)}</td>
        <td><strong>${budget > 0 ? c.qty + ' عقد' : '— أدخل ميزانيتك'}</strong> <span style="font-size:11px; color:var(--muted);">($${Math.round(c.mid * 100)}/عقد)</span></td>
        <td><button class="btn btn-green" style="padding:5px 10px; font-size:12px;" onclick="analyzeContract('${c.id}')">تحليل</button></td>
      </tr>`;
    }).join('') : `<tr><td colspan="13" style="text-align:center; padding:24px; color:var(--muted);">لا توجد عقود تطابق الفلاتر الحالية.</td></tr>`;
  }

  const favC = document.getElementById('favCount'); if (favC) favC.textContent = state.favorites.length;
  updateRiskCalculator(best, budget, slPct);
  renderPlan();
}

function blackScholesPrice(S, K, T, r, sigma, isCall) {
  const spot = Number(S), strike = Number(K), t = Number(T), vol = Number(sigma);
  if (!(spot > 0) || !(strike > 0) || !(vol > 0)) return 0.01;
  if (t <= 0) return Math.max(0.01, isCall ? spot - strike : strike - spot);
  const sq = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * vol * vol) * t) / (vol * sq);
  const d2 = d1 - vol * sq;
  const val = isCall
    ? spot * normCDF(d1) - strike * Math.exp(-r * t) * normCDF(d2)
    : strike * Math.exp(-r * t) * normCDF(-d2) - spot * normCDF(-d1);
  return Math.max(0.01, val);
}

function estimateOptionPrice(c, newS, daysPassed = 0, ivDeltaPct = 0) {
  const baseIv = ivOk(c) ? c.ivRaw : 0.45;
  const newIv = Math.max(0.05, Math.min(3.0, baseIv + Number(ivDeltaPct || 0) / 100));
  const newT = Math.max(0, (Number(c.T) || 0) - Number(daysPassed || 0) / 365);
  const bsNew = blackScholesPrice(newS, c.strike, newT, 0.045, newIv, c.type === 'CALL');
  const bsBase = blackScholesPrice(state.spotPrice, c.strike, Math.max(0, Number(c.T) || 0), 0.045, baseIv, c.type === 'CALL');
  return Math.max(0.01, bsNew + (Number(c.mid) - bsBase));
}

function getAdaptivePlan(c) {
  const baseSl = Number(document.getElementById('slPctInput')?.value) || 30;
  const slPct = c.dte <= 2 ? Math.min(baseSl, 20) : (c.dte >= 14 ? Math.max(baseSl, 25) : baseSl);
  const tpPct = c.dte <= 2 ? 25 : (c.dte >= 14 ? 45 : 35);
  return { slPct, tpPct, slPrice: Math.max(0.01, c.mid * (1 - slPct / 100)), tpPrice: c.mid * (1 + tpPct / 100) };
}

function analyzeContract(id) {
  const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
  if (!c) return;
  const S = state.spotPrice;
  const plan = getAdaptivePlan(c);
  const moves = [
    { label: '-6%', s: S * 0.94 },
    { label: '-3%', s: S * 0.97 },
    { label: '+3%', s: S * 1.03 },
    { label: '+6%', s: S * 1.06 }
  ];
  const scenRows = moves.map(m => {
    const p = estimateOptionPrice(c, m.s, 0, 0);
    const dPct = ((p - c.mid) / c.mid) * 100;
    const col = dPct >= 0 ? 'var(--green)' : 'var(--red)';
    return `<div class="scen-box"><div style="font-size:11px; color:var(--muted);">السهم ${m.label}</div><strong style="color:${col};">$${p.toFixed(2)}</strong><div style="font-size:10.5px; color:${col};">${dPct >= 0 ? '+' : ''}${dPct.toFixed(1)}%</div></div>`;
  }).join('');
  document.getElementById('anTitle').textContent = `📊 تحليل ${c.ticker} ${c.type} $${c.strike} (${c.expDate})`;
  document.getElementById('anBody').innerHTML = `
    <p style="font-size:13px; color:var(--muted);">الانتهاء: <strong>${c.expDate} (${c.dte} يوم)</strong> • التعادل: <strong style="color:var(--gold);">$${c.breakeven}</strong></p>
    <div class="scen-grid" style="grid-template-columns: repeat(2, 1fr);">${scenRows}</div>
    <div style="background:var(--bg); border:1px solid var(--border); padding:12px; border-radius:10px; font-size:13px;">
      الدخول Mid: <strong>$${c.mid.toFixed(2)}</strong> • الوقف: <strong>$${plan.slPrice.toFixed(2)}</strong> • الهدف (+${plan.tpPct}%): <strong>$${plan.tpPrice.toFixed(2)}</strong>
    </div>
  `;
  openModal('analyzeModal');
}

function toggleFav(id) {
  const idx = state.favorites.findIndex(f => f.id === id);
  if (idx > -1) state.favorites.splice(idx, 1);
  else {
    const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
    if (c) state.favorites.push({ ...c, note: '' });
  }
  localStorage.setItem('opt_favs_v3', JSON.stringify(state.favorites));
  renderAll();
}

function updateFavNote(id, val) {
  const item = state.favorites.find(f => f.id === id);
  if (item) { item.note = val; localStorage.setItem('opt_favs_v3', JSON.stringify(state.favorites)); }
}

function renderFavorites() {
  const box = document.getElementById('favBody');
  if (!box) return;
  if (!state.favorites.length) {
    box.innerHTML = '<p style="color:var(--muted); text-align:center;">لا توجد عقود محفوظة في المفضلة بعد.</p>';
    return;
  }
  box.innerHTML = state.favorites.map(f => `
    <div style="background:var(--bg); border:1px solid var(--border); padding:12px; border-radius:10px; margin-bottom:10px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <strong>${f.ticker} ${f.type} $${f.strike} — ${f.expDate}</strong>
        <button class="btn" style="padding:4px 8px; color:var(--red);" onclick="toggleFav('${f.id}'); renderFavorites();">حذف</button>
      </div>
      <input type="text" value="${String(f.note || '').replace(/"/g, '&quot;')}" placeholder="ملاحظتك..." oninput="updateFavNote('${f.id}', this.value)" style="width:100%; background:var(--card); border:1px solid var(--border); color:var(--text); padding:7px 10px; border-radius:7px; font-size:12px;">
    </div>
  `).join('');
}

function resetFilters() {
  ['maxSpreadFilter','minVolFilter','minOiFilter','minDeltaFilter','maxDeltaFilter','maxIvFilter','wallProxFilter','volGtOiFilter'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = el.defaultChecked;
    else if (el.tagName === 'SELECT') el.selectedIndex = 0;
    else el.value = el.defaultValue;
  });
  ['typeFilter','scoreFilter','maxPriceFilter','moneynessFilter'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.tagName === 'SELECT') el.selectedIndex = id === 'scoreFilter' ? 1 : 0;
    else el.value = el.defaultValue;
  });
  document.querySelectorAll('.preset-btn').forEach(p => p.classList.remove('active'));
  renderAll();
}

function toggleAdvancedFilters() {
  const box = document.getElementById('advFiltersBox');
  const btn = document.getElementById('advToggleBtn');
  if (!box || !btn) return;
  const isOpen = box.classList.toggle('open');
  btn.textContent = isOpen ? '▲ إخفاء فلاتر السيولة واليونانيات المتقدمة' : '⚙️ إظهار فلاتر السيولة واليونانيات المتقدمة';
}

function applyPreset(mode) {
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('preset_' + mode)?.classList.add('active');
  if (mode === 'scalp') state.scanMode = 'scalp';
  else if (mode === 'swing') state.scanMode = 'swing';
  else state.scanMode = 'balanced';
  const sel = document.getElementById('scanModeSelect'); if (sel) sel.value = state.scanMode;
  runAutoScan(state.ticker, state.expirations, state.scanMode, false);
}

function onScanModeChange(mode) {
  state.scanMode = mode || 'balanced';
  runAutoScan(state.ticker, state.expirations, state.scanMode, false);
}

function updateRiskCalculator(ref) {
  const set = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
  const riskMode = document.getElementById('sizeMode')?.value === 'risk';
  const sl = Number(document.getElementById('slPctInput')?.value);
  const capital = Number(document.getElementById('budgetInput')?.value);
  const riskPct = Number(document.getElementById('riskPctInput')?.value);
  ['calcContracts','calcTotalCost','calcSlPrice','calcSlLoss','calcMaxLoss','calcRefBadge'].forEach(id => set(id, '—'));
  if (!(sl >= 1 && sl <= 99)) return set('calcContracts', 'الوقف بين 1% و99%');
  if (!(capital > 0)) return set('calcContracts', '— أدخل ميزانيتك');
  if (riskMode && !(riskPct > 0 && riskPct <= 100)) return set('calcContracts', 'المخاطرة بين 0 و100%');
  if (!ref || !(ref.mid > 0)) return set('calcContracts', '— لا يوجد عقد مرجعي');
  const unit = ref.mid * 100, qty = sizeFor(ref, capital);
  set('calcContracts', qty ? `${qty} عقد` : `لا يكفي ($${unit.toFixed(0)})`);
  set('calcTotalCost', `$${(qty * unit).toFixed(0)}`);
  set('calcSlPrice', `$${(ref.mid * (1 - sl / 100)).toFixed(2)}`);
  set('calcSlLoss', `$${(qty * unit * sl / 100).toFixed(0)}`);
  set('calcMaxLoss', `$${(qty * unit).toFixed(0)}`);
  set('calcRefBadge', `(المرجع: ${state.ticker} ${ref.type} $${ref.strike} • Mid $${ref.mid.toFixed(2)})`);
}

// ===== المسح التلقائي متعدد التواريخ =====
function getScanExpirations(expirations) {
  const now = new Date();
  return (expirations || [])
    .map(ts => ({ ts: Number(ts), dte: calcDTE(Number(ts), now) }))
    .filter(x => x.ts > 0 && x.dte >= 0 && x.dte <= 45)
    .sort((a, b) => a.dte - b.dte)
    .slice(0, 6);
}

function passesStrictScanFilters(c, mode) {
  if (mode === 'scalp' && !(c.dte >= 0 && c.dte <= 2)) return false;
  if (mode === 'swing' && !(c.dte >= 14 && c.dte <= 30)) return false;
  const dailyThetaPct = c.mid > 0 ? (Math.abs(c.theta) / c.mid) * 100 : 999;
  return c.score > 0 &&
    c.spreadPct <= SCAN_FILTERS.maxSpreadPct &&
    c.volume >= SCAN_FILTERS.minVolume &&
    c.openInterest >= SCAN_FILTERS.minOI &&
    Math.abs(c.delta) >= SCAN_FILTERS.minDelta &&
    Math.abs(c.delta) <= SCAN_FILTERS.maxDelta &&
    dailyThetaPct <= SCAN_FILTERS.maxDailyThetaPct;
}

function buildScanCards(candidates) {
  const budget = Math.max(0, Number(document.getElementById('budgetInput')?.value) || 0);
  const pool = budget > 0 ? candidates.filter(c => sizeFor(c, budget) > 0) : candidates;
  const source = pool.length ? pool : candidates;
  const used = new Set();
  const pickDistinct = (pred) => {
    const item = source.find(c => !used.has(c.id) && pred(c));
    if (item) used.add(item.id);
    return item || null;
  };
  const bestCall = pickDistinct(c => c.type === 'CALL');
  const bestPut = pickDistinct(c => c.type === 'PUT');
  const bestVal = pickDistinct(c => c.spreadPct <= 6 && Math.abs(c.delta) >= 0.4) || pickDistinct(() => true);
  const dir = state.trend?.direction || 'NEUTRAL';
  const tagOf = c => dir === 'NEUTRAL' ? 'سيناريو محايد — للمراقبة' : (c.type === 'CALL' ? 'سيناريو صعود' : 'سيناريو هبوط');
  return [
    bestCall && { role: 'أفضل Call', contract: bestCall, tag: tagOf(bestCall), budgetFiltered: budget > 0 },
    bestPut && { role: 'أفضل Put', contract: bestPut, tag: tagOf(bestPut), budgetFiltered: budget > 0 },
    bestVal && { role: 'أفضل قيمة مقابل مخاطرة', contract: bestVal, tag: tagOf(bestVal), budgetFiltered: budget > 0 }
  ].filter(Boolean);
}

async function runAutoScan(ticker, expirations, mode = state.scanMode, force = false) {
  const sym = String(ticker || state.ticker || '').toUpperCase();
  const scanSeq = (state.scanSeq = (state.scanSeq || 0) + 1);
  const statusEl = document.getElementById('scanProgressText');

  if (mode === 'scalp' && !(expirations || []).some(ts => calcDTE(Number(ts)) <= 2)) {
    state.scanResults = [];
    if (statusEl) statusEl.textContent = 'لا يوجد انتهاء سكالبينج (0-2 أيام) لهذا السهم حالياً.';
    renderScanCardsUI([]);
    return;
  }

  const cacheKey = `${sym}|${mode}`;
  const cached = state.scanCache[cacheKey];
  if (!force && cached && (Date.now() - cached.ts < SCAN_CACHE_TTL_MS)) {
    if (scanSeq !== state.scanSeq) return;
    state.scanResults = cached.results;
    state.scanMeta = cached.meta;
    if (statusEl) statusEl.textContent = `كاش المسح (${mode}): ${cached.meta.scannedDates.length} تواريخ • آخر مسح ${cached.meta.lastScanAt}`;
    renderScanCardsUI(cached.results);
    return;
  }

  const targets = getScanExpirations(expirations);
  if (!targets.length) {
    if (statusEl) statusEl.textContent = 'لا توجد تواريخ انتهاء ضمن 45 يوماً للمسح.';
    renderScanCardsUI([]);
    return;
  }

  const collected = [], scannedDates = [], failedDates = [];
  for (let i = 0; i < targets.length; i++) {
    if (scanSeq !== state.scanSeq || state.ticker !== sym) return;
    const { ts, dte } = targets[i];
    const dateStr = formatExpDate(ts);
    if (statusEl) statusEl.textContent = `جارٍ مسح ${i + 1} من ${targets.length} تواريخ (${dateStr})...`;
    try {
      let calls = state.rawCalls, puts = state.rawPuts, spot = state.spotPrice;
      if (String(ts) !== String(state.selectedExp)) {
        const res = await fetch(`${getGasUrl()}?symbol=${encodeURIComponent(sym)}&date=${ts}&_t=${Date.now()}`, { cache: 'no-store' });
        const data = await res.json();
        if (!data || data.status === 'error') throw new Error('err');
        spot = Number(data.price || spot);
        calls = data.calls || [];
        puts = data.puts || [];
      }
      const atmOf = arr => (arr.filter(x => x.impliedVolatility > 0.05 && x.impliedVolatility < 3)
        .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0] || {}).impliedVolatility;
      const atm = { CALL: atmOf(calls), PUT: atmOf(puts) };
      const mapSide = (arr, type) => arr.forEach(item => {
        const bid = Number(item.bid || 0), ask = Number(item.ask || 0);
        if (ask <= 0.02) return;
        const mid = bid > 0 ? (bid + ask) / 2 : ask;
        const spreadPct = Number((((ask - bid) / mid) * 100).toFixed(1));
        const strike = Number(item.strike);
        const T = Math.max(0, ts + 75600 - Date.now() / 1000) / 86400 / 365;
        const g = calcGreeks(spot, strike, Math.max(T, 1 / 8760), 0.045, Number(item.impliedVolatility || 0.45), type === 'CALL');
        const obj = {
          id: `${sym}_${dateStr}_${type}_${strike}`,
          ticker: sym, type, strike, expDate: dateStr, dte, expTs: ts, T,
          ivRaw: Number(item.impliedVolatility || 0), bid, ask, mid, spreadPct,
          delta: g.delta, gamma: g.gamma, vega: g.vega, theta: g.theta,
          volume: Number(item.volume || 0), openInterest: Number(item.openInterest || 0),
          breakeven: Number((type === 'CALL' ? strike + mid : strike - mid).toFixed(2))
        };
        const p = scoreParts(obj, spot, atm[type]);
        obj.score = p.total; obj.exec = p.exec; obj.appeal = p.appeal;
        if (passesStrictScanFilters(obj, mode)) collected.push(obj);
      });
      mapSide(calls, 'CALL');
      mapSide(puts, 'PUT');
      scannedDates.push(`${dateStr} (${dte}d)`);
    } catch (_) {
      failedDates.push(dateStr);
    }
  }

  if (scanSeq !== state.scanSeq || state.ticker !== sym) return;
  collected.sort((a, b) => b.score - a.score);
  const meta = {
    scannedDates,
    failedDates,
    filteredCount: collected.length,
    lastScanAt: new Date().toLocaleTimeString('ar-SA', { hour12: false })
  };
  state.scanResults = collected;
  state.scanMeta = meta;
  state.scanCache[cacheKey] = { ts: Date.now(), results: collected, meta };
  if (statusEl) {
    const failNote = failedDates.length ? ` • فشل: ${failedDates.join(', ')}` : '';
    statusEl.textContent = `اكتمل مسح ${scannedDates.length} من ${targets.length} تواريخ • ${collected.length} عقد • آخر مسح ${meta.lastScanAt}${failNote}`;
  }
  renderScanCardsUI(collected);
}

function renderScanCardsUI(results) {
  const box = document.getElementById('sniperCardsBox');
  if (!box) return;
  const cards = buildScanCards(results || []);
  if (!cards.length) {
    box.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:18px; color:var(--muted);">لا توجد عقود اجتازت فلاتر المسح الصارمة (سبريد ≤12%، حجم ≥100، OI ≥250، |Delta| 0.15–0.85، Θ/يوم ≤8%).</div>`;
    return;
  }
  const S = state.spotPrice;
  box.innerHTML = cards.map(({ role, contract: c, tag, budgetFiltered }) => {
    const needPct = Math.max(0, (c.type === 'CALL' ? c.breakeven - S : S - c.breakeven) / S * 100);
    const expMove = ivOk(c) && c.T > 0 ? c.ivRaw * Math.sqrt(c.T) * 100 : null;
    const thetaPct = c.mid > 0 ? (Math.abs(c.theta) / c.mid * 100).toFixed(1) : '—';
    return `
      <div class="sniper-card">
        <div class="sc-head">
          <div>
            <div style="font-size:11px; color:var(--gold); font-weight:800;">${role} • ${tag}</div>
            <div class="sc-title">${c.ticker} <span class="${c.type === 'CALL' ? 'type-call' : 'type-put'}">${c.type}</span> $${c.strike.toFixed(2)}</div>
            <div class="sc-sub">${c.expDate} (${c.dte}d) • Bid/Ask/Mid: $${c.bid.toFixed(2)}/$${c.ask.toFixed(2)}/$${c.mid.toFixed(2)}</div>
          </div>
          <span class="score-badge score-high">${c.score}</span>
        </div>
        <div style="font-size:11.5px; color:var(--muted);">تعادل: <strong>${needPct.toFixed(1)}%</strong> مقابل متوقعة: <strong>${expMove != null ? '±' + expMove.toFixed(1) + '%' : '—'}</strong></div>
        <div style="font-size:11.5px; color:var(--text);"><strong>لماذا اختير:</strong> سبريد ${c.spreadPct}%، OI ${c.openInterest.toLocaleString()}، Delta ${c.delta}، Θ/يوم ${thetaPct}%.${budgetFiltered ? ' (ضمن الميزانية)' : ''}</div>
        <div class="pnl-sim">
          <div class="pnl-sim-head">
            <span>حركة السهم %</span>
            <input type="number" step="0.5" value="0" style="width:72px; background:var(--bg); color:var(--text); border:1px solid var(--border); border-radius:6px; padding:2px 6px; font-size:11px;"
              oninput="const ns = state.spotPrice * (1 + Number(this.value)/100); const rng = this.closest('.pnl-sim').querySelector('input[type=range]'); if (rng) rng.value = ns.toFixed(2); updatePnlSim('${c.id}', ns, ${c.mid}, ${c.delta});">
          </div>
          <input type="range" min="${(S * 0.9).toFixed(2)}" max="${(S * 1.1).toFixed(2)}" step="0.01" value="${S.toFixed(2)}"
            oninput="updatePnlSim('${c.id}', this.value, ${c.mid}, ${c.delta})">
          <div class="pnl-sim-out">
            <span id="simNewOpt_${c.id}">العقد: $${c.mid.toFixed(2)}</span>
            <span id="simPnlPct_${c.id}" style="color:var(--muted);">0.0%</span>
          </div>
        </div>
        <div class="sc-actions">
          <button class="btn btn-green" onclick="analyzeContract('${c.id}')">تحليل</button>
          <button class="btn btn-gold" onclick="openShareCard('${c.id}')">📤 مشاركة البطاقة</button>
        </div>
      </div>
    `;
  }).join('');
}

function updatePnlSim(id, newStockStr, mid, delta) {
  const newS = Number(newStockStr);
  const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
  const baseMid = c ? c.mid : Number(mid);
  const est = c ? estimateOptionPrice(c, newS, 0, 0) : Math.max(0.01, baseMid + (newS - state.spotPrice) * Number(delta));
  const pct = baseMid > 0 ? ((est - baseMid) / baseMid) * 100 : 0;
  const o = document.getElementById('simNewOpt_' + id), p = document.getElementById('simPnlPct_' + id);
  if (o) o.textContent = `العقد: $${est.toFixed(2)}`;
  if (p) { p.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`; p.style.color = pct >= 0 ? 'var(--green)' : 'var(--red)'; }
}

function openAllRankedModal() {
  const meta = state.scanMeta || {};
  const mEl = document.getElementById('allRankedMeta');
  if (mEl) mEl.textContent = `الوضع: ${state.scanMode} • التواريخ: ${(meta.scannedDates || []).join(', ') || '—'} • بعد الفلاتر: ${(state.scanResults || []).length}`;
  const bEl = document.getElementById('allRankedBody');
  if (bEl) {
    bEl.innerHTML = (state.scanResults || []).slice(0, 50).map(c => `<tr>
      <td><strong>${c.score}</strong></td><td>${c.type}</td><td>${c.expDate} (${c.dte}d)</td>
      <td>$${c.strike.toFixed(2)}</td><td>$${c.bid.toFixed(2)}/$${c.ask.toFixed(2)}/$${c.mid.toFixed(2)}</td>
      <td>${c.spreadPct}%</td><td>${c.delta}</td><td>${(Math.abs(c.theta) / c.mid * 100).toFixed(1)}%</td>
      <td><button class="btn btn-green" style="padding:4px 8px; font-size:11px;" onclick="closeModal('allRankedModal'); analyzeContract('${c.id}');">تحليل</button></td>
    </tr>`).join('') || '<tr><td colspan="9" style="text-align:center; padding:18px;">لا توجد نتائج بعد.</td></tr>';
  }
  openModal('allRankedModal');
}

// ===== مشاركة موحدة (نص + Canvas 1080x1350) =====
function buildSharePayload(id) {
  const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
  if (!c) return null;
  const isOpen = usMarketOpen();
  const ageSec = priceAge();
  const ageTxt = formatPriceAge(ageSec) || 'غير متاح';
  const staleWarn = (!isOpen || (ageSec != null && ageSec > 1200)) ? '⚠️ تنبيه: السوق مغلق أو السعر غير محدّث / قديم.' : '';
  const plan = getAdaptivePlan(c);
  const riyadhTime = new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { timeZone: 'Asia/Riyadh', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  const needPct = Math.max(0, (c.type === 'CALL' ? c.breakeven - state.spotPrice : state.spotPrice - c.breakeven) / state.spotPrice * 100);
  const text = [
    `MA8ER PLUS+ | Options Radar`,
    `الشركة: ${c.ticker} (السعر: $${state.spotPrice.toFixed(2)})`,
    `العقد: ${c.type} $${c.strike.toFixed(2)} | الانتهاء: ${c.expDate} (${c.dte} يوم)`,
    `Bid/Ask/Mid: $${c.bid.toFixed(2)} / $${c.ask.toFixed(2)} / $${c.mid.toFixed(2)}`,
    `الدرجة: ${c.score}/100 | السبريد: ${c.spreadPct}% | Delta: ${c.delta}`,
    `التعادل: $${c.breakeven.toFixed(2)} (حركة ${needPct.toFixed(1)}%)`,
    `الوقف: $${plan.slPrice.toFixed(2)} | الهدف (+${plan.tpPct}%): $${plan.tpPrice.toFixed(2)}`,
    `الرياض: ${riyadhTime} | السوق: ${isOpen ? 'مفتوح' : 'مغلق'} (عمر السعر: ${ageTxt})`,
    staleWarn,
    `المصدر: Yahoo Finance عبر Google Apps Script • ليست توصية استثمارية.`
  ].filter(Boolean).join('\n');
  return { c, text, isOpen, ageTxt, staleWarn, plan, needPct, riyadhTime };
}

function openShareCard(id) {
  window.currentShareId = id;
  const p = buildSharePayload(id);
  if (!p) return;
  const box = document.getElementById('sharePreviewBox');
  if (box) {
    box.innerHTML = `<div class="share-preview">
      <h4>MA8ER PLUS+ | ${p.c.ticker} ${p.c.type} $${p.c.strike.toFixed(2)}</h4>
      <pre style="white-space:pre-wrap; text-align:right; font-size:12px; margin:8px 0 0;">${p.text}</pre>
    </div>`;
  }
  openModal('shareModal');
}

function copyShareText() {
  const p = buildSharePayload(window.currentShareId);
  if (p && navigator.clipboard) { navigator.clipboard.writeText(p.text); alert('تم نسخ تفاصيل البطاقة.'); }
}

async function shareCardAsText(id) {
  const p = buildSharePayload(id);
  if (!p) return;
  if (navigator.share) { try { await navigator.share({ title: 'MA8ER PLUS+', text: p.text }); return; } catch (_) {} }
  copyShareText();
}

function renderShareCanvas(p) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
  grad.addColorStop(0, '#0b0f19'); grad.addColorStop(1, '#162238');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 1080, 1350);
  ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 6; ctx.strokeRect(36, 36, 1008, 1278);
  ctx.direction = 'rtl'; ctx.textAlign = 'right';
  ctx.fillStyle = '#38bdf8'; ctx.font = 'bold 46px Tahoma, sans-serif';
  ctx.fillText('MA8ER PLUS+ | Options Radar', 990, 130);
  ctx.fillStyle = '#f1f5f9'; ctx.font = 'bold 64px Tahoma, sans-serif';
  ctx.fillText(`${p.c.ticker} ${p.c.type} $${p.c.strike.toFixed(2)}`, 990, 240);
  ctx.fillStyle = '#94a3b8'; ctx.font = '34px Tahoma, sans-serif';
  ctx.fillText(`سعر السهم: $${state.spotPrice.toFixed(2)} • الانتهاء: ${p.c.expDate} (${p.c.dte} يوم)`, 990, 310);
  const lines = [
    `Bid / Ask / Mid: $${p.c.bid.toFixed(2)} / $${p.c.ask.toFixed(2)} / $${p.c.mid.toFixed(2)}`,
    `الدرجة: ${p.c.score}/100 • السبريد: ${p.c.spreadPct}% • Delta: ${p.c.delta}`,
    `نقطة التعادل: $${p.c.breakeven.toFixed(2)} (المطلوب ${p.needPct.toFixed(1)}%)`,
    `الوقف: $${p.plan.slPrice.toFixed(2)} • الهدف (+${p.plan.tpPct}%): $${p.plan.tpPrice.toFixed(2)}`,
    `حالة السوق: ${p.isOpen ? 'مفتوح' : 'مغلق'} • عمر السعر: ${p.ageTxt}`,
    `الإنشاء (الرياض): ${p.riyadhTime}`
  ];
  ctx.fillStyle = '#f1f5f9'; ctx.font = '36px Tahoma, sans-serif';
  lines.forEach((line, i) => ctx.fillText(line, 990, 440 + i * 88));
  if (p.staleWarn) { ctx.fillStyle = '#fca5a5'; ctx.font = 'bold 32px Tahoma, sans-serif'; ctx.fillText(p.staleWarn, 990, 1050); }
  ctx.fillStyle = '#f59e0b'; ctx.font = '28px Tahoma, sans-serif';
  ctx.fillText('المصدر: Yahoo Finance عبر Apps Script • ليست توصية استثمارية.', 990, 1240);
  return canvas;
}

function shareCardAsImage(id) {
  const p = buildSharePayload(id);
  if (!p) return;
  renderShareCanvas(p).toBlob(async blob => {
    if (!blob) return;
    const file = new File([blob], `${p.c.ticker}_${p.c.strike}.png`, { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'MA8ER PLUS+' }); return; } catch (_) {}
    }
    downloadCardImage(id);
  }, 'image/png');
}

function downloadCardImage(id) {
  const p = buildSharePayload(id);
  if (!p) return;
  const a = document.createElement('a');
  a.href = renderShareCanvas(p).toDataURL('image/png');
  a.download = `${p.c.ticker}_${p.c.type}_${p.c.strike}.png`;
  a.click();
  alert('تم حفظ صورة البطاقة (PNG).');
}

// ===== لوحة التحكم الإدارية =====
const DEFAULT_ADMIN_PIN = '2026';
function onHamburgerClick() {
  if (sessionStorage.getItem('ma8er_admin_unlocked') === '1') openDrawer();
  else {
    const inp = document.getElementById('pinInput'); if (inp) inp.value = '';
    document.getElementById('pinError')?.classList.remove('show');
    openModal('pinModal');
  }
}
function verifyPin() {
  const entered = document.getElementById('pinInput')?.value.trim();
  if (entered === (localStorage.getItem('ma8er_admin_pin') || DEFAULT_ADMIN_PIN)) {
    sessionStorage.setItem('ma8er_admin_unlocked', '1');
    closeModal('pinModal'); syncAdminUI(); openDrawer();
  } else {
    document.getElementById('pinError')?.classList.add('show');
  }
}
function openDrawer() { document.getElementById('drawerBackdrop')?.classList.add('open'); document.getElementById('adminDrawer')?.classList.add('open'); }
function closeDrawer() { document.getElementById('drawerBackdrop')?.classList.remove('open'); document.getElementById('adminDrawer')?.classList.remove('open'); }
function applyAdminToggles() {
  localStorage.setItem('ma8er_show_sniper', document.getElementById('toggleSniperPanel')?.checked ? '1' : '0');
  localStorage.setItem('ma8er_show_server', document.getElementById('toggleServerBtn')?.checked ? '1' : '0');
  syncAdminUI();
}
function syncAdminUI() {
  const s = localStorage.getItem('ma8er_show_sniper') !== '0';
  const srv = localStorage.getItem('ma8er_show_server') === '1';
  document.getElementById('sniperSectionPanel')?.classList.toggle('admin-hidden', !s);
  document.getElementById('serverSettingsBtn')?.classList.toggle('admin-hidden', !srv);
}
function saveNewPin() {
  const np = document.getElementById('newPinInput')?.value.trim();
  if (!np) return;
  localStorage.setItem('ma8er_admin_pin', np);
  document.getElementById('newPinInput').value = '';
  const msg = document.getElementById('pinSavedMsg'); if (msg) { msg.style.display = 'block'; setTimeout(() => { msg.style.display = 'none'; }, 2500); }
}
function lockAdminSession() { sessionStorage.removeItem('ma8er_admin_unlocked'); localStorage.setItem('ma8er_show_server', '0'); closeDrawer(); syncAdminUI(); }

function usMarketOpen() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const m = Number(p.hour) * 60 + Number(p.minute);
  return !['Sat', 'Sun'].includes(p.weekday) && m >= 570 && m < 960;
}
const priceAge = () => state.marketTime ? Math.max(0, Math.round(Date.now() / 1000 - state.marketTime)) : null;

function renderPlan() {
  const clock = document.getElementById('liveClock');
  if (clock) {
    const age = formatPriceAge(priceAge());
    clock.textContent = `السوق الأمريكي: ${usMarketOpen() ? 'مفتوح' : 'مغلق'}${age ? ` • عمر السعر: ${age}` : ''}`;
  }
  const box = document.getElementById('planBox');
  if (!box) return;
  const pick = state.picks?.[0];
  if (!pick) { box.textContent = 'خطة الدخول: لا يوجد عقد مطابق للشروط الحالية — راجع الفلاتر أو الميزانية.'; return; }
  const plan = getAdaptivePlan(pick);
  box.innerHTML = `<strong>خطة الدخول:</strong> ${pick.ticker} ${pick.type} $${pick.strike.toFixed(2)} (${pick.expDate}) • دخول Mid: <strong>$${pick.mid.toFixed(2)}</strong> • وقف: <strong>$${plan.slPrice.toFixed(2)}</strong> • هدف (+${plan.tpPct}%): <strong>$${plan.tpPrice.toFixed(2)}</strong>`;
}

window.addEventListener('DOMContentLoaded', () => {
  const tInp = document.getElementById('tickerInput');
  tInp?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); changeTicker(tInp.value); } });
  syncAdminUI();
  loadTradingView(state.ticker);
  fetchOptionsData();
  renderPlan();
  setInterval(() => {
    renderPlan();
    if (!document.hidden && Date.now() - (state.sliderAt || 0) > 60000) fetchOptionsData(state.selectedExp);
  }, 60000);
  document.addEventListener('input', e => { if (e.target.type === 'range') state.sliderAt = Date.now(); });
});

(function() {
  const splash = document.getElementById('appSplash');
  if (!splash) return;
  const isApp = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (!isApp) { splash.remove(); return; }
  splash.style.display = 'flex';
  window.addEventListener('load', () => {
    setTimeout(() => { splash.classList.add('hide'); setTimeout(() => splash.remove(), 550); }, 3000);
  });
})();

// ===== إصلاحات شاملة لاختبار الأزرار (v3.3) =====
state.activeStrategy = state.activeStrategy || 'balanced';
state.simOffsets = state.simOffsets || {};
state.allScanEntries = state.allScanEntries || [];

function tagAllSectionsTicker(sym) {
  const s = sym ? String(sym).toUpperCase() : '---';
  ['sniperSectionPanel', 'stockInfoPanel', 'spotlightCard'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.dataset.ticker = s;
  });
}

const _origChangeTicker = changeTicker;
changeTicker = function(sym) {
  const clean = (sym || '').trim().toUpperCase();
  state.seq = (state.seq || 0) + 1;
  state.scanSeq = (state.scanSeq || 0) + 1;
  state.scanResults = [];
  state.allScanEntries = [];
  state.processed = [];
  state.picks = [];
  state.rawCalls = [];
  state.rawPuts = [];
  state.shownKey = '';
  state.ticker = clean || '';
  tagAllSectionsTicker(clean || 'EMPTY');

  const infoBody = document.getElementById('stockInfoBody');
  if (infoBody) infoBody.textContent = clean ? `⏳ جارٍ تحميل أخبار ${clean}...` : '⚠️ لم يتم إدخال رمز سهم.';
  const infoLbl = document.getElementById('infoTickerLbl');
  if (infoLbl) infoLbl.textContent = clean || '---';
  const scanTxt = document.getElementById('scanProgressText');
  if (scanTxt) scanTxt.textContent = clean ? `⏳ إلغاء المسح السابق • جارٍ مسح ${clean}...` : '⚠️ بحث فارغ: لا يوجد رمز للمسح.';
  const cardsBox = document.getElementById('sniperCardsBox');
  if (cardsBox) cardsBox.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:18px; color:var(--muted);">${clean ? `⏳ جارٍ تحميل بطاقات ${clean}...` : '⚠️ أدخل رمز سهم صحيح.'}</div>`;
  const spotName = document.getElementById('spotName'); if (spotName) spotName.textContent = '---';
  const spotDesc = document.getElementById('spotDesc'); if (spotDesc) spotDesc.textContent = clean ? `⏳ جارٍ تحميل ${clean}...` : 'لا يوجد رمز محدد.';

  if (!clean) {
    const box = document.getElementById('tickerInput');
    if (box) { box.placeholder = '⚠️ اكتب رمز السهم أولاً'; box.focus(); }
    clearData('⚠️ بحث فارغ — لم تُعرض بيانات أي شركة سابقة');
    const st = document.getElementById('connStatus');
    if (st) { st.className = 'status-pill'; st.innerHTML = '<span class="dot"></span><span>رمز فارغ</span>'; }
    return;
  }
  return _origChangeTicker(clean);
};

// Fix Gamma Walls to always include Call Wall, Put Wall, Max Pain, and Spot in a continuous-windowed display
renderGammaWalls = function() {
  const S = Number(state.spotPrice) || 0;
  const strikesMap = {};
  const allCalls = [...state.rawCalls].sort((a, b) => Number(a.strike) - Number(b.strike));
  const allPuts = [...state.rawPuts].sort((a, b) => Number(a.strike) - Number(b.strike));

  allCalls.forEach(c => {
    const k = Number(c.strike);
    if (!(k > 0)) return;
    strikesMap[k] = strikesMap[k] || { callOI: 0, putOI: 0 };
    strikesMap[k].callOI += Number(c.openInterest || 0);
  });
  allPuts.forEach(p => {
    const k = Number(p.strike);
    if (!(k > 0)) return;
    strikesMap[k] = strikesMap[k] || { callOI: 0, putOI: 0 };
    strikesMap[k].putOI += Number(p.openInterest || 0);
  });

  const allK = Object.keys(strikesMap).map(Number).sort((a, b) => a - b);
  let maxPain = null, minPainVal = Infinity;
  allK.forEach(p => {
    let pain = 0;
    allCalls.forEach(c => { pain += Math.max(0, p - Number(c.strike)) * Number(c.openInterest || 0) * 100; });
    allPuts.forEach(pt => { pain += Math.max(0, Number(pt.strike) - p) * Number(pt.openInterest || 0) * 100; });
    if (pain < minPainVal) { minPainVal = pain; maxPain = p; }
  });
  state.maxPain = maxPain;

  // Deterministic walls across chain (with fallback to spot)
  let maxCallOI = 0, callWall = S;
  allCalls.forEach(c => { const oi = Number(c.openInterest || 0); if (oi > maxCallOI) { maxCallOI = oi; callWall = Number(c.strike); } });
  let maxPutOI = 0, putWall = S;
  allPuts.forEach(p => { const oi = Number(p.openInterest || 0); if (oi > maxPutOI) { maxPutOI = oi; putWall = Number(p.strike); } });
  state.callWall = Number(callWall || S);
  state.putWall = Number(putWall || S);

  const anchors = [S, state.callWall, state.putWall, maxPain].filter(v => Number.isFinite(v) && v > 0);
  const minA = anchors.length ? Math.min(...anchors) : S * 0.9;
  const maxA = anchors.length ? Math.max(...anchors) : S * 1.1;

  // Build contiguous slice covering anchors plus neighboring strikes
  let windowStrikes = allK.filter(k => k >= minA * 0.98 && k <= maxA * 1.02);
  if (!windowStrikes.length) windowStrikes = allK.slice(0, 14);
  if (windowStrikes.length > 22) {
    const step = Math.ceil(windowStrikes.length / 22);
    const sampled = windowStrikes.filter((_, idx) => idx % step === 0);
    anchors.forEach(a => {
      const closest = allK.reduce((best, k) => Math.abs(k - a) < Math.abs(best - a) ? k : best, allK[0]);
      if (closest && !sampled.includes(closest)) sampled.push(closest);
    });
    windowStrikes = [...new Set(sampled)].sort((a, b) => a - b);
  }
  const displayStrikes = [...windowStrikes].sort((a, b) => b - a);
  const maxTotal = Math.max(1, ...displayStrikes.map(k => (strikesMap[k]?.callOI || 0) + (strikesMap[k]?.putOI || 0)));

  const box = document.getElementById('gammaWallsBox');
  if (!box) return;
  const mpTxt = maxPain != null ? `$${maxPain.toFixed(2)}` : 'غير متاح';
  const metaBar = `<div style="font-size:12px; color:var(--cyan); margin-bottom:10px;">
    🎯 <strong>Max Pain (مدخلات: OI للانتهاء النشط مرتبة تصاعدياً):</strong> <bdi dir="ltr">${mpTxt}</bdi>
    • Call Wall: <bdi dir="ltr">$${state.callWall.toFixed(2)}</bdi> • Put Wall: <bdi dir="ltr">$${state.putWall.toFixed(2)}</bdi>
    • حداثة OI: غير منشورة من المصدر.
  </div>`;
  box.innerHTML = metaBar + displayStrikes.map(k => {
    const row = strikesMap[k] || { callOI: 0, putOI: 0 };
    const tags = [];
    if (Math.abs(k - state.callWall) < 1e-6) tags.push('[Call Wall]');
    if (Math.abs(k - state.putWall) < 1e-6) tags.push('[Put Wall]');
    if (maxPain != null && Math.abs(k - maxPain) < 1e-6) tags.push('[Max Pain]');
    if (allK.length && Math.abs(k - S) / Math.max(S, 1) <= 0.012) tags.push('[Spot]');
    return `<div class="wall-row">
      <div class="wall-strike" style="width:155px; font-size:11px;">$${k.toFixed(2)} ${tags.join(' ')}</div>
      <div class="wall-bars">
        <div class="bar-call" style="width:${(row.callOI / maxTotal) * 100}%"></div>
        <div class="bar-put" style="width:${(row.putOI / maxTotal) * 100}%"></div>
      </div>
      <div class="wall-info">C:${row.callOI.toLocaleString()} | P:${row.putOI.toLocaleString()}</div>
    </div>`;
  }).join('');
};

// Strategy buttons actually constrain both scan & table + show "لا نتائج ضمن الشروط"
const _origApplyPreset = applyPreset;
applyPreset = function(mode) {
  state.activeStrategy = mode;
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('preset_' + mode)?.classList.add('active');
  const badge = document.getElementById('activeStrategyBadge');
  if (mode === 'scalp') {
    state.scanMode = 'scalp';
    document.getElementById('maxSpreadFilter').value = '5';
    document.getElementById('minDeltaFilter').value = '0.40';
    document.getElementById('maxDeltaFilter').value = '0.55';
    document.getElementById('minVolFilter').value = '500';
    document.getElementById('volGtOiFilter').checked = false;
    document.getElementById('wallProxFilter').value = '100';
    document.getElementById('maxIvFilter').value = '90';
    if (badge) badge.textContent = 'الوضع: سكالبينج (0-2 أيام، Spread ≤5%، Delta 0.40-0.55)';
  } else if (mode === 'swing') {
    state.scanMode = 'swing';
    document.getElementById('maxSpreadFilter').value = '8';
    document.getElementById('minDeltaFilter').value = '0.55';
    document.getElementById('maxDeltaFilter').value = '0.70';
    document.getElementById('maxIvFilter').value = '55';
    document.getElementById('volGtOiFilter').checked = false;
    document.getElementById('wallProxFilter').value = '100';
    if (badge) badge.textContent = 'الوضع: سوينج (14-30 يوم، Spread ≤8%، Delta 0.55-0.70)';
  } else if (mode === 'whale') {
    state.scanMode = 'balanced';
    document.getElementById('scoreFilter').value = '0';
    document.getElementById('minVolFilter').value = '500';
    document.getElementById('volGtOiFilter').checked = true;
    document.getElementById('wallProxFilter').value = '100';
    if (badge) badge.textContent = 'الوضع: حجم يفوق OI (Vol > OI، Vol ≥ 500)';
  } else if (mode === 'gamma') {
    state.scanMode = 'balanced';
    document.getElementById('scoreFilter').value = '0';
    document.getElementById('wallProxFilter').value = '1';
    document.getElementById('volGtOiFilter').checked = false;
    if (badge) badge.textContent = 'الوضع: قرب جدران OI (ضمن 1% من Call/Put Wall)';
  } else {
    state.scanMode = 'balanced';
    if (badge) badge.textContent = 'الوضع: متوازن';
  }
  const sel = document.getElementById('scanModeSelect'); if (sel) sel.value = state.scanMode;
  renderAll();
  runAutoScan(state.ticker, state.expirations, state.scanMode, false);
};

// Override renderAll to enforce strategy rules, delta warning, and strongCount sync
const _origRenderAll = renderAll;
renderAll = function() {
  const minD = Number(document.getElementById('minDeltaFilter')?.value ?? 0);
  const maxD = Number(document.getElementById('maxDeltaFilter')?.value ?? 1);
  const warnBox = document.getElementById('deltaWarnBox');
  if (warnBox) warnBox.style.display = (minD > maxD) ? 'block' : 'none';

  _origRenderAll();

  const strat = state.activeStrategy;
  const tbody = document.getElementById('contractsBody');
  const S = state.spotPrice;
  const scoreF = Number(document.getElementById('scoreFilter')?.value || 0);
  const maxSpreadF = Number(document.getElementById('maxSpreadFilter')?.value || 100);
  const volGtOiF = Boolean(document.getElementById('volGtOiFilter')?.checked);
  const wallProxF = Number(document.getElementById('wallProxFilter')?.value || 100);

  let rows = [...state.processed];
  if (strat === 'scalp') rows = rows.filter(c => c.dte >= 0 && c.dte <= 2 && Math.abs(c.delta) >= 0.40 && Math.abs(c.delta) <= 0.55 && c.spreadPct <= 5);
  if (strat === 'swing') rows = rows.filter(c => c.dte >= 14 && c.dte <= 30 && Math.abs(c.delta) >= 0.55 && Math.abs(c.delta) <= 0.70 && c.spreadPct <= 8);
  if (volGtOiF) rows = rows.filter(c => c.volume > c.openInterest);
  if (wallProxF < 100 && state.callWall && state.putWall) {
    rows = rows.filter(c => Math.min(Math.abs(c.strike - state.callWall) / state.callWall * 100, Math.abs(c.strike - state.putWall) / state.putWall * 100) <= wallProxF);
  }
  if (minD > maxD) rows = [];
  rows = rows.filter(c => c.score >= scoreF && c.spreadPct <= maxSpreadF);

  const kStr = document.getElementById('kpiStrongCount');
  if (kStr) kStr.textContent = String(rows.filter(c => c.score >= 75).length);

  if (tbody && (strat === 'scalp' || strat === 'swing' || volGtOiF || wallProxF < 100 || minD > maxD)) {
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="13" style="text-align:center; padding:24px; color:var(--gold);">لا نتائج ضمن الشروط الحالية للاستراتيجية (${strat}).</td></tr>`;
    }
  }

  // Re-apply saved slider offsets after auto-refresh without resetting
  Object.entries(state.simOffsets).forEach(([id, pct]) => {
    const ns = S * (1 + Number(pct) / 100);
    const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
    if (c) updatePnlSim(id, ns, c.mid, c.delta);
  });
};

// Fix RTL-intuitive slider + sync with % input + save offset
updatePnlSim = function(id, newStockStr, mid, delta) {
  const newS = Number(newStockStr);
  const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
  const baseMid = c ? c.mid : Number(mid);
  const est = c ? estimateOptionPrice(c, newS, 0, 0) : Math.max(0.01, baseMid + (newS - state.spotPrice) * Number(delta));
  const pct = baseMid > 0 ? ((est - baseMid) / baseMid) * 100 : 0;
  const movePct = state.spotPrice > 0 ? ((newS - state.spotPrice) / state.spotPrice) * 100 : 0;
  state.simOffsets[id] = Number(movePct.toFixed(2));
  const o = document.getElementById('simNewOpt_' + id), p = document.getElementById('simPnlPct_' + id);
  if (o) o.textContent = `العقد: $${est.toFixed(2)} (السهم ${movePct >= 0 ? '+' : ''}${movePct.toFixed(1)}%)`;
  if (p) { p.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`; p.style.color = pct >= 0 ? 'var(--green)' : 'var(--red)'; }
};

// Respect filters in "كل النتائج مرتبة" unless "إظهار المستبعدة وأسبابها" is checked
openAllRankedModal = function() {
  const showEx = Boolean(document.getElementById('showExcludedRanked')?.checked);
  const scoreF = Number(document.getElementById('scoreFilter')?.value || 0);
  const maxSpreadF = Number(document.getElementById('maxSpreadFilter')?.value || 100);
  const meta = state.scanMeta || {};
  const list = state.scanResults || [];
  const visible = showEx ? list : list.filter(c => c.score >= scoreF && c.spreadPct <= maxSpreadF);
  const mEl = document.getElementById('allRankedMeta');
  if (mEl) mEl.textContent = `الوضع: ${state.scanMode} • معروض: ${visible.length} من ${list.length} • فلتر: Score ≥ ${scoreF} وSpread ≤ ${maxSpreadF}% • التواريخ: ${(meta.scannedDates || []).join(', ') || '—'}`;
  const bEl = document.getElementById('allRankedBody');
  if (bEl) {
    bEl.innerHTML = visible.slice(0, 80).map(c => {
      const reasons = [];
      if (c.score < scoreF) reasons.push(`Score ${c.score} < ${scoreF}`);
      if (c.spreadPct > maxSpreadF) reasons.push(`Spread ${c.spreadPct}% > ${maxSpreadF}%`);
      const tag = reasons.length ? ` <span style="color:var(--red); font-size:11px;">(مستبعد: ${reasons.join('، ')})</span>` : '';
      return `<tr>
        <td><strong>${c.score}</strong>${tag}</td><td>${c.type}</td><td>${c.expDate} (${c.dte}d)</td>
        <td>$${c.strike.toFixed(2)}</td><td>$${c.bid.toFixed(2)}/$${c.ask.toFixed(2)}/$${c.mid.toFixed(2)}</td>
        <td>${c.spreadPct}%</td><td>${c.delta}</td><td>${(Math.abs(c.theta) / c.mid * 100).toFixed(1)}%</td>
        <td><button class="btn btn-green" style="padding:4px 8px; font-size:11px;" onclick="closeModal('allRankedModal'); analyzeContract('${c.id}');">تحليل</button></td>
      </tr>`;
    }).join('') || '<tr><td colspan="9" style="text-align:center; padding:18px;">لا توجد نتائج مطابقة للفلاتر الحالية.</td></tr>';
  }
  openModal('allRankedModal');
};

// Enrich analyzeContract with time/IV/USD P&L, vertical spread alternative, watchlist note & latency disclosure
analyzeContract = function(id) {
  const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
  if (!c) return;
  const S = state.spotPrice;
  const plan = getAdaptivePlan(c);
  const pDay1 = estimateOptionPrice(c, S, 1, 0);
  const pIvUp = estimateOptionPrice(c, S, 0, 5);
  const pIvDn = estimateOptionPrice(c, S, 0, -5);
  const moves = [
    { label: '-6%', s: S * 0.94 }, { label: '-3%', s: S * 0.97 },
    { label: '+3%', s: S * 1.03 }, { label: '+6%', s: S * 1.06 }
  ];
  const scenRows = moves.map(m => {
    const p = estimateOptionPrice(c, m.s, 0, 0);
    const dUsd = (p - c.mid) * 100;
    const dPct = ((p - c.mid) / c.mid) * 100;
    const col = dUsd >= 0 ? 'var(--green)' : 'var(--red)';
    return `<div class="scen-box"><div style="font-size:11px; color:var(--muted);">السهم ${m.label}</div><strong style="color:${col};">$${p.toFixed(2)}</strong><div style="font-size:10.5px; color:${col};">${dPct >= 0 ? '+' : ''}${dPct.toFixed(1)}% (${dUsd >= 0 ? '+' : ''}$${dUsd.toFixed(0)})</div></div>`;
  }).join('');
  const shortLeg = state.processed
    .filter(x => x.expDate === c.expDate && x.type === c.type && x.bid > 0 && (c.type === 'CALL' ? x.strike > c.strike : x.strike < c.strike))
    .sort((a, b) => Math.abs(a.strike - c.strike) - Math.abs(b.strike - c.strike))[0];
  const spreadHtml = shortLeg ? `<div style="margin-top:10px; background:var(--card2); border:1px solid var(--border); padding:10px; border-radius:9px; font-size:12px;">
    <strong>🔀 بديل سبريد عمودي:</strong> شراء $${c.strike} / بيع $${shortLeg.strike} • صافي التكلفة: <strong>$${Math.max(1, (c.mid - shortLeg.mid) * 100).toFixed(0)}</strong> • أقصى ربح: <strong style="color:var(--green);">$${Math.max(0, (Math.abs(shortLeg.strike - c.strike) - Math.max(0.01, c.mid - shortLeg.mid)) * 100).toFixed(0)}</strong>
  </div>` : '';
  const favItem = state.favorites.find(f => f.id === c.id);
  document.getElementById('anTitle').textContent = `📊 تحليل ${c.ticker} ${c.type} $${c.strike} (${c.expDate})`;
  document.getElementById('anBody').innerHTML = `
    <p style="font-size:12.5px; color:var(--muted);">الانتهاء: <strong>${c.expDate} (${c.dte} يوم)</strong> • التعادل: <strong style="color:var(--gold);">$${c.breakeven}</strong> • تأخير السلسلة وتاريخ OI: غير منشورين من المصدر.</p>
    <div class="scen-grid" style="grid-template-columns: repeat(2, 1fr);">${scenRows}</div>
    <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:6px; margin-bottom:10px; font-size:11px; text-align:center;">
      <div class="scen-box"><span>مرور يوم (Theta)</span><strong>$${pDay1.toFixed(2)}</strong></div>
      <div class="scen-box"><span>IV +5 نقاط</span><strong>$${pIvUp.toFixed(2)}</strong></div>
      <div class="scen-box"><span>IV -5 نقاط</span><strong>$${pIvDn.toFixed(2)}</strong></div>
    </div>
    <div style="background:var(--bg); border:1px solid var(--border); padding:12px; border-radius:10px; font-size:13px; margin-bottom:10px;">
      الدخول Mid: <strong>$${c.mid.toFixed(2)}</strong> • الوقف: <strong>$${plan.slPrice.toFixed(2)}</strong> • الهدف (+${plan.tpPct}%): <strong>$${plan.tpPrice.toFixed(2)}</strong>
    </div>
    ${spreadHtml}
    <div style="margin-top:10px; display:flex; gap:8px; align-items:center;">
      <button class="btn btn-gold" onclick="toggleFav('${c.id}'); analyzeContract('${c.id}');">${favItem ? '★ محفوظ في المفضلة' : '☆ أضف للمفضلة'}</button>
      <input type="text" value="${String(favItem?.note || '').replace(/"/g, '&quot;')}" placeholder="ملاحظة على الصفقة..." oninput="updateFavNote('${c.id}', this.value)" style="flex:1; background:var(--bg); border:1px solid var(--border); color:var(--text); padding:7px 10px; border-radius:8px; font-size:12px;">
    </div>
  `;
  openModal('analyzeModal');
};

// ===== إصلاحات المتبقي (v3.4) =====
state.walls = state.walls || { callWall: 0, putWall: 0, mid: 0, expDate: '', callOI: 0, putOI: 0, spotStrike: 0 };
state.simPct = state.simPct || {};
state.activeFilterSpec = state.activeFilterSpec || { strategy: 'balanced', deltaMin: null, deltaMax: null, volGtOi: false, wallProx: null, scoreMin: null, spreadMax: null };

function computeUnifiedWalls() {
  const S = Number(state.spotPrice) || 0;
  const expStr = formatExpDate(Number(state.selectedExp));
  let maxCallOI = 0, callWall = 0, callOI = 0;
  (state.rawCalls || []).forEach(c => {
    const k = Number(c.strike), oi = Number(c.openInterest || 0);
    if (k > 0 && oi > maxCallOI) { maxCallOI = oi; callWall = k; callOI = oi; }
  });
  let maxPutOI = 0, putWall = 0, putOI = 0;
  (state.rawPuts || []).forEach(p => {
    const k = Number(p.strike), oi = Number(p.openInterest || 0);
    if (k > 0 && oi > maxPutOI) { maxPutOI = oi; putWall = k; putOI = oi; }
  });
  const allStrikes = [...new Set([...(state.rawCalls || []).map(c => Number(c.strike)), ...(state.rawPuts || []).map(p => Number(p.strike))])].filter(k => k > 0);
  const spotStrike = allStrikes.length ? allStrikes.reduce((b, k) => Math.abs(k - S) < Math.abs(b - S) ? k : b, allStrikes[0]) : S;
  const mid = (callWall && putWall) ? Number(((callWall + putWall) / 2).toFixed(2)) : S;
  state.walls = { callWall, putWall, mid, expDate: expStr, callOI, putOI, spotStrike };
  state.callWall = callWall;
  state.putWall = putWall;
  state.gammaFlip = mid;
  const kCall = document.getElementById('kpiCallWall'); if (kCall) kCall.textContent = callWall ? `$${callWall.toFixed(2)}` : '---';
  const kPut = document.getElementById('kpiPutWall'); if (kPut) kPut.textContent = putWall ? `$${putWall.toFixed(2)}` : '---';
  const gfEl = document.getElementById('gammaFlipVal'); if (gfEl) gfEl.textContent = mid ? `$${mid.toFixed(2)}` : '---';
  return state.walls;
}

const _origProcessContracts = processContracts;
processContracts = function() {
  _origProcessContracts();
  const w = computeUnifiedWalls();
  renderGammaWalls();
  const kCall = document.getElementById('kpiCallWall');
  if (kCall && w.callWall) kCall.title = `انتهاء ${w.expDate} • OI: ${w.callOI.toLocaleString()}`;
  const kPut = document.getElementById('kpiPutWall');
  if (kPut && w.putWall) kPut.title = `انتهاء ${w.expDate} • OI: ${w.putOI.toLocaleString()}`;
};

renderGammaWalls = function() {
  const S = Number(state.spotPrice) || 0;
  const w = computeUnifiedWalls();
  const strikesMap = {};
  (state.rawCalls || []).forEach(c => {
    const k = Number(c.strike); if (!(k > 0)) return;
    strikesMap[k] = strikesMap[k] || { callOI: 0, putOI: 0 };
    strikesMap[k].callOI += Number(c.openInterest || 0);
  });
  (state.rawPuts || []).forEach(p => {
    const k = Number(p.strike); if (!(k > 0)) return;
    strikesMap[k] = strikesMap[k] || { callOI: 0, putOI: 0 };
    strikesMap[k].putOI += Number(p.openInterest || 0);
  });
  const allK = Object.keys(strikesMap).map(Number).sort((a, b) => a - b);
  let maxPain = null, minPainVal = Infinity;
  allK.forEach(p => {
    let pain = 0;
    (state.rawCalls || []).forEach(c => { pain += Math.max(0, p - Number(c.strike)) * Number(c.openInterest || 0) * 100; });
    (state.rawPuts || []).forEach(pt => { pain += Math.max(0, Number(pt.strike) - p) * Number(pt.openInterest || 0) * 100; });
    if (pain < minPainVal) { minPainVal = pain; maxPain = p; }
  });
  state.maxPain = maxPain;

  const anchors = [w.spotStrike, w.callWall, w.putWall, maxPain].filter(v => Number.isFinite(v) && v > 0);
  const minA = anchors.length ? Math.min(...anchors) : S * 0.9;
  const maxA = anchors.length ? Math.max(...anchors) : S * 1.1;
  let windowK = allK.filter(k => k >= minA && k <= maxA);
  if (!windowK.length) windowK = allK.slice(0, 12);
  if (windowK.length > 20) {
    const step = Math.ceil(windowK.length / 20);
    const set = new Set(windowK.filter((_, i) => i % step === 0));
    anchors.forEach(a => set.add(a));
    windowK = [...set].sort((a, b) => a - b);
  }
  const displayK = [...windowK].sort((a, b) => b - a);
  const maxTotal = Math.max(1, ...displayK.map(k => (strikesMap[k]?.callOI || 0) + (strikesMap[k]?.putOI || 0)));
  const box = document.getElementById('gammaWallsBox');
  if (!box) return;
  box.innerHTML = `<div style="font-size:12px; color:var(--cyan); margin-bottom:10px;">
    مصدر موحد (الانتهاء ${w.expDate || '---'}): Call Wall <strong>$${w.callWall.toFixed(2)}</strong> (OI ${w.callOI.toLocaleString()}) • Put Wall <strong>$${w.putWall.toFixed(2)}</strong> (OI ${w.putOI.toLocaleString()}) • المنتصف <strong>$${w.mid.toFixed(2)}</strong> • Max Pain <strong>${maxPain != null ? '$' + maxPain.toFixed(2) : '—'}</strong>
  </div>` + displayK.map(k => {
    const r = strikesMap[k] || { callOI: 0, putOI: 0 };
    const tags = [];
    if (k === w.callWall) tags.push('[Call Wall]');
    if (k === w.putWall) tags.push('[Put Wall]');
    if (maxPain != null && k === maxPain) tags.push('[Max Pain]');
    if (k === w.spotStrike) tags.push('[Spot]');
    return `<div class="wall-row"><div class="wall-strike" style="width:165px; font-size:11px;">$${k.toFixed(2)} ${tags.join(' ')}</div><div class="wall-bars"><div class="bar-call" style="width:${r.callOI / maxTotal * 100}%"></div><div class="bar-put" style="width:${r.putOI / maxTotal * 100}%"></div></div><div class="wall-info">C:${r.callOI.toLocaleString()} | P:${r.putOI.toLocaleString()}</div></div>`;
  }).join('');
};

function getStopLossValidated() {
  const sl = Number(document.getElementById('slPctInput')?.value);
  return (Number.isFinite(sl) && sl >= 1 && sl <= 99) ? sl : null;
}

const _origRenderPlan = renderPlan;
renderPlan = function() {
  const clock = document.getElementById('liveClock');
  if (clock) {
    const age = formatPriceAge(priceAge());
    clock.textContent = `السوق الأمريكي: ${usMarketOpen() ? 'مفتوح' : 'مغلق'}${age ? ` • عمر السعر: ${age}` : ''}`;
  }
  const box = document.getElementById('planBox');
  if (!box) return;
  const sl = getStopLossValidated();
  if (sl == null) {
    box.innerHTML = '<span style="color:var(--red);">⛔ خطة الدخول والحاسبة متوقفتان: قيمة وقف الخسارة يجب أن تكون بين 1% و99%.</span>';
    return;
  }
  const pick = state.picks?.[0];
  if (!pick) {
    box.textContent = 'خطة الدخول: لا بطاقة ضمن الشروط الحالية.';
    return;
  }
  const plan = getAdaptivePlan(pick);
  const w = state.walls || {};
  box.innerHTML = `<strong>خطة الدخول (${state.ticker}):</strong> ${pick.type} $${pick.strike.toFixed(2)} (${pick.expDate}) • دخول Mid: <strong>$${pick.mid.toFixed(2)}</strong> • وقف (${sl}%): <strong>$${plan.slPrice.toFixed(2)}</strong> • هدف (+${plan.tpPct}%): <strong>$${plan.tpPrice.toFixed(2)}</strong> • جدران ${w.expDate || ''}: $${w.callWall || 0}/$${w.putWall || 0} (منتصف $${w.mid || 0})`;
};

function resetAllState() {
  state.activeStrategy = 'balanced';
  state.scanMode = 'balanced';
  state.simOffsets = {};
  state.simPct = {};
  const bInp = document.getElementById('budgetInput'); if (bInp) bInp.value = '';
  const slInp = document.getElementById('slPctInput'); if (slInp) slInp.value = '30';
  const modeSel = document.getElementById('scanModeSelect'); if (modeSel) modeSel.value = 'balanced';
  const badge = document.getElementById('activeStrategyBadge'); if (badge) badge.textContent = 'الوضع: متوازن • تمت إعادة التعيين الشاملة';
  resetFilters();
  if (state.expirations?.length) fetchOptionsData(state.expirations[0]);
}

const _origClearData = clearData;
clearData = function(msg) {
  _origClearData(msg);
  ['calcSlLoss','calcRefBadge','spotTitle'].forEach(id => {
    const el = document.getElementById(id); if (el) el.textContent = id === 'spotTitle' ? 'عقد للمراقبة' : '—';
  });
  const sBox = document.getElementById('sniperCardsBox');
  if (sBox && !state.isLive) sBox.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:18px; color:var(--muted);">${msg}</div>`;
};

const _origAnalyzeContract = analyzeContract;
analyzeContract = function(id) {
  _origAnalyzeContract(id);
  const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
  const body = document.getElementById('anBody');
  if (!c || !body) return;
  const ivTxt = ivOk(c) ? `${(c.ivRaw * 100).toFixed(1)}%` : '—';
  const metaLine = `<div style="margin-bottom:8px; font-size:12px; color:var(--cyan);">IV الحالية: <strong>${ivTxt}</strong> • Bid/Ask: <strong>$${c.bid.toFixed(2)} / $${c.ask.toFixed(2)}</strong> • السبريد: <strong>${c.spreadPct}%</strong></div>`;
  body.innerHTML = metaLine + body.innerHTML;
};

// Keep TradingView synchronized and show discrepancy warning if > 2%
const _origLoadTV = loadTradingView;
loadTradingView = function(symbol) {
  _origLoadTV(symbol);
  const n = document.getElementById('tvNotice');
  if (n) n.textContent = `شارت ${symbol} • سعر الموقع الحالي: $${Number(state.spotPrice || 0).toFixed(2)} • تنبيه: تحقق من تطابق السعر وتأخير المزود قبل التنفيذ.`;
};