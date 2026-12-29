'use strict';
// Decides the reply. Every price, battery figure and stock answer comes from a catalogue row.
const { understand, BRANDS } = require('./understand');

const MAX_SHOWN = 5;
const HANDOFF_QUIET_MS = 30 * 60 * 1000;
const CONTEXT_MS = 24 * 60 * 60 * 1000;
const FACTS = ['price', 'battery', 'storage', 'colour', 'condition', 'pta', 'box'];

const rs = n => `Rs. ${n.toLocaleString('en-US')}`;
const gb = n => (n >= 1024 && n % 1024 === 0 ? `${n / 1024}TB` : `${n}GB`);
const storageOf = p => (p.storage ? gb(p.storage) : p.storageText);
const isNew = p => /\b(new|box ?pack(ed)?|sealed)\b/i.test(`${p.condition}`);

function describe(p, L, withModel) {
  const parts = [
    withModel ? p.model : '', storageOf(p), p.colour,
    p.battery ? `battery ${p.battery}%` : isNew(p) || !p.key.startsWith('iphone|') ? '' : L('battery: we will confirm', 'battery: confirm kar ke batayenge'),
    p.condition && L(`condition: ${p.condition}`, `condition: ${p.condition}`), p.pta, p.notes,
  ].filter(Boolean).join(', ');
  return `${parts}\n   *${p.price === null ? L('price: we will confirm', 'price: confirm kar ke batayenge') : rs(p.price)}*`;
}

function brief(p) {
  return `${p.model}${storageOf(p) ? ` ${storageOf(p)}` : ''}: ${p.price === null ? 'price on request' : rs(p.price)}${/non|not|jv/i.test(p.pta) ? ` (${p.pta})` : ''}`;
}

// A short answer to "battery?" or "price?" about phones already shown.
function answer(p, facts, L) {
  const said = {
    price: p.price === null ? null : `*${rs(p.price)}*`,
    battery: p.battery ? `battery ${p.battery}%` : isNew(p) ? L('new, battery not used', 'new hai, battery use nahi hui') : null,
    storage: storageOf(p) || null, colour: p.colour || null,
    condition: p.condition ? `condition: ${p.condition}${p.notes ? ` (${p.notes})` : ''}` : null, pta: p.pta || null, box: p.notes || null,
  };
  const label = { price: 'price', battery: 'battery', storage: 'storage', colour: 'colour', condition: 'condition', pta: 'PTA status', box: L('box and accessories', 'box aur accessories') };
  const missing = facts.filter(f => said[f] === null);
  const parts = facts.map(f => said[f] ?? L(`the owner will confirm the ${label[f]}`, `${label[f]} owner confirm karenge`));
  const name = [p.model, facts.includes('storage') ? '' : storageOf(p), facts.includes('colour') ? '' : p.colour].filter(Boolean).join(' ');
  return { line: `${name}: ${parts.join(', ')}`, missing: missing.map(f => label[f]) };
}

class Bot {
  constructor({ catalogue, settings = {}, chats = {}, now = Date.now }) {
    Object.assign(this, { catalogue, settings, chats, now });
  }

  chat(id) {
    return (this.chats[id] ||= { shown: [], lang: 'en', handoffs: {}, unclear: 0, pausedUntil: 0 });
  }

  ownerReplied(id) {
    const c = this.chat(id);
    c.pausedUntil = this.now() + (Number(this.settings.pauseAfterOwnerRepliesMinutes) || 120) * 60000;
    c.needsOwner = null;
  }

