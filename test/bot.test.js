'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Catalogue, readStock, parsePrice, sheetCsvUrl } = require('../src/catalogue');
const { understand, modelKey } = require('../src/understand');
const { Bot } = require('../src/bot');
const { createApp } = require('../src/server');

const CSV = `Model,Storage,Colour,Battery,Condition,PTA,Price,Status,Notes
iPhone 11,64GB,Black,81%,Good,PTA approved,62000,Available,
iPhone 13,128GB,Midnight,88%,Very good,PTA approved,125000,Available,With box
iPhone 13,128GB,Pink,85%,Good,Non PTA,92000,Available,
iPhone 14,128GB,Blue,90%,Excellent,PTA approved,155000,Sold,
iPhone 14 Pro,128GB,Deep Purple,89%,Very good,PTA approved,210000,Available,With box
iPhone 14 Pro,256GB,Black,92%,Excellent,PTA approved,232000,Available,With box
Samsung Galaxy S23 Ultra,256GB,Green,,Very good,PTA approved,198000,Available,
Redmi Note 13,256GB,Black,,New,PTA approved,58000,Available,Box pack
`;
const make = (csv = CSV, extra = {}) => {
  const cat = { text: csv, load: async () => readStock(cat.text) };
  return { cat, bot: new Bot({ catalogue: cat, settings: { shopName: 'Test Shop' }, ...extra }) };
};
const talk = async (bot, ...msgs) => { let r; for (const m of msgs) r = await bot.handle('c', m); return r; };

