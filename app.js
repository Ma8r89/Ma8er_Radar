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
  activeStrategy: 'balanced',
  scanCache: {},
  scanResults: [],
  scanMeta: { scannedDates: [], failedDates: [], filteredCount: 0, lastScanAt: null },
  simOffsets: {},
  seq: 0,
  scanSeq: 0,
  abortCtrl: null,
  shownKey: '',
  marketTime: 0,
  picks: [],
  callWall: 0,
  putWall: 0,
  gammaFlip: 0,
  maxPain: null,
  trend: null,
  walls: { callWall: 0, putWall: 0, mid: 0, expDate: '', callOI: 0, putOI: 0, spotStrike: 0 },
  engineMeta: null,
  sliderAt: 0
};

const SCAN_CACHE_TTL_MS = 3 * 60 * 1000;
const SCAN_FILTERS = { maxSpreadPct: 12, minVolume: 100, minOI: 250, minDelta: 0.15, maxDelta: 0.85, maxDailyThetaPct: 8 };

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});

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

const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
function renderEngineTelemetry(data) {
  const srcEl = document.getElementById('engineSourceBadge');
  const valEl = document.getElementById('engineValidationSummary');
  const gexEl = document.getElementById('engineGexSummary');
  const warnEl = document.getElementById('engineWarningsBox');
  const unuEl = document.getElementById('engineUnusualBox');

  if (!data) {
    if (srcEl) srcEl.textContent = 'المصدر: —';
    if (valEl) valEl.textContent = 'لا توجد بيانات تحقق حالياً.';
    if (gexEl) gexEl.textContent = 'GEX (تقدير OI): —';
    if (warnEl) warnEl.textContent = '';
    if (unuEl) unuEl.textContent = 'لا توجد بيانات.';
    return;
  }

  state.engineMeta = data;
  if (srcEl) {
    srcEl.textContent = `${data.source || '—'} (${data.sourceType || 'unverified'}) • ${data.processingTimeMs != null ? data.processingTimeMs + 'ms' : ''}`;
  }

  const vr = data.validationReport;
  if (valEl) {
    valEl.textContent = vr
      ? `العقود: ${vr.validContracts ?? 0}/${vr.totalContracts ?? 0} صالحة • مكررة: ${vr.duplicateContracts ?? 0} • بدون IV: ${vr.missingIV ?? 0} • قديمة: ${vr.staleContracts ?? 0}`
      : 'تقرير التحقق غير متاح في هذا الرد (توافق خلفي).';
  }

  const gex = data.summary?.gex;
  if (gexEl) {
    gexEl.textContent = gex
      ? `Net GEX: $${Number(gex.netGexUsd || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })} (${gex.units || 'USD/1%'}) • تغطية: ${Number(gex.coveragePct || 0).toFixed(1)}% • لا يعكس مراكز صناع السوق.`
      : 'GEX غير متاح في هذا الرد.';
  }

  const warns = Array.isArray(data.warnings) ? data.warnings : [];
  if (warnEl) {
    warnEl.innerHTML = warns.map(w => `<div>⚠️ ${esc(w)}</div>`).join('');
  }

  const unusual = Array.isArray(data.summary?.unusualActivity) ? data.summary.unusualActivity : [];
  if (unuEl) {
    unuEl.innerHTML = unusual.length
      ? unusual.slice(0, 8).map(u => `<div style="padding:4px 0; border-bottom:1px dashed var(--border);">$${Number(u.strike).toFixed(2)} • Vol/OI: ${u.volOiRatio != null ? Number(u.volOiRatio).toFixed(1) : '—'} • ${esc((u.classification || []).join(', '))} • الاتجاه: ${esc(u.directionInference || 'Unknown')}</div>`).join('')
      : 'لا توجد إشارات نشاط غير اعتيادي مصنّفة في هذه السلسلة.';
  }
}

function changeTicker(sym) {
  const clean = (sym || '').trim().toUpperCase();
  const box = document.getElementById('tickerInput');
  if (!clean) {
    if (box) { box.placeholder = '⚠️ اكتب رمز السهم أولاً'; box.focus(); }
    return;
  }
  if (state.abortCtrl) { try { state.abortCtrl.abort(); } catch (_) {} }
  state.abortCtrl = new AbortController();
  state.seq = (state.seq || 0) + 1;
  state.scanSeq = (state.scanSeq || 0) + 1;
  state.scanResults = []; state.processed = []; state.picks = []; state.rawCalls = []; state.rawPuts = []; state.shownKey = '';
  state.ticker = clean;
  state.selectedExp = '';
  if (box) box.value = clean;
  const lbl = document.getElementById('lblTicker'); if (lbl) lbl.textContent = clean;
  const cLbl = document.getElementById('chartTickerLbl'); if (cLbl) cLbl.textContent = clean;
  document.querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c.textContent.trim() === clean));
  renderEngineTelemetry(null);
  const wallsBox = document.getElementById('gammaWallsBox'); if (wallsBox) wallsBox.innerHTML = '';
  const cardsBox = document.getElementById('sniperCardsBox'); if (cardsBox) cardsBox.innerHTML = '';
  clearData(`⏳ جارٍ تحميل ${esc(clean)}…`);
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
      new TradingView.widget({ autosize: true, symbol, interval: "15", timezone: "Asia/Riyadh", theme: "dark", style: "1", locale: "ar_AE", container_id: "tvContainer" });
    }
  };
  box.appendChild(script);
  const n = document.getElementById('tvNotice');
  if (n) n.textContent = `شارت ${symbol} • سعر الموقع: $${Number(state.spotPrice || 0).toFixed(2)} • تحقق من تطابق السعر وتأخير المزود.`;
}
function toggleChart() { const el = document.getElementById('tvContainer'); if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none'; }

function formatExpDate(ts) { return ts ? new Date(Number(ts) * 1000).toISOString().split('T')[0] : '---'; }
function nyDateParts(dateObj) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(dateObj).split('-').map(Number);
  return { y, m, d };
}
function calcDTE(ts, refNow = new Date()) {
  if (!ts) return 14;
  const nowP = nyDateParts(refNow), expD = new Date(Number(ts) * 1000);
  return Math.max(0, Math.round((Date.UTC(expD.getUTCFullYear(), expD.getUTCMonth(), expD.getUTCDate()) - Date.UTC(nowP.y, nowP.m - 1, nowP.d)) / 86400000));
}
function formatDteBadge(dte) {
  return dte === 0 ? '<span class="dte-pill" style="background:rgba(239,68,68,0.18);color:#fca5a5;">0DTE ⚠️</span>' : `<span class="dte-pill">${dte} يوم</span>`;
}
function formatPriceAge(sec) {
  if (sec == null || !Number.isFinite(sec)) return null;
  if (sec < 60) return `${sec}ث`;
  const m = Math.floor(sec / 60);
  return m < 60 ? `${m}د` : `${Math.floor(m / 60)}س ${m % 60}د`;
}