  // Returns { reply, handoff }. An empty reply means the bot stays quiet.
  async handle(id, text) {
    const c = this.chat(id);
    const now = this.now();
    const fresh = now - (c.lastAt || 0) < CONTEXT_MS;
    if (!fresh) { c.shown = []; c.asked = null; c.unclear = 0; }
    c.lastAt = now;
    if (c.pausedUntil > now) return { reply: '', handoff: null, paused: true };

    const q = understand(text);
    if (q.lang) c.lang = q.lang;
    const L = (en, ur) => (c.lang === 'ur' ? ur : en);
    const { phones } = await this.catalogue.load();
    const stock = phones.filter(p => p.status === 'available');
    const has = k => q.intents.has(k);
    const say = [];
    const handoffs = [];
    const handoff = (reason, line) => {
      handoffs.push(reason);
      if (now - (c.handoffs[reason] || 0) < HANDOFF_QUIET_MS) return;
      c.handoffs[reason] = now;
      say.push(line);
    };
    // Rows are re-read each time, so a phone sold since the last message is not offered again.
    const same = (a, p) => a.key === p.key && a.model === p.model && a.storageText === p.storageText && a.colour === p.colour && a.battery === p.battery && a.condition === p.condition && a.pta === p.pta;
    const context = c.shown.map(a => stock.find(p => same(a, p))).filter(Boolean);
    const filterLabel = [q.storage && gb(q.storage), q.colour, q.nonPta && 'Non PTA', q.minBattery && L(`${q.minBattery}%+ battery`, `${q.minBattery}%+ battery`)].filter(Boolean).join(' ');
    const fits = (p, anyPrice) => (!q.storage || p.storage === q.storage)
      && (!q.colour || p.colour.toLowerCase().includes(q.colour) || (q.colour === 'grey' && /gr[ae]y|graphite/i.test(p.colour)))
      && (!q.nonPta || /non|not|jv/i.test(p.pta))
      && (!q.minBattery || (p.battery !== null && p.battery >= q.minBattery))
      && (anyPrice === true || !q.budget || (p.price !== null && p.price <= q.budget));

    const show = (list, intro, outro, named = false) => {
      const few = list.slice(0, MAX_SHOWN);
      c.shown = few;
      const oneModel = new Set(few.map(p => p.model)).size === 1;
      const lines = few.map((p, i) => `${few.length > 1 ? `${i + 1}. ` : ''}${describe(p, L, !(named && oneModel))}`);
      if (list.length > few.length) lines.push(L(`...and ${list.length - few.length} more. Tell me your storage or budget and I'll narrow it down.`, `...aur ${list.length - few.length} mazeed hain. Storage ya budget bata dein.`));
      say.push([intro, ...lines, outro].filter(Boolean).join('\n'));
    };
    const askWhich = list => (list.length > 1 ? L('Which one would you like?', 'Aap ko konsa chahiye?') : '');

    // Things only the owner can settle.
    const ownerTopics = () => {
      if (has('complaint')) handoff('Complaint', L("I'm sorry about that. I've passed this to the shop owner, who will reply to you here.", 'Is ke liye maazrat. Main ne yeh shop owner tak pohncha diya hai, woh aap ko yahin reply karenge.'));
      else if (has('exchange')) handoff('Exchange or selling a phone', L("The owner handles exchanges and buying used phones. Please send your phone's model, storage, battery health and condition, and the owner will quote you here.", 'Exchange aur used phone khareedna owner khud dekhte hain. Apne phone ka model, storage, battery health aur condition bhej dein, owner yahin rate batayenge.'));
      else if (has('human')) handoff('Asked for a person', L("Sure, I've told the owner. You'll get a reply here.", 'Ji zaroor, owner ko bata diya hai. Woh aap ko yahin reply karenge.'));
      return handoffs.length > 0;
    };
    const extras = () => {
      if (has('bargain')) handoff('Wants a better price', L("The prices I give are the listed ones. I've asked the owner about a better price, and you'll get a reply here.", 'Yeh listed prices hain. Kami ke liye owner ko bata diya hai, woh yahin reply karenge.'));
      if (has('buy')) handoff('Wants to buy', L("I've told the owner you want this one. It isn't reserved until the owner confirms here.", 'Owner ko bata diya hai ke aap yeh lena chahte hain. Owner ke confirm karne tak phone reserve nahi hai.'));
      if (has('photos')) handoff('Wants photos', L("I've asked the owner to send you photos here.", 'Owner ko photos bhejne ka keh diya hai, woh yahin bhejenge.'));
      const info = [
        ['location', 'address', 'Asked for the address', 'Address'], ['hours', 'hours', 'Asked about shop hours', 'Timings'],
        ['delivery', 'delivery', 'Asked about delivery', 'Delivery'], ['warranty', 'warranty', 'Asked about warranty', 'Warranty'],
        ['installment', 'installments', 'Asked about instalments', L('Instalments', 'Installment')], ['payment', 'payment', 'Asked about payment', 'Payment'],
      ];
      for (const [intent, setting, reason, label] of info) {
        if (!has(intent)) continue;
        if (this.settings[setting]) say.push(`${label}: ${this.settings[setting]}`);
        else handoff(reason, L(`I'll have the owner confirm that (${label.toLowerCase()}) for you here.`, `${label} ke bare mein owner aap ko yahin confirm karenge.`));
      }
    };

    const finish = () => {
      if (handoffs.length) c.needsOwner = { reasons: [...new Set([...(c.needsOwner?.reasons || []), ...handoffs])], text: String(text).slice(0, 300), about: c.shown.length && c.shown.length <= 3 ? c.shown.map(brief).join('; ') : '', at: now };
      if (say.length || handoffs.length) c.unclear = 0;
      if (say.length && has('greeting') && !c.greeted) say.unshift(L(`Hello! I'm the automatic assistant for ${this.settings.shopName || 'the shop'}.`, `Assalam o alaikum! Main ${this.settings.shopName || 'shop'} ka automatic assistant hoon.`));
      if (say.length) c.greeted = true;
      return { reply: say.join('\n\n'), handoff: handoffs.length ? handoffs.join(', ') : null };
    };

    if (ownerTopics()) return finish();

    // Covers, AirPods, repairs: answered only if the list has that exact item.
    if (q.otherItem) {
      const items = stock.filter(p => p.key.startsWith('other|') && p.key.split('|')[2].split(' ').every(w => q.text.split(/[^a-z0-9]+/).includes(w)));
      if (items.length) show(items, L('Yes, available:', 'Ji, available hai:'), '');
      else handoff('Asked about something other than a phone', L("I can only check our phone stock. I've passed this to the owner, who will reply here.", 'Main sirf phones ka stock check kar sakta hoon. Owner ko bata diya hai, woh yahin reply karenge.'));
      return finish();
    }
    if (q.ack && !(c.asked === 'buy')) { c.asked = null; if (/thank|thx|shuk|jazak/.test(q.text)) say.push(L("You're welcome!", 'Koi baat nahi! Kuch aur chahiye ho to bata dein.')); c.unclear = 0; return finish(); }

    // "batao" or "?" while a question is already with the owner.
    if (q.nudge) {
      if (!c.needsOwner) say.push(L('Which phone are you asking about? Send me a model or your budget.', 'Kis phone ka batana hai? Model ya apna budget bhej dein.'));
      else if (now - (c.nudgedAt || 0) > 5 * 60000) {
        c.nudgedAt = now;
        say.push(L("Your question is with the owner, who will reply here. Meanwhile I can check any phone's price or battery health for you.", 'Aap ka sawal owner ke paas hai, woh yahin reply karenge. Tab tak main kisi bhi phone ki price ya battery health bata sakta hoon.'));
      }
      return finish();
    }

    // 1. A pick from the last list: "2", "second one".
    const picked = q.pick === -1 ? context[context.length - 1] : q.pick && c.shown[q.pick - 1] && stock.find(p => same(c.shown[q.pick - 1], p));
    if (q.pick && !q.models.length && c.shown.length > 1) {
      if (picked) {
        show([picked], '', has('buy') ? '' : L('Would you like me to tell the owner you want this one?', 'Kya owner ko bata doon ke aap yeh lena chahte hain?'));
        c.asked = 'buy';
      } else if (q.pick > c.shown.length) say.push(L(`Please choose a number from 1 to ${c.shown.length}.`, `Baraye meharbani 1 se ${c.shown.length} tak number bhejein.`));
      else say.push(L('Sorry, that one has just been sold.', 'Maazrat, woh abhi sold ho gaya hai.'));
      extras();
      return finish();
    }

    // 2. "Yes" after the bot offered to tell the owner.
    if (c.asked === 'buy' && /^(yes|yeah|yep|ji|jee|haan|han|ha|g|ok|okay|sure|theek hai|bata do|please)( .{0,20})?$/.test(q.text) && !q.models.length) q.intents.add('buy');
    c.asked = null;

    // 3. Named models.
    if (q.models.length) {
      const all = [];
      for (const m of q.models) {
        const rows = stock.filter(p => p.key === m.key);
        const good = rows.filter(fits);
        if (good.length) {
          const pta = has('pta') && !q.nonPta && new Set(good.map(p => p.pta)).size === 1 && good[0].pta;
          show(good, pta ? L(`*${good[0].model}*: ${pta}.`, `*${good[0].model}* ${pta} hai.`) : good.length === 1 ? L(`Yes, *${good[0].model}* is available:`, `Ji, *${good[0].model}* available hai:`) : L(`Yes, we have ${good.length} *${good[0].model}*:`, `Ji, *${good[0].model}* ke ${good.length} phone available hain:`), q.models.length === 1 && !has('buy') ? askWhich(good) : '', true);
          all.push(...c.shown);
        } else if (rows.length) {
          const want = [filterLabel, q.budget && L(`under ${rs(q.budget)}`, `${rs(q.budget)} tak`)].filter(Boolean).join(' ');
          show(rows, L(`We don't have *${rows[0].model}* in ${want}, but we do have:`, `*${rows[0].model}* ${want} mein nahi hai, lekin yeh available hai:`), '', true);
          all.push(...c.shown);
        } else {
          const sold = phones.some(p => p.key === m.key);
          const near = similar(m, stock, phones);
          const no = sold ? L(`Sorry, *${m.name}* is sold out right now.`, `Maazrat, *${m.name}* abhi sold out hai.`) : L(`Sorry, *${m.name}* isn't in stock right now.`, `Maazrat, *${m.name}* abhi stock mein nahi hai.`);
          if (near.length) { show(near, `${no} ${L('Closest we have:', 'Is se milte julte:')}`, ''); all.push(...c.shown); } else say.push(no);
        }
      }
      // With several lists in one reply a bare number would be ambiguous, so number picks are off.
      c.shown = q.models.length > 1 ? [] : all.slice(0, MAX_SHOWN);
      extras();
      return finish();
    }

    // 4. A follow-up about the phones just shown: "battery?", "256 wala?", "pta?".
    const facts = FACTS.filter(has);
    const narrowing = q.storage || q.colour || q.minBattery || q.nonPta;
    if (c.shown.length && (!q.budget || has('bargain')) && !q.brands.length && !has('cheapest') && !has('list') && (facts.length || narrowing || has('buy') || q.stillThere || has('bargain'))) {
      if (!context.length) say.push(L('Sorry, that phone has just been sold.', 'Maazrat, woh phone abhi sold ho gaya hai.'));
      else {
        const hit = context.filter(p => fits(p, has('bargain')));
        if (narrowing && !hit.length) {
          show(context, L(`Not in ${filterLabel}. What we have:`, `${filterLabel} mein nahi hai. Yeh available hai:`), '');
        } else if (facts.length && !(facts.length === 1 && facts[0] === 'pta' && q.nonPta)) {
          c.shown = hit;
          const got = hit.map(p => answer(p, facts, L));
          say.push(got.map((a, i) => (got.length > 1 ? `${i + 1}. ` : '') + a.line).join('\n'));
          const missing = [...new Set(got.flatMap(a => a.missing))];
          if (missing.length) handoffs.push(`Asked about ${missing.join(', ')} (blank in your list)`);
        } else if (narrowing || q.stillThere) {
          show(hit, '', has('buy') ? '' : askWhich(hit));
        }
        if (has('buy') && hit.length > 1 && !facts.length && !narrowing) { say.push(L(`Which one? Please send a number from 1 to ${context.length}.`, `Konsa? 1 se ${context.length} tak number bhej dein.`)); return finish(); }
      }
      extras();
      return finish();
    }

    // 5. Budget, brand, cheapest, or the whole list.
    const browsing = q.budget || q.brands.length || has('cheapest') || narrowing || (has('list') && !has('photos'));
    if (browsing) {
      let list = stock.filter(p => (!q.brands.length || q.brands.some(b => p.key.startsWith(`${b}|`))) && fits(p));
      const what = q.brands.map(b => BRANDS[b]).join(' / ');
      const budget = q.budget ? L(` up to ${rs(q.budget)}`, ` ${rs(q.budget)} tak`) : '';
      if (!list.length) {
        const base = stock.filter(p => p.price !== null && (!q.brands.length || q.brands.some(b => p.key.startsWith(`${b}|`)))).sort((a, b) => a.price - b.price);
        if (q.budget && base.length) show(base.slice(0, 2), L(`Nothing${what ? ` in ${what}` : ''}${budget}${filterLabel ? ` with ${filterLabel}` : ''} right now. Our lowest priced:`, `${budget.trim()} abhi kuch nahi hai. Sab se kam price wale:`), '');
        else say.push(L(`Sorry, we don't have any ${[what, filterLabel].filter(Boolean).join(' ') || ''} phones in stock right now.`.replace('  ', ' '), `Maazrat, ${[what, filterLabel].filter(Boolean).join(' ')} phone abhi stock mein nahi hai.`));
      } else if (has('cheapest')) {
        list = list.filter(p => p.price !== null).sort((a, b) => a.price - b.price).slice(0, 3);
        show(list, L('Our lowest priced phones:', 'Sab se kam price wale phone:'), askWhich(list));
      } else {
        list.sort((a, b) => (q.budget ? (b.price || 0) - (a.price || 0) : (a.price ?? Infinity) - (b.price ?? Infinity)));
        if (list.length <= MAX_SHOWN) show(list, L(`Available${budget}:`, `Available${budget}:`), askWhich(list));
        else {
          c.shown = [];
          const some = list.slice(0, 15);
          say.push([L(`${list.length} phones available${budget}:`, `${list.length} phone available hain${budget}:`), ...some.map(p => `• ${brief(p)}`), list.length > some.length ? L(`...and ${list.length - some.length} more.`, `...aur ${list.length - some.length} mazeed.`) : '', L('Send me a model name for battery health and full details.', 'Battery health aur details ke liye model ka naam bhej dein.')].filter(Boolean).join('\n'));
        }
      }
      extras();
      return finish();
    }

    extras();
    if (say.length || handoffs.length) return finish();

    // 6. Asked about a phone without naming one.
    if (facts.length || has('available')) {
      say.push(L('Which phone do you mean? Please send the model, for example "iPhone 14 Pro 256GB".', 'Kis phone ka pooch rahe hain? Model bhej dein, jaise "iPhone 14 Pro 256GB".'));
      return finish();
    }
    if (has('greeting')) {
      const first = !c.greeted;
      say.push(first ? L('Which phone are you looking for? Send me a model or your budget.', 'Aap ko konsa phone chahiye? Model ya apna budget bata dein.') : L('Hello again! Which phone are you looking for?', 'Ji, konsa phone chahiye?'));
      return finish();
    }
    if (/thank|thx|shuk|jazak/.test(q.text)) { say.push(L("You're welcome!", 'Koi baat nahi!')); return finish(); }

    // 7. Not understood: ask once, then bring in the owner.
    c.unclear += 1;
    if (c.unclear >= 2) handoff('Bot did not understand', L("I'm not sure I understood, so I've passed this to the owner, who will reply here.", 'Main theek se samajh nahi saka, is liye owner ko bata diya hai. Woh yahin reply karenge.'));
    else return { reply: L('Sorry, I didn\'t catch that. Please send a phone model, for example "iPhone 14 Pro", or your budget.', 'Maazrat, samajh nahi aaya. Phone ka model bhej dein, jaise "iPhone 14 Pro", ya apna budget.'), handoff: null };
    return finish();
  }

