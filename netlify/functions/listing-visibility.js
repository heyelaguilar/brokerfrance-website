// GET  → { hidden: [ids] }  (the public site uses it only as a fallback)
// POST → { id, hidden: true|false } — signed-in admin only; hides/unhides a listing on the website
const { getHidden, setHidden } = require('../lib/listing-visibility');
const reply = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify(obj) });

exports.handler = async (event, context) => {
  try {
    if (event.httpMethod === 'GET') {   // short CDN cache so every visitor doesn't hit the sheet
      return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=0, must-revalidate', 'Netlify-CDN-Cache-Control': 'public, max-age=10' }, body: JSON.stringify({ hidden: await getHidden() }) };
    }
    if (event.httpMethod !== 'POST') return reply(405, { error: 'Method Not Allowed' });
    const user = context.clientContext && context.clientContext.user;
    if (!user) return reply(401, { error: 'Not signed in' });
    let body; try { body = JSON.parse(event.body || '{}'); } catch { return reply(400, { error: 'Invalid JSON' }); }
    if (!body.id) return reply(400, { error: 'Missing listing id' });
    const hidden = await setHidden(body.id, !!body.hidden);
    console.log(`listing ${body.id} ${body.hidden ? 'hidden' : 'shown'} by ${user.email}`);
    return reply(200, { ok: true, hidden });
  } catch (err) {
    console.error('listing-visibility error:', err.message);
    return reply(500, { error: err.message });
  }
};