async function fetchMarketSentiment() {
  const base = getGasUrl();
  const pairs = [{ sym: '^GSPC', id: 'sentSpx' }, { sym: 'SPY', id: 'sentSpy' }, { sym: 'QQQ', id: 'sentQqq' }, { sym: '^VIX', id: 'sentVix' }];
  await Promise.allSettled(pairs.map(async ({ sym, id }) => {
    try {
      const res = await fetch(`${base}?symbol=${encodeURIComponent(sym)}&quote=1&_t=${Date.now()}`, { cache: 'no-store' });
      const d = await res.json();
      const price = Number(d?.price || 0), chg = Number(d?.changePercent ?? 0);
      const el = document.getElementById(id);
      if (el && price > 0) { el.textContent = `$${price.toFixed(2)} (${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%)`; el.className = chg >= 0 ? 'sent-val-up' : 'sent-val-down'; }
    } catch (_) {}
  }));
}

async function fetchStockInfo(sym) {
  const body = document.getElementById('stockInfoBody');
  const meta = document.getElementById('infoMetaBadge');
  const lbl = document.getElementById('infoTickerLbl');
  if (lbl) lbl.textContent = sym;
  try {
    const res = await fetch(`${getGasUrl()}?symbol=${encodeURIComponent(sym)}&info=1&_t=${Date.now()}`, { cache: 'no-store' });
    const d = await res.json();
    if (!d || (!d.earnings && !d.news)) throw new Error('no info');
    if (sym !== state.ticker) return;
    body.innerHTML = `<div>الأرباح القادمة: <strong>${esc(d.earnings?.nextEarningsDate || 'غير متاحة')}</strong> • عائد التوزيعات: ${d.dividendYield != null ? Number(d.dividendYield).toFixed(2) + '%' : '—'}</div>` +
      (d.news || []).map(n => `<div style="margin-top:6px"><a target="_blank" rel="noopener" style="color:var(--cyan)" href="${/^https:/.test(n.link) ? esc(n.link) : '#'}">${esc(n.title)}</a> — ${esc(n.publisher)}</div>`).join('');
    if (meta) meta.textContent = d.cacheHit ? 'كاش' : 'مباشر';
  } catch (_) {
    if (meta) meta.textContent = 'غير متاح';
    if (body) body.textContent = '⚠️ الأخبار والأرباح غير متاحة حالياً — تحقق يدوياً.';
  }
}

async function fetchOptionsData(expTs = '') {
  const statusEl = document.getElementById('connStatus');
  const reqTicker = state.ticker;
  expTs = expTs || state.selectedExp;
  if (expTs && Number(expTs) + 75600 < Date.now() / 1000) expTs = state.selectedExp = '';
  const seq = state.seq = (state.seq || 0) + 1;
  const ctrl = state.abortCtrl || new AbortController();
  state.abortCtrl = ctrl;
  const key = `${reqTicker}|${expTs || state.selectedExp}`;
  if (key !== state.shownKey) { state.shownKey = ''; clearData(`⏳ جارٍ تحميل ${esc(reqTicker)}…`); }

  let url = `${getGasUrl()}?symbol=${encodeURIComponent(reqTicker)}&_t=${Date.now()}&trend=1`;
  if (expTs) url += `&date=${expTs}`;

  try {
    const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
    const data = await res.json();
    if (seq !== state.seq || reqTicker !== state.ticker) return;
    if (!data || data.status === 'error' || (!data.calls && !data.puts) || !Number(data.price)) throw new Error(data?.message || 'رمز غير موجود أو بيانات غير صالحة');

    state.isLive = true;
    state.spotPrice = Number(data.price);
    state.marketTime = data.marketTime || 0;
    state.expirations = data.expirationDates || [];
    state.selectedExp = String(data.expirationDate || expTs || (state.expirations[0] || ''));
    state.rawCalls = data.calls || [];
    state.rawPuts = data.puts || [];
    state.trend = data.trend || null;

    renderEngineTelemetry(data);
    populateExpirations();
    showTrend(state.trend);
    const pcr = data.summary?.pcr?.volumeRatio;
    const pcrEl = document.getElementById('sentPcr');
    if (pcrEl) pcrEl.textContent = pcr != null ? Number(pcr).toFixed(2) : '—';

    const simAlert = document.getElementById('simAlert'); if (simAlert) simAlert.style.display = 'none';
    if (statusEl) { statusEl.className = 'status-pill live'; statusEl.innerHTML = '<span class="dot"></span><span>متصل</span>'; }
    const ev = document.getElementById('sentEvent');
    if (ev) ev.textContent = `⏱ جُلب: ${new Date().toLocaleTimeString('ar-SA', { hour12: false })} • ${data.source || 'Yahoo'}`;

    state.shownKey = `${reqTicker}|${state.selectedExp}`;
    processContracts();
    fetchMarketSentiment();
    fetchStockInfo(reqTicker);
    runAutoScan(reqTicker, state.expirations, state.scanMode, false);
  } catch (err) {
    if (err?.name === 'AbortError' || seq !== state.seq || reqTicker !== state.ticker) return;
    state.isLive = false;
    renderEngineTelemetry(null);
    const simAlert = document.getElementById('simAlert'); if (simAlert) simAlert.style.display = 'flex';
    if (statusEl) { statusEl.className = 'status-pill'; statusEl.innerHTML = '<span class="dot"></span><span>غير متصل</span>'; }
    clearData(`⚠️ ${esc(err.message || 'تعذر جلب البيانات')}`);
  }
}