test('spellings all reach the same model', () => {
  const want = modelKey('iPhone 14 Pro Max');
  for (const s of ['iphone 14 pro max', 'i phone 14promax', 'iphone14 pro max hai?', '14 pro max', 'iphone 14 pm', 'Iphon 14 Pro Max 256gb', 'آئی فون ۱۴ پرو میکس']) {
    assert.deepEqual(understand(s).models.map(m => m.key), [want], s);
  }
});
test('14, 14 Pro and 14 Pro Max are different phones', () => {
  assert.equal(new Set(['iPhone 14', 'iPhone 14 Pro', 'iPhone 14 Pro Max', 'iPhone 14 Plus'].map(modelKey)).size, 4);
});
test('numbers that are not phones are ignored', () => {
  for (const s of ['14 days warranty', '12 baje tak open', 'ipad 11', 'watch series 11', '0300 1412345']) assert.deepEqual(understand(s).models, [], s);
  assert.equal(understand('0300 1412345').budget, null);
});
test('prices and budgets in local formats', () => {
  assert.equal(parsePrice('Rs. 1,85,000'), 185000);
  assert.equal(parsePrice('1.85 lac'), 185000);
  assert.equal(parsePrice('185k'), 185000);
  assert.equal(parsePrice('185'), null);
  assert.equal(understand('150k tak').budget, 150000);
  assert.equal(understand('1.5 lac budget').budget, 150000);
});
test('availability answer has battery, storage and price of every match', async () => {
  const { reply } = await talk(make().bot, 'iphone 14 pro available?');
  for (const s of ['128GB', '89%', '210,000', '256GB', '92%', '232,000']) assert.ok(reply.includes(s), s);
});
test('the short list says which phones are Non PTA', async () => {
  const { reply } = await talk(make().bot, 'list');
  assert.match(reply, /iPhone 13 128GB: Rs\. 92,000 \(Non PTA\)/);
  assert.match(reply, /iPhone 13 128GB: Rs\. 125,000\n/);
});
test('a bare model number with "he" gets an answer', async () => {
  assert.match((await talk(make().bot, '13 he')).reply, /iPhone 13/);
  assert.equal((await talk(make().bot, 'theek he')).reply, '');
});
test('a PTA question gets the PTA answer first', async () => {
  assert.match((await talk(make().bot, '11 approve he ya non')).reply, /^\*iPhone 11\* PTA approved hai\./);
  assert.match((await talk(make().bot, 'iphone 13 pta hai ya non pta')).reply, /92,000[\s\S]*|125,000/);
});
test('"batao" after a question for the owner is understood', async () => {
  const { bot } = make();
  assert.match((await talk(bot, 'installment hai', 'batao')).reply, /owner ke paas hai/);
  assert.equal((await talk(bot, 'batao')).reply, '');
});
test('"battery kitni hai" answers the battery only', async () => {
  const { reply } = await talk(make().bot, 'iphone 11 hai', 'battery kitni hai?');
  assert.ok(reply.includes('81%') && !reply.includes('Rs.'));
});
test('sold phones are never offered', async () => {
  const { reply } = await talk(make().bot, 'iphone 14 available?');
  assert.match(reply, /sold out/);
  assert.ok(!reply.includes('155,000'));
});
test('a suggested similar phone is always named', async () => {
  const { reply } = await talk(make().bot, 's24 ultra price');
  assert.match(reply, /S24 Ultra\* isn't in stock/);
  assert.match(reply, /S23 Ultra, 256GB/);
});
test('follow-up questions stay on the same phone', async () => {
  const { bot } = make();
  const r = await talk(bot, 'iphone 14 pro?', '256 wala', 'battery health?');
  assert.match(r.reply, /92%/);
  assert.ok(!r.reply.includes('89%'));
});
test('asking for a better price on one phone does not bring back the other', async () => {
  const { bot } = make();
  const r = await talk(bot, 'iphone 14 pro', '256 wala final price?');
  assert.ok(r.reply.includes('232,000') && !r.reply.includes('210,000'));
  assert.match(r.handoff, /better price/);
});
test('a phone sold in the middle of a chat is not offered again', async () => {
  const { bot, cat } = make();
  await talk(bot, 'iphone 11');
  cat.text = CSV.replace('62000,Available', '62000,Sold');
  assert.match((await talk(bot, 'price?')).reply, /just been sold/);
});
test('blank battery is never invented', async () => {
  const r = await talk(make().bot, 's23 ultra', 'battery?');
  assert.match(r.reply, /the owner will confirm the battery/);
  assert.ok(!/\d+%/.test(r.reply));
  assert.match(r.handoff, /battery/);
});
test('every price the bot gives is in the list', async () => {
  const listed = new Set(readStock(CSV).phones.filter(p => p.status === 'available').map(p => p.price));
  for (const m of ['iphone', 'samsung', 'list', 'sasta phone', '13 ya 14 pro', '15 pro max', 'pixel 8', 'iphone 13 non pta', 'under 40k', 'iphone xr']) {
    const { reply } = await talk(make().bot, m);
    const quoted = reply.replace(/(up to|under) Rs\. [\d,]+/g, '').match(/Rs\. [\d,]+/g) || [];
    for (const p of quoted) assert.ok(listed.has(Number(p.replace(/\D/g, ''))), `${m}: ${p}`);
  }
});
test('bargaining, exchange and complaints go to the owner', async () => {
  for (const [m, why] of [['iphone 11 final price?', /better price/], ['mera iphone 11 exchange with 14 pro', /Exchange/], ['phone kharab nikla refund karo', /Complaint/], ['owner se baat karni hai', /person/]]) {
    assert.match((await talk(make().bot, m)).handoff || '', why, m);
  }
});
test('the bot stays quiet after the owner replies, then returns', async () => {
  let t = 1e12;
  const { bot } = make(CSV, { now: () => t });
  bot.ownerReplied('c');
  assert.equal((await talk(bot, 'iphone 11')).reply, '');
  t += 121 * 60000;
  assert.match((await talk(bot, 'iphone 11')).reply, /62,000/);
});
test('unsure rows are reported and not offered', () => {
  const { phones, warnings } = readStock('Model,Price,Status\niPhone 12,88000,maybe\niPhone 13,abc,Available\n');
  assert.equal(phones[0].status, 'sold');
  assert.equal(phones[1].price, null);
  assert.equal(warnings.length, 2);
});
test('Google Sheet: normal links work, a private sheet keeps the last good copy', async () => {
  assert.equal(sheetCsvUrl('https://docs.google.com/spreadsheets/d/abc_1/edit#gid=7'), 'https://docs.google.com/spreadsheets/d/abc_1/export?format=csv&gid=7');
  assert.throws(() => sheetCsvUrl('https://evil.example/spreadsheets/d/a'));
  let body = CSV;
  const cat = new Catalogue({ sheetLink: 'https://docs.google.com/spreadsheets/d/a/edit', refreshMs: 0, fetchImpl: async () => new Response(body) });
  assert.equal((await cat.load()).phones.length, 8);
  body = '<!DOCTYPE html><title>Sign in</title>';
  await new Promise(r => setTimeout(r, 2));
  assert.equal((await cat.load()).phones.length, 8);
  assert.match(cat.error, /Anyone with the link/);
});

async function startApp(t, env = {}, more = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-'));
  fs.writeFileSync(path.join(root, 'catalogue.csv'), CSV);
  fs.writeFileSync(path.join(root, 'shop-settings.json'), '{"shopName":"Test Shop"}');
  const sent = [];
  const app = createApp({ root, env, fetchImpl: async (url, o) => { sent.push({ url, body: JSON.parse(o.body) }); return new Response('{}'); }, ...more });
  const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
  const panel = await listen(app.panel), hook = app.webhook && await listen(app.webhook);
  t.after(() => { app.panel.close(); app.webhook?.close(); });
  return { app, root, sent, panel, hook };
}
const ENV = { WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '55', WHATSAPP_APP_SECRET: 's', WHATSAPP_VERIFY_TOKEN: 'v' };
const event = (messages, field = 'messages') => JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field, value: { metadata: { phone_number_id: '55' }, ...(field === 'messages' ? { messages } : { message_echoes: messages }) } }] }] });
const deliver = (hook, raw, secret = 's') => fetch(`${hook}/webhook`, { method: 'POST', body: raw, headers: { 'X-Hub-Signature-256': 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex') } });
const msg = (id, body, extra = { from: '923001234567' }) => ({ id, type: 'text', text: { body }, timestamp: String(Math.floor(Date.now() / 1000)), ...extra });

test('WhatsApp: verifies, answers once, rejects forged calls', async t => {
  const { app, sent, hook } = await startApp(t, ENV);
  assert.equal(await (await fetch(`${hook}/webhook?hub.mode=subscribe&hub.verify_token=v&hub.challenge=123`)).text(), '123');
  assert.equal((await fetch(`${hook}/webhook?hub.mode=subscribe&hub.verify_token=x&hub.challenge=123`)).status, 403);
  const raw = event([msg('m1', 'iphone 14 pro available?')]);
  assert.equal((await deliver(hook, raw, 'wrong')).status, 401);
  assert.equal(sent.length, 0);
  assert.equal((await deliver(hook, raw)).status, 200);
  await deliver(hook, raw);
  await app.whatsapp.idle();
  const texts = sent.filter(s => s.body.type === 'text');
  assert.equal(texts.length, 1);
  assert.equal(texts[0].body.to, '923001234567');
  assert.match(texts[0].body.text.body, /89%/);
});
test('WhatsApp: a customer with a hidden number still gets a reply', async t => {
  const { app, sent, hook } = await startApp(t, ENV);
  await deliver(hook, event([msg('m2', 'iphone 11', { from_user_id: 'PK.99' })]));
  await app.whatsapp.idle();
  const b = sent.find(s => s.body.type === 'text').body;
  assert.equal(b.recipient, 'PK.99');
  assert.equal(b.to, undefined);
});
test('WhatsApp: the bot steps back when the owner answers from the app', async t => {
  const { app, sent, hook } = await startApp(t, ENV);
  await deliver(hook, event([{ from: '1', to: '923001234567', id: 'e1', type: 'text' }], 'smb_message_echoes'));
  await deliver(hook, event([msg('m3', 'iphone 11')]));
  await app.whatsapp.idle();
  assert.equal(sent.length, 0);
});
test('the screen: edits are saved, other sites are refused, stock is not on the public port', async t => {
  const { root, panel, hook } = await startApp(t, ENV);
  const post = (u, b, h = { 'Content-Type': 'application/json' }) => fetch(panel + u, { method: 'POST', headers: h, body: JSON.stringify(b) });
  const { rows } = await (await fetch(`${panel}/api/stock`)).json();
  rows[0].status = 'Sold'; rows[1].notes = 'With box, cable';
  assert.equal((await post('/api/stock', { rows })).status, 200);
  assert.match((await (await post('/api/chat', { text: 'iphone 11' })).json()).reply, /sold out/);
  assert.match(fs.readFileSync(path.join(root, 'catalogue.csv'), 'utf8'), /"With box, cable"/);
  assert.equal((await post('/api/stock', { rows: [] }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await fetch(`${hook}/api/stock`)).status, 404);
});

const FORM = { token: 'EAA' + 'x'.repeat(40), phoneId: '5550001', accountId: '7770001', secret: 'a'.repeat(32) };
const link = async (t, phone, extra = {}) => {
  const calls = [];
  const more = {
    settle: 1, tries: 5, tunnel: async (root, port, down) => {
      if (extra.refusals-- > 0) throw new Error('Cloudflare did not give an address.');
      return { url: 'https://calm-sky.trycloudflare.com', stop() { extra.stopped = true; down(); } };
    },
    fetchImpl: async (url, o = {}) => {
      calls.push({ url: String(url), body: o.body && JSON.parse(o.body), auth: o.headers?.Authorization });
      if (extra.fail?.(String(url))) return new Response(JSON.stringify({ error: { message: 'Session has expired', code: 190 } }), { status: 401 });
      if (/health|dns\.google/.test(url) && extra.unreachable?.()) throw new Error('no such host');
      return new Response(JSON.stringify(/fields=/.test(url) ? phone : { success: true }));
    },
  };
  const a = await startApp(t, { WEBHOOK_PORT: '0' }, more);
  const post = b => fetch(`${a.panel}/api/connect`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  const status = async () => (await (await fetch(`${a.panel}/api/stock`)).json()).test;
  return { ...a, calls, post, status };
};
test('test number: connects, answers a phone, and never shows the secrets', async t => {
  const a = await link(t, { display_phone_number: '+1 555-010-0000', verified_name: 'Test Number' });
  assert.equal((await a.post({ ...FORM, secret: 'nope' })).status, 400);
  assert.equal((await a.post(FORM)).status, 200);
  await a.app.link.running;
  const s = await a.status();
  assert.equal(s.state, 'waiting');
  assert.equal(s.callback, 'https://calm-sky.trycloudflare.com/webhook');
  assert.ok(!JSON.stringify(s).includes(FORM.token) && !JSON.stringify(s).includes(FORM.secret));
  assert.ok(a.calls.some(c => c.body?.webhook_configuration?.override_callback_uri === s.callback));
  const raw = event([msg('t1', '15 pro max hai?')]).replaceAll('"55"', '"5550001"');
  assert.equal((await deliver(a.hook, raw, FORM.secret)).status, 200);
  await a.app.whatsapp.idle();
  assert.equal(a.calls.filter(c => c.body?.type === 'text').length, 1);
  assert.equal((await a.status()).state, 'working');
  a.app.link.sendFailed('WhatsApp refused (500)');
  await deliver(a.hook, raw.replace('t1', 't2'), FORM.secret);
  await a.app.whatsapp.idle();
  assert.equal((await a.status()).error, '');
  await a.post({ token: 'EAA' + 'y'.repeat(40) });
  await a.app.link.running;
  assert.match(a.calls.at(-1).auth, /y{40}/);
});
test('test number: a real number is refused before anything changes', async t => {
  const a = await link(t, { display_phone_number: '+92 300 0000000', verified_name: 'My Shop', account_mode: 'LIVE' });
  await a.post(FORM);
  await a.app.link.running;
  assert.match((await a.status()).error, /not Meta's test number/);
  assert.ok(a.calls.every(c => !c.body));
});
test('test number: an expired token is explained', async t => {
  const a = await link(t, {}, { fail: () => true });
  await a.post(FORM);
  await a.app.link.running;
  assert.match((await a.status()).error, /token has expired/);
});
test('test number: waits for a slow address, and gives up cleanly', async t => {
  const phone = { display_phone_number: '+1 555-010-0000', verified_name: 'Test Number' };
  let checks = 0;
  const slow = await link(t, phone, { refusals: 2, unreachable: () => ++checks < 6 });
  await slow.post(FORM);
  await slow.app.link.running;
  assert.equal((await slow.status()).state, 'waiting');
  const extra = { unreachable: () => true };
  const never = await link(t, phone, extra);
  await never.post(FORM);
  await never.app.link.running;
  assert.match((await never.status()).error, /never opened/);
  assert.ok(extra.stopped && never.calls.every(c => !c.body));
});
