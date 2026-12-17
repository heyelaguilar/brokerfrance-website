// Shared helpers for the 201 Brookland billing dashboard (Google Sheets + Resend)
const crypto = require('crypto');

const SCHEMA = {
  Tenants:  ['id','tenant_name','trade_name','unit','floor','area_sqm','contact_person','email','cc_email','phone','tin',
             'monthly_rent','rent_vat','ewt_pct','cusa_mode','cusa_value','waste_fee','water_rate','elec_rate',
             'due_day','payment_mode','rent_payment','cusa_payment','rent_frequency','soa_status','soa_days_before','check_lead_days','pdc_follow_up','lease_start','lease_end','security_deposit','status','notes','updated','cusa_lag','cusa_range','util_same_month','penalty_pct','penalty_grace'],
  Bills:    ['id','tenant_id','period','bill_date','due_date',
             'rent','rent_vat','cusa','water_prev','water_curr','water_rate','water_amt',
             'elec_prev','elec_curr','elec_rate','elec_amt','waste','other_label','other_amt','penalty','penalty_pct','ewt',
             'total','util_thru','util_meralco','status','sent_at','notes','updated'],
  Payments: ['id','tenant_id','date','amount','method','bank','reference','pdc_id','or_no','applies_to','proof_url','notes','by','updated'],
  PDCs:     ['id','tenant_id','check_no','bank','amount','check_date','for_period','status','deposited_date','cleared_date','payment_id','notes','updated'],
  EmailLog: ['id','date','tenant_id','type','to','cc','subject','status','by','updated'],
  Payables:    ['id','category','payee','account_no','billing_period','bill_date','due_date','amount','status','paid_date','paid_amount','method','paid_from','reference','bill_url','proof_url','notes','updated'],
  Meters:      ['id','utility','unit','label','tenant_id','payer','type','sort','active','notes','updated'],
  ElecBills:   ['id','period','meter_id','prev','curr','rate','amount_override','amount','status','needs_reading','paid_date','paid_amount','method','paid_to','reference','proof_url','notes','updated','photo_url'],
  Disbursements: ['id','date','description','category','vendor','amount','paid_by','receipt_url','status','reimbursed_date','reimbursed_ref','reimbursed_proof','notes','updated','fund_id','doc_type','doc_no','charge_to','vendor_tin','vendor_address'],
  Funds:       ['id','date','amount','source','purpose','reference','proof_url','notes','updated','mode'],
  // Tabs ELA edits by hand: the id column is at the end and is filled in by itself (see fillIds)
  'SOA LINES': ['Business name','Month','Description','Amount','Status','As of','id'],
  'PAST DUE': ['Business name','Due','REMARKS','id'],
  'PAST DUE DETAILS': ['Business name','Description','Amount','Billing date','Due date','Scope','id','Status'],
  'LIVE SUMMARY': ['Business name','SOA month','Past due','Rent','CUSA','Meralco','Primewater','Waste','Penalty','Other','Total due','Overview past due','SOA due date','As of','id'],
  'MONTHLY INCOME': ['Business name','Rent','CUSA','Total'],
  'MONTHLY COLLECTION': ['Business name','Due','PDC','Bank transfer','Subtotal'],
  Charges: ['id','tenant_id','description','amount','bill_date','due_date','status','paid_date','paid_amount','method','paid_to','reference','proof_url','sent_at','notes','updated'],
  WasteLog: ['id','month','tenant_id','bags','rate','amount','notes','updated'],
  ElecPeriods: ['id','billing_period','reading_period','billing_date','due_date','meralco_kwh','rate','meralco_total','common_amount','bvi_share','bvi_incl','bvi_incl_label','breakdown','bill_url','notes','updated'],
  Settings: ['id','value','updated'],
};
const TABS = Object.keys(SCHEMA);
const HAND_TABS = ['SOA LINES', 'PAST DUE', 'PAST DUE DETAILS'];
const MONEY = { 'SOA LINES': ['Amount'], 'PAST DUE': ['Due'], 'PAST DUE DETAILS': ['Amount'], 'LIVE SUMMARY': ['Past due','Rent','CUSA','Meralco','Primewater','Waste','Penalty','Other','Total due','Overview past due'] };
const colLetter = n => { let s = ''; n++; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
// what goes in a cell: money in the hand-edited tabs stays a real number, so SUM() works in the sheet
const cell = (tab, h, v) => { if (v == null) return ''; if ((MONEY[tab] || []).includes(h) && v !== '') { const n = Number(String(v).replace(/[₱,\s]/g, '')); if (!isNaN(n)) return n; } return String(v); };

const reply = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });
const newId = tab => tab.slice(0, 2).toUpperCase() + '-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');