  // Voice notes, pictures and files.
  async handleNonText(id) {
    const c = this.chat(id);
    const now = this.now();
    c.lastAt = now;
    if (c.pausedUntil > now) return { reply: '', handoff: null, paused: true };
    c.needsOwner = { reasons: [...new Set([...(c.needsOwner?.reasons || []), 'Sent a voice note, picture or file'])], text: '(not a text message)', at: now };
    if (now - (c.handoffs.media || 0) < HANDOFF_QUIET_MS) return { reply: '', handoff: 'Sent a voice note, picture or file' };
    c.handoffs.media = now;
    return { reply: c.lang === 'ur' ? 'Main sirf text message parh sakta hoon. Owner aap ka message dekh lenge. Kisi phone ka poochna ho to model likh kar bhej dein.' : "I can only read text messages. The owner will look at this one. To ask about a phone, please type its model.", handoff: 'Sent a voice note, picture or file' };
  }
}

// Same brand first, closest model number, then the variant and price nearest to it.
function similar(m, stock, phones) {
  const num = k => { const core = k.split('|')[2]; return { xr: 10.5, xs: 10.2, x: 10, se: 10 }[core] || Number((core.match(/\d+/) || [])[0]) || 0; };
  const vars = k => new Set((k.split('|')[3] || '').split(' ').filter(Boolean));
  const mine = vars(m.key), sold = phones.find(p => p.key === m.key && p.price);
  const score = p => {
    const v = vars(p.key);
    const diff = [...mine].filter(x => !v.has(x)).length + [...v].filter(x => !mine.has(x)).length;
    const series = p.key.split('|')[1] === m.key.split('|')[1] && (m.brand === 'iphone' || p.key.split('|')[2].replace(/\d+/, '') === m.key.split('|')[2].replace(/\d+/, '')) ? 0 : 10;
    return Math.abs(num(p.key) - num(m.key)) + diff * 0.6 + series + (sold && p.price ? Math.min(Math.abs(p.price - sold.price) / sold.price, 1) * 0.1 : 0);
  };
  return stock.filter(p => p.key.startsWith(`${m.brand}|`)).map(p => [score(p), p]).filter(([s]) => s <= 13).sort((a, b) => a[0] - b[0]).slice(0, 3).map(x => x[1]);
}

module.exports = { Bot };
