'use strict';
// Connects Meta's free TEST number to the bot on this PC, through a temporary Cloudflare address.
// It refuses any number that is not a Meta test number, so it cannot touch a real WhatsApp account.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const wait = ms => new Promise(r => setTimeout(r, ms));
const FIELDS = {
  token: ['WHATSAPP_TOKEN', /^[\w|.-]{20,1000}$/, 'access token'],
  phoneId: ['WHATSAPP_PHONE_NUMBER_ID', /^\d{6,25}$/, 'Phone number ID'],
  accountId: ['WHATSAPP_ACCOUNT_ID', /^\d{6,25}$/, 'WhatsApp Business Account ID'],
  secret: ['WHATSAPP_APP_SECRET', /^[a-f0-9]{32}$/i, 'App secret'],
};

function startTunnel(root, port, onDown) {
  const local = path.join(root, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  return new Promise((ok, no) => {
    const child = spawn(fs.existsSync(local) ? local : 'cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
    const timer = setTimeout(() => { child.kill(); no(new Error('Cloudflare did not give an address. Check your internet and press Connect again.')); }, 40000);
    let text = '', found = false;
    const read = d => {
      if (found) return;
      text = (text + d).slice(-8000);
      const m = text.match(/https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/);
      if (m) { found = true; clearTimeout(timer); ok({ url: m[0], stop: () => child.kill() }); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', e => { clearTimeout(timer); no(new Error(e.code === 'ENOENT' ? 'cloudflared is missing from the bot folder.' : e.message)); });
    child.on('exit', () => { clearTimeout(timer); if (found) onDown(); else no(new Error('Cloudflare could not open an address. Check your internet and press Connect again.')); });
    process.once('exit', () => child.kill());
  });
}

class TestLink {
  constructor({ root, env, fetchImpl, open, tunnel = startTunnel, settle = 10000, tries = 150 }) {
    Object.assign(this, { root, env, fetchImpl, open, tunnel, settle, tries });
    this.state = 'off'; // off, connecting, waiting (for the first message), working, error
    this.error = '';
    this.number = '';
    this.receivedFile = path.join(root, 'data', 'test-received');
  }

  status() {
    return {
      state: this.state, error: this.error, slow: this.state === 'connecting' && Boolean(this.waitingForAddress), number: this.number,
      saved: Object.fromEntries(Object.entries(FIELDS).map(([k, [name]]) => [k, Boolean(this.env[name])])),
      callback: this.link ? `${this.link.url}/webhook` : '', verifyToken: this.link ? this.env.WHATSAPP_VERIFY_TOKEN : '',
      firstTime: !fs.existsSync(this.receivedFile),
    };
  }

  // Blank boxes keep what was saved before, so a new token can be pasted alone.
  save(input) {
    const next = {};
    for (const [k, [name, shape, label]] of Object.entries(FIELDS)) {
      const v = String(input[k] || '').trim();
      if (!v && this.env[name]) continue;
      if (!shape.test(v)) throw new Error(`The ${label} doesn't look right. Copy it again from Meta.`);
      next[name] = v;
    }
    Object.assign(this.env, next);
    this.env.WHATSAPP_TEST = '1';
    this.env.WHATSAPP_VERIFY_TOKEN ||= crypto.randomBytes(12).toString('hex');
    const names = [...Object.values(FIELDS).map(f => f[0]), 'WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_TEST'];
    const file = path.join(this.root, '.env');
    const kept = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(l => l.trim() && !names.some(n => new RegExp(`^\\s*${n}\\s*=`).test(l))) : [];
    fs.writeFileSync(file, [...kept, ...names.map(n => `${n}=${this.env[n]}`), ''].join('\n'), { mode: 0o600 });
  }

  connect() {
    this.running ||= this.#connect().catch(e => { this.state = 'error'; this.error = e.message; }).finally(() => { this.running = null; });
    return this.running;
  }

  async #connect() {
    this.state = 'connecting';
    this.error = '';
    this.waitingForAddress = false;
    const info = await this.#graph(`${this.env.WHATSAPP_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,account_mode`);
    const digits = String(info.display_phone_number || '').replace(/\D/g, '');
    if (!(info.account_mode === 'SANDBOX' || /^test number$/i.test(info.verified_name || '') || /^1555/.test(digits))) {
      throw new Error("That is not Meta's test number, so I haven't connected it. Copy the Phone number ID shown under the test number.");
    }
    this.number = info.display_phone_number;
    const port = await this.open();
    if (!this.link) {
      this.link = await this.#address(port);
      await wait(this.settle);
    }
    const { url } = this.link;
    // Cloudflare can take many minutes to publish a new address, and Meta cannot reach it before then.
    for (let i = 0; !(await this.#reachable(url)); i++) {
      if (!this.link) throw new Error(this.error);
      if (i >= this.tries) { const { link } = this; this.link = null; link.stop(); throw new Error('Cloudflare gave an address that never opened. Try again later.'); }
      this.waitingForAddress = true;
      await wait(this.settle);
    }
    this.waitingForAddress = false;
    const hook = { override_callback_uri: `${url}/webhook`, verify_token: this.env.WHATSAPP_VERIFY_TOKEN };
    let told = '';
    try {
      await this.#graph(`${this.env.WHATSAPP_ACCOUNT_ID}/subscribed_apps`, {});
      await this.#graph(this.env.WHATSAPP_PHONE_NUMBER_ID, { webhook_configuration: hook });
    } catch (e) { told = e.message; }
    if (told && fs.existsSync(this.receivedFile)) throw new Error(`Meta did not accept the new address: ${told}`);
    this.state = 'waiting';
  }

  // Cloudflare's free service often fails to answer the first time, so ask up to three times.
  async #address(port) {
    for (let left = 2; ; left--) {
      try {
        const link = await this.tunnel(this.root, port, () => {
          if (this.link !== link) return; // closed on purpose
          this.link = null; this.state = 'error'; this.error = 'The connection to the internet dropped. Press Connect again.';
        });
        return link;
      } catch (e) {
        if (!left || /missing/.test(e.message)) throw e;
        await wait(this.settle);
      }
    }
  }

  // This PC may remember for a while that the address did not exist, so public DNS counts too.
  async #reachable(url) {
    const ok = await this.fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(5000) }).then(r => r.ok, () => false);
    if (ok) return true;
    return this.fetchImpl(`https://dns.google/resolve?name=${new URL(url).hostname}&type=A`, { signal: AbortSignal.timeout(5000) })
      .then(r => r.json()).then(d => d.Status === 0 && d.Answer?.length > 0, () => false);
  }

  received() {
    this.state = 'working';
    if (!fs.existsSync(this.receivedFile)) { fs.mkdirSync(path.dirname(this.receivedFile), { recursive: true }); fs.writeFileSync(this.receivedFile, 'yes'); }
  }

  sendFailed(message) {
    this.error = /\b(401|190)\b|expired/i.test(message) ? 'The access token has expired. Generate a new one in Meta, paste it here and press Connect.' : /131030|allowed list/i.test(message) ? "Meta refused the reply because that phone is not on the test number's recipient list. Add it in API Setup." : `The last reply was not sent. ${message}`;
  }

  stop() { this.link?.stop(); }

  async #graph(where, body) {
    const res = await this.fetchImpl(`https://graph.facebook.com/${this.env.GRAPH_VERSION || 'v26.0'}/${where}`, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20000),
      headers: { Authorization: `Bearer ${this.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    if (data.error?.code === 190) throw new Error('The access token has expired or is wrong. Generate a new one in Meta, paste it here and press Connect.');
    throw new Error(data.error?.message || `Meta answered ${res.status}.`);
  }
}

module.exports = { TestLink };
