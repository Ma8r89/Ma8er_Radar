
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
  favorites: JSON.parse(localStorage.getItem('opt_favs_v3') || '[]')
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
let deferredPrompt;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  document.getElementById('installBtn').style.display = 'inline-flex';
});
document.getElementById('installBtn').addEventListener('click', async () => {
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
    document.getElementById('gasUrlInput').value = localStorage.getItem('nvda_gas_url') || '';
  }
  if (id === 'favModal') renderFavorites();
  document.getElementById(id).classList.add('open');
}
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function saveSettings() {
  const url = document.getElementById('gasUrlInput').value.trim();
  if (url) localStorage.setItem('nvda_gas_url', url);
  closeModal('settingsModal');
  fetchOptionsData();
}

function changeTicker(sym) {
  const clean = (sym || '').trim().toUpperCase();
  const box = document.getElementById('tickerInput');
  if (!clean) { box.placeholder = '⚠️ اكتب رمز السهم أولاً'; box.focus(); return; }
  state.ticker = clean;
  state.selectedExp = '';
  document.getElementById('tickerInput').value = clean;
  document.getElementById('lblTicker').textContent = clean;
  document.getElementById('chartTickerLbl').textContent = clean;
  document.querySelectorAll('.chip').forEach(c => {
    c.classList.toggle('active', c.textContent === clean);
  });
  loadTradingView(clean);
  fetchOptionsData();
}