function populateExpirations() {
  const sel = document.getElementById('expFilter'); if (!sel) return;
  sel.innerHTML = '';
  state.expirations.forEach(ts => {
    const opt = document.createElement('option');
    opt.value = ts;
    opt.textContent = `${formatExpDate(ts)} (${calcDTE(ts)} يوم)`;
    if (String(ts) === String(state.selectedExp)) opt.selected = true;
    sel.appendChild(opt);
  });
}
function onExpiryChange() { const v = document.getElementById('expFilter')?.value; if (v) fetchOptionsData(v); }
function showTrend(t) {
  const box = document.getElementById('trendBox'); if (!box) return;
  if (!t) { box.textContent = 'حالة السهم: غير متاحة'; return; }
  box.innerHTML = `<strong>حالة السهم: ${esc(t.direction || '—')}</strong> • SMA20: ${Number(t.sma20 || 0).toFixed(2)} • SMA50: ${Number(t.sma50 || 0).toFixed(2)}`;
}
function clearData(msg) {
  state.rawCalls = []; state.rawPuts = []; state.processed = []; state.picks = [];
  ['kpiPrice','kpiCallWall','kpiPutWall','kpiStrongCount','gammaFlipVal','spotMid','spotBe','spotScore','calcContracts','calcTotalCost','calcSlPrice','calcMaxLoss','calcSlLoss','calcRefBadge'].forEach(id => {
    const el = document.getElementById(id); if (el) el.textContent = '—';
  });
  const body = document.getElementById('contractsBody');
  if (body) body.innerHTML = `<tr><td colspan="13" style="text-align:center; padding:24px;">${msg}</td></tr>`;
  renderPlan();
}

