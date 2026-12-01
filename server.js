// שרת קטן לאתר: מגיש את index.html ומעביר פניות מהטופס ישירות לוואטסאפ של אבי
// דרך שירות CallMeBot. אין צורך בספריות חיצוניות.
//
// משתני סביבה (מגדירים ב-Railway תחת Variables):
//   CALLMEBOT_APIKEY  – המפתח שמקבלים מ-CallMeBot (חובה)
//   WHATSAPP_PHONE    – המספר שמקבל את ההודעות, בפורמט בינלאומי (ברירת מחדל: 972528232304)
//   PORT              – Railway מגדיר אוטומטית

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8080;
const PHONE = process.env.WHATSAPP_PHONE || '972528232304';
const APIKEY = process.env.CALLMEBOT_APIKEY || '';
const CALLMEBOT_URL = process.env.CALLMEBOT_URL || 'https://api.callmebot.com/whatsapp.php';

const INDEX = fs.readFileSync(path.join(__dirname, 'index.html'));

// הגבלה פשוטה נגד הצפה: עד 5 פניות לכל כתובת IP ב-10 דקות
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 5;
}

const clean = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function handleLead(req, res) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (rateLimited(ip)) return send(res, 429, { ok: false, error: 'rate_limited' });

  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10000) return send(res, 413, { ok: false, error: 'too_large' });
  }

  let data;
  try { data = JSON.parse(raw); } catch { return send(res, 400, { ok: false, error: 'bad_json' }); }

  // שדה מלכודת לבוטים – אדם אמיתי לא ממלא אותו
  if (data.website) return send(res, 200, { ok: true });

  const name = clean(data.name, 80);
  const phone = clean(data.phone, 30);
  if (!name || !/^[0-9+\-\s()]{7,20}$/.test(phone)) {
    return send(res, 400, { ok: false, error: 'missing_fields' });
  }

  const text = [
    '🐕 פנייה חדשה מהאתר',
    'שם: ' + name,
    'טלפון: ' + phone,
    'מסלול: ' + clean(data.plan, 40),
    'גור/בוגר: ' + clean(data.age, 40),
    data.notes ? 'על הבית: ' + clean(data.notes, 600) : ''
  ].filter(Boolean).join('\n');

  // גיבוי: כל פנייה נרשמת גם בלוגים של Railway
  console.log('[lead]', JSON.stringify({ name, phone, plan: data.plan, age: data.age, notes: data.notes }));

  if (!APIKEY) {
    console.error('[lead] CALLMEBOT_APIKEY is not set – message was not sent');
    return send(res, 500, { ok: false, error: 'not_configured' });
  }

  try {
    const url = CALLMEBOT_URL + '?phone=' + encodeURIComponent(PHONE) +
      '&text=' + encodeURIComponent(text) + '&apikey=' + encodeURIComponent(APIKEY);
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    const body = await r.text();
    if (!r.ok || /error|invalid|not allowed/i.test(body.slice(0, 500))) {
      console.error('[lead] CallMeBot failed', r.status, body.slice(0, 300));
      return send(res, 502, { ok: false, error: 'send_failed' });
    }
    return send(res, 200, { ok: true });
  } catch (err) {
    console.error('[lead] CallMeBot error', err.message);
    return send(res, 502, { ok: false, error: 'send_failed' });
  }
}

http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (req.method === 'POST' && url === '/api/lead') {
    handleLead(req, res).catch(err => {
      console.error(err);
      send(res, 500, { ok: false, error: 'server_error' });
    });
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (url === '/' || url === '/index.html') return send(res, 200, INDEX, 'text/html; charset=utf-8');
    return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
  send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
}).listen(PORT, () => console.log('Listening on port ' + PORT));