function loadTradingView(symbol) {
  const box = document.getElementById('tvContainer');
  box.innerHTML = '';
  const script = document.createElement('script');
  script.src = 'https://s3.tradingview.com/tv.js';
  script.onload = () => {
    if (window.TradingView) {
      new TradingView.widget({
        autosize: true,
        symbol: symbol,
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
  el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function formatExpDate(ts) {
  if (!ts) return '---';
  const d = new Date(ts * 1000);
  return d.toISOString().split('T')[0];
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
  // طوابع انتهاء الخيارات في Yahoo تمثل منتصف الليل UTC ليوم الانتهاء
  const expDate = new Date(Number(ts) * 1000);
  const expParts = {
    y: expDate.getUTCFullYear(),
    m: expDate.getUTCMonth() + 1,
    d: expDate.getUTCDate()
  };
  const utcToday = Date.UTC(nowParts.y, nowParts.m - 1, nowParts.d);
  const utcExp = Date.UTC(expParts.y, expParts.m - 1, expParts.d);
  return Math.max(0, Math.round((utcExp - utcToday) / 86400000));
}

function formatDteBadge(dte) {
  if (dte === 0) {
    return '<span class="dte-pill" style="background:rgba(239,68,68,0.18);border-color:rgba(239,68,68,0.55);color:#fca5a5;">0DTE ⚠️ ينتهي اليوم</span>';
  }
  return `<span class="dte-pill">${dte} يوم</span>`;
}

function formatSentSpan(elId, price, chgPct) {
  const el = document.getElementById(elId);
  if (!el || price == null || isNaN(price) || price <= 0) return;
  const pct = Number(chgPct || 0);
  const sign = pct >= 0 ? '+' : '';
  el.textContent = `$${Number(price).toFixed(2)} (${sign}${pct.toFixed(2)}%)`;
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

  await Promise.allSettled(
    pairs.map(async ({ sym, id }) => {
      try {
        const url = `${baseUrl}?symbol=${encodeURIComponent(sym)}&_t=${Date.now()}`;
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return;
        const d = await res.json();
        if (!d || d.status === 'error') return;
        const price = Number(d.price || d.spotPrice || d.regularMarketPrice || 0);
        const chg = Number(d.changePercent ?? d.regularMarketChangePercent ?? 0);
        if (price > 0) requestAnimationFrame(() => formatSentSpan(id, price, chg));
      } catch (_) {}
    })
  );

  // حساب Put/Call Ratio فعلياً من سلسلة العقود الحالية عند توفرها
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
    const url = `${getGasUrl()}?symbol=${encodeURIComponent(ticker)}&info=1&_t=${Date.now()}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    if (!d || (!d.earnings && !d.news)) throw new Error('Empty info');

    const e = d.earnings || {};
    const div = d.dividends || {};
    const an = d.analyst || {};
    const expTs = Number(state.selectedExp || 0);
    const expDte = expTs ? calcDTE(expTs) : null;
    const earnWarn = (e.daysUntilEarnings != null && expDte != null && e.daysUntilEarnings >= 0 && e.daysUntilEarnings <= expDte)
      ? `<div style="margin-top:8px; padding:8px 10px; border-radius:8px; background:var(--red-bg); border:1px solid rgba(239,68,68,0.45); color:#fca5a5;">⚠️ <strong>تحذير IV Crush:</strong> موعد الأرباح (${e.nextEarningsDate}، بعد ${e.daysUntilEarnings} يوم) يقع قبل انتهاء العقد المختار (${expDte} يوم).</div>`
      : '';

    const histHtml = (e.history && e.history.length)
      ? e.history.map(h => `<span class="chip">${h.quarter || 'ربع'}: فعلي ${h.epsActual ?? '—'} / متوقع ${h.epsEstimate ?? '—'} (${h.surprisePct != null ? (h.surprisePct >= 0 ? '+' : '') + h.surprisePct + '%' : '—'})</span>`).join(' ')
      : '<span style="color:var(--muted);">لا تتوفر مقارنة أرباح سابقة في هذا الرد.</span>';

    const newsHtml = (d.news && d.news.length)
      ? '<ul style="margin:8px 0 0; padding-right:18px;">' + d.news.slice(0, 5).map(n => {
          const safeTitle = String(n.title || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          const safeLink = /^https?:\/\//.test(n.link || '') ? n.link : '#';
          return `<li style="margin-bottom:5px;"><a href="${safeLink}" target="_blank" rel="noopener noreferrer" style="color:var(--cyan); text-decoration:none;">${safeTitle}</a> <small style="color:var(--muted);">(${n.pubDate || ''})</small></li>`;
        }).join('') + '</ul>'
      : '<div style="color:var(--muted); margin-top:6px;">لا توجد أخبار متاحة حالياً.</div>';

    if (body) {
      body.innerHTML = `
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap:8px; margin-bottom:10px;">
          <div class="scen-box"><span>الأرباح القادمة</span><strong>${e.nextEarningsDate || 'غير متاحة، تحقق يدوياً'}</strong><div style="font-size:11px; color:var(--muted);">${e.daysUntilEarnings != null ? 'متبقي ' + e.daysUntilEarnings + ' يوم' : ''}</div></div>
          <div class="scen-box"><span>تاريخ التوزيع (Ex-Div)</span><strong>${div.exDividendDate || 'غير متاح'}</strong><div style="font-size:11px; color:var(--muted);">${div.dividendYield != null ? 'عائد ' + div.dividendYield + '%' : ''}</div></div>
          <div class="scen-box"><span>تقييم المحللين / الهدف</span><strong>${an.recommendationKey || '—'}</strong><div style="font-size:11px; color:var(--muted);">${an.targetMeanPrice != null ? 'متوسط الهدف $' + Number(an.targetMeanPrice).toFixed(2) : ''}</div></div>
        </div>
        <div style="margin-bottom:8px;"><strong>مقارنة الأرباح السابقة بالمتوقعة:</strong> <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:5px;">${histHtml}</div></div>
        ${earnWarn}
        <div style="margin-top:8px;"><strong>آخر الأخبار:</strong>${newsHtml}</div>
      `;
    }
    if (meta) meta.textContent = `${d.cacheHit ? 'من الكاش' : 'مباشر'} • ${d.ivRankNote || ''}`;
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
  if (key !== state.shownKey) { state.shownKey = ''; clearData(`⏳ جارٍ تحميل ${reqTicker.replace(/[<>&"']/g, '')}…`); }
  let queryUrl = `${baseUrl}?symbol=${encodeURIComponent(state.ticker)}&_t=${Date.now()}`;
  if (expTs) queryUrl += `&date=${expTs}`;

  try {
  queryUrl += (queryUrl.includes('?') ? '&' : '?') + 'trend=1';
    const res = await fetch(queryUrl, { cache: 'no-store' });
    const data = await res.json();
    if (seq !== state.seq) return;
    if (data && data.status === 'error') throw new Error(data.message || '');
    if (!data || data.status === 'error' || data.error || (!data.calls && !data.puts) || !Number(data.price)) throw new Error('Invalid data');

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

    document.getElementById('simAlert').style.display = 'none';
    statusEl.className = 'status-pill live';
    statusEl.innerHTML = `<span class="dot"></span><span>متصل</span>`;

    const nowTime = new Date().toLocaleTimeString('ar-SA', { hour12: false });
    const ev = document.getElementById('sentEvent');
    if (ev) {
      ev.style.direction = 'rtl';
      const mktStr = data.marketTime
        ? new Date(data.marketTime * 1000).toLocaleString('ar-SA-u-ca-gregory', { hour12: false })
        : '---';
      ev.textContent = `⏱ وقت السعر: ${mktStr} • جُلب: ${nowTime}`;
    }

    state.shownKey = `${reqTicker}|${state.selectedExp}`;
    processContracts();
    fetchMarketSentiment();
    fetchStockInfo(reqTicker);
  } catch (err) {
    if (seq !== state.seq) return;
    state.shownKey = '';
    state.isLive = false;
    const unknown = /رمز|سعر للرمز|HTTP 404|Invalid data/.test(err.message);
    document.getElementById('simAlert').style.display = unknown ? 'none' : 'flex';
    statusEl.className = 'status-pill';
    statusEl.innerHTML = '<span class="dot"></span><span>غير متصل</span>';
    clearData(unknown ? 'الرمز غير موجود أو لا توجد له سلسلة خيارات' : 'تعذر جلب البيانات — لا تُعرض أي أرقام');
  }
}

function populateExpirations() {
  const sel = document.getElementById('expFilter');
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
  const val = document.getElementById('expFilter').value;
  if (val) fetchOptionsData(val);
}

function autoSelectBestExpiry() {
  if (!state.expirations.length) return;
  const ideal = state.expirations.find(ts => {
    const dte = calcDTE(ts);
    return dte >= 14 && dte <= 45;
  }) || state.expirations[Math.min(2, state.expirations.length - 1)];
  fetchOptionsData(ideal);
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
  box.innerHTML = `<strong>حالة السهم الآن — ليست توقعًا: ${v[0]}</strong><br><small>متوسط 20: ${sma20} | متوسط 50: ${sma50} | مقابل SPY خلال 20 يوم: <bdi dir="ltr">${rs20}</bdi><br>اختبار على 10 أسهم (2021–2026) لم يُظهر أن هذه الحالة تتنبأ بالحركة القادمة.</small>`;
}

function clearData(msg) {
  showTrend(null);
  state.rawCalls = []; state.rawPuts = []; state.processed = [];
  state.callWall = 0; state.putWall = 0;
  state.picks = []; state.marketTime = 0;
  setTimeout(renderPlan, 0);
  const ref = document.getElementById('calcRefBadge'); if (ref) ref.textContent = '';
  ['kpiPrice','kpiCallWall','kpiPutWall','kpiStrongCount','gammaFlipVal','spotName','spotMid','spotBe','spotScore','sentPcr',
   'calcContracts','calcTotalCost','calcSlPrice','calcMaxLoss'].forEach(id => {
    const el = document.getElementById(id); if (el) el.textContent = '---';
  });
  document.getElementById('kpiActiveExp').textContent = msg;
  const expSel = document.getElementById('expFilter'); if (expSel) expSel.innerHTML = '';
  const evEl = document.getElementById('sentEvent'); if (evEl) evEl.textContent = '⏱ بيانات سابقة / جارٍ التحديث...';
  document.getElementById('spotExpBadge').textContent = '';
  document.getElementById('spotDesc').textContent = msg;
  document.getElementById('spotAnalyzeBtn').onclick = null;
  document.getElementById('gammaWallsBox').innerHTML = '';
  document.getElementById('sniperCardsBox').innerHTML = '';
  document.getElementById('contractsBody').innerHTML = `<tr><td colspan="13" style="text-align:center; padding:24px;">${msg}</td></tr>`;
}

function normCDF(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  let prob = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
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

// جودة العقد من 100: سيولة 35 + تكلفة 35 + ملاءمة 30. لا يقيس اتجاه السهم.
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
  const expected = S * c.ivRaw * Math.sqrt(c.T);
  const cost = 15 * k(1 - Math.abs(c.theta) / c.mid / 0.08) + 20 * k(1 - needed / expected);
  const fit = 15 * k(1 - Math.abs(Math.abs(c.delta) - 0.5) / 0.35) + 15 * k(1 - Math.max(0, c.ivRaw / (atmIv || c.ivRaw) - 1) / 0.3);
  return { exec: Math.round(liquidity / 35 * 100), appeal: Math.round((cost + fit) / 65 * 100), total: Math.round(liquidity + cost + fit) };
}
function scoreContract(c, S, atmIv) { return scoreParts(c, S, atmIv).total; }

// 9+10 greeks and values; missing IV shows — (never a silent default)
function extrasHtml(c) {
  const S = state.spotPrice, ok = c.ivRaw > 0.05 && c.ivRaw < 3 && c.T > 0;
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
const ivOk = c => c.ivRaw > 0.05 && c.ivRaw < 3;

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
    const bid = Number(item.bid || 0);
    const ask = Number(item.ask || 0);
    if (ask <= 0.02) return;
    const mid = bid > 0 ? (bid + ask) / 2 : ask;
    const spreadPct = ask > 0 ? ((ask - bid) / mid) * 100 : 100;
    const strike = Number(item.strike);
    const itemExpTs = Number(item.expiration || expTs);
    const itemDate = formatExpDate(itemExpTs);
    const itemDte = calcDTE(itemExpTs);
    const T = Math.max(0, itemExpTs + 75600 - Date.now() / 1000) / 86400 / 365;
    const greeks = calcGreeks(S, strike, Math.max(T, 1 / 8760), 0.045, Number(item.impliedVolatility || 0.45), type === 'CALL');
    const breakeven = type === 'CALL' ? strike + mid : strike - mid;

    const obj = {
      id: `${state.ticker}_${itemDate}_${type}_${strike}`,
      ticker: state.ticker,
      type,
      strike,
      expDate: itemDate,
      dte: itemDte,
      expTs: itemExpTs,
      T,
      ivRaw: Number(item.impliedVolatility || 0),
      bid,
      ask,
      mid,
      spreadPct: Number(spreadPct.toFixed(1)),
      delta: greeks.delta,
      gamma: greeks.gamma,
      vega: greeks.vega,
      theta: greeks.theta,
      iv: Number(((Number(item.impliedVolatility || 0.45)) * 100).toFixed(1)),
      volume: Number(item.volume || 0),
      openInterest: Number(item.openInterest || 0),
      breakeven: Number(breakeven.toFixed(2))
    };
    const parts = scoreParts(obj, S, atm[type]);
    obj.score = parts.total; obj.exec = parts.exec; obj.appeal = parts.appeal;
    list.push(obj);
  };

  state.rawCalls.forEach(c => mapItem(c, 'CALL'));
  state.rawPuts.forEach(p => mapItem(p, 'PUT'));
  state.processed = list;

  document.getElementById('kpiPrice').textContent = `$${S.toFixed(2)}`;
  document.getElementById('kpiActiveExp').textContent = dte === 0 ? `التاريخ النشط: ${expDateStr} (0DTE ⚠️ انتهاء اليوم)` : `التاريخ النشط: ${expDateStr} (${dte} يوم)`;

  let maxCallOI = 0, callWall = S;
  state.rawCalls.forEach(c => { if (Math.abs(c.strike - S) / S <= 0.15 && c.strike >= S && (c.openInterest || 0) > maxCallOI) { maxCallOI = c.openInterest; callWall = c.strike; } });
  let maxPutOI = 0, putWall = S;
  state.rawPuts.forEach(p => { if (Math.abs(p.strike - S) / S <= 0.15 && p.strike <= S && (p.openInterest || 0) > maxPutOI) { maxPutOI = p.openInterest; putWall = p.strike; } });

  state.callWall = Number(callWall);
  state.putWall = Number(putWall);
  state.gammaFlip = Number(((state.callWall + state.putWall) / 2).toFixed(2));
  document.getElementById('kpiCallWall').textContent = `$${state.callWall.toFixed(2)}`;
  document.getElementById('kpiPutWall').textContent = `$${state.putWall.toFixed(2)}`;
  document.getElementById('kpiStrongCount').textContent = list.filter(x => x.score >= 75).length;
  const gfEl = document.getElementById('gammaFlipVal');
  if (gfEl) gfEl.textContent = `$${state.gammaFlip.toFixed(2)}`;

  document.getElementById('staleNote').style.display = (state.marketTime && Date.now() / 1000 - state.marketTime > 1200) ? 'block' : 'none';

  renderGammaWalls();
  renderAll();
}

function renderGammaWalls() {
  const S = state.spotPrice;
  const strikesMap = {};
  state.rawCalls.forEach(c => {
    if (Math.abs(c.strike - S) / S <= 0.15) {
      strikesMap[c.strike] = strikesMap[c.strike] || { callOI: 0, putOI: 0 };
      strikesMap[c.strike].callOI += (c.openInterest || 0);
    }
  });
  state.rawPuts.forEach(p => {
    if (Math.abs(p.strike - S) / S <= 0.15) {
      strikesMap[p.strike] = strikesMap[p.strike] || { callOI: 0, putOI: 0 };
      strikesMap[p.strike].putOI += (p.openInterest || 0);
    }
  });

  let strikes = Object.keys(strikesMap).map(Number).sort((a, b) => Math.abs(a - S) - Math.abs(b - S)).slice(0, 10);
  [state.callWall, state.putWall].forEach(w => {
    if (w && !strikes.includes(w)) {
      strikesMap[w] = strikesMap[w] || { callOI: 0, putOI: 0 };
      strikes.push(w);
    }
  });
  strikes = strikes.sort((a, b) => b - a);
  let maxTotal = 1;
  strikes.forEach(k => { maxTotal = Math.max(maxTotal, strikesMap[k].callOI + strikesMap[k].putOI); });

  // حساب Max Pain لتاريخ الانتهاء النشط فقط
  const allK = [...new Set([...state.rawCalls.map(c => Number(c.strike)), ...state.rawPuts.map(p => Number(p.strike))])].filter(k => k > 0);
  let maxPain = null, minPainVal = Infinity;
  allK.forEach(p => {
    let pain = 0;
    state.rawCalls.forEach(c => { pain += Math.max(0, p - Number(c.strike)) * Number(c.openInterest || 0) * 100; });
    state.rawPuts.forEach(pt => { pain += Math.max(0, Number(pt.strike) - p) * Number(pt.openInterest || 0) * 100; });
    if (pain < minPainVal) { minPainVal = pain; maxPain = p; }
  });
  state.maxPain = maxPain;

  const box = document.getElementById('gammaWallsBox');
  const closestStrike = strikes.length
    ? strikes.reduce((best, k) => Math.abs(k - S) < Math.abs(best - S) ? k : best, strikes[0])
    : null;
  const mpBar = maxPain ? `<div style="font-size:12px; color:var(--cyan); margin-bottom:10px;">🎯 <strong>Max Pain (تقدير لهذا الانتهاء فقط):</strong> <bdi dir="ltr">$${maxPain.toFixed(2)}</bdi> • لا يُعد ضماناً للإغلاق.</div>` : '';
  box.innerHTML = mpBar + strikes.map(k => {
    const { callOI, putOI } = strikesMap[k];
    const cPct = (callOI / maxTotal) * 100;
    const pPct = (putOI / maxTotal) * 100;
    const isAtm = closestStrike !== null && k === closestStrike && Math.abs(k - S) / S <= 0.015 ? ' (ATM)' : '';
    const wallTag = (k === state.callWall ? ' [Call Wall]' : '') + (k === state.putWall ? ' [Put Wall]' : '');
    return `
      <div class="wall-row">
        <div class="wall-strike" style="color:${isAtm ? 'var(--gold)' : 'var(--text)'}">$${k.toFixed(2)}${isAtm}${wallTag}</div>
        <div class="wall-bars">
          <div class="bar-call" style="width:${cPct}%"></div>
          <div class="bar-put" style="width:${pPct}%"></div>
        </div>
        <div class="wall-info">Calls: ${callOI.toLocaleString()} | Puts: ${putOI.toLocaleString()}</div>
      </div>
    `;
  }).join('');
}

function sortBy(col) {
  if (state.sortCol === col) {
    state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
  } else {
    state.sortCol = col;
    state.sortDir = (col === 'spreadPct' || col === 'strike') ? 'asc' : 'desc';
  }
  document.querySelectorAll('.sort-arrow').forEach(el => el.textContent = '');
  const arrowEl = document.getElementById('sort_' + col);
  if (arrowEl) arrowEl.textContent = state.sortDir === 'asc' ? '▲' : '▼';
  renderAll();
}

function renderAll() {
  const typeF = document.getElementById('typeFilter').value;
  const scoreF = Number(document.getElementById('scoreFilter').value);
  const maxPriceF = Number(document.getElementById('maxPriceFilter').value) || 999;
  const budget = Math.max(0, Number(document.getElementById('budgetInput').value) || 0);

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
    if (c.score < scoreF) return false;
    if (c.ask > maxPriceF) return false;
    if (c.spreadPct > maxSpreadF) return false;
    if (c.volume < minVolF) return false;
    if (c.openInterest < minOiF) return false;
    if (volGtOiF && c.volume <= c.openInterest) return false;
    const absD = Math.abs(c.delta);
    if (absD < minDeltaF || absD > maxDeltaF) return false;
    if ((c.iv || 45) > maxIvF) return false;
    if (moneynessF !== 'ALL') {
      const diffPct = Math.abs(c.strike - S) / S * 100;
      const isAtm = diffPct <= 1.5;
      const isItm = (c.type === 'CALL' && c.strike < S) || (c.type === 'PUT' && c.strike > S);
      if (moneynessF === 'ATM' && !isAtm) return false;
      if (moneynessF === 'ITM' && (!isItm || isAtm)) return false;
      if (moneynessF === 'OTM' && (isItm || isAtm)) return false;
    }
    if (wallProxF < 100 && state.callWall && state.putWall) {
      const distCall = Math.abs(c.strike - state.callWall) / state.callWall * 100;
      const distPut = Math.abs(c.strike - state.putWall) / state.putWall * 100;
      if (Math.min(distCall, distPut) > wallProxF) return false;
    }
    return true;
  }).map(c => ({
    ...c,
    qty: sizeFor(c, budget)
  }));

  filtered.sort((a, b) => {
    let valA = a[state.sortCol];
    let valB = b[state.sortCol];
    if (typeof valA === 'string') {
      return state.sortDir === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
    }
    return state.sortDir === 'asc' ? valA - valB : valB - valA;
  });

  const picks = filtered.filter(c => c.score > 0 && Math.abs(c.delta) <= 0.8 && (!budget || sizeFor(c, budget) > 0)).sort((a, b) => b.score - a.score);
  const best = picks[0];
  if (!best) {
    ['spotName','spotMid','spotBe','spotScore'].forEach(id => document.getElementById(id).textContent = '---');
    document.getElementById('spotExpBadge').textContent = '';
    document.getElementById('spotDesc').textContent = 'لا يوجد عقد صالح للتقييم الآن';
    document.getElementById('spotAnalyzeBtn').onclick = null;
  }
  if (best) {
    const movePct = (((best.breakeven - state.spotPrice) / state.spotPrice) * 100).toFixed(1);
    document.getElementById('spotName').textContent = `${best.ticker} ${best.type} $${best.strike.toFixed(2)}`;
    document.getElementById('spotExpBadge').textContent = best.dte === 0 ? `📅 0DTE ⚠️ ينتهي اليوم (${best.expDate})` : `📅 ينتهي في: ${best.expDate} (${best.dte} يوم)`;
    const neutralWarn = '';
    document.getElementById('spotDesc').textContent = `يتطلب تحرك السهم بنسبة (${movePct > 0 ? '+' : ''}${movePct}%) للوصول لنقطة التعادل • سيولة: ${best.openInterest.toLocaleString()} عقد مفتوح و${best.volume.toLocaleString()} حجم تداول.${neutralWarn}`;
    document.getElementById('spotMid').textContent = `$${best.mid.toFixed(2)}`;
    document.getElementById('spotBe').textContent = `$${best.breakeven.toFixed(2)}`;
    document.getElementById('spotScore').textContent = `${best.score}/100`;
    document.getElementById('spotAnalyzeBtn').onclick = () => analyzeContract(best.id);
  }

  const tbody = document.getElementById('contractsBody');
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="13" style="text-align:center; padding:24px; color:var(--muted);">لا توجد عقود تطابق الفلاتر الحالية — جرّب خفض الحد الأدنى للتقييم أو رفع أقصى سعر للعقد.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(c => {
    const scClass = c.score >= 75 ? 'score-high' : (c.score >= 60 ? 'score-mid' : 'score-low');
    const isSaved = state.favorites.some(f => f.id === c.id);
    const contractCost = Math.round(c.mid * 100);
    return `
      <tr>
        <td><button class="star-btn ${isSaved ? 'saved' : ''}" onclick="toggleFav('${c.id}')">★</button></td>
        <td><span class="score-badge ${scClass}">${c.score}</span></td>
        <td><span class="${c.type === 'CALL' ? 'type-call' : 'type-put'}">${c.type}</span></td>
        <td>
          <div style="font-weight:700;">${c.expDate}</div>
          ${formatDteBadge(c.dte)}
        </td>
        <td style="font-weight:800;">$${c.strike.toFixed(2)}<details style="font-weight:400; min-width:210px;"><summary>تفاصيل</summary>${extrasHtml(c)}</details></td>
        <td style="direction:ltr; text-align:right;">$${c.bid.toFixed(2)} / $${c.ask.toFixed(2)}</td>
        <td style="color:${c.spreadPct <= 5 ? 'var(--green)' : 'var(--red)'};">${c.spreadPct}%</td>
        <td><bdi dir="ltr">${ivOk(c) ? c.delta : '—'}</bdi></td>
        <td style="color:var(--red);"><bdi dir="ltr">${ivOk(c) ? c.theta : '—'}</bdi></td>
        <td>${c.volume.toLocaleString()} / ${c.openInterest.toLocaleString()}</td>
        <td>$${c.breakeven.toFixed(2)}</td>
        <td><strong>${budget > 0 ? c.qty + ' عقد' : '— أدخل ميزانيتك'}</strong> <span style="font-size:11px; color:var(--muted);">($${contractCost}/عقد)</span></td>
        <td><button class="btn btn-green" style="padding:5px 10px; font-size:12px;" onclick="analyzeContract('${c.id}')">تحليل</button></td>
      </tr>
    `;
  }).join('');
  document.getElementById('favCount').textContent = state.favorites.length;
  updateRiskCalculator(best, budget, slPct);
  if (!budget) {
    const rawBud = String(document.getElementById('budgetInput')?.value || '').trim();
    const msg = rawBud === '' ? 'أدخل الميزانية' : 'ميزانية غير صالحة';
    ['calcContracts','calcTotalCost','calcMaxLoss'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = msg;
    });
  }
  state.picks = picks;
  const top = [...state.processed].sort((a, b) => b.score - a.score)[0];
  document.getElementById('pickNote').textContent = budget ? 'أفضل العقود ضمن ميزانيتك' + (top && top.score > (picks[0]?.score || 0)
    ? ` • الأعلى خارج الترشيح (ميزانية/فلاتر/اتجاه/دلتا): ${top.type} $${top.strike} بسكور ${top.score}` : '') : '';
  renderPlan();
  const cardsToShow = true ? ['CALL', 'PUT'].flatMap(t => picks.filter(c => c.type === t).slice(0, 2)).slice(0, 3)
    : picks.slice(0, 3);
  renderSniperCards(cardsToShow, budget);
}

// نموذج تسعير موحد: Black-Scholes (مدخلات: S, K, T, r=0.045, sigma=IV, نوع العقد)
function blackScholesPrice(S, K, T, r, sigma, isCall) {
  const spot = Number(S), strike = Number(K), t = Number(T), vol = Number(sigma);
  if (!(spot > 0) || !(strike > 0) || !(vol > 0)) return 0.01;
  if (t <= 0) return Math.max(0.01, isCall ? spot - strike : strike - spot);
  const sqrtT = Math.sqrt(t);
  const d1 = (Math.log(spot / strike) + (r + 0.5 * vol * vol) * t) / (vol * sqrtT);
  const d2 = d1 - vol * sqrtT;
  const val = isCall
    ? spot * normCDF(d1) - strike * Math.exp(-r * t) * normCDF(d2)
    : strike * Math.exp(-r * t) * normCDF(-d2) - spot * normCDF(-d1);
  return Math.max(0.01, val);
}

function estimateOptionPrice(c, newS, daysPassed = 0, ivDeltaPct = 0) {
  const baseIv = (c.ivRaw > 0.05 && c.ivRaw < 3) ? c.ivRaw : 0.45;
  const newIv = Math.max(0.05, Math.min(3.0, baseIv + (Number(ivDeltaPct) || 0) / 100));
  const newT = Math.max(0, (Number(c.T) || 0) - (Number(daysPassed) || 0) / 365);
  const bsNew = blackScholesPrice(newS, c.strike, newT, 0.045, newIv, c.type === 'CALL');
  const bsBase = blackScholesPrice(state.spotPrice, c.strike, Math.max(0, Number(c.T) || 0), 0.045, baseIv, c.type === 'CALL');
  // معايرة على سعر Mid الفعلي للحفاظ على التطابق التام عند 0% و±3% و±6%
  const offset = Number(c.mid) - bsBase;
  return Math.max(0.01, bsNew + offset);
}


function getAdaptivePlan(c) {
  const baseSl = Number(document.getElementById('slPctInput')?.value) || 30;
  const slPct = c.dte <= 2 ? Math.min(baseSl, 20) : (c.dte >= 14 ? Math.max(baseSl, 25) : baseSl);
  const tpPct = c.dte <= 2 ? 25 : (c.dte >= 14 ? 45 : 35);
  return {
    slPct,
    tpPct,
    slPrice: Math.max(0.01, c.mid * (1 - slPct / 100)),
    tpPrice: c.mid * (1 + tpPct / 100)
  };
}

function analyzeContract(id) {
  const c = state.processed.find(x => x.id === id);
  if (!c) return;
  const S = state.spotPrice;
  const slRaw = Number(document.getElementById('slPctInput')?.value);
  const slValid = Number.isFinite(slRaw) && slRaw >= 1 && slRaw <= 99;
  const plan = getAdaptivePlan(c);
  const capital = Number(document.getElementById('budgetInput')?.value);
  const qty = capital > 0 ? sizeFor(c, capital) : 0;

  const moves = [
    { label: '-6%', s: S * 0.94 },
    { label: '-3%', s: S * 0.97 },
    { label: '+3%', s: S * 1.03 },
    { label: '+6%', s: S * 1.06 }
  ];
  const scenRows = moves.map(m => {
    const p = estimateOptionPrice(c, m.s, 0, 0);
    const dPct = ((p - c.mid) / c.mid) * 100;
    const dUsd = (p - c.mid) * 100;
    const col = dUsd >= 0 ? 'var(--green)' : 'var(--red)';
    return `<div class="scen-box">
      <div style="font-size:11px; color:var(--muted);">السهم ${m.label}</div>
      <strong style="color:${col}; font-size:14px;">$${p.toFixed(2)}</strong>
      <div style="font-size:10.5px; color:${col};" dir="ltr">${dPct >= 0 ? '+' : ''}${dPct.toFixed(1)}% (${dUsd >= 0 ? '+' : ''}$${dUsd.toFixed(0)})</div>
    </div>`;
  }).join('');

  const pDay1 = estimateOptionPrice(c, S, 1, 0);
  const pIvUp = estimateOptionPrice(c, S, 0, 5);
  const pIvDn = estimateOptionPrice(c, S, 0, -5);

  const exitTxt = qty >= 2
    ? `بيع ${Math.floor(qty / 2)} عقود من ${qty} عند الهدف (+${plan.tpPct}%) ورفع الوقف لنقطة الدخول.`
    : (qty === 1 ? 'خطة لعقد واحد: جني الربح كاملاً عند الهدف أو الخروج عند الوقف (لا يوجد نصف عقد).' : 'أدخل ميزانيتك لحساب خطة خروج دقيقة حسب الكمية.');

  const shortLeg = state.processed
    .filter(x => x.expDate === c.expDate && x.type === c.type && x.bid > 0 && (c.type === 'CALL' ? x.strike > c.strike : x.strike < c.strike))
    .sort((a, b) => Math.abs(a.strike - c.strike) - Math.abs(b.strike - c.strike))[0];
  let spreadHtml = '';
  if (shortLeg) {
    const width = Math.abs(shortLeg.strike - c.strike);
    const netDebit = Math.max(0.01, c.mid - shortLeg.mid);
    const maxProfit = Math.max(0, width - netDebit);
    const spreadBe = c.type === 'CALL' ? c.strike + netDebit : c.strike - netDebit;
    spreadHtml = `<div style="margin-top:10px; background:var(--card2); border:1px solid var(--border); padding:10px; border-radius:9px; font-size:12px; line-height:1.7;">
      <strong>🔀 بديل سبريد عمودي (Debit Spread):</strong> شراء $${c.strike} / بيع $${shortLeg.strike} (على Mid)<br>
      صافي التكلفة: <strong>$${(netDebit * 100).toFixed(0)}</strong> • أقصى ربح: <strong style="color:var(--green);">$${(maxProfit * 100).toFixed(0)}</strong> • التعادل: <strong>$${spreadBe.toFixed(2)}</strong>
    </div>`;
  }

  document.getElementById('anTitle').textContent = `📊 تحليل ${c.ticker} ${c.type} $${c.strike} (${c.expDate})`;
  document.getElementById('anBody').innerHTML = `
    <p style="font-size:13px; color:var(--muted);">تاريخ الانتهاء: <strong style="color:var(--text);">${c.expDate} (${c.dte} يوم)</strong> • نقطة التعادل (Mid): <strong style="color:var(--gold);">$${c.breakeven}</strong></p>
    <div style="background:rgba(245,158,11,0.12); border:1px solid rgba(245,158,11,0.35); color:var(--gold); padding:8px 10px; border-radius:8px; font-size:12px; margin-bottom:10px;">
      ⚠️ الأرباح والتوزيعات وIV Rank: غير متاحة، تحقق يدوياً قبل الدخول (تحذير IV crush قبل الأرباح وتعيين مبكر للـ ITM).
    </div>
    <div class="scen-grid" style="grid-template-columns: repeat(2, 1fr);">${scenRows}</div>
    <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:6px; margin-bottom:10px; font-size:11px; text-align:center;">
      <div class="scen-box"><span>مرور يوم (Theta)</span><strong>$${pDay1.toFixed(2)}</strong></div>
      <div class="scen-box"><span>IV +5 نقاط</span><strong>$${pIvUp.toFixed(2)}</strong></div>
      <div class="scen-box"><span>IV -5 نقاط</span><strong>$${pIvDn.toFixed(2)}</strong></div>
    </div>
    <div style="background:var(--bg); border:1px solid var(--border); padding:12px; border-radius:10px; font-size:13px; line-height:1.7;">
      <strong>🎯 خطة التنفيذ (نموذج Black-Scholes المعايَر على Mid):</strong><br>
      • <strong>الدخول:</strong> Mid <strong>$${c.mid.toFixed(2)}</strong> • <strong>الوقف:</strong> <strong>${slValid ? '$' + Math.max(0.01, c.mid * (1 - slRaw / 100)).toFixed(2) : '—'}</strong> • <strong>الهدف:</strong> <strong>$${plan.tpPrice.toFixed(2)}</strong><br>
      • <strong>خطة الخروج:</strong> ${exitTxt}
    </div>
    ${spreadHtml}
  `;
  openModal('analyzeModal');
}

function toggleFav(id) {
  const idx = state.favorites.findIndex(f => f.id === id);
  if (idx > -1) {
    state.favorites.splice(idx, 1);
  } else {
    const c = state.processed.find(x => x.id === id);
    if (c) state.favorites.push({ ...c, note: '' });
  }
  localStorage.setItem('opt_favs_v3', JSON.stringify(state.favorites));
  renderAll();
}

function updateFavNote(id, val) {
  const item = state.favorites.find(f => f.id === id);
  if (item) {
    item.note = val;
    localStorage.setItem('opt_favs_v3', JSON.stringify(state.favorites));
  }
}

function renderFavorites() {
  const box = document.getElementById('favBody');
  if (!state.favorites.length) {
    box.innerHTML = '<p style="color:var(--muted); text-align:center;">لا توجد عقود محفوظة في المفضلة بعد.</p>';
    return;
  }
  box.innerHTML = state.favorites.map(f => `
    <div style="background:var(--bg); border:1px solid var(--border); padding:12px; border-radius:10px; margin-bottom:10px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <strong>${f.ticker} ${f.type} $${f.strike} — ينتهي ${f.expDate}</strong>
        <button class="btn" style="padding:4px 8px; color:var(--red);" onclick="toggleFav('${f.id}'); renderFavorites();">حذف</button>
      </div>
      <input type="text" value="${String(f.note || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" placeholder="أضف ملاحظتك هنا (مثلاً: انتظار اختراق المقاومة)..."
        oninput="updateFavNote('${f.id}', this.value)"
        style="width:100%; background:var(--card); border:1px solid var(--border); color:var(--text); padding:7px 10px; border-radius:7px; font-size:12px;">
    </div>
  `).join('');
}


const ACCOUNT_BASE = 2000;
let lastShareText = '';

function toggleAdvancedFilters() {
  const box = document.getElementById('advFiltersBox');
  const btn = document.getElementById('advToggleBtn');
  const isOpen = box.classList.toggle('open');
  btn.textContent = isOpen ? '▲ إخفاء فلاتر السيولة واليونانيات المتقدمة' : '⚙️ إظهار فلاتر السيولة واليونانيات المتقدمة';
}

function setBudgetPct(pct, btnEl) {
  const safePct = Number(pct) || 0;
  const amount = Math.max(0, Math.round(ACCOUNT_BASE * (safePct / 100)));
  const input = document.getElementById('budgetInput');
  if (input) input.value = amount;
  document.querySelectorAll('.pct-btn').forEach(b => b.classList.remove('active'));
  if (btnEl) btnEl.classList.add('active');
  renderAll();
}

function pickExpiry(min, max) {
  const now = Date.now() / 1000;
  const ts = state.expirations.find(t => { const d = (t + 75600 - now) / 86400; return d > 0 && d >= min && d <= max + 1; });
  if (!ts) { document.getElementById('kpiActiveExp').textContent = `لا يوجد انتهاء ضمن ${min}-${max} يوم`; return; }
  const sel = [...document.querySelectorAll('select option')].find(o => o.value === String(ts));
  if (sel) sel.parentElement.value = String(ts);
  state.selectedExp = String(ts);
  fetchOptionsData(String(ts));
}

function resetDefaults() {
  ['maxSpreadFilter','minVolFilter','minOiFilter','minDeltaFilter','maxDeltaFilter','maxIvFilter','wallProxFilter','volGtOiFilter'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = el.defaultChecked;
    else if (el.tagName === 'SELECT') el.selectedIndex = Math.max(0, [...el.options].findIndex(o => o.defaultSelected));
    else el.value = el.defaultValue;
  });
}

function resetFilters() {
  resetDefaults();
  ['typeFilter','scoreFilter','maxPriceFilter','moneynessFilter'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.tagName === 'SELECT') el.selectedIndex = Math.max(0, [...el.options].findIndex(o => o.defaultSelected));
    else el.value = el.defaultValue;
  });
  document.querySelectorAll('.preset-card, .preset-btn').forEach(p => p.classList.remove('active'));
  renderAll();
}

function applyPreset(mode) {
  document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
  const activeBtn = document.getElementById('preset_' + mode);
  if (activeBtn) activeBtn.classList.add('active');

  document.getElementById('advFiltersBox').classList.add('open');
  document.getElementById('advToggleBtn').textContent = '▲ إخفاء فلاتر السيولة واليونانيات المتقدمة';

  resetDefaults();

  if (mode === 'scalp') {
    document.getElementById('scoreFilter').value = '60';
    document.getElementById('maxSpreadFilter').value = '5';
    document.getElementById('minDeltaFilter').value = '0.40';
    document.getElementById('maxDeltaFilter').value = '0.55';
    document.getElementById('minVolFilter').value = '500';
    document.getElementById('volGtOiFilter').checked = false;
    document.getElementById('wallProxFilter').value = '100';
    document.getElementById('maxIvFilter').value = '90';
    pickExpiry(0, 2);
  } else if (mode === 'swing') {
    document.getElementById('scoreFilter').value = '60';
    document.getElementById('maxSpreadFilter').value = '8';
    document.getElementById('minDeltaFilter').value = '0.55';
    document.getElementById('maxDeltaFilter').value = '0.70';
    document.getElementById('maxIvFilter').value = '55';
    document.getElementById('volGtOiFilter').checked = false;
    document.getElementById('wallProxFilter').value = '100';
    pickExpiry(14, 30);
  } else if (mode === 'whale') {
    document.getElementById('scoreFilter').value = '0';
    document.getElementById('minVolFilter').value = '500';
    document.getElementById('volGtOiFilter').checked = true;
    document.getElementById('minDeltaFilter').value = '0';
    document.getElementById('maxDeltaFilter').value = '1';
    document.getElementById('wallProxFilter').value = '100';
  } else if (mode === 'gamma') {
    document.getElementById('scoreFilter').value = '0';
    document.getElementById('wallProxFilter').value = '1';
    document.getElementById('volGtOiFilter').checked = false;
    document.getElementById('minDeltaFilter').value = '0';
    document.getElementById('maxDeltaFilter').value = '1';
  }
  renderAll();
}

function updateRiskCalculator(ref, budget, slPct) {
  const set = (id, t) => { document.getElementById(id).textContent = t; };
  const riskMode = document.getElementById('sizeMode').value === 'risk';
  const sl = Number(document.getElementById('slPctInput').value);
  const capital = Number(document.getElementById('budgetInput').value);
  const riskPct = Number(document.getElementById('riskPctInput').value);
  ['calcContracts','calcTotalCost','calcSlPrice','calcSlLoss','calcMaxLoss','calcRefBadge'].forEach(id => set(id, '—'));
  if (!(sl >= 1 && sl <= 99)) return set('calcContracts', 'الوقف يجب أن يكون بين 1% و99%');
  if (!(capital > 0)) return set('calcContracts', '— أدخل ميزانيتك');
  if (riskMode && !(riskPct > 0 && riskPct <= 100)) return set('calcContracts', 'نسبة المخاطرة بين 0 و100%');
  if (!ref || !(ref.mid > 0)) return set('calcContracts', '— لا يوجد عقد مرجعي');
  const unit = ref.mid * 100;
  const qty = sizeFor(ref, capital);
  set('calcContracts', qty ? `${qty} عقد` : `لا يكفي (العقد $${unit.toFixed(0)})`);
  set('calcTotalCost', `$${(qty * unit).toFixed(0)}`);
  set('calcSlPrice', `$${(ref.mid * (1 - sl / 100)).toFixed(2)}`);
  set('calcSlLoss', `$${(qty * unit * sl / 100).toFixed(0)}`);
  set('calcMaxLoss', `$${(qty * unit).toFixed(0)}`);
  set('calcRefBadge', `(المرجع: ${state.ticker} ${ref.type} $${ref.strike} • دخول Mid $${ref.mid.toFixed(2)})`);
}

function sizeFor(c, capital) {
  const unit = c.mid * 100;
  if (!(capital > 0) || !(unit > 0)) return 0;
  const byCash = Math.floor(capital / unit);
  if (document.getElementById('sizeMode').value !== 'risk') return byCash;
  const sl = Number(document.getElementById('slPctInput').value) / 100;
  const risk = capital * Number(document.getElementById('riskPctInput').value) / 100;
  return sl > 0 && risk > 0 ? Math.min(byCash, Math.floor(risk / (unit * sl) + 1e-9)) : 0;
}


function renderSniperCards(contracts, budget) {
  const box = document.getElementById('sniperCardsBox');
  if (!box) return;
  if (!contracts.length) {
    box.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:18px; color:var(--muted); background:var(--bg); border-radius:10px; border:1px solid var(--border);">لا توجد عقود تطابق الفلاتر الحالية — جرّب تعديل أحد الفلاتر أو الضغط على استراتيجية أخرى.</div>`;
    return;
  }
  const S = state.spotPrice;
  const minS = (S * 0.90).toFixed(2);
  const maxS = (S * 1.10).toFixed(2);

  box.innerHTML = contracts.map(c => {
    const isSaved = state.favorites.some(f => f.id === c.id);
    const highTheta = c.mid > 0 && Math.abs(c.theta) / c.mid > 0.03;
    const scClass = c.score >= 75 ? 'score-high' : (c.score >= 60 ? 'score-mid' : 'score-low');
    return `
      <div class="sniper-card">
        <div class="sc-head">
          <div>
            <div class="sc-title">${c.ticker} <span class="${c.type === 'CALL' ? 'type-call' : 'type-put'}">${c.type}</span> $${c.strike.toFixed(2)}</div>
            <div class="sc-sub">${c.dte === 0 ? '0DTE ⚠️ ينتهي اليوم: ' : 'ينتهي: '}${c.expDate} (${c.dte} يوم) • Mid: $${c.mid.toFixed(2)}</div>
          </div>
          <span class="score-badge ${scClass}">${c.score}</span>
        </div>
        <strong>${c.type === 'CALL' ? '📈 سيناريو صعود' : '📉 سيناريو هبوط'}</strong>
        <div class="sc-alerts">
          ${highTheta ? '<span class="sc-alert-red">⏳ Theta Burn مرتفع</span>' : ''}
        </div>
        <div class="sc-metrics">
          <div class="sc-m"><span>Delta</span><strong dir="ltr">${ivOk(c) ? c.delta : '—'}</strong></div>
          <div class="sc-m"><span>Theta</span><strong dir="ltr" style="color:var(--red);">${ivOk(c) ? c.theta : '—'}</strong></div>
          <div class="sc-m"><span>Spread</span><strong>${c.spreadPct}%</strong></div>
        </div>
        ${extrasHtml(c)}
        <div class="pnl-sim">
          <div class="pnl-sim-head">
            <span>محاكي الربح والخسارة (P&amp;L)</span>
            <strong style="color:var(--cyan);" id="simStock_${c.id}">$${S.toFixed(2)}</strong>
          </div>
          <input type="range" min="${minS}" max="${maxS}" step="0.5" value="${S.toFixed(2)}"
            oninput="updatePnlSim('${c.id}', this.value, ${c.mid}, ${c.delta}, '${c.type}', ${S}, ${c.gamma || 0})">
          <div class="pnl-sim-out">
            <span id="simNewOpt_${c.id}">العقد: $${c.mid.toFixed(2)}</span>
            <span id="simPnlPct_${c.id}" style="color:var(--muted);">0.0%</span>
          </div>
        </div>
        <div class="sc-actions">
          <button class="btn ${isSaved ? 'btn-gold' : ''}" onclick="toggleFav('${c.id}')">${isSaved ? '★ في المراقبة' : '☆ قائمة المراقبة'}</button>
          <button class="btn btn-green" onclick="openShareCard('${c.id}')">📤 مشاركة البطاقة</button>
        </div>
      </div>
    `;
  }).join('');
}

function updatePnlSim(id, newStockStr, mid, delta, type, baseS, gamma = 0) {
  const newS = Number(newStockStr);
  const c = state.processed.find(x => x.id === id);
  const baseMid = c ? c.mid : Number(mid);
  const estPrice = c ? estimateOptionPrice(c, newS, 0, 0) : Math.max(0.01, baseMid + (newS - state.spotPrice) * Number(delta));
  const diffPerContract = (estPrice - baseMid) * 100;
  const pnlPct = baseMid > 0 ? ((estPrice - baseMid) / baseMid) * 100 : 0;
  const sEl = document.getElementById('simStock_' + id);
  const oEl = document.getElementById('simNewOpt_' + id);
  const pEl = document.getElementById('simPnlPct_' + id);
  if (sEl) sEl.textContent = '$' + newS.toFixed(2);
  if (oEl) oEl.textContent = `العقد: $${estPrice.toFixed(2)} (${diffPerContract >= 0 ? '+' : ''}$${diffPerContract.toFixed(0)}/عقد)`;
  if (pEl) {
    pEl.textContent = (pnlPct >= 0 ? '+' : '') + pnlPct.toFixed(1) + '%';
    pEl.style.color = pnlPct >= 0 ? 'var(--green)' : 'var(--red)';
  }
}

function openShareCard(id) {
  const c = state.processed.find(x => x.id === id);
  if (!c) return;
  const logoSrc = document.querySelector('.brand-logo').src;
  const riyadhNow = new Intl.DateTimeFormat('ar-SA-u-ca-gregory', { timeZone: 'Asia/Riyadh', dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  lastShareText = `MA8ER PLUS+ | Options Radar\n${c.ticker} ${c.type} $${c.strike.toFixed(2)}\nالانتهاء: ${c.expDate} (${c.dte} يوم)\nسعر الدخول (Mid): $${c.mid.toFixed(2)}\nنقطة التعادل: $${c.breakeven.toFixed(2)}\nالتقييم: ${c.score}/100\nالإنشاء (الرياض): ${riyadhNow}\nالمصدر: Yahoo Finance عبر Apps Script • ليست توصية استثمارية.`;
  document.getElementById('sharePreviewBox').innerHTML = `
    <div class="share-preview">
      <img src="${logoSrc}" alt="MA8ER PLUS+">
      <h4>MA8ER PLUS+ | Options Radar</h4>
      <div style="font-size:18px; font-weight:900; margin-top:6px;">${c.ticker} ${c.type} $${c.strike.toFixed(2)}</div>
      <div style="font-size:12px; color:var(--muted);">الانتهاء: ${c.expDate} (${c.dte} يوم) • الرياض: ${riyadhNow}</div>
      <div class="share-grid">
        <div class="share-cell"><span>سعر الدخول (Mid)</span><strong style="color:var(--green);">$${c.mid.toFixed(2)}</strong></div>
        <div class="share-cell"><span>نقطة التعادل</span><strong style="color:var(--gold);">$${c.breakeven.toFixed(2)}</strong></div>
        <div class="share-cell"><span>التقييم الذكي</span><strong style="color:var(--cyan);">${c.score}/100</strong></div>
        <div class="share-cell"><span>Delta / Theta</span><strong dir="ltr">${c.delta} / ${c.theta}</strong></div>
      </div>
      <div style="margin-top:10px; font-size:10.5px; color:var(--muted);">المصدر: Yahoo Finance عبر Apps Script • ليست توصية استثمارية.</div>
    </div>
  `;
  openModal('shareModal');
}

function copyShareText() {
  if (navigator.clipboard && lastShareText) {
    navigator.clipboard.writeText(lastShareText);
    alert('تم نسخ تفاصيل بطاقة الصفقة جاهزة للمشاركة!');
  }
}

const DEFAULT_ADMIN_PIN = '2026';

function getAdminPin() {
  return localStorage.getItem('ma8er_admin_pin') || DEFAULT_ADMIN_PIN;
}

function isAdminUnlocked() {
  return sessionStorage.getItem('ma8er_admin_unlocked') === '1';
}

function onHamburgerClick() {
  if (isAdminUnlocked()) {
    openDrawer();
  } else {
    document.getElementById('pinInput').value = '';
    document.getElementById('pinError').classList.remove('show');
    openModal('pinModal');
    setTimeout(() => document.getElementById('pinInput').focus(), 120);
  }
}

function verifyPin() {
  const entered = document.getElementById('pinInput').value.trim();
  const errEl = document.getElementById('pinError');
  if (entered === getAdminPin()) {
    errEl.classList.remove('show');
    sessionStorage.setItem('ma8er_admin_unlocked', '1');
    closeModal('pinModal');
    syncAdminUI();
    openDrawer();
  } else {
    errEl.classList.add('show');
  }
}

function openDrawer() {
  document.getElementById('drawerBackdrop').classList.add('open');
  document.getElementById('adminDrawer').classList.add('open');
}

function closeDrawer() {
  document.getElementById('drawerBackdrop').classList.remove('open');
  document.getElementById('adminDrawer').classList.remove('open');
}

function applyAdminToggles() {
  const showSniper = document.getElementById('toggleSniperPanel').checked;
  const showServer = document.getElementById('toggleServerBtn').checked;
  localStorage.setItem('ma8er_show_sniper', showSniper ? '1' : '0');
  localStorage.setItem('ma8er_show_server', showServer ? '1' : '0');
  syncAdminUI();

  if (showSniper && isAdminUnlocked()) {
    const panel = document.getElementById('sniperSectionPanel');
    closeDrawer();
    if (panel) {
      setTimeout(() => panel.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
    }
  }
}

function syncAdminUI() {
  const savedSniper = localStorage.getItem('ma8er_show_sniper');
  const savedServer = localStorage.getItem('ma8er_show_server');
  const showSniper = savedSniper === null ? true : savedSniper === '1';
  const showServer = savedServer === '1';

  const tSniper = document.getElementById('toggleSniperPanel');
  const tServer = document.getElementById('toggleServerBtn');
  if (tSniper) tSniper.checked = showSniper;
  if (tServer) tServer.checked = showServer;

  const sniperPanel = document.getElementById('sniperSectionPanel');
  if (sniperPanel) {
    sniperPanel.classList.toggle('admin-hidden', !showSniper);
  }
  const serverBtn = document.getElementById('serverSettingsBtn');
  if (serverBtn) {
    serverBtn.classList.toggle('admin-hidden', !showServer);
  }
}

function saveNewPin() {
  const np = document.getElementById('newPinInput').value.trim();
  if (!np) return;
  localStorage.setItem('ma8er_admin_pin', np);
  document.getElementById('newPinInput').value = '';
  const msg = document.getElementById('pinSavedMsg');
  msg.style.display = 'block';
  setTimeout(() => { msg.style.display = 'none'; }, 2500);
}

function lockAdminSession() {
  sessionStorage.removeItem('ma8er_admin_unlocked');
  localStorage.setItem('ma8er_show_server', '0');
  closeDrawer();
  syncAdminUI();
}

let autoRefreshTimer;
function usMarketOpen() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  const m = Number(p.hour) * 60 + Number(p.minute);
  return !['Sat', 'Sun'].includes(p.weekday) && m >= 570 && m < 960;
}
const priceAge = () => state.marketTime ? Math.max(0, Math.round(Date.now() / 1000 - state.marketTime)) : null;

function renderPlan() {
  const box = document.getElementById('planBox');
  const clock = document.getElementById('liveClock');
  if (clock) {
    const open = usMarketOpen();
    const age = priceAge();
    clock.textContent = `السوق الأمريكي: ${open ? 'مفتوح' : 'مغلق'}${age !== null ? ` • عمر السعر: ${age}ث` : ''}`;
  }
  if (!box) return;
  const pick = (state.picks && state.picks[0]) || null;
  if (!pick) {
    box.textContent = 'خطة الدخول: لا يوجد عقد مطابق للشروط الحالية — راجع الفلاتر أو الميزانية.';
    return;
  }
  const slRaw = Number(document.getElementById('slPctInput')?.value);
  const slValid = Number.isFinite(slRaw) && slRaw >= 1 && slRaw <= 99;
  const plan = getAdaptivePlan(pick);
  const stopTxt = slValid ? `$${Math.max(0.01, pick.mid * (1 - slRaw / 100)).toFixed(2)}` : '—';
  const stopLbl = slValid ? `${slRaw}%` : '—';
  const capital = Number(document.getElementById('budgetInput')?.value);
  const qty = (capital > 0) ? sizeFor(pick, capital) : 0;
  const exitPlan = qty >= 2
    ? `بيع ${Math.floor(qty / 2)} عقود من ${qty} عند الهدف`
    : (qty === 1 ? 'خطة لعقد واحد: تأمين الربح عند الهدف أو الخروج عند الوقف' : 'خطة الخروج: أدخل ميزانيتك لحساب الكمية');
  const earnWarn = ' • ⚠️ الأرباح: غير متاحة، تحقق يدوياً';
  box.innerHTML = `<strong>خطة الدخول:</strong> ${pick.ticker} ${pick.type} $${pick.strike.toFixed(2)} (${pick.expDate}) • دخول Mid: <strong>$${pick.mid.toFixed(2)}</strong> • وقف (${stopLbl}): <strong>${stopTxt}</strong> • هدف (+${plan.tpPct}%): <strong>$${plan.tpPrice.toFixed(2)}</strong> • ${exitPlan}${earnWarn}`;
}

window.addEventListener('DOMContentLoaded', () => {
  const tInp = document.getElementById('tickerInput');
  if (tInp) {
    tInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        changeTicker(tInp.value);
      }
    });
  }
  syncAdminUI();
  loadTradingView(state.ticker);
  fetchOptionsData();
  renderPlan();
  autoRefreshTimer = setInterval(() => {
    renderPlan();
    if (!document.hidden && Date.now() - (state.sliderAt || 0) > 60000) fetchOptionsData(state.selectedExp);
  }, 60000);
  document.addEventListener('input', e => { if (e.target.type === 'range') state.sliderAt = Date.now(); });
});

// شاشة الترحيب لمدة 3 ثوانٍ عند فتح التطبيق المثبّت فقط
(function() {
  const splash = document.getElementById('appSplash');
  if (!splash) return;
  const isApp = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (!isApp) {
    splash.remove();
    return;
  }
  splash.style.display = 'flex';
  window.addEventListener('load', () => {
    setTimeout(() => {
      splash.classList.add('hide');
      setTimeout(() => splash.remove(), 550);
    }, 3000);
  });
})();