function normCDF(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
function calcGreeks(S, K, T, r, sigma, isCall) {
  const safeT = Math.max(T, 1 / 365), vol = Math.max(Number(sigma) || 0.45, 0.05), sq = Math.sqrt(safeT);
  const d1 = (Math.log(S / K) + (r + 0.5 * vol * vol) * safeT) / (vol * sq), d2 = d1 - vol * sq;
  const nd1 = Math.exp(-0.5 * d1 * d1) / Math.sqrt(2 * Math.PI);
  const delta = isCall ? normCDF(d1) : normCDF(d1) - 1;
  const thetaA = -(S * nd1 * vol) / (2 * sq) - (isCall ? r * K * Math.exp(-r * safeT) * normCDF(d2) : -r * K * Math.exp(-r * safeT) * normCDF(-d2));
  return { delta: Number(delta.toFixed(2)), gamma: Number((nd1 / (S * vol * sq)).toFixed(4)), theta: Number((thetaA / 365).toFixed(3)) };
}
function rejectReason(c, S) {
  const intr = Math.max(0, c.type === 'CALL' ? S - c.strike : c.strike - S);
  if (c.T <= 0) return 'منتهي';
  if (!(c.bid > 0) || !(c.ask >= c.bid)) return 'بدون عرض/طلب';
  if (c.mid < intr * 0.998) return 'أقل من القيمة الذاتية';
  if (!(c.ivRaw > 0.05 && c.ivRaw < 3)) return 'IV غير موثوق';
  if (c.spreadPct > 12) return 'سبريد واسع';
  if (Math.abs(c.delta) < 0.15) return 'دلتا ضعيفة';
  if (c.openInterest < 100) return 'OI قليل';
  return '';
}
function scoreParts(c, S, atmIv) {
  if (rejectReason(c, S)) return { total: 0 };
  const k = x => Math.max(0, Math.min(1, x));
  const liq = 20 * k(1 - c.spreadPct / 12) + 9 * k(c.openInterest / 5000) + 6 * k(c.volume / 1000);
  const need = Math.max(0, c.type === 'CALL' ? c.strike + c.ask - S : S - (c.strike - c.ask));
  const expM = Math.max(0.01, S * c.ivRaw * Math.sqrt(c.T));
  const cost = 15 * k(1 - Math.abs(c.theta) / c.mid / 0.08) + 20 * k(1 - need / expM);
  const fit = 15 * k(1 - Math.abs(Math.abs(c.delta) - 0.5) / 0.35) + 15 * k(1 - Math.max(0, c.ivRaw / (atmIv || c.ivRaw) - 1) / 0.3);
  return { total: Math.round(liq + cost + fit) };
}
const ivOk = c => c.ivRaw > 0.05 && c.ivRaw < 3;

function computeUnifiedWalls() {
  const S = Number(state.spotPrice) || 0, expStr = formatExpDate(Number(state.selectedExp));
  let maxC = 0, cw = 0, cOI = 0, maxP = 0, pw = 0, pOI = 0;
  state.rawCalls.forEach(c => { const k = Number(c.strike), oi = Number(c.openInterest || 0); if (k > 0 && oi > maxC) { maxC = oi; cw = k; cOI = oi; } });
  state.rawPuts.forEach(p => { const k = Number(p.strike), oi = Number(p.openInterest || 0); if (k > 0 && oi > maxP) { maxP = oi; pw = k; pOI = oi; } });
  const allK = [...new Set([...state.rawCalls.map(c => Number(c.strike)), ...state.rawPuts.map(p => Number(p.strike))])].filter(k => k > 0);
  const spotStrike = allK.length ? allK.reduce((b, k) => Math.abs(k - S) < Math.abs(b - S) ? k : b, allK[0]) : S;
  const mid = (cw && pw) ? Number(((cw + pw) / 2).toFixed(2)) : S;
  state.walls = { callWall: cw, putWall: pw, mid, expDate: expStr, callOI: cOI, putOI: pOI, spotStrike };
  state.callWall = cw; state.putWall = pw; state.gammaFlip = mid;
  const kC = document.getElementById('kpiCallWall'); if (kC) kC.textContent = cw ? `$${cw.toFixed(2)}` : '---';
  const kP = document.getElementById('kpiPutWall'); if (kP) kP.textContent = pw ? `$${pw.toFixed(2)}` : '---';
  const gf = document.getElementById('gammaFlipVal'); if (gf) gf.textContent = mid ? `$${mid.toFixed(2)}` : '---';
  return state.walls;
}

function buildContracts(calls, puts, S, expTs, sym) {
  const list = [];
  const near = [...calls, ...puts].filter(x => ivOk({ ivRaw: Number(x.impliedVolatility) }))
    .sort((a, b) => Math.abs(a.strike - S) - Math.abs(b.strike - S)).slice(0, 4).map(x => Number(x.impliedVolatility));
  const atmIv = near.length ? near.reduce((a, b) => a + b, 0) / near.length : 0;
  const side = (arr, type) => arr.forEach(item => {
    const bid = Number(item.bid || 0), ask = Number(item.ask || 0);
    if (ask <= 0.02) return;
    const mid = bid > 0 ? (bid + ask) / 2 : ask;
    const strike = Number(item.strike), eTs = Number(item.expiration || expTs);
    const T = Math.max(0, eTs + 75600 - Date.now() / 1000) / 86400 / 365;
    const ivRaw = Number(item.impliedVolatility || 0);
    const g = calcGreeks(S, strike, Math.max(T, 1 / 8760), 0.045, ivRaw || 0.45, type === 'CALL');
    const o = { id: `${sym}_${formatExpDate(eTs)}_${type}_${strike}`, ticker: sym, type, strike, expDate: formatExpDate(eTs), dte: calcDTE(eTs), expTs: eTs, T, ivRaw, bid, ask, mid, spreadPct: Number((((ask - bid) / mid) * 100).toFixed(1)), delta: g.delta, gamma: g.gamma, theta: g.theta, iv: Number(((ivRaw || 0.45) * 100).toFixed(1)), volume: Number(item.volume || 0), openInterest: Number(item.openInterest || 0), breakeven: Number((type === 'CALL' ? strike + mid : strike - mid).toFixed(2)) };
    o.score = scoreParts(o, S, atmIv).total;
    list.push(o);
  });
  side(calls, 'CALL'); side(puts, 'PUT');
  return list;
}
function processContracts() {
  const S = state.spotPrice, expTs = Number(state.selectedExp);
  state.processed = buildContracts(state.rawCalls, state.rawPuts, S, expTs, state.ticker);
  document.getElementById('kpiPrice').textContent = `$${S.toFixed(2)}`;
  document.getElementById('kpiActiveExp').textContent = `${formatExpDate(expTs)} (${calcDTE(expTs)} يوم)`;
  document.getElementById('tvNotice').textContent = `شارت ${state.ticker} • سعر الموقع: $${S.toFixed(2)} • تحقق من تطابق السعر وتأخير المزود قبل التنفيذ.`;
  computeUnifiedWalls();
  renderGammaWalls();
  renderAll();
}

function renderGammaWalls() {
  const w = computeUnifiedWalls(), S = state.spotPrice;
  const map = {};
  state.rawCalls.forEach(c => { const k = Number(c.strike); if (k > 0) { map[k] = map[k] || { c: 0, p: 0 }; map[k].c += Number(c.openInterest || 0); } });
  state.rawPuts.forEach(p => { const k = Number(p.strike); if (k > 0) { map[k] = map[k] || { c: 0, p: 0 }; map[k].p += Number(p.openInterest || 0); } });
  const keys = Object.keys(map).map(Number).sort((a, b) => Math.abs(a - S) - Math.abs(b - S)).slice(0, 14).sort((a, b) => b - a);
  const maxT = Math.max(1, ...keys.map(k => map[k].c + map[k].p));
  const box = document.getElementById('gammaWallsBox'); if (!box) return;
  box.innerHTML = `<div style="font-size:12px; color:var(--cyan); margin-bottom:8px;">الانتهاء ${w.expDate}: Call Wall $${w.callWall} • Put Wall $${w.putWall} • المنتصف $${w.mid} • عقود: C=${state.rawCalls.length} / P=${state.rawPuts.length}</div>` +
    keys.map(k => `<div class="wall-row"><div class="wall-strike" style="width:140px;">$${k.toFixed(2)} ${k === w.spotStrike ? '[Spot]' : ''}</div><div class="wall-bars"><div class="bar-call" style="width:${map[k].c / maxT * 100}%"></div><div class="bar-put" style="width:${map[k].p / maxT * 100}%"></div></div><div class="wall-info">C:${map[k].c.toLocaleString()} | P:${map[k].p.toLocaleString()}</div></div>`).join('');
}

function sortBy(col) { state.sortDir = state.sortCol === col && state.sortDir === 'desc' ? 'asc' : 'desc'; state.sortCol = col; renderAll(); }
function sizeFor(c, cap) {
  const unit = c.mid * 100; if (!(cap > 0) || !(unit > 0)) return 0;
  const byCash = Math.floor(cap / unit);
  if (document.getElementById('sizeMode')?.value !== 'risk') return byCash;
  const sl = Number(document.getElementById('slPctInput')?.value) / 100;
  const risk = cap * Number(document.getElementById('riskPctInput')?.value) / 100;
  return sl > 0 && risk > 0 ? Math.min(byCash, Math.floor(risk / (unit * sl) + 1e-9)) : 0;
}

function renderAll() {
  const minD = Number(document.getElementById('minDeltaFilter')?.value ?? 0);
  const maxD = Number(document.getElementById('maxDeltaFilter')?.value ?? 1);
  const warn = document.getElementById('deltaWarnBox'); if (warn) warn.style.display = minD > maxD ? 'block' : 'none';

  const typeF = document.getElementById('typeFilter')?.value || 'ALL';
  const scoreF = Number(document.getElementById('scoreFilter')?.value || 0);
  const maxP = Number(document.getElementById('maxPriceFilter')?.value) || 999;
  const rawBudget = Number(document.getElementById('budgetInput')?.value);
  const budget = Number.isFinite(rawBudget) && rawBudget > 0 ? rawBudget : 0;
  const maxSp = Number(document.getElementById('maxSpreadFilter')?.value) || 100;
  const minV = Number(document.getElementById('minVolFilter')?.value) || 0;
  const minO = Number(document.getElementById('minOiFilter')?.value) || 0;
  const maxIv = Number(document.getElementById('maxIvFilter')?.value) || 300;
  const volGtOi = Boolean(document.getElementById('volGtOiFilter')?.checked);
  const wallProx = Number(document.getElementById('wallProxFilter')?.value) || 100;

  let filtered = minD > maxD ? [] : state.processed.filter(c => {
    if (typeF !== 'ALL' && c.type !== typeF) return false;
    if (c.score < scoreF || c.ask > maxP || c.spreadPct > maxSp || c.volume < minV || c.openInterest < minO || c.iv > maxIv) return false;
    if (volGtOi && c.volume <= c.openInterest) return false;
    const money = document.getElementById('moneynessFilter').value;
    if (money !== 'ALL') {
      const S = state.spotPrice, m = Math.abs(c.strike - S) / S <= 0.02 ? 'ATM' : ((c.type === 'CALL') === (c.strike < S) ? 'ITM' : 'OTM');
      if (m !== money) return false;
    }
    const absD = Math.abs(c.delta); if (absD < minD || absD > maxD) return false;
    if (wallProx < 100 && state.callWall && state.putWall) {
      if (Math.min(Math.abs(c.strike - state.callWall) / state.callWall * 100, Math.abs(c.strike - state.putWall) / state.putWall * 100) > wallProx) return false;
    }
    return true;
  }).map(c => ({ ...c, qty: sizeFor(c, budget) }));

  // فصل الفرز عن التوصية نهائياً
  const rankedByScore = [...filtered].filter(c => c.score > 0 && (!budget || c.qty > 0)).sort((a, b) => b.score - a.score);
  state.picks = rankedByScore;
  const best = state.picks[0];

  const k = state.sortCol, dir = state.sortDir === 'asc' ? 1 : -1;
  const sortedForTable = [...filtered].sort((a, b) => dir * (typeof a[k] === 'string' ? a[k].localeCompare(b[k]) : (a[k] || 0) - (b[k] || 0)));
  document.querySelectorAll('thead th[onclick]').forEach(th => {
    let s = th.querySelector('.sort-arrow');
    if (!s) { s = document.createElement('span'); s.className = 'sort-arrow'; th.appendChild(s); }
    s.textContent = th.getAttribute('onclick').includes(`'${k}'`) ? (dir > 0 ? '▲' : '▼') : '';
  });

  if (best) {
    document.getElementById('spotName').textContent = `${best.ticker} ${best.type} $${best.strike.toFixed(2)}`;
    document.getElementById('spotExpBadge').textContent = `📅 ${best.expDate} (${best.dte}d)`;
    document.getElementById('spotMid').textContent = `$${best.mid.toFixed(2)}`;
    document.getElementById('spotBe').textContent = `$${best.breakeven.toFixed(2)}`;
    document.getElementById('spotScore').textContent = `${best.score}/100`;
    document.getElementById('spotAnalyzeBtn').onclick = () => analyzeContract(best.id);
  }
  document.getElementById('spotDesc').textContent = best ? `أعلى عقد ضمن الفلاتر • دلتا ${best.delta} • سبريد ${best.spreadPct}%` : 'لا يوجد عقد ضمن الشروط الحالية.';
  if (!best) ['spotName','spotExpBadge','spotMid','spotBe','spotScore'].forEach(id => { document.getElementById(id).textContent = '—'; });
  const kStr = document.getElementById('kpiStrongCount'); if (kStr) kStr.textContent = String(filtered.filter(c => c.score >= 75).length);
  const topSub = document.getElementById('kpiTopScoreSub');
  if (topSub) { const maxS = filtered.length ? Math.max(...filtered.map(c => c.score)) : 0; topSub.textContent = `أعلى تقييم في الجدول: ${maxS}/100`; }

  const tbody = document.getElementById('contractsBody');
  if (tbody) {
    tbody.innerHTML = sortedForTable.length ? sortedForTable.map(c => `<tr>
      <td><button class="star-btn ${state.favorites.some(f => f.id === c.id) ? 'saved' : ''}" onclick="toggleFav('${c.id}')">★</button></td>
      <td><span class="score-badge ${c.score >= 75 ? 'score-high' : 'score-mid'}">${c.score}</span></td>
      <td><span class="${c.type === 'CALL' ? 'type-call' : 'type-put'}">${c.type}</span></td>
      <td>${c.expDate} ${formatDteBadge(c.dte)}</td>
      <td>$${c.strike.toFixed(2)}</td>
      <td dir="ltr" style="unicode-bidi:isolate;">$${c.bid.toFixed(2)} / $${c.ask.toFixed(2)}</td>
      <td dir="ltr" style="unicode-bidi:isolate;">${c.spreadPct}%</td><td dir="ltr" style="unicode-bidi:isolate;">${c.delta}</td><td dir="ltr" style="unicode-bidi:isolate;">${c.theta}</td>
      <td>${c.volume.toLocaleString()} / ${c.openInterest.toLocaleString()}</td>
      <td>$${c.breakeven.toFixed(2)}</td>
      <td>${budget > 0 ? c.qty + ' عقد' : '—'}</td>
      <td><button class="btn btn-green" style="padding:5px 10px; font-size:12px;" onclick="analyzeContract('${c.id}')">تحليل</button></td>
    </tr>`).join('') : '<tr><td colspan="13" style="text-align:center; padding:24px;">لا نتائج ضمن الشروط الحالية.</td></tr>';
  }
  const favC = document.getElementById('favCount'); if (favC) favC.textContent = state.favorites.length;
  updateRiskCalculator(best, budget);
  renderPlan();
}

function updateRiskCalculator(ref, budget) {
  const set = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = t; };
  const resetCalc = (msg = '—') => {
    set('calcContracts', msg);
    ['calcTotalCost', 'calcSlPrice', 'calcSlLoss', 'calcMaxLoss', 'calcRefBadge'].forEach(id => set(id, '—'));
  };
  const sl = Number(document.getElementById('slPctInput')?.value);
  if (!(sl >= 1 && sl <= 99)) return resetCalc('—');
  if (!(budget > 0)) return resetCalc('— أدخل ميزانيتك');
  if (!ref) return resetCalc('—');
  const unit = ref.mid * 100, qty = sizeFor(ref, budget);
  if (qty <= 0) return resetCalc('0 عقد (الميزانية أقل من عقد)');
  set('calcContracts', `${qty} عقد`);
  set('calcTotalCost', `$${(qty * unit).toFixed(0)}`);
  set('calcSlPrice', `$${(ref.mid * (1 - sl / 100)).toFixed(2)}`);
  set('calcSlLoss', `$${(qty * unit * sl / 100).toFixed(0)}`);
  set('calcMaxLoss', `$${(qty * unit).toFixed(0)}`);
  set('calcRefBadge', `(${ref.ticker} ${ref.type} $${ref.strike})`);
}

