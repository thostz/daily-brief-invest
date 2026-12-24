{
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const href = u => /^https:\/\//i.test(u || '') ? esc(u) : '#';

const GROUPS = { th: 'หุ้นไทย', us: 'หุ้นสหรัฐ', gold: 'ทองคำ', crypto: 'คริปโต' };
const CATS = { top: 'ข่าวสำคัญ', economy: 'เศรษฐกิจ/ลงทุน', thai: 'ไทย/การเมือง', world: 'ต่างประเทศ', tech: 'เทคโนโลยี' };
const KEYS = ['buy', 'accum', 'hold', 'reduce', 'sell'];
const KEYLAB = { buy: 'ซื้อ', accum: 'ทยอยสะสม', hold: 'ถือ / รอดู', reduce: 'ระวัง / ลดน้ำหนัก', sell: 'ขาย / หลีกเลี่ยง' };
const TH_MON = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const RANGES = { m3: ['3 ด.', 63], m6: ['6 ด.', 126], y1: ['1 ปี', 260] };

let DATA = null, BY = {}, lastHash = null, chartObs = null;
const HIST = {};
const store = {
  get(k, d) { try { const v = localStorage.getItem('db:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('db:' + k, JSON.stringify(v)); } catch { /* ไม่มี storage */ } }
};
const state = {
  newsCat: store.get('newsCat', 'top'), q: '',
  grp: store.get('grp', 'all'), sort: store.get('sort', 'overall'), rng: store.get('rng', 'm6')
};

/* ---------- รูปแบบตัวเลข/เวลา */
const nf = (v, dp = 2) => (v == null || !isFinite(v)) ? '–'
  : Number(v).toLocaleString('th-TH', { minimumFractionDigits: dp, maximumFractionDigits: dp });
const sgn = v => v > 0 ? '+' : v < 0 ? '−' : '';
const sp = (v, dp = 2) => (v == null || !isFinite(v)) ? '–' : sgn(v) + nf(Math.abs(v), dp) + '%';
const sv = (v, dp = 2) => (v == null || !isFinite(v)) ? '–' : sgn(v) + nf(Math.abs(v), dp);
const cls = v => v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
const unit = a => a.kind === 'index' ? 'จุด' : a.currency === 'THB' ? 'บาท' : (a.currency || '');
function thDate(s) {
  if (!s) return '';
  const [y, m, d] = s.split('-').map(Number);
  return `${d} ${TH_MON[m - 1]} ${String(y + 543).slice(-2)}`;
}
function rel(iso) {
  if (!iso) return '';
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'เมื่อสักครู่';
  if (m < 60) return `${m} นาทีที่แล้ว`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} ชม. ที่แล้ว`;
  return `${Math.round(h / 24)} วันที่แล้ว`;
}
const bkk = (iso, o) => new Date(iso).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', ...o });
const pill = (key, text) => `<span class="pill k-${esc(key)}">${esc(text || KEYLAB[key] || '')}</span>`;

/* ---------- แจ้งเตือนด้านบน */
function notice(html, kind = 'warn', closable = false) {
  const n = $('#notice');
  if (!html) { n.hidden = true; n.innerHTML = ''; return; }
  n.className = 'notice' + (kind === 'info' ? ' info' : '');
  n.innerHTML = html + (closable ? ' <button type="button" class="icon-btn" id="ncl" aria-label="ปิด" style="display:inline-grid;width:32px;height:32px;margin-inline-start:8px;vertical-align:middle">✕</button>' : '');
  n.hidden = false;
  const b = $('#ncl');
  if (b) b.addEventListener('click', () => { notice(''); store.set('iosHint', 1); });
}

/* ---------- โหลดข้อมูล */
async function load(force) {
  const btn = $('#refresh');
  btn.classList.add('spin');
  try {
    const r = await fetch('data/latest.json', { cache: force ? 'no-store' : 'no-cache' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const prevGen = DATA && DATA.generated_at;
    DATA = await r.json();
    BY = Object.fromEntries(DATA.assets.map(a => [a.id, a]));
    const fresh = prevGen !== DATA.generated_at;
    if (fresh) for (const k in HIST) delete HIST[k];
    updStatus();
    if (fresh || force) route(true);
  } catch (e) {
    if (!DATA) {
      $('#app').innerHTML = `<section class="band loading"><div><p>โหลดข้อมูลไม่สำเร็จ</p>
        <p class="small mute">${esc(e.message)} — ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่</p></div></section>`;
    } else {
      notice('โหลดข้อมูลใหม่ไม่สำเร็จ — กำลังแสดงข้อมูลชุดเดิม');
    }
  } finally {
    btn.classList.remove('spin');
  }
}

function updStatus() {
  const g = DATA.generated_at;
  const sameDay = bkk(g, { dateStyle: 'short' }) === bkk(new Date().toISOString(), { dateStyle: 'short' });
  $('#upd').textContent = 'อัปเดต ' + (sameDay ? '' : bkk(g, { day: 'numeric', month: 'short' }) + ' ')
    + bkk(g, { hour: '2-digit', minute: '2-digit' }) + ' น.';
  const ageH = (Date.now() - new Date(g).getTime()) / 3600000;
  if (!navigator.onLine) notice('ออฟไลน์อยู่ — แสดงข้อมูลล่าสุดที่บันทึกไว้ในเครื่อง', 'info');
  else if (ageH > 13) notice(`ข้อมูลล่าสุดเมื่อ ${esc(bkk(g, { dateStyle: 'medium', timeStyle: 'short' }))} น. — รอบอัปเดตถัดไปอาจยังไม่ทำงาน`);
  else if (!$('#ncl')) notice('');
}

/* ---------- เส้นทาง (hash) */
function route(force) {
  if (!DATA) return;
  const h = decodeURIComponent(location.hash.slice(1)) || 'news';
  if (!force && h === lastHash) return;
  const changed = h !== lastHash;
  lastHash = h;
  if (chartObs) { chartObs.disconnect(); chartObs = null; }
  let tab = 'brief';
  if (h.startsWith('a-')) { tab = 'invest'; renderDetail(h.slice(2)); }
  else if (h === 'news') { tab = 'news'; renderNews(); }
  else if (h === 'invest') { tab = 'invest'; renderInvest(); }
  else renderBrief();
  $$('[data-tab]').forEach(a => a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (changed) window.scrollTo(0, 0);
}

/* ---------- ส่วนประกอบ */
function spark(a) {
  const v = (a.spark || []).filter(x => x != null);
  if (v.length < 2) return '';
  const mn = Math.min(...v), mx = Math.max(...v), r = (mx - mn) || 1;
  const pts = v.map((x, i) => `${(i / (v.length - 1) * 100).toFixed(2)},${(28 - (x - mn) / r * 26).toFixed(2)}`).join(' ');
  const col = v[v.length - 1] >= v[0] ? 'var(--up)' : 'var(--down)';
  return `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" style="stroke:${col}"/></svg>`;
}
function newsItem(n, showCat) {
  const t = n.tone > 0 ? '<span class="dot p" title="โทนบวก"></span>' : n.tone < 0 ? '<span class="dot n" title="โทนลบ"></span>' : '';
  return `<li><a href="${href(n.link)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>
    <div class="src">${t}${showCat && n.cat && CATS[n.cat] ? `<span class="tag">${esc(CATS[n.cat])}</span>` : ''}
    <span>${esc(n.source)}</span><span>· ${esc(rel(n.time))}</span></div></li>`;
}
const firstReason = (sig, sign) => (sig.reasons.find(r => r.s === sign) || sig.reasons[0] || {}).t || '';

function headline() {
  const pos = [], neg = [], neu = [];
  for (const m of DATA.markets) (['buy', 'accum'].includes(m.key) ? pos : ['reduce', 'sell'].includes(m.key) ? neg : neu).push(m.title);
  const j = a => a.length <= 1 ? a.join('') : a.slice(0, -1).join(', ') + ' และ' + a[a.length - 1];
  if (pos.length && neg.length) return `${j(pos)}ยังเป็นบวก ส่วน${j(neg)}ควรระวัง`;
  if (neg.length) return `${j(neg)}อยู่ในโหมดระวัง` + (neu.length ? ` ขณะที่${j(neu)}ยังทรงตัว` : '');
  if (pos.length) return `${j(pos)}ส่งสัญญาณบวก` + (neu.length ? ` ขณะที่${j(neu)}ยังทรงตัว` : '');
  return 'ตลาดส่วนใหญ่ทรงตัว รอสัญญาณใหม่';
}

function strip(m) {
  const lead = BY[m.ids[0]];
  if (!lead) return '';
  let meta = `${pill(m.key, m.label)}`;
  if (m.breadth && m.group !== 'gold' && m.group !== 'crypto') meta += `<span>เหนือ SMA50 ${m.breadth.above50}/${m.breadth.n} ตัว</span>`;
  if (m.group === 'gold' && lead.gta) meta += `<span>สมาคมฯ ทองแท่งขายออก <b class="num">${nf(lead.gta.bar_sell, 0)}</b> บาท</span>`;
  if (m.group === 'gold' && lead.thb) meta += `<span>Futures ≈ ${nf(lead.thb.baht_weight, 0)} บาท/บาททองคำ</span>`;
  if (m.group === 'crypto') m.ids.slice(1).forEach(id => { const a = BY[id]; if (a) meta += `<span>${esc(a.name)} <b class="${cls(a.chg_pct)}">${sp(a.chg_pct)}</b></span>`; });
  return `<a class="strip bk-${esc(m.key)}" href="#a-${esc(lead.id)}">
    <div class="nm">${esc(m.title)} <span class="mute small">· ${esc(lead.name)}</span></div>
    <div class="px"><span class="num">${nf(lead.price, lead.dp)}</span> <b class="num ${cls(lead.chg_pct)}">${sp(lead.chg_pct)}</b></div>
    <div class="meta">${meta}</div></a>`;
}

function tiles(ids) {
  return `<div class="tiles">${ids.map(id => BY[id]).filter(Boolean).map(a => {
    const k = a.overall ? a.overall.key : 'hold';
    return `<a class="tile t-${esc(k)}${a.stale ? ' stale' : ''}" href="#a-${esc(a.id)}" title="${esc(a.name_th)} · ${esc(KEYLAB[k])}">
      <b>${esc(a.name)}</b><span>${sp(a.chg_pct)}</span></a>`;
  }).join('')}</div>`;
}

/* ---------- หน้าสรุป */
function renderBrief() {
  const D = DATA, c = D.mood.counts, tot = KEYS.reduce((s, k) => s + (c[k] || 0), 0) || 1;
  const sess = D.session === 'morning' ? 'รอบเช้า' : 'รอบเย็น';
  const ids = g => D.markets.find(m => m.group === g)?.ids || [];
  const pickCard = (title, list, kind) => `<div class="card"><h3>${title}</h3>${list.length ? list.map(id => {
    const a = BY[id]; if (!a) return '';
    const sig = kind === 'short' ? a.short : kind === 'mid' ? a.mid : a.overall;
    const why = kind === 'caution' ? firstReason(a.mid.score < a.short.score ? a.mid : a.short, -1) : firstReason(sig, 1);
    return `<a class="pick" href="#a-${esc(a.id)}"><div class="row1"><b>${esc(a.name)} <span class="mute small">${esc(a.name_th)}</span></b>
      <span class="num ${cls(a.chg_pct)}">${sp(a.chg_pct)}</span></div>
      <div class="row1" style="margin-top:4px">${pill(sig.key, sig.label)}<span class="small mute">คะแนน ${sv(sig.score, 0)}</span></div>
      <div class="why">${esc(why)}</div></a>`;
  }).join('') : '<p class="empty">วันนี้ยังไม่มีตัวที่เข้าเกณฑ์</p>'}</div>`;

  $('#app').innerHTML = `
  ${newsStrip()}
  <section class="band"><div class="wrap hero">
    <div class="h-t">
      <p class="eyebrow"><b>การลงทุน</b> · ${esc(bkk(D.generated_at, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))} · ${sess}</p>
      <h1>${esc(headline())}</h1>
    </div>
      <div class="readout">
        <div class="lab">ภาพรวมสัญญาณ ${tot} สินทรัพย์ (ไม่รวมดัชนี)</div>
        <div class="big">${esc(D.mood.label)} <span class="mute" style="font-size:.5em">${sv(D.mood.score, 0)}</span></div>
        <div class="mixbar" role="img" aria-label="สัดส่วนสัญญาณ">${KEYS.map(k => c[k] ? `<i style="width:${c[k] / tot * 100}%;background:var(--k-${k})"></i>` : '').join('')}</div>
        <div class="legend">${KEYS.map(k => `<span><b style="background:var(--k-${k})"></b>${KEYLAB[k]} ${c[k] || 0}</span>`).join('')}</div>
      </div>
      <div class="strips">${D.markets.map(strip).join('')}</div>
    <div class="board" aria-label="กระดานสัญญาณ">
      <p class="cap">สี = สัญญาณรวม · ตัวเลข = % เปลี่ยนแปลงล่าสุด · แตะเพื่อดูรายละเอียด</p>
      <h3>หุ้นไทย</h3>${tiles(ids('th'))}
      <h3>หุ้นสหรัฐ</h3>${tiles(ids('us'))}
      <h3>ทองคำ · คริปโต</h3>${tiles([...ids('gold'), ...ids('crypto')])}
      <div class="scale" aria-hidden="true">${KEYS.slice().reverse().map(k => `<i class="t-${k}" style="background:var(--t)"></i>`).join('')}</div>
      <div class="legend" style="justify-content:space-between"><span>ขาย / หลีกเลี่ยง</span><span>ถือ / รอดู</span><span>ซื้อ</span></div>
    </div>
  </div></section>

  <section class="band" style="padding-top:0"><div class="wrap">
    <div class="sec-h"><h2>สินทรัพย์ที่โดดเด่นวันนี้</h2><a class="small mute" href="#invest">ดูทั้งหมด →</a></div>
    <div class="grid3">
      ${pickCard('เด่นระยะสั้น (วัน–สัปดาห์)', D.highlights.top_short, 'short')}
      ${pickCard('เด่นระยะกลาง (สัปดาห์–เดือน)', D.highlights.top_mid, 'mid')}
      ${pickCard('ควรระวัง', D.highlights.caution, 'caution')}
    </div>
  </div></section>

  <section class="band" style="padding-top:0"><div class="wrap">
    <div class="sec-h"><h2>สัญญาณทางเทคนิคที่เพิ่งเกิด</h2></div>
    ${D.highlights.events.length ? `<ul class="events">${D.highlights.events.map(e => {
      const a = BY[e.id]; if (!a) return '';
      return `<li><a href="#a-${esc(a.id)}"><span class="dot ${e.s > 0 ? 'p' : e.s < 0 ? 'n' : ''}"></span>
        <span><b>${esc(a.name)}</b> · ${esc(e.t)}</span></a></li>`;
    }).join('')}</ul>` : '<p class="empty">ไม่มีสัญญาณใหม่ที่มีนัยสำคัญ</p>'}
  </div></section>

  ${footer()}`;
  bindNewsStrip();
}

/* ---------- แถบข่าว (หน้าสรุป) แยกจากข้อมูลการลงทุน */
function newsStrip() {
  return `<section class="nband" aria-labelledby="nband-h"><div class="wrap">
    <div class="sec-h"><h2 id="nband-h">ข่าววันนี้</h2><a class="nband-all" href="#news">ข่าวทั้งหมด →</a></div>
    <div class="chips" role="group" aria-label="หมวดข่าว">${newsChips()}</div>
    <ul class="ncards" id="ncards" tabindex="0" aria-label="แถบข่าว เลื่อนซ้าย–ขวาได้"></ul>
  </div></section>`;
}
function bindNewsStrip() {
  const box = $('#ncards');
  const draw = () => {
    box.innerHTML = (DATA.news[state.newsCat] || []).slice(0, 10).map(n => newsItem(n, state.newsCat === 'top')).join('')
      || '<li class="empty">ยังไม่มีข่าวในหมวดนี้</li>';
    box.scrollLeft = 0;
  };
  bindNewsChips(draw);
  draw();
}
const newsChips = () => Object.entries(CATS).map(([k, v]) =>
  `<button type="button" class="chip" data-cat="${k}" aria-pressed="${state.newsCat === k}">${v}</button>`).join('');
function bindNewsChips(onChange) {
  const chips = $$('.chip[data-cat]');
  chips.forEach(b => b.addEventListener('click', () => {
    state.newsCat = b.dataset.cat; store.set('newsCat', state.newsCat);
    chips.forEach(x => x.setAttribute('aria-pressed', x === b));
    onChange();
  }));
}

function footer() {
  const err = DATA.errors && DATA.errors.length ? `<p class="small">หมายเหตุรอบนี้: ดึงข้อมูลบางส่วนไม่สำเร็จ ${DATA.errors.length} รายการ (ใช้ข้อมูลรอบก่อนแทนถ้ามี)</p>` : '';
  return `<footer class="foot"><div class="wrap disc">
    <p><b>คำเตือน:</b> ข้อมูลและสัญญาณในแอปนี้คำนวณอัตโนมัติจากตัวชี้วัดทางเทคนิคและหัวข่าว เพื่อประกอบการตัดสินใจเท่านั้น
    ไม่ใช่คำแนะนำการลงทุนเฉพาะบุคคล การลงทุนมีความเสี่ยง ควรศึกษาข้อมูลเพิ่มเติมก่อนตัดสินใจ</p>
    <p class="small">แหล่งข้อมูล: ${DATA.sources.map(esc).join(' · ')}</p>${err}
  </div></footer>`;
}

/* ---------- หน้าข่าว */
function renderNews() {
  $('#app').innerHTML = `<section class="band"><div class="wrap">
    <div class="sec-h"><h1>ข่าวประจำวัน</h1><span class="small mute">อัปเดต ${esc(rel(DATA.generated_at))}</span></div>
    <div class="chips" role="group" aria-label="หมวดข่าว">${newsChips()}</div>
    <div class="toolbar"><input class="search" id="nq" type="search" placeholder="ค้นหาหัวข่าว…" value="${esc(state.q)}" aria-label="ค้นหาหัวข่าว"></div>
    <div class="card"><ul class="news" id="nlist"></ul></div>
  </div></section>${footer()}`;
  const list = () => {
    const q = state.q.trim().toLowerCase();
    let items;
    if (q) {
      const seen = new Set(); items = [];
      for (const k of Object.keys(CATS)) for (const n of (DATA.news[k] || [])) {
        if (n.title.toLowerCase().includes(q) && !seen.has(n.title)) { seen.add(n.title); items.push({ ...n, cat: n.cat || k }); }
      }
    } else items = DATA.news[state.newsCat] || [];
    $('#nlist').innerHTML = items.map(n => newsItem(n, !!q || state.newsCat === 'top')).join('') || '<li class="empty">ไม่พบข่าว</li>';
  };
  bindNewsChips(() => { state.q = ''; $('#nq').value = ''; list(); });
  $('#nq').addEventListener('input', e => { state.q = e.target.value; list(); });
  list();
}

/* ---------- หน้าการลงทุน */
function renderInvest() {
  const grp = [['all', 'ทั้งหมด'], ...Object.entries(GROUPS)];
  const sorts = { overall: 'คะแนนรวม', short: 'สัญญาณระยะสั้น', mid: 'สัญญาณระยะกลาง', chg: 'เปลี่ยนแปลงวันนี้', name: 'ชื่อ' };
  $('#app').innerHTML = `<section class="band"><div class="wrap">
    <div class="sec-h"><h1>วิเคราะห์การลงทุน</h1><span class="small mute">ราคาปิดล่าสุดตามตลาดของแต่ละสินทรัพย์</span></div>
    <div class="chips" role="group" aria-label="ตลาด">${grp.map(([k, v]) =>
      `<button type="button" class="chip" data-g="${k}" aria-pressed="${state.grp === k}">${v}</button>`).join('')}</div>
    <div class="toolbar"><label class="small mute" for="srt">เรียงตาม</label>
      <select id="srt">${Object.entries(sorts).map(([k, v]) => `<option value="${k}"${state.sort === k ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
    <div class="alist" id="alist"></div>
    <details class="method"><summary>วิธีคำนวณสัญญาณและข้อจำกัด</summary>
      <ul>
        <li><b>ระยะสั้น (วัน–สัปดาห์):</b> RSI(14), MACD(12,26,9) และการตัดเส้นสัญญาณ, ราคาเทียบ EMA20, Stochastic(14,3,3), Bollinger Bands(20,2), โมเมนตัม 5 วันเทียบ ATR, วอลุ่มเทียบค่าเฉลี่ย 20 วัน</li>
        <li><b>ระยะกลาง (สัปดาห์–เดือน):</b> ราคาเทียบ SMA50 และ SMA200, Golden/Death Cross, ความชันของ SMA50, ADX(14) +DI/−DI, ผลตอบแทน 3 เดือน, ตำแหน่งในกรอบ 52 สัปดาห์</li>
        <li><b>คะแนน −100 ถึง +100:</b> ตั้งแต่ +50 = ซื้อ, +20 ถึง +49 = ทยอยสะสม, −19 ถึง +19 = ถือ/รอดู, −20 ถึง −49 = ระวัง/ลดน้ำหนัก, −50 ลงไป = ขาย/หลีกเลี่ยง</li>
        <li><b>คะแนนรวม</b> = 45% ระยะสั้น + 45% ระยะกลาง + โทนข่าว (สูงสุด ±10) — โทนข่าววิเคราะห์จากคำในหัวข่าว 3 วันล่าสุดแบบอัตโนมัติ อาจคลาดเคลื่อน</li>
        <li><b>แนวรับ/แนวต้าน:</b> จากจุดต่ำ/สูง 10 วัน 20 วัน 52 สัปดาห์, EMA20, SMA50, SMA200, Bollinger และ Pivot Point · <b>จุดตัดขาดทุน</b> = ราคา − 2×ATR(14)</li>
        <li><b>ข้อจำกัด:</b> ใช้ราคารายวันจาก Yahoo Finance (อาจล่าช้า) · ทองคำใช้ Gold Futures (COMEX) ราคาเป็นบาทที่คำนวณจาก Futures เป็นค่าประมาณจาก USD/THB (ราคาประกาศของสมาคมค้าทองคำแสดงแยกในหน้าทองคำ) · สัญญาณทางเทคนิคไม่ได้พิจารณางบการเงินหรือมูลค่าพื้นฐาน</li>
      </ul></details>
  </div></section>${footer()}`;
  const list = () => {
    let xs = DATA.assets.filter(a => state.grp === 'all' || a.group === state.grp);
    const val = a => state.sort === 'chg' ? (a.chg_pct ?? -1e9) : state.sort === 'name' ? 0 : (a[state.sort]?.score ?? -1e9);
    xs = state.sort === 'name' ? xs.sort((a, b) => a.name.localeCompare(b.name)) : xs.sort((a, b) => val(b) - val(a));
    $('#alist').innerHTML = `<div class="arow head"><div>สินทรัพย์</div><div class="px">ราคา</div><div class="spark-c">30 วัน</div>
      <div class="scs"><div>ระยะสั้น</div><div>ระยะกลาง</div><div>คะแนนรวม</div></div></div>` +
      xs.map(a => `<a class="arow" href="#a-${esc(a.id)}">
        <div class="nm"><b>${esc(a.name)}${a.stale ? ' <span class="tag">ข้อมูลรอบก่อน</span>' : ''}</b><small>${esc(a.name_th)} · ${esc(GROUPS[a.group])}</small></div>
        <div class="px"><div class="num">${nf(a.price, a.dp)}</div><div class="num small ${cls(a.chg_pct)}">${sp(a.chg_pct)}</div></div>
        <div class="spark-c">${spark(a)}</div>
        <div class="scs">
          <div class="sc"><small>สั้น</small>${pill(a.short.key, a.short.label)}</div>
          <div class="sc"><small>กลาง</small>${pill(a.mid.key, a.mid.label)}</div>
          <div class="sc"><small>รวม</small>${a.overall ? `${pill(a.overall.key, sv(a.overall.score, 0))}` : '–'}</div>
        </div></a>`).join('');
  };
  $$('.chip[data-g]').forEach(b => b.addEventListener('click', () => {
    state.grp = b.dataset.g; store.set('grp', state.grp);
    $$('.chip[data-g]').forEach(x => x.setAttribute('aria-pressed', x === b)); list();
  }));
  $('#srt').addEventListener('change', e => { state.sort = e.target.value; store.set('sort', state.sort); list(); });
  list();
}

/* ---------- หน้ารายละเอียดสินทรัพย์ */
function sigCard(title, sig, note) {
  const pos = (sig.score + 100) / 2;
  return `<div class="card sig"><h3>${title} ${pill(sig.key, sig.label)}</h3>
    <div class="meter" role="img" aria-label="คะแนน ${sig.score}"><i style="left:${pos}%"></i></div>
    <div class="meter-l"><span>−100</span><span>คะแนน ${sv(sig.score, 0)}</span><span>+100</span></div>
    ${sig.reasons ? `<ul class="why">${sig.reasons.map(r => `<li><span class="dot ${r.s > 0 ? 'p' : r.s < 0 ? 'n' : ''}"></span><span>${esc(r.t)}</span></li>`).join('')}</ul>` : ''}
    ${note ? `<p class="small mute">${note}</p>` : ''}</div>`;
}

function gtaCard(g) {
  const p = v => nf(v, Number.isInteger(v) ? 0 : 2);
  const today = bkk(new Date().toISOString(), { dateStyle: 'short' });
  const old = g.time && bkk(g.time, { dateStyle: 'short' }) !== today;
  return `<div class="card" style="margin-bottom:14px">
    <h3>ราคาทองตามประกาศสมาคมค้าทองคำ <span class="small mute">ทองคำ 96.5% · บาทละ (บาท)</span></h3>
    <table style="margin-top:6px">
      <tr><th></th><th class="r">รับซื้อ</th><th class="r">ขายออก</th></tr>
      <tr><th>ทองคำแท่ง</th><td class="r num">${p(g.bar_buy)}</td><td class="r num"><b>${p(g.bar_sell)}</b></td></tr>
      <tr><th>ทองรูปพรรณ</th><td class="r num">${p(g.orn_buy)}</td><td class="r num"><b>${p(g.orn_sell)}</b></td></tr>
    </table>
    <p class="small mute" style="margin:8px 0 0">ประกาศ ณ ${esc(g.as_of)}${old ? ' — เป็นราคาล่าสุดของวันก่อน (วันนี้สมาคมฯ ยังไม่ประกาศตอนที่แอปดึงข้อมูล)' : ''}${g.stale ? ' · รอบนี้ดึงราคาไม่สำเร็จ แสดงราคารอบก่อน' : ''}<br>
    แอปดึงราคาวันละ 2 รอบ (07:00 และ 17:30 น.) สมาคมฯ อาจประกาศราคาใหม่ระหว่างวัน ดูราคาล่าสุดได้ที่ <a href="${href(g.url)}" target="_blank" rel="noopener noreferrer">goldtraders.or.th</a>${g.via === 'thai-gold-api' ? '<br>ที่มา: <a href="https://github.com/max180643/thai-gold-api" target="_blank" rel="noopener noreferrer">thai-gold-api</a> (บริการภายนอกที่ดึงราคาต่อจากเว็บสมาคมฯ)' : ''}</p>
  </div>`;
}

function renderDetail(id) {
  const a = BY[id];
  if (!a) {
    $('#app').innerHTML = `<section class="band"><div class="wrap"><a class="back" href="#invest">← การลงทุน</a><h1>ไม่พบสินทรัพย์นี้</h1></div></section>`;
    return;
  }
  const dp = a.dp, I = a.ind, L = a.levels, T = a.news_tone || { score: 0, pos: 0, neg: 0, n: 0 };
  const lvRow = (lab, x, c) => `<tr><th>${lab}</th><td class="r num ${c || ''}">${nf(x.v, dp)}</td><td class="small mute">${esc(x.n)}</td></tr>`;
  const pos52 = I.hi52 > I.lo52 ? Math.min(100, Math.max(0, (a.price - I.lo52) / (I.hi52 - I.lo52) * 100)) : 50;
  const tone = { key: T.score >= 0.4 ? 'accum' : T.score <= -0.4 ? 'reduce' : 'hold', label: T.score >= 0.4 ? 'ข่าวเชิงบวก' : T.score <= -0.4 ? 'ข่าวเชิงลบ' : 'ข่าวค่อนข้างเป็นกลาง', score: Math.round(T.score * 100), reasons: null };
  const rets = [['1 วัน', 'd1'], ['1 สัปดาห์', 'w1'], ['1 เดือน', 'm1'], ['3 เดือน', 'm3'], ['6 เดือน', 'm6'], ['1 ปี', 'y1']];

  $('#app').innerHTML = `<section class="band"><div class="wrap">
    <a class="back" href="#invest">← การลงทุน</a>
    <div class="dhead">
      <div><p class="eyebrow">${esc(GROUPS[a.group])} · ${esc(a.symbol)}</p><h1>${esc(a.name_th)} <span class="mute">(${esc(a.name)})</span></h1></div>
      <div class="pblock"><div class="price">${nf(a.price, dp)} <span class="small mute">${esc(unit(a))}</span></div>
        <div class="num ${cls(a.chg)}">${sv(a.chg, dp)} (${sp(a.chg_pct)})</div>
        <div class="small mute">ราคา ณ ${esc(thDate(a.date))}${a.stale ? ' · ใช้ข้อมูลรอบก่อน' : ''}</div></div>
    </div>
    ${a.gta ? gtaCard(a.gta) : ''}
    ${a.thb ? `<div class="card" style="margin-bottom:14px"><b>ราคาทองคำโดยประมาณ:</b> ≈ <span class="num">${nf(a.thb.baht_weight, 0)}</span> บาท ต่อทองคำแท่ง 96.5% หนัก 1 บาท
      <span class="small mute">(คำนวณจาก ${nf(a.price, 2)} USD/ออนซ์ × ${nf(a.thb.usdthb, 3)} บาท/USD — ไม่ใช่ราคาประกาศของสมาคมค้าทองคำ)</span></div>` : ''}
    <div class="plan bk-${esc(a.overall?.key || a.short.key)}"><h3>คำแนะนำรวม: ${pill(a.overall?.key || a.short.key, a.overall?.label || a.short.label)}
      <span class="small mute">คะแนนรวม ${sv(a.overall?.score, 0)} · ระยะสั้น ${esc(a.short.label)} · ระยะกลาง ${esc(a.mid.label)}</span></h3>
      <p><b>แผนระยะสั้น:</b> ${esc(a.plan)}</p></div>

    <div class="chartcard" style="margin-top:14px">
      <div class="chartbar"><div class="readline" id="rd"></div>
        <div class="rng" role="group" aria-label="ช่วงเวลา">${Object.entries(RANGES).map(([k, [t]]) =>
          `<button type="button" data-r="${k}" aria-pressed="${state.rng === k}">${t}</button>`).join('')}</div></div>
      <div class="fig" id="fig"><svg role="img" aria-label="กราฟราคา ${esc(a.name)} พร้อม SMA50 SMA200 Bollinger RSI และ MACD"></svg></div>
    </div>

    <div class="two">
      ${sigCard('ระยะสั้น', a.short)}
      ${sigCard('ระยะกลาง', a.mid)}
      ${sigCard('โทนข่าว', tone, `บวก ${T.pos} · ลบ ${T.neg} จาก ${T.n} ข่าว (3 วันล่าสุด) — วิเคราะห์จากคำในหัวข่าวอัตโนมัติ อาจคลาดเคลื่อน`)}
    </div>

    <div class="two">
      <div class="card"><h3>แนวรับ–แนวต้าน</h3><table>
        ${L.resist.slice().reverse().map((x, i, arr) => lvRow('แนวต้าน ' + (arr.length - i), x, 'down')).join('')}
        <tr><th><b>ราคาล่าสุด</b></th><td class="r num"><b>${nf(a.price, dp)}</b></td><td></td></tr>
        ${L.support.map((x, i) => lvRow('แนวรับ ' + (i + 1), x, 'up')).join('')}
        <tr><th>จุดตัดขาดทุน</th><td class="r num">${nf(L.stop, dp)}</td><td class="small mute">ราคา − 2×ATR</td></tr>
        <tr><th>เป้าหมายแรก</th><td class="r num">${nf(L.target, dp)}</td><td class="small mute">${L.rr ? 'R:R ≈ 1:' + nf(L.rr, 1) : ''}</td></tr>
        <tr><th>Pivot</th><td class="r num">${nf(L.pivot.P, dp)}</td><td class="small mute">R1 ${nf(L.pivot.R1, dp)} · S1 ${nf(L.pivot.S1, dp)}</td></tr>
      </table></div>
      <div class="card"><h3>ตัวชี้วัดทางเทคนิค</h3><table>
        <tr><th>RSI (14)</th><td class="r num">${nf(I.rsi, 1)}</td></tr>
        <tr><th>MACD / Signal</th><td class="r num">${nf(I.macd, dp + 1)} / ${nf(I.sig, dp + 1)}</td></tr>
        <tr><th>MACD Histogram</th><td class="r num ${cls(I.hist)}">${sv(I.hist, dp + 1)}</td></tr>
        <tr><th>Stochastic %K / %D</th><td class="r num">${nf(I.k, 1)} / ${nf(I.d, 1)}</td></tr>
        <tr><th>ADX / +DI / −DI</th><td class="r num">${nf(I.adx, 1)} / ${nf(I.pdi, 1)} / ${nf(I.mdi, 1)}</td></tr>
        <tr><th>ATR (14)</th><td class="r num">${nf(I.atr, dp)} (${nf(I.atr_pct, 2)}%)</td></tr>
        <tr><th>EMA20 · SMA50</th><td class="r num">${nf(I.ema20, dp)} · ${nf(I.sma50, dp)}</td></tr>
        <tr><th>SMA200</th><td class="r num">${nf(I.sma200, dp)}</td></tr>
        <tr><th>Bollinger บน / ล่าง</th><td class="r num">${nf(I.bbu, dp)} / ${nf(I.bbl, dp)}</td></tr>
        <tr><th>วอลุ่มเทียบค่าเฉลี่ย 20 วัน</th><td class="r num">${I.vol_ratio != null ? nf(I.vol_ratio, 2) + ' เท่า' : '–'}</td></tr>
      </table></div>
      <div class="card"><h3>ผลตอบแทนย้อนหลัง</h3>
        <div class="rets">${rets.map(([t, k]) => `<div><small>${t}</small><b class="num ${cls(a.ret[k])}">${sp(a.ret[k], 1)}</b></div>`).join('')}</div>
        <h3 style="margin-top:18px">กรอบราคา 52 สัปดาห์</h3>
        <div class="range52"><i style="left:${pos52}%"></i></div>
        <div class="meter-l"><span class="num">${nf(I.lo52, dp)}</span><span>ปัจจุบันอยู่ที่ ${nf(pos52, 0)}% ของกรอบ</span><span class="num">${nf(I.hi52, dp)}</span></div>
      </div>
    </div>

    <div class="card" style="margin-top:14px"><h3>ข่าวที่เกี่ยวข้อง</h3>
      <ul class="news">${(a.news || []).map(n => newsItem(n)).join('') || '<li class="empty">ไม่พบข่าวที่กล่าวถึงสินทรัพย์นี้โดยตรงใน 3 วันล่าสุด</li>'}</ul></div>
  </div></section>${footer()}`;

  $$('.rng button').forEach(b => b.addEventListener('click', () => {
    state.rng = b.dataset.r; store.set('rng', state.rng);
    $$('.rng button').forEach(x => x.setAttribute('aria-pressed', x === b));
    if (HIST[id]) chart(a, HIST[id]);
  }));
  loadHist(a);
}

async function loadHist(a) {
  const fig = $('#fig');
  try {
    if (!HIST[a.id]) {
      const r = await fetch(`data/history/${encodeURIComponent(a.id)}.json`);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      HIST[a.id] = await r.json();
    }
    if (lastHash !== 'a-' + a.id) return;
    chart(a, HIST[a.id]);
    chartObs = new ResizeObserver(() => { if (HIST[a.id] && $('#fig')) chart(a, HIST[a.id]); });
    chartObs.observe(fig);
  } catch (e) {
    if (fig) fig.innerHTML = `<p class="empty" style="padding:20px">โหลดกราฟไม่สำเร็จ (${esc(e.message)})</p>`;
  }
}

/* ---------- กราฟ (SVG วาดตามขนาดจริง) */
function niceTicks(mn, mx, n) {
  const span = mx - mn; if (!(span > 0)) return [mn];
  const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  const out = [];
  for (let v = Math.ceil(mn / step) * step; v <= mx + 1e-9; v += step) out.push(v);
  return out;
}

function chart(a, H) {
  const fig = $('#fig'); if (!fig) return;
  const svg = fig.querySelector('svg');
  const N = RANGES[state.rng]?.[1] || 126, s0 = Math.max(0, H.c.length - N);
  const S = k => (H[k] || []).slice(s0);
  const d = S('d'), c = S('c'), hi = S('h'), lo = S('l'), s50 = S('sma50'), s200 = S('sma200'), bu = S('bbu'), bl = S('bbl'),
    rsi = S('rsi'), mac = S('macd'), sig = S('sig'), hist = S('hist');
  const W = fig.clientWidth, Hh = fig.clientHeight, n = c.length;
  if (!W || n < 2) return;
  const narrow = W < 520, dp = a.dp;
  const Lp = 6, Rp = narrow ? 50 : 66, Tp = 8, Bp = 22, gap = 14;
  const ph = Hh - Tp - Bp - 2 * gap, p1 = ph * 0.6, p2 = ph * 0.18, p3 = ph * 0.22;
  const y0 = Tp, y1 = y0 + p1 + gap, y2 = y1 + p2 + gap;
  const xw = W - Lp - Rp, X = i => Lp + i * xw / (n - 1);
  const fin = v => v != null && isFinite(v);
  const pv = [...hi, ...lo, ...s50, ...bu, ...bl, ...s200].filter(fin);
  let mn = Math.min(...pv), mx = Math.max(...pv); const pd = (mx - mn) * 0.05 || 1; mn -= pd; mx += pd;
  const Yp = v => y0 + (mx - v) / (mx - mn) * p1;
  const Yr = v => y1 + (100 - v) / 100 * p2;
  const mm = Math.max(...[...mac, ...sig, ...hist].filter(fin).map(Math.abs), 1e-9);
  const Ym = v => y2 + p3 / 2 - v / mm * (p3 / 2) * 0.92;
  const path = (arr, Y) => { let p = '', pen = false; arr.forEach((v, i) => { if (!fin(v)) { pen = false; return; } p += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); pen = true; }); return p; };
  let band = '';
  { const idx = []; for (let i = 0; i < n; i++) if (fin(bu[i]) && fin(bl[i])) idx.push(i);
    if (idx.length > 1) band = 'M' + idx.map(i => X(i).toFixed(1) + ' ' + Yp(bu[i]).toFixed(1)).join('L') + 'L' + idx.slice().reverse().map(i => X(i).toFixed(1) + ' ' + Yp(bl[i]).toFixed(1)).join('L') + 'Z'; }
  const gx = Lp + xw + 6;
  let g = '';
  for (const t of niceTicks(mn, mx, narrow ? 3 : 4)) {
    const y = Yp(t);
    g += `<line x1="${Lp}" x2="${Lp + xw}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" style="stroke:var(--line)" stroke-dasharray="2 4"/>`
      + `<text x="${gx}" y="${(y + 4).toFixed(1)}">${nf(t, t >= 1000 ? 0 : dp)}</text>`;
  }
  for (const t of [30, 70]) g += `<line x1="${Lp}" x2="${Lp + xw}" y1="${Yr(t)}" y2="${Yr(t)}" style="stroke:var(--line)" stroke-dasharray="3 3"/><text x="${gx}" y="${Yr(t) + 4}">${t}</text>`;
  g += `<line x1="${Lp}" x2="${Lp + xw}" y1="${Ym(0)}" y2="${Ym(0)}" style="stroke:var(--line)"/><text x="${gx}" y="${Ym(0) + 4}">0</text>`;
  g += `<text x="${Lp + 4}" y="${y1 + 12}">RSI</text><text x="${Lp + 4}" y="${y2 + 12}">MACD</text>`;
  // แกนเวลา: ป้ายเดือน
  let lastX = -1e9; const minGap = narrow ? 52 : 44;
  for (let i = 1; i < n; i++) {
    if (d[i].slice(5, 7) !== d[i - 1].slice(5, 7)) {
      const x = X(i); if (x - lastX < minGap || x > Lp + xw - 16) continue; lastX = x;
      g += `<line x1="${x}" x2="${x}" y1="${y0}" y2="${y2 + p3}" style="stroke:var(--line)" stroke-opacity=".5"/>`
        + `<text x="${x + 3}" y="${Hh - 6}">${TH_MON[+d[i].slice(5, 7) - 1]}</text>`;
    }
  }
  const bw = Math.max(1, xw / n * 0.7);
  const bars = hist.map((v, i) => fin(v) ? `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${Math.min(Ym(v), Ym(0)).toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(0.5, Math.abs(Ym(v) - Ym(0))).toFixed(1)}" style="fill:var(${v >= 0 ? '--up' : '--down'})" opacity=".75"/>` : '').join('');
  svg.innerHTML = g
    + `<path d="${band}" style="fill:var(--ink)" opacity=".07"/>`
    + `<path d="${path(s200, Yp)}" fill="none" style="stroke:var(--sma200)" stroke-width="1.6"/>`
    + `<path d="${path(s50, Yp)}" fill="none" style="stroke:var(--sma50)" stroke-width="1.6"/>`
    + `<path d="${path(c, Yp)}" fill="none" style="stroke:var(--ink)" stroke-width="2" stroke-linejoin="round"/>`
    + `<path d="${path(rsi, Yr)}" fill="none" style="stroke:var(--ink)" stroke-width="1.4"/>`
    + bars
    + `<path d="${path(mac, Ym)}" fill="none" style="stroke:var(--sma50)" stroke-width="1.4"/>`
    + `<path d="${path(sig, Ym)}" fill="none" style="stroke:var(--sma200)" stroke-width="1.4"/>`
    + `<line id="xh" x1="0" x2="0" y1="${y0}" y2="${y2 + p3}" style="stroke:var(--mute)" stroke-width="1" visibility="hidden"/>`
    + `<circle id="xc" r="4" style="fill:var(--red)" visibility="hidden"/>`
    + `<rect id="hit" x="${Lp}" y="0" width="${xw}" height="${Hh}" fill="transparent"/>`;
  const rd = $('#rd');
  const show = i => {
    rd.innerHTML = `<span><b>${esc(thDate(d[i]))}</b></span><span>ปิด <b class="num">${nf(c[i], dp)}</b></span>`
      + `<span><i style="background:var(--sma50)"></i>SMA50 ${nf(s50[i], dp)}</span><span><i style="background:var(--sma200)"></i>SMA200 ${nf(s200[i], dp)}</span>`
      + `<span>RSI ${nf(rsi[i], 1)}</span><span>MACD ${sv(hist[i], dp + 1)}</span>`;
  };
  show(n - 1);
  const xh = $('#xh', svg), xc = $('#xc', svg), hit = $('#hit', svg);
  const move = e => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left - Lp) / xw * (n - 1))));
    const x = X(i);
    xh.setAttribute('x1', x); xh.setAttribute('x2', x); xh.setAttribute('visibility', 'visible');
    if (fin(c[i])) { xc.setAttribute('cx', x); xc.setAttribute('cy', Yp(c[i])); xc.setAttribute('visibility', 'visible'); }
    show(i);
  };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { xh.setAttribute('visibility', 'hidden'); xc.setAttribute('visibility', 'hidden'); show(n - 1); });
}