let cachedToken = null, tokenExp = 0;
async function getAccessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && now < tokenExp - 60) return cachedToken;
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/spreadsheets',
    aud: 'https://oauth2.googleapis.com/token', exp: now + 3600, iat: now,
  })).toString('base64url');
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(`${header}.${claim}`);
  const jwt = `${header}.${claim}.${sign.sign(sa.private_key, 'base64url')}`;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
  });
  const d = await r.json();
  if (!d.access_token) throw new Error('Google auth failed: ' + JSON.stringify(d).slice(0, 200));
  cachedToken = d.access_token; tokenExp = now + 3600;
  return cachedToken;
}

async function sheetsFromEnv() {
  // Sheet ID: the current CRM sheet below (BROOKLAND_SHEET_ID_OVERRIDE can point elsewhere)
  // Dec 16, 2026: moved to a copy owned by another account (the old sheet's owner ran out of Google storage, so it could no longer be edited)
  const CURRENT_SHEET_ID = '1mY3XLAesz5NQXf6bU-W7WNlNYlYjlUrM4FYxflZLEF0';   // old: 1q2UJYCdq5X2OtDexM7igwooxDMvtusGYL6OXHXR-aow
  const raw = String(process.env.BROOKLAND_SHEET_ID_OVERRIDE || '');
  const sheetId = (raw.match(/\/d\/([a-zA-Z0-9_-]{30,})/) || raw.match(/([a-zA-Z0-9_-]{30,})/) || [])[1] || CURRENT_SHEET_ID;
  let sa;
  try { sa = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON); } catch { return { error: 'GOOGLE_SERVICE_ACCOUNT_JSON is missing' }; }
  const token = await getAccessToken(sa);
  const base = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}`;
  const api = async (path, method = 'GET', body) => {
    const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    if (!r.ok) {
      let msg = text.slice(0, 300);
      try { msg = JSON.parse(text).error.message; } catch { if (/^\s*</.test(text)) msg = 'Google rejected the request (check BROOKLAND_SHEET_ID)'; }
      const where = (decodeURIComponent(path).match(/'([^']+)'!/) || [])[1];
      if (r.status === 403) msg += (method === 'GET' ? ' (reading' : ' (saving') + (where ? ` the "${where}" tab` : '') + ') — ' + sa.client_email + ' is an Editor of the sheet, so check Data → Protect sheets and ranges' + (where ? ` for "${where}"` : '') + ' and remove the protection, or add that email to it';
      if (r.status === 404) msg += ' — sheet not found — share it with ' + sa.client_email + ' as Editor';
      throw new Error(`Sheets ${r.status}: ${msg}`);
    }
    return text ? JSON.parse(text) : {};
  };
  return { api, sa };
}

// Create missing tabs and append any missing header columns (never deletes).
async function ensureTabs(api) {
  const meta = await api('?fields=sheets.properties');
  const existing = Object.fromEntries(meta.sheets.map(s => [s.properties.title, s.properties.sheetId]));
  const missing = TABS.filter(t => !(t in existing));
  if (missing.length) {
    const res = await api(':batchUpdate', 'POST', { requests: missing.map(title => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })) });
    res.replies.forEach((rep, i) => { existing[missing[i]] = rep.addSheet.properties.sheetId; });
  }
  const hdr = await api(`/values:batchGet?${TABS.map(t => `ranges=${encodeURIComponent(`'${t}'!1:1`)}`).join('&')}`);
  const data = [];
  hdr.valueRanges.forEach((vr, i) => {
    const have = (vr.values && vr.values[0]) || [];
    const want = [...have, ...SCHEMA[TABS[i]].filter(c => !have.includes(c))];
    if (want.length !== have.length) data.push({ range: `'${TABS[i]}'!A1`, values: [want] });
  });
  // adding new header columns needs edit rights on row 1; if that is refused (protected row / view-only), keep loading
  if (data.length) {
    try { await api('/values:batchUpdate', 'POST', { valueInputOption: 'RAW', data }); }
    catch (e) { console.warn('header update skipped:', data.map(d => d.range).join(', '), e.message); }
  }
  return existing;
}

async function loadAll(api) {
  const res = await api(`/values:batchGet?${TABS.map(t => `ranges=${encodeURIComponent(`'${t}'`)}`).join('&')}`);
  const out = {};
  res.valueRanges.forEach((vr, i) => {
    const rows = vr.values || [];
    const head = rows[0] || SCHEMA[TABS[i]];
    out[TABS[i]] = rows.slice(1).filter(r => r[0]).map(r => Object.fromEntries(head.map((h, j) => [h, r[j] ?? ''])));
  });
  return out;
}

// Rows typed straight into the sheet have no id, and a copied row repeats one: give each its own, so the site can save changes back to that row.
async function fillIds(api, out) {
  const res = await api(`/values:batchGet?${HAND_TABS.map(t => `ranges=${encodeURIComponent(`'${t}'`)}`).join('&')}`);
  const data = [];
  res.valueRanges.forEach((vr, i) => {
    const tab = HAND_TABS[i], rows = vr.values || [], head = rows[0] || [], ci = head.indexOf('id'), ca = head.indexOf('As of'), seen = new Set(); if (ci < 0) return;
    const fresh = [];
    rows.slice(1).forEach((r, k) => {
      if (!r[0]) return;
      const obj = Object.fromEntries(head.map((h, j) => [h, r[j] ?? '']));
      if (!/^total$/i.test(String(r[0]).trim())) {
        if (!obj.id || seen.has(obj.id)) { obj.id = newId(tab); data.push({ range: `'${tab}'!${colLetter(ci)}${k + 2}`, values: [[obj.id]] }); }
        if (tab === 'SOA LINES' && ca >= 0 && !obj['As of']) { obj['As of'] = manilaDate(0); data.push({ range: `'${tab}'!${colLetter(ca)}${k + 2}`, values: [[obj['As of']]] }); }
        seen.add(obj.id);
      }
      fresh.push(obj);
    });
    out[tab] = fresh;
  });
  if (data.length) await api('/values:batchUpdate', 'POST', { valueInputOption: 'RAW', data });
  return data.length;
}

// Upsert by id. `only` = { id: [columns] }: for a row that is already in the sheet, write just those cells and keep whatever is in the sheet for the rest,
// so a change typed in the sheet while the site was open is not overwritten.
async function saveRows(api, tab, rows, only) {
  const all = (await api(`/values/${encodeURIComponent(`'${tab}'`)}`)).values || [];
  let head = all[0] && all[0].length ? all[0] : SCHEMA[tab];
  const now = new Date().toISOString();
  rows = rows.map(r => ({ ...r, updated: now, id: r.id || newId(tab) }));
  // a new column (e.g. photo_url) that the sheet doesn't have yet: add it to the header first, or the value is silently dropped
  const add = (SCHEMA[tab] || []).filter(c => !head.includes(c) && rows.some(r => r[c] != null && r[c] !== ''));
  if (add.length) {
    head = [...head, ...add];
    try { await api(`/values/${encodeURIComponent(`'${tab}'!A1`)}?valueInputOption=RAW`, 'PUT', { values: [head] }); }
    catch (e) { throw new Error(`Can't add column ${add.join(', ')} to the ${tab} tab (${e.message}). Add it at the end of row 1 in the sheet, or make the service account an Editor.`); }
  }
  const ci = head.indexOf('id'), ids = all.map((r, i) => i && ci >= 0 ? String(r[ci] ?? '') : '');
  const updates = [], appends = [], out = [];
  for (const row of rows) {
    const id = String(row.id), idx = ids.indexOf(id), cols = only && only[id];
    if (idx > 0 && cols) {
      const cur = Object.fromEntries(head.map((h, j) => [h, (all[idx] || [])[j] ?? ''])), merged = { ...row, ...cur };
      cols.concat('updated').forEach(c => { const j = head.indexOf(c); if (j < 0 || c === 'id') return; merged[c] = row[c]; updates.push({ range: `'${tab}'!${colLetter(j)}${idx + 1}`, values: [[cell(tab, c, row[c])]] }); });
      out.push({ ...merged, updated: now });
      continue;
    }
    const values = head.map(h => cell(tab, h, row[h]));
    if (idx > 0) updates.push({ range: `'${tab}'!A${idx + 1}:${colLetter(head.length - 1)}${idx + 1}`, values: [values] });
    else { appends.push(values); ids.push(id); }
    out.push(row);
  }
  if (updates.length) await api('/values:batchUpdate', 'POST', { valueInputOption: 'RAW', data: updates });
  if (appends.length) await api(`/values/${encodeURIComponent(`'${tab}'!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, 'POST', { values: appends });
  return out;
}

