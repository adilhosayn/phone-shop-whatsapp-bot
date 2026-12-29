'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Catalogue } = require('./catalogue');
const { Bot } = require('./bot');
const { WhatsApp } = require('./whatsapp');
const { TestLink } = require('./testlink');

const ROOT = path.join(__dirname, '..');

function readEnv(file) {
  const env = {};
  if (fs.existsSync(file)) for (const line of fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2]) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return { ...env, ...process.env };
}

const readBody = (req, limit) => new Promise((ok, no) => {
  const parts = [];
  let size = 0;
  req.on('data', d => { size += d.length; if (size > limit) { no(new Error('Too large')); req.destroy(); } else parts.push(d); });
  req.on('end', () => ok(Buffer.concat(parts)));
  req.on('error', no);
});

function createApp({ root = ROOT, env = readEnv(path.join(root, '.env')), fetchImpl = fetch, tunnel, settle, tries } = {}) {
  const settingsFile = path.join(root, 'shop-settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^\uFEFF/, ''));
  const catalogue = new Catalogue({ file: path.join(root, 'catalogue.csv'), sheetLink: settings.googleSheetLink || env.GOOGLE_SHEET_LINK || '', fetchImpl });

  // Real customers' chat state survives a restart. Test chats do not.
  const stateFile = path.join(root, 'data', 'chats.json');
  let chats = {};
  try { chats = JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { /* first run */ }
  let timer = null;
  const saveState = () => {
    timer ||= setTimeout(() => {
      timer = null;
      const cutoff = Date.now() - 30 * 864e5;
      for (const [id, c] of Object.entries(chats)) if ((c.lastAt || 0) < cutoff && !c.needsOwner) delete chats[id];
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      fs.writeFileSync(stateFile + '.tmp', JSON.stringify(chats));
      fs.renameSync(stateFile + '.tmp', stateFile);
    }, 300);
    timer.unref?.();
  };

  const testBot = new Bot({ catalogue, settings });
  const liveBot = new Bot({ catalogue, settings, chats });
  let whatsapp = null;
  const link = new TestLink({
    root, env, fetchImpl, tunnel, settle, tries,
    open: async () => {
      makeWhatsApp();
      if (!webhook.listening) await new Promise((ok, no) => { webhook.once('error', no); webhook.listen(Number(env.WEBHOOK_PORT) || 3101, '127.0.0.1', ok); });
      return webhook.address().port;
    },
  });
  function makeWhatsApp() {
    whatsapp = WhatsApp.missing(env).length ? null : new WhatsApp({ bot: liveBot, env, fetchImpl, onChange: saveState, onReceived: () => { if (env.WHATSAPP_TEST) link.received(); }, onSendFailed: m => link.sendFailed(m), onSent: () => { if (env.WHATSAPP_TEST) link.error = ''; } });
  }
  makeWhatsApp();

  const json = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };

  // The screen on this computer. It is never opened to the internet.
  const panel = http.createServer(async (req, res) => {
    try {
      const host = String(req.headers.host || '').replace(/:\d+$/, '');
      if (!['localhost', '127.0.0.1'].includes(host)) return json(res, 403, { error: 'Open this page on the computer that runs the bot.' });
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html')));
      }
      if (req.method === 'GET' && url.pathname === '/api/stock') {
        const { phones, warnings } = await catalogue.load();
        return json(res, 200, {
          rows: catalogue.sheetLink ? null : catalogue.rawRows(), phones, warnings, error: catalogue.error, updatedAt: catalogue.updatedAt,
          source: catalogue.sheetLink ? 'sheet' : 'file', shopName: settings.shopName, whatsapp: Boolean(whatsapp) && !env.WHATSAPP_TEST, test: link.status(),
          owner: Object.entries(chats).filter(([, c]) => c.needsOwner).map(([id, c]) => ({ id, ...c.needsOwner })).sort((a, b) => b.at - a.at),
        });
      }
      if (req.method === 'POST') {
        // A JSON body cannot be posted here by some other website without the browser asking first.
        if (!/^application\/json/.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'JSON only' });
        const body = JSON.parse((await readBody(req, 2e6)).toString('utf8') || '{}');
        if (url.pathname === '/api/chat') return json(res, 200, await testBot.handle('test', String(body.text || '')));
        if (url.pathname === '/api/reset') { delete testBot.chats.test; return json(res, 200, {}); }
        if (url.pathname === '/api/stock') {
          if (!Array.isArray(body.rows)) return json(res, 400, { error: 'No rows' });
          try { catalogue.save(body.rows); } catch (e) { return json(res, 400, { error: e.message }); }
          return json(res, 200, {});
        }
        if (url.pathname === '/api/connect') {
          try { link.save(body); } catch (e) { return json(res, 400, { error: e.message }); }
          link.connect();
          return json(res, 200, {});
        }
        if (url.pathname === '/api/done' && Object.hasOwn(chats, String(body.id))) { chats[body.id].needsOwner = null; saveState(); return json(res, 200, {}); }
      }
      json(res, 404, { error: 'Not found' });
    } catch (e) { if (!res.headersSent) json(res, 500, { error: e.message }); }
  });

  // The only part Meta talks to.
  const webhook = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
    if (url.pathname !== '/webhook' || !whatsapp) { res.writeHead(404); return res.end(); }
    if (req.method === 'GET') {
      const answer = whatsapp.verify(url.searchParams);
      res.writeHead(answer === null ? 403 : 200, { 'Content-Type': 'text/plain' });
      return res.end(answer || '');
    }
    if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
    try {
      const good = whatsapp.accept(await readBody(req, 3e6), req.headers['x-hub-signature-256']);
      res.writeHead(good ? 200 : 401);
    } catch { if (!res.headersSent) res.writeHead(400); }
    res.end();
  });

  return { panel, webhook, link, get whatsapp() { return whatsapp; }, liveBot, catalogue, settings, env };
}

if (require.main === module) {
  let app;
  try { app = createApp(); } catch (e) { console.error(`\nThe bot could not start: ${e.message}\nCheck shop-settings.json for a missing quote or comma.`); process.exit(1); }
  const port = Number(app.env.PANEL_PORT) || 3100;
  app.panel.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `\nThe bot is already running. Open http://localhost:${port}` : e.message); process.exit(1); });
  app.panel.listen(port, '127.0.0.1', () => {
    console.log(`\nPhone shop bot is running.\n\n  Open:  http://localhost:${port}\n\nKeep this window open. Close it to stop the bot.\n`);
    if (app.env.WHATSAPP_TEST && app.whatsapp) {
      console.log('Connecting Meta\'s test number...');
      app.link.connect().then(() => console.log(app.link.error || `Test number ${app.link.number} is ready.`));
    } else if (app.whatsapp) {
      const p = Number(app.env.PORT || app.env.WEBHOOK_PORT) || 3101;
      app.webhook.listen(p, () => console.log(`WhatsApp is connected. Webhook: port ${p}, path /webhook`));
    } else console.log('WhatsApp: not connected (test mode).');
  });
}

module.exports = { createApp };
