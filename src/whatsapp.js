'use strict';
// Meta's official WhatsApp Cloud API: receives messages on a webhook and sends the bot's replies.
const crypto = require('node:crypto');

const MAX_AGE_MS = 23 * 60 * 60 * 1000; // after 24 hours WhatsApp only allows paid templates
const GONE = 'WhatsApp is not connected';

function validSignature(raw, header, secret) {
  const want = Buffer.from('sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex'));
  const got = Buffer.from(String(header || ''));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

class WhatsApp {
  constructor({ bot, env, fetchImpl = fetch, onChange = () => {}, onReceived = () => {}, onSendFailed = () => {}, onSent = () => {}, log = console.log, now = Date.now, retryMs = 1500 }) {
    Object.assign(this, { bot, env, fetchImpl, onChange, onReceived, onSendFailed, onSent, log, now, retryMs });
    this.phoneId = env.WHATSAPP_PHONE_NUMBER_ID;
    this.secret = env.WHATSAPP_APP_SECRET;
    this.verifyToken = env.WHATSAPP_VERIFY_TOKEN;
    this.version = env.GRAPH_VERSION || 'v26.0';
    this.seen = new Set();
    this.queues = new Map();
  }

  get token() { return this.env.WHATSAPP_TOKEN; }

  static missing(env) {
    return ['WHATSAPP_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'].filter(k => !env[k]);
  }

  // Meta calls this once when you save the webhook address.
  verify(params) {
    return params.get('hub.mode') === 'subscribe' && params.get('hub.verify_token') === this.verifyToken ? params.get('hub.challenge') || '' : null;
  }

  accept(raw, signature) {
    if (!validSignature(raw, signature, this.secret)) return false;
    const body = JSON.parse(raw.toString('utf8'));
    this.onReceived();
    for (const entry of body.entry || []) for (const change of entry.changes || []) this.#change(change);
    return true;
  }

  #change({ field, value = {} }) {
    if (value.metadata?.phone_number_id && value.metadata.phone_number_id !== this.phoneId) return;
    if (field === 'smb_message_echoes') {
      // You typed a reply in the WhatsApp Business app, so the bot steps back from that chat.
      for (const m of value.message_echoes || []) {
        const id = m.to || m.to_user_id;
        if (id) { this.bot.ownerReplied(String(id).replace(/^\+/, '')); this.onChange(); }
      }
      return;
    }
    if (field !== 'messages') return;
    for (const m of value.messages || []) {
      if (!m.id || this.seen.has(m.id)) continue; // Meta repeats a delivery when it is unsure
      this.seen.add(m.id);
      if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value);
      if (this.now() - Number(m.timestamp) * 1000 > MAX_AGE_MS) continue;
      if (['reaction', 'system', 'unsupported'].includes(m.type)) continue;
      const id = m.from || m.from_user_id; // customers with a WhatsApp username may hide their number
      if (!id) continue;
      const before = this.queues.get(id) || Promise.resolve();
      const next = before.then(() => this.#answer(id, m, !m.from)).catch(e => this.log(`Could not answer a message: ${e.message}`));
      this.queues.set(id, next);
      next.finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); });
    }
  }

  async #answer(id, m, byUserId) {
    const text = m.type === 'text' ? m.text?.body : m.type === 'button' ? m.button?.text : null;
    const r = text ? await this.bot.handle(id, text) : await this.bot.handleNonText(id);
    this.onChange();
    if (!r.reply) return;
    // Blue ticks and "typing...". Never let this stop the real reply.
    await this.#post({ messaging_product: 'whatsapp', status: 'read', message_id: m.id, typing_indicator: { type: 'text' } }, 1).catch(() => {});
    try {
      await this.#post({ messaging_product: 'whatsapp', recipient_type: 'individual', ...(byUserId ? { recipient: id } : { to: id }), type: 'text', text: { preview_url: false, body: r.reply.slice(0, 4000) } }, 3);
      this.onSent();
    } catch (e) {
      const c = this.bot.chat(id);
      c.needsOwner = { reasons: [...new Set([...(c.needsOwner?.reasons || []), 'The bot could not send its reply'])], text: String(text || '').slice(0, 300), at: this.now() };
      this.onChange();
      this.onSendFailed(e.message);
      throw e;
    }
  }

  async #post(body, tries) {
    if (!this.token) throw new Error(GONE);
    for (let i = 1; ; i++) {
      const res = await this.fetchImpl(`https://graph.facebook.com/${this.version}/${this.phoneId}/messages`, {
        method: 'POST', signal: AbortSignal.timeout(10000),
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (res.ok) return;
      const why = await res.json().catch(() => ({}));
      if (i >= tries || (res.status < 500 && res.status !== 429)) throw new Error(`WhatsApp refused (${res.status}): ${why.error?.message || 'no details'}${why.error?.code ? ` [${why.error.code}]` : ''}`);
      await new Promise(r => setTimeout(r, this.retryMs * i));
    }
  }

  idle() { return Promise.all(this.queues.values()); }
}

module.exports = { WhatsApp, validSignature };