const readSettings = data => Object.fromEntries((data.Settings || []).map(r => [r.id, r.value]));

// Manila calendar date, n days from now
const manilaDate = (n = 0) => new Date(Date.now() + 8 * 3600e3 + n * 864e5).toISOString().slice(0, 10);
const peso = v => '₱' + (parseFloat(String(v).replace(/[₱,]/g, '')) || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// PDCs still on hand whose check date is within the reminder window (or already past)
function pdcDigest(data, settings) {
  const days = parseInt(settings.pdc_remind_days, 10) || 3;
  const limit = manilaDate(days), today = manilaDate(0);
  const name = id => (data.Tenants.find(t => t.id === id) || {}).tenant_name || '—';
  const due = data.PDCs.filter(p => (p.status || 'On hand') === 'On hand' && p.check_date && p.check_date <= limit)
    .sort((a, b) => a.check_date.localeCompare(b.check_date));
  const total = due.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const rows = due.map(p => `<tr>
    <td style="padding:8px;border-bottom:1px solid #eee;${p.check_date < today ? 'color:#B42318;font-weight:700' : ''}">${esc(p.check_date)}${p.check_date < today ? ' (past date)' : p.check_date === today ? ' (today)' : ''}</td>
    <td style="padding:8px;border-bottom:1px solid #eee">${esc(name(p.tenant_id))}</td>
    <td style="padding:8px;border-bottom:1px solid #eee">${esc(p.bank)} #${esc(p.check_no)}</td>
    <td style="padding:8px;border-bottom:1px solid #eee;text-align:right">${peso(p.amount)}</td></tr>`).join('');
  const html = `<div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;color:#111">
    <div style="background:#1C3F2F;color:#fff;padding:18px 24px;border-radius:10px 10px 0 0"><b style="font-size:17px">PDCs for deposit — 201 Brookland</b></div>
    <div style="border:1px solid #e5e5e5;border-top:none;padding:18px 24px;border-radius:0 0 10px 10px">
    <p style="margin:0 0 12px">${due.length} check(s) totaling <b>${peso(total)}</b> are dated on or before <b>${esc(limit)}</b>.</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px"><tr style="background:#f4f6f8;text-align:left"><th style="padding:8px">Check date</th><th style="padding:8px">Tenant</th><th style="padding:8px">Bank / Check #</th><th style="padding:8px;text-align:right">Amount</th></tr>${rows}</table>
    <p style="margin:16px 0 0;font-size:13px;color:#444">Mark them as Deposited in the dashboard: https://francebrokerage.com/201-admin</p></div></div>`;
  return { count: due.length, total, html, subject: `PDC deposit reminder: ${due.length} check(s), ${peso(total)} — 201 Brookland` };
}

async function sendMail({ to, cc, subject, html, attachments, replyTo }) {
  if (!process.env.RESEND_API_KEY) return { ok: false, error: 'RESEND_API_KEY is not set' };
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: process.env.BROOKLAND_FROM_EMAIL || '201 Brookland Building <billing@francebrokerage.com>',
      to, cc: cc && cc.length ? cc : undefined, reply_to: replyTo || undefined, subject, html, attachments,
    }),
  });
  if (r.ok) return { ok: true };
  return { ok: false, error: (await r.text()).slice(0, 300) };
}

module.exports = { saveRows, fillIds, SCHEMA, TABS, reply, newId, sheetsFromEnv, ensureTabs, loadAll, readSettings, pdcDigest, sendMail, manilaDate };