function getAdaptivePlan(c) {
  const baseSl = Number(document.getElementById('slPctInput')?.value) || 30;
  const slPct = c.dte <= 2 ? Math.min(baseSl, 20) : (c.dte >= 14 ? Math.max(baseSl, 25) : baseSl);
  const tpPct = c.dte <= 2 ? 25 : (c.dte >= 14 ? 45 : 35);
  return { slPct, tpPct, slPrice: Math.max(0.01, c.mid * (1 - slPct / 100)), tpPrice: c.mid * (1 + tpPct / 100) };
}

function analyzeContract(id) {
  const c = state.processed.find(x => x.id === id) || state.scanResults.find(x => x.id === id); if (!c) return;
  const plan = getAdaptivePlan(c);
  document.getElementById('anTitle').textContent = `📊 ${c.ticker} ${c.type} $${c.strike} (${c.expDate})`;
  document.getElementById('anBody').innerHTML = `<p>IV: <strong>${ivOk(c) ? (c.ivRaw * 100).toFixed(1) + '%' : '—'}</strong> • Bid/Ask: <strong>$${c.bid.toFixed(2)}/$${c.ask.toFixed(2)}</strong> • السبريد: <strong>${c.spreadPct}%</strong></p><p>Mid: <strong>$${c.mid.toFixed(2)}</strong> • الوقف: <strong>$${plan.slPrice.toFixed(2)}</strong> • الهدف: <strong>$${plan.tpPrice.toFixed(2)}</strong></p>`;
  openModal('analyzeModal');
}

