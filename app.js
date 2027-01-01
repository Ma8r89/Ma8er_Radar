// ===== 1. المسح التلقائي متعدد التواريخ =====
const SCAN_CACHE_TTL_MS = 3 * 60 * 1000;
const SCAN_FILTERS = {
  maxSpreadPct: 12,
  minVolume: 100,
  minOI: 250,
  minDelta: 0.15,
  maxDelta: 0.85,
  maxDailyThetaPct: 8
};

state.scanMode = state.scanMode || 'balanced';
state.scanCache = state.scanCache || {};
state.scanResults = state.scanResults || [];
state.scanMeta = { scannedDates: [], failedDates: [], rawCount: 0, filteredCount: 0, lastScanAt: null };

function formatPriceAge(sec) {
  if (sec == null || !Number.isFinite(sec)) return null;
  if (sec < 60) return `${sec}ث`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}د`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return `${hrs}س ${rem}د`;
}

function getScanExpirations(expirations) {
  const now = new Date();
  return (expirations || [])
    .map(ts => ({ ts: Number(ts), dte: calcDTE(Number(ts), now) }))
    .filter(x => x.ts > 0 && x.dte >= 0 && x.dte <= 45)
    .sort((a, b) => a.dte - b.dte)
    .slice(0, 6);
}

function passesStrictScanFilters(c, mode) {
  const dte = Number(c.dte);
  if (mode === 'scalp' && !(dte >= 0 && dte <= 2)) return false;
  if (mode === 'swing' && !(dte >= 14 && dte <= 30)) return false;
  if (c.spreadPct > SCAN_FILTERS.maxSpreadPct) return false;
  if (c.volume < SCAN_FILTERS.minVolume) return false;
  if (c.openInterest < SCAN_FILTERS.minOI) return false;
  const absD = Math.abs(c.delta);
  if (absD < SCAN_FILTERS.minDelta || absD > SCAN_FILTERS.maxDelta) return false;
  const dailyThetaPct = c.mid > 0 ? (Math.abs(c.theta) / c.mid) * 100 : 999;
  if (dailyThetaPct > SCAN_FILTERS.maxDailyThetaPct) return false;
  return c.score > 0;
}

function buildScanCards(candidates, mode) {
  const budget = Math.max(0, Number(document.getElementById('budgetInput')?.value) || 0);
  const pool = budget > 0 ? candidates.filter(c => sizeFor(c, budget) > 0) : candidates;
  const source = pool.length ? pool : candidates;

  const pickDistinct = (pred, fallbackPred) => {
    const first = source.find(c => pred(c));
    if (first) return first;
    return fallbackPred ? source.find(c => fallbackPred(c)) : null;
  };

  const bestCall = pickDistinct(c => c.type === 'CALL');
  const used = new Set([bestCall?.id].filter(Boolean));
  const bestPut = pickDistinct(c => c.type === 'PUT' && !used.has(c.id));
  if (bestPut) used.add(bestPut.id);
  const bestValue = pickDistinct(
    c => !used.has(c.id) && c.spreadPct <= 6 && Math.abs(c.delta) >= 0.4,
    c => !used.has(c.id)
  );

  const trendDir = state.trend?.direction || 'NEUTRAL';
  const tagScenario = (c) => {
    if (trendDir === 'NEUTRAL') return 'سيناريو محايد — للمراقبة';
    return c.type === 'CALL' ? 'سيناريو صعود' : 'سيناريو هبوط';
  };

  return [
    bestCall && { role: 'أفضل Call', contract: bestCall, tag: tagScenario(bestCall), budgetFiltered: budget > 0 },
    bestPut && { role: 'أفضل Put', contract: bestPut, tag: tagScenario(bestPut), budgetFiltered: budget > 0 },
    bestValue && { role: 'أفضل قيمة مقابل مخاطرة', contract: bestValue, tag: tagScenario(bestValue), budgetFiltered: budget > 0 }
  ].filter(Boolean);
}

async function runAutoScan(ticker, expirations, mode = state.scanMode, force = false) {
  const sym = String(ticker || state.ticker || '').toUpperCase();
  const scanSeq = (state.scanSeq = (state.scanSeq || 0) + 1);
  const cacheKey = `${sym}|${mode}`;
  const cached = state.scanCache[cacheKey];

  const statusEl = document.getElementById('scanProgressText');
  if (mode === 'scalp') {
    const hasScalpExp = (expirations || []).some(ts => {
      const d = calcDTE(Number(ts));
      return d >= 0 && d <= 2;
    });
    if (!hasScalpExp) {
      state.scanResults = [];
      if (statusEl) statusEl.textContent = 'لا يوجد انتهاء سكالبينج (0-2 أيام) لهذا السهم حالياً.';
      renderScanCardsUI([]);
      return;
    }
  }

  if (!force && cached && (Date.now() - cached.ts < SCAN_CACHE_TTL_MS)) {
    if (scanSeq !== state.scanSeq) return;
    state.scanResults = cached.results;
    state.scanMeta = cached.meta;
    if (statusEl) {
      statusEl.textContent = `كاش المسح (${mode}): ${cached.meta.scannedDates.length} تواريخ • آخر مسح ${new Date(cached.ts).toLocaleTimeString('ar-SA', { hour12: false })}`;
    }
    renderScanCardsUI(cached.results);
    return;
  }

  const targets = getScanExpirations(expirations);
  if (!targets.length) {
    if (statusEl) statusEl.textContent = 'لا توجد تواريخ انتهاء ضمن 45 يوماً للمسح.';
    return;
  }

  const collected = [];
  const scannedDates = [];
  const failedDates = [];
  let rawCount = 0;

  for (let i = 0; i < targets.length; i++) {
    if (scanSeq !== state.scanSeq || state.ticker !== sym) return;
    const { ts, dte } = targets[i];
    const dateStr = formatExpDate(ts);
    if (statusEl) statusEl.textContent = `جارٍ مسح ${i + 1} من ${targets.length} تواريخ (${dateStr})...`;

    try {
      let calls = [], puts = [], spot = state.spotPrice;
      if (String(ts) === String(state.selectedExp) && (state.rawCalls.length || state.rawPuts.length)) {
        calls = state.rawCalls;
        puts = state.rawPuts;
      } else {
        const url = `${getGasUrl()}?symbol=${encodeURIComponent(sym)}&date=${ts}&_t=${Date.now()}`;
        const res = await fetch(url, { cache: 'no-store' });
        const data = await res.json();
        if (!data || data.status === 'error') throw new Error(data?.message || 'Fetch error');
        spot = Number(data.price || spot);
        calls = data.calls || [];
        puts = data.puts || [];
      }

      rawCount += calls.length + puts.length;
      const atmCall = (calls.filter(x => x.impliedVolatility > 0.05 && x.impliedVolatility < 3)
        .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0] || {}).impliedVolatility;
      const atmPut = (puts.filter(x => x.impliedVolatility > 0.05 && x.impliedVolatility < 3)
        .sort((a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot))[0] || {}).impliedVolatility;

      const mapSide = (arr, type, atmIv) => arr.forEach(item => {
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
          ivRaw: Number(item.impliedVolatility || 0),
          bid, ask, mid, spreadPct,
          delta: g.delta, gamma: g.gamma, vega: g.vega, theta: g.theta,
          volume: Number(item.volume || 0),
          openInterest: Number(item.openInterest || 0),
          breakeven: Number((type === 'CALL' ? strike + mid : strike - mid).toFixed(2))
        };
        const p = scoreParts(obj, spot, atmIv);
        obj.score = p.total; obj.exec = p.exec; obj.appeal = p.appeal;
        if (passesStrictScanFilters(obj, mode)) collected.push(obj);
      });

      mapSide(calls, 'CALL', atmCall);
      mapSide(puts, 'PUT', atmPut);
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
    rawCount,
    filteredCount: collected.length,
    lastScanAt: new Date().toLocaleTimeString('ar-SA', { hour12: false })
  };
  state.scanResults = collected;
  state.scanMeta = meta;
  state.scanCache[cacheKey] = { ts: Date.now(), results: collected, meta };

  if (statusEl) {
    const failNote = failedDates.length ? ` • فشل: ${failedDates.join(', ')}` : '';
    statusEl.textContent = `اكتمل مسح ${scannedDates.length} من ${targets.length} تواريخ • ${collected.length} عقد بعد الفلاتر • آخر مسح ${meta.lastScanAt}${failNote}`;
  }
  renderScanCardsUI(collected);
}

function renderScanCardsUI(results) {
  const box = document.getElementById('sniperCardsBox');
  if (!box) return;
  const cards = buildScanCards(results || [], state.scanMode);
  if (!cards.length) {
    box.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:18px; color:var(--muted);">لا توجد عقود اجتازت فلاتر المسح الصارمة في وضع (${state.scanMode}).</div>`;
    return;
  }
  const S = state.spotPrice;
  box.innerHTML = cards.map(({ role, contract: c, tag, budgetFiltered }) => {
    const needPct = Math.max(0, (c.type === 'CALL' ? c.breakeven - S : S - c.breakeven) / S * 100);
    const expMove = c.ivRaw > 0.05 && c.ivRaw < 3 && c.T > 0 ? c.ivRaw * Math.sqrt(c.T) * 100 : null;
    const thetaDayPct = c.mid > 0 ? (Math.abs(c.theta) / c.mid * 100).toFixed(1) : '—';
    const why = `سبريد ${c.spreadPct}%، OI ${c.openInterest.toLocaleString()}، Delta ${c.delta}، Θ/يوم ${thetaDayPct}%، تعادل ${needPct.toFixed(1)}%.`;
    return `
      <div class="sniper-card">
        <div class="sc-head">
          <div>
            <div style="font-size:11px; color:var(--gold); font-weight:800;">${role} • ${tag}</div>
            <div class="sc-title">${c.ticker} <span class="${c.type === 'CALL' ? 'type-call' : 'type-put'}">${c.type}</span> $${c.strike.toFixed(2)}</div>
            <div class="sc-sub">${c.expDate} (${c.dte} يوم) • Bid/Ask/Mid: $${c.bid.toFixed(2)}/$${c.ask.toFixed(2)}/$${c.mid.toFixed(2)}</div>
          </div>
          <span class="score-badge score-high">${c.score}</span>
        </div>
        <div style="font-size:11.5px; color:var(--muted);">حركة للتعادل: <strong>${needPct.toFixed(1)}%</strong> مقابل متوقعة: <strong>${expMove != null ? '±' + expMove.toFixed(1) + '%' : '—'}</strong></div>
        <div style="font-size:11.5px; color:var(--text);"><strong>لماذا اختير:</strong> ${why}${budgetFiltered ? ' (ضمن الميزانية)' : ''}</div>
        <div class="pnl-sim">
          <div class="pnl-sim-head">
            <span>محاكي الحركة (دقة 0.01$ + %)</span>
            <input type="number" step="0.5" value="0" style="width:72px; background:var(--bg); color:var(--text); border:1px solid var(--border); border-radius:6px; padding:2px 6px; font-size:11px;"
              oninput="const ns = S * (1 + Number(this.value)/100); this.closest('.pnl-sim').querySelector('input[type=range]').value = ns.toFixed(2); updatePnlSim('${c.id}', ns, ${c.mid}, ${c.delta}, '${c.type}', ${S}, ${c.gamma || 0});">
          </div>
          <input type="range" min="${(S * 0.9).toFixed(2)}" max="${(S * 1.1).toFixed(2)}" step="0.01" value="${S.toFixed(2)}"
            oninput="updatePnlSim('${c.id}', this.value, ${c.mid}, ${c.delta}, '${c.type}', ${S}, ${c.gamma || 0})">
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

function openAllRankedModal() {
  const meta = state.scanMeta || {};
  document.getElementById('allRankedMeta').textContent =
    `الوضع: ${state.scanMode} • التواريخ: ${(meta.scannedDates || []).join(', ') || '—'} • بعد الفلاتر: ${state.scanResults.length}`;
  document.getElementById('allRankedBody').innerHTML = (state.scanResults || []).slice(0, 50).map(c => {
    const tPct = c.mid > 0 ? (Math.abs(c.theta) / c.mid * 100).toFixed(1) : '—';
    return `<tr>
      <td><strong>${c.score}</strong></td><td>${c.type}</td><td>${c.expDate} (${c.dte}d)</td>
      <td>$${c.strike.toFixed(2)}</td><td>$${c.bid.toFixed(2)}/$${c.ask.toFixed(2)}/$${c.mid.toFixed(2)}</td>
      <td>${c.spreadPct}%</td><td>${c.delta}</td><td>${tPct}%</td>
      <td><button class="btn btn-green" style="padding:4px 8px; font-size:11px;" onclick="closeModal('allRankedModal'); analyzeContract('${c.id}');">تحليل</button></td>
    </tr>`;
  }).join('') || `<tr><td colspan="9" style="text-align:center; padding:18px;">لا توجد نتائج بعد.</td></tr>`;
  openModal('allRankedModal');
}

// ===== 2. مشاركة موحدة (نص + Canvas 1080x1350) =====
function buildSharePayload(id) {
  const c = state.processed.find(x => x.id === id) || (state.scanResults || []).find(x => x.id === id);
  if (!c) return null;
  const isOpen = usMarketOpen();
  const ageSec = priceAge();
  const ageTxt = formatPriceAge(ageSec) || 'غير متاح';
  const staleWarn = (!isOpen || (ageSec != null && ageSec > 1200))
    ? '⚠️ تنبيه: السوق مغلق أو السعر غير محدّث / قديم.'
    : '';
  const plan = getAdaptivePlan(c);
  const riyadhTime = new Intl.DateTimeFormat('ar-SA-u-ca-gregory', {
    timeZone: 'Asia/Riyadh', dateStyle: 'short', timeStyle: 'short'
  }).format(new Date());
  const needPct = Math.max(0, (c.type === 'CALL' ? c.breakeven - state.spotPrice : state.spotPrice - c.breakeven) / state.spotPrice * 100);
  const reason = `سبريد ${c.spreadPct}% • OI ${c.openInterest.toLocaleString()} • Delta ${c.delta}`;
  const text = [
    `MA8ER PLUS+ | Options Radar`,
    `الشركة: ${c.ticker} (السعر: $${state.spotPrice.toFixed(2)})`,
    `العقد: ${c.type} $${c.strike.toFixed(2)} | الانتهاء: ${c.expDate} (${c.dte} يوم)`,
    `Bid/Ask/Mid: $${c.bid.toFixed(2)} / $${c.ask.toFixed(2)} / $${c.mid.toFixed(2)}`,
    `الدرجة: ${c.score}/100 | السبب: ${reason}`,
    `التعادل: $${c.breakeven.toFixed(2)} (حركة ${needPct.toFixed(1)}%)`,
    `الوقف: $${plan.slPrice.toFixed(2)} | الهدف: $${plan.tpPrice.toFixed(2)}`,
    `الرياض: ${riyadhTime} | السوق: ${isOpen ? 'مفتوح' : 'مغلق'} (عمر السعر: ${ageTxt})`,
    staleWarn,
    `المصدر: Yahoo Finance عبر Google Apps Script • ليست توصية استثمارية.`
  ].filter(Boolean).join('\n');
  return { c, text, riyadhTime, isOpen, ageTxt, staleWarn, plan, needPct };
}

function renderShareCanvas(payload) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const { c, riyadhTime, isOpen, ageTxt, staleWarn, plan, needPct } = payload;

  const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
  grad.addColorStop(0, '#0b0f19');
  grad.addColorStop(1, '#162238');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1350);

  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 6;
  ctx.strokeRect(36, 36, 1008, 1278);

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 46px Tahoma, sans-serif';
  ctx.fillText('MA8ER PLUS+ | Options Radar', 990, 130);

  ctx.fillStyle = '#f1f5f9';
  ctx.font = 'bold 64px Tahoma, sans-serif';
  ctx.fillText(`${c.ticker} ${c.type} $${c.strike.toFixed(2)}`, 990, 240);

  ctx.fillStyle = '#94a3b8';
  ctx.font = '34px Tahoma, sans-serif';
  ctx.fillText(`سعر السهم: $${state.spotPrice.toFixed(2)} • الانتهاء: ${c.expDate} (${c.dte} يوم)`, 990, 310);

  const lines = [
    `Bid / Ask / Mid: $${c.bid.toFixed(2)} / $${c.ask.toFixed(2)} / $${c.mid.toFixed(2)}`,
    `الدرجة: ${c.score}/100 • السبريد: ${c.spreadPct}% • Delta: ${c.delta}`,
    `نقطة التعادل: $${c.breakeven.toFixed(2)} (المطلوب ${needPct.toFixed(1)}%)`,
    `الوقف: $${plan.slPrice.toFixed(2)} • الهدف (+${plan.tpPct}%): $${plan.tpPrice.toFixed(2)}`,
    `حالة السوق: ${isOpen ? 'مفتوح' : 'مغلق'} • عمر السعر: ${ageTxt}`,
    `الإنشاء (الرياض): ${riyadhTime}`
  ];
  ctx.fillStyle = '#f1f5f9';
  ctx.font = '36px Tahoma, sans-serif';
  lines.forEach((line, i) => ctx.fillText(line, 990, 440 + i * 88));

  if (staleWarn) {
    ctx.fillStyle = '#fca5a5';
    ctx.font = 'bold 32px Tahoma, sans-serif';
    ctx.fillText(staleWarn, 990, 1050);
  }

  ctx.fillStyle = '#f59e0b';
  ctx.font = '28px Tahoma, sans-serif';
  ctx.fillText('المصدر: Yahoo Finance عبر Apps Script • ليست توصية استثمارية.', 990, 1240);
  return canvas;
}

async function shareCardAsText(id) {
  const p = buildSharePayload(id);
  if (!p) return;
  if (navigator.share) {
    try { await navigator.share({ title: 'MA8ER PLUS+', text: p.text }); return; } catch (_) {}
  }
  await copyCardText(id);
}

async function copyCardText(id) {
  const p = buildSharePayload(id);
  if (!p) return;
  if (navigator.clipboard) await navigator.clipboard.writeText(p.text);
  alert('تم نسخ نص البطاقة.');
}

async function shareCardAsImage(id) {
  const p = buildSharePayload(id);
  if (!p) return;
  const canvas = renderShareCanvas(p);
  canvas.toBlob(async (blob) => {
    if (!blob) return;
    const file = new File([blob], `${p.c.ticker}_${p.c.strike}.png`, { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'MA8ER PLUS+' }); return; } catch (_) {}
    }
    downloadCardImage(id);
  }, 'image/png');
}

function downloadCardImage(id) {
  const p = buildSharePayload(id);
  if (!p) return;
  const canvas = renderShareCanvas(p);
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png');
  a.download = `${p.c.ticker}_${p.c.type}_${p.c.strike}.png`;
  a.click();
  alert('تم حفظ صورة البطاقة (PNG).');
}
