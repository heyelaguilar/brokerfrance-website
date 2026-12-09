// Hidden listings: kept as one row (id "hidden_listings", value = JSON array of listing ids)
// in the Settings tab of the 201 Brookland CRM sheet, so hiding a listing needs no Apps Script change.
const { sheetsFromEnv } = require('./brookland-sheet');
const KEY = 'hidden_listings';

async function readRows(api) {
  return ((await api(`/values/${encodeURIComponent("'Settings'!A:B")}`)).values || []);
}
function parse(v) { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } }

async function getHidden() {
  const { api, error } = await sheetsFromEnv();
  if (error) throw new Error(error);
  const row = (await readRows(api)).find(r => r[0] === KEY);
  return parse(row && row[1]);
}

async function setHidden(id, hidden) {
  const { api, error } = await sheetsFromEnv();
  if (error) throw new Error(error);
  const rows = await readRows(api);
  const idx = rows.findIndex(r => r[0] === KEY);
  const set = new Set(parse(idx >= 0 ? rows[idx][1] : '[]'));
  if (hidden) set.add(String(id)); else set.delete(String(id));
  const values = [[KEY, JSON.stringify([...set]), new Date().toISOString()]];
  if (idx >= 0) await api(`/values/${encodeURIComponent(`'Settings'!A${idx + 1}:C${idx + 1}`)}?valueInputOption=RAW`, 'PUT', { values });
  else await api(`/values/${encodeURIComponent("'Settings'!A1")}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, 'POST', { values });
  return [...set];
}

module.exports = { getHidden, setHidden };