function toggleFav(id) {
  const idx = state.favorites.findIndex(f => f.id === id);
  if (idx > -1) state.favorites.splice(idx, 1);
  else { const c = state.processed.find(x => x.id === id) || state.scanResults.find(x => x.id === id); if (c) state.favorites.push({ ...c, note: '' }); }
  localStorage.setItem('opt_favs_v3', JSON.stringify(state.favorites));
  renderAll();
}
function renderFavorites() {
  const box = document.getElementById('favBody'); if (!box) return;
  box.innerHTML = state.favorites.length ? state.favorites.map(f => `<div>${esc(f.ticker)} ${esc(f.type)} $${Number(f.strike).toFixed(2)} (${esc(f.expDate)}) <button onclick="toggleFav('${f.id}');renderFavorites();">حذف</button></div>`).join('') : '<p>لا توجد عقود محفوظة.</p>';
}

const MODE_DTE = { balanced: [0, 45], scalp: [0, 2], swing: [14, 30] };
const PRESETS = {
  scalp: ['سكالبينج', { minDeltaFilter: 0.35, maxDeltaFilter: 0.55, maxIvFilter: 90 }],
  swing: ['سوينج', { minDeltaFilter: 0.5, maxDeltaFilter: 0.7, maxIvFilter: 55 }],
  whale: ['Vol > OI', {}],
  gamma: ['قرب الجدران', { wallProxFilter: 1 }]
};
function markPreset(name) {
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.toggle('active', b.id === 'preset_' + name));
  document.getElementById('activeStrategyBadge').textContent = `الوضع: ${PRESETS[name]?.[0] || 'متوازن'}`;
  document.getElementById('scanModeSelect').value = state.scanMode;
}
function clearFilterInputs() {
  ['maxSpreadFilter','minVolFilter','minOiFilter','minDeltaFilter','maxDeltaFilter','maxIvFilter','wallProxFilter','maxPriceFilter'].forEach(id => { const el = document.getElementById(id); el.value = el.defaultValue; });
  ['typeFilter','scoreFilter','moneynessFilter','sizeMode'].forEach(id => { const el = document.getElementById(id); const i = [...el.options].findIndex(o => o.defaultSelected); el.selectedIndex = Math.max(0, i); });
  document.getElementById('volGtOiFilter').checked = false;
}
function resetFilters() { clearFilterInputs(); state.scanMode = state.activeStrategy = 'balanced'; markPreset('balanced'); renderAll(); runAutoScan(state.ticker, state.expirations, 'balanced'); }
function resetAllState() { state.simOffsets = {}; document.getElementById('budgetInput').value = ''; state.sortCol = 'score'; state.sortDir = 'desc'; resetFilters(); }
function toggleAdvancedFilters() { document.getElementById('advFiltersBox')?.classList.toggle('open'); }
function applyPreset(name) {
  clearFilterInputs();
  Object.entries(PRESETS[name][1]).forEach(([id, v]) => { document.getElementById(id).value = v; });
  document.getElementById('volGtOiFilter').checked = name === 'whale';
  state.activeStrategy = name; state.scanMode = MODE_DTE[name] ? name : 'balanced';
  markPreset(name); renderAll();
  const [lo, hi] = MODE_DTE[state.scanMode], inRange = ts => calcDTE(Number(ts)) >= lo && calcDTE(Number(ts)) <= hi;
  const exp = state.expirations.find(inRange);
  if (exp && !inRange(state.selectedExp)) fetchOptionsData(String(exp));
  else runAutoScan(state.ticker, state.expirations, state.scanMode);
}
function onScanModeChange(m) { state.scanMode = m; runAutoScan(state.ticker, state.expirations, m); }

async function runAutoScan(ticker, expirations, mode = 'balanced', force = false) {
  const sym = String(ticker || '').toUpperCase(), seq = ++state.scanSeq;
  const ctrl = state.abortCtrl || new AbortController();
  const statusEl = document.getElementById('scanProgressText');
  const [lo, hi] = MODE_DTE[mode] || MODE_DTE.balanced;
  const targets = (expirations || []).map(ts => ({ ts: Number(ts), dte: calcDTE(Number(ts)) })).filter(x => x.dte >= lo && x.dte <= hi).sort((a, b) => a.dte - b.dte).slice(0, 6);
  if (!targets.length) { state.scanResults = []; statusEl.textContent = `لا يوجد انتهاء بين ${lo} و${hi} يوماً.`; renderScanCardsUI([]); return; }
  const cacheKey = `${sym}|${mode}`;
  if (!force && state.scanCache[cacheKey] && Date.now() - state.scanCache[cacheKey].ts < SCAN_CACHE_TTL_MS) { state.scanResults = state.scanCache[cacheKey].results; statusEl.textContent = `نتائج محفوظة (أقل من 3 دقائق): ${state.scanResults.length} عقد`; renderScanCardsUI(state.scanResults); return; }
  const collected = [];
  let failed = 0;
  for (let i = 0; i < targets.length; i++) {
    if (seq !== state.scanSeq || state.ticker !== sym) return;
    if (statusEl) statusEl.textContent = `جارٍ مسح ${i + 1} من ${targets.length}...`;
    try {
      let calls = state.rawCalls, puts = state.rawPuts, spot = state.spotPrice;
      if (String(targets[i].ts) !== String(state.selectedExp)) {
        const res = await fetch(`${getGasUrl()}?symbol=${encodeURIComponent(sym)}&date=${targets[i].ts}&_t=${Date.now()}`, { cache: 'no-store', signal: ctrl.signal });
        const d = await res.json();
        if (d.status === 'error') throw new Error(d.code);
        spot = Number(d.price || spot); calls = d.calls || []; puts = d.puts || [];
      }
      buildContracts(calls, puts, spot, targets[i].ts, sym).forEach(o => {
        if (o.score > 0 && o.spreadPct <= SCAN_FILTERS.maxSpreadPct && o.volume >= SCAN_FILTERS.minVolume && o.openInterest >= SCAN_FILTERS.minOI) collected.push(o);
      });
    } catch (err) {
      if (err?.name === 'AbortError') return;
      failed++;
    }
  }
  if (seq !== state.scanSeq || state.ticker !== sym) return;
  collected.sort((a, b) => b.score - a.score);
  state.scanResults = collected;
  state.scanCache[cacheKey] = { ts: Date.now(), results: collected };
  if (statusEl) statusEl.textContent = `اكتمل المسح: ${collected.length} عقد${failed ? ` • تعذر ${failed} تاريخ` : ''}`;
  renderScanCardsUI(collected);
}