/* ---------- PWA: service worker + ปุ่มติดตั้ง */
let deferred = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('#install').hidden = false; });
$('#install').addEventListener('click', async () => {
  if (!deferred) return;
  deferred.prompt();
  try { await deferred.userChoice; } catch { /* ignore */ }
  deferred = null; $('#install').hidden = true;
});
window.addEventListener('appinstalled', () => { $('#install').hidden = true; });
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !standalone && !store.get('iosHint', 0)) {
  notice('ติดตั้งเป็นแอปบน iPhone/iPad: กดปุ่ม “แชร์” แล้วเลือก “เพิ่มไปยังหน้าจอโฮม”', 'info', true);
}
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { /* ใช้งานต่อได้แม้ไม่มี SW */ }));
}

$('#refresh').addEventListener('click', () => load(true));
// แอปที่ติดตั้งไว้ก่อนหน้านี้เปิดด้วย #brief เสมอ — ตอนเปิดใหม่ให้เริ่มที่หน้าข่าว (ถ้าแค่รีเฟรชให้อยู่หน้าเดิม)
if (standalone && !location.search && location.hash === '#brief' && performance.getEntriesByType('navigation')[0]?.type === 'navigate')
  history.replaceState(null, '', '#news');
window.addEventListener('hashchange', () => route());
window.addEventListener('online', () => { if (DATA) updStatus(); });
window.addEventListener('offline', () => { if (DATA) updStatus(); });
document.addEventListener('visibilitychange', () => {
  // กลับมาเปิดแอปหลังทิ้งไว้นาน ให้ดึงข้อมูลใหม่
  if (document.visibilityState === 'visible' && DATA && (Date.now() - new Date(DATA.generated_at).getTime()) > 3 * 3600000) load(false);
});
load(false);
}