function renderScanCardsUI(results) {
  const box = document.getElementById('sniperCardsBox'); if (!box) return;
  const bestC = results.find(c => c.type === 'CALL'), bestP = results.find(c => c.type === 'PUT' && c.id !== bestC?.id), bestV = results.find(c => c.id !== bestC?.id && c.id !== bestP?.id);
  const cards = [bestC && ['أفضل Call', bestC], bestP && ['أفضل Put', bestP], bestV && ['أفضل قيمة', bestV]].filter(Boolean);
  if (!cards.length) {
    const fallback = (state.processed || []).filter(c => c.score >= 60).sort((a, b) => b.score - a.score)[0];
    const fbHtml = fallback
      ? `<div style="margin-top:8px;"><button class="btn btn-gold" onclick="analyzeContract('${fallback.id}')">عرض أفضل عقد من الانتهاء الحالي (${fallback.type} $${fallback.strike.toFixed(2)} • ${fallback.score})</button></div>`
      : '';
    box.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:16px; color:var(--muted);">المسح متعدد التواريخ لم يجد عقوداً تطابق SCAN_FILTERS ضمن الشروط الحالية.${fbHtml}</div>`;
    return;
  }
  const S = state.spotPrice;
  box.innerHTML = cards.map(([role, c]) => `<div class="sniper-card">
    <div class="sc-head"><div><div style="font-size:11px; color:var(--gold); font-weight:800;">${role}</div><div class="sc-title">${c.ticker} ${c.type} $${c.strike.toFixed(2)}</div><div class="sc-sub">${c.expDate} (${c.dte}d) • Mid $${c.mid.toFixed(2)}</div></div><span class="score-badge score-high">${c.score}</span></div>
    <div class="pnl-sim"><div class="pnl-sim-head"><span>حركة %</span><input type="number" step="0.5" value="${state.simOffsets[c.id] || 0}" style="width:68px" oninput="const ns=state.spotPrice*(1+Number(this.value)/100);updatePnlSim('${c.id}',ns,${c.mid},${c.delta})"></div><input type="range" min="${(S*0.9).toFixed(2)}" max="${(S*1.1).toFixed(2)}" step="0.01" value="${(S*(1+(state.simOffsets[c.id]||0)/100)).toFixed(2)}" oninput="updatePnlSim('${c.id}',this.value,${c.mid},${c.delta})"><div class="pnl-sim-out"><span id="simNewOpt_${c.id}">Mid: $${c.mid.toFixed(2)}</span><span id="simPnlPct_${c.id}">0.0%</span></div></div>
    <div class="sc-actions"><button class="btn btn-green" onclick="analyzeContract('${c.id}')">تحليل</button><button class="btn btn-gold" onclick="openShareCard('${c.id}')">📤 مشاركة</button></div>
  </div>`).join('');
}

function updatePnlSim(id, newStockStr, mid, delta) {
  const newS = Number(newStockStr), movePct = state.spotPrice > 0 ? ((newS - state.spotPrice) / state.spotPrice) * 100 : 0;
  state.simOffsets[id] = Number(movePct.toFixed(2));
  const est = Math.max(0.01, Number(mid) + (newS - state.spotPrice) * Number(delta));
  const pct = ((est - mid) / mid) * 100;
  const o = document.getElementById('simNewOpt_' + id), p = document.getElementById('simPnlPct_' + id);
  if (o) o.textContent = `العقد: $${est.toFixed(2)} (${movePct >= 0 ? '+' : ''}${movePct.toFixed(1)}%)`;
  if (p) { p.textContent = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`; p.style.color = pct >= 0 ? 'var(--green)' : 'var(--red)'; }
}

function openAllRankedModal() {
  document.getElementById('allRankedMeta').textContent = `${(state.scanResults || []).length} عقد • يعرض أول 60`;
  document.getElementById('allRankedBody').innerHTML = (state.scanResults || []).slice(0, 60).map(c => `<tr><td>${c.score}</td><td>${c.type}</td><td>${c.expDate}</td><td>$${c.strike.toFixed(2)}</td><td>$${c.mid.toFixed(2)}</td><td>${c.spreadPct}%</td><td>${c.delta}</td><td>${(Math.abs(c.theta)/c.mid*100).toFixed(1)}%</td><td><button class="btn btn-green" onclick="closeModal('allRankedModal');analyzeContract('${c.id}')">تحليل</button></td></tr>`).join('') || '<tr><td colspan="9">لا توجد نتائج.</td></tr>';
  openModal('allRankedModal');
}

function buildSharePayload(id) {
  const c = state.processed.find(x => x.id === id) || state.scanResults.find(x => x.id === id); if (!c) return null;
  const plan = getAdaptivePlan(c);
  const text = `MA8ER PLUS+ | ${c.ticker} ${c.type} $${c.strike.toFixed(2)} (${c.expDate})\nMid: $${c.mid.toFixed(2)} • Score: ${c.score}/100 • الوقف: $${plan.slPrice.toFixed(2)} • الهدف: $${plan.tpPrice.toFixed(2)}\nليست توصية استثمارية.`;
  return { c, text, plan };
}
function openShareCard(id) { window.currentShareId = id; const p = buildSharePayload(id); if (!p) return; document.getElementById('sharePreviewBox').innerHTML = `<div class="share-preview"><h4>${p.c.ticker} ${p.c.type} $${p.c.strike.toFixed(2)}</h4><pre style="white-space:pre-wrap; text-align:right; font-size:12px;">${p.text}</pre></div>`; openModal('shareModal'); }
function copyShareText() { const p = buildSharePayload(window.currentShareId); if (p && navigator.clipboard) { navigator.clipboard.writeText(p.text); alert('تم نسخ النص.'); } }
async function shareCardAsText(id) { const p = buildSharePayload(id); if (p && navigator.share) { try { await navigator.share({ text: p.text }); return; } catch (_) {} } copyShareText(); }
function renderShareCanvas(p) {
  const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1350;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#0b0f19'; ctx.fillRect(0, 0, 1080, 1350);
  ctx.direction = 'rtl'; ctx.textAlign = 'right'; ctx.fillStyle = '#f59e0b'; ctx.font = 'bold 48px Tahoma, sans-serif';
  ctx.fillText(`MA8ER PLUS+ | ${p.c.ticker} ${p.c.type} $${p.c.strike.toFixed(2)}`, 990, 160);
  ctx.fillStyle = '#f1f5f9'; ctx.font = '36px Tahoma, sans-serif';
  [`الانتهاء: ${p.c.expDate} (${p.c.dte}d)`, `Mid: $${p.c.mid.toFixed(2)} • Score: ${p.c.score}/100`, `الوقف: $${p.plan.slPrice.toFixed(2)} • الهدف: $${p.plan.tpPrice.toFixed(2)}`, 'ليست توصية استثمارية.'].forEach((l, i) => ctx.fillText(l, 990, 320 + i * 110));
  return canvas;
}
function shareCardAsImage(id) { const p = buildSharePayload(id); if (!p) return; renderShareCanvas(p).toBlob(async b => { if (!b) return; const f = new File([b], `${p.c.ticker}.png`, { type: 'image/png' }); if (navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f] }); return; } catch (_) {} } downloadCardImage(id); }); }
function downloadCardImage(id) { const p = buildSharePayload(id); if (!p) return; const a = document.createElement('a'); a.href = renderShareCanvas(p).toDataURL('image/png'); a.download = `${p.c.ticker}.png`; a.click(); }

function onHamburgerClick() { if (sessionStorage.getItem('ma8er_admin_unlocked') === '1') openDrawer(); else openModal('pinModal'); }
function verifyPin() { if (document.getElementById('pinInput').value.trim() === (localStorage.getItem('ma8er_admin_pin') || '2026')) { sessionStorage.setItem('ma8er_admin_unlocked', '1'); closeModal('pinModal'); syncAdminUI(); openDrawer(); } else document.getElementById('pinError').classList.add('show'); }
function openDrawer() { document.getElementById('drawerBackdrop')?.classList.add('open'); document.getElementById('adminDrawer')?.classList.add('open'); }
function closeDrawer() { document.getElementById('drawerBackdrop')?.classList.remove('open'); document.getElementById('adminDrawer')?.classList.remove('open'); }
function applyAdminToggles() { localStorage.setItem('ma8er_show_sniper', document.getElementById('toggleSniperPanel').checked ? '1' : '0'); localStorage.setItem('ma8er_show_server', document.getElementById('toggleServerBtn').checked ? '1' : '0'); syncAdminUI(); }
function syncAdminUI() { document.getElementById('sniperSectionPanel')?.classList.toggle('admin-hidden', localStorage.getItem('ma8er_show_sniper') === '0'); document.getElementById('serverSettingsBtn')?.classList.toggle('admin-hidden', localStorage.getItem('ma8er_show_server') !== '1'); }
function saveNewPin() { const np = document.getElementById('newPinInput').value.trim(); if (np) localStorage.setItem('ma8er_admin_pin', np); }
function lockAdminSession() { sessionStorage.removeItem('ma8er_admin_unlocked'); closeDrawer(); syncAdminUI(); }

// عطل NYSE لعام 2027 — حدّثها سنوياً
const HOLIDAYS = ['2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24'];
function usMarketOpen() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const m = Number(p.hour) * 60 + Number(p.minute);
  const n = nyDateParts(new Date()), day = `${n.y}-${String(n.m).padStart(2, '0')}-${String(n.d).padStart(2, '0')}`;
  return !['Sat', 'Sun'].includes(p.weekday) && !HOLIDAYS.includes(day) && m >= 570 && m < (day === '2027-11-26' ? 780 : 960);
}
const priceAge = () => state.marketTime ? Math.max(0, Math.round(Date.now() / 1000 - state.marketTime)) : null;

function renderPlan() {
  const clock = document.getElementById('liveClock');
  if (clock) { const age = formatPriceAge(priceAge()); clock.textContent = `السوق الأمريكي: ${usMarketOpen() ? 'مفتوح' : 'مغلق'}${age ? ` • عمر السعر: ${age}` : ''}`; }
  const stale = !usMarketOpen() || priceAge() == null || priceAge() > 1200;
  document.getElementById('staleNote').style.display = stale && state.processed.length ? 'block' : 'none';
  const box = document.getElementById('planBox'); if (!box) return;
  const sl = Number(document.getElementById('slPctInput')?.value);
  if (!(sl >= 1 && sl <= 99)) { box.innerHTML = '<span style="color:var(--red);">⛔ الوقف يجب أن يكون بين 1% و99%.</span>'; return; }
  const pick = state.picks?.[0];
  if (!pick) { box.textContent = 'خطة الدخول: لا بطاقة ضمن الشروط الحالية.'; return; }
  const plan = getAdaptivePlan(pick);
  box.innerHTML = `<strong>${stale ? '⚠️ للمرجعية فقط — ' : ''}خطة الدخول:</strong> ${pick.ticker} ${pick.type} $${pick.strike.toFixed(2)} • Mid: <strong>$${pick.mid.toFixed(2)}</strong> • وقف: <strong>$${plan.slPrice.toFixed(2)}</strong> • هدف: <strong>$${plan.tpPrice.toFixed(2)}</strong>`;
}

window.addEventListener('DOMContentLoaded', () => {
  const tInp = document.getElementById('tickerInput');
  tInp?.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); changeTicker(tInp.value); } });
  syncAdminUI(); loadTradingView(state.ticker); fetchOptionsData(); renderPlan();
  let tick = 0;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); const b = document.getElementById('installBtn'); b.style.display = ''; b.onclick = () => { e.prompt(); b.style.display = 'none'; }; });
  setInterval(() => { renderPlan(); tick++; if ((usMarketOpen() || tick % 5 === 0) && !document.hidden && Date.now() - (state.sliderAt || 0) > 60000) fetchOptionsData(state.selectedExp); }, 60000);
  document.addEventListener('input', e => { if (e.target.type === 'range') state.sliderAt = Date.now(); });
});
