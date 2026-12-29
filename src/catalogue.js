'use strict';
// Reads the stock list from catalogue.csv or a Google Sheet. Nothing here guesses:
// a blank cell stays blank, and a row the bot cannot trust is reported and not offered.
const fs = require('node:fs');
const { modelKey } = require('./understand');

const COLUMNS = {
  model: ['model', 'phone', 'mobile', 'name', 'device'],
  storage: ['storage', 'memory', 'gb', 'rom'],
  colour: ['colour', 'color'],
  battery: ['battery', 'battery health', 'health', 'bh', 'battery %'],
  condition: ['condition', 'cond'],
  pta: ['pta', 'pta status', 'approved'],
  price: ['price', 'price rs', 'price pkr', 'rs', 'rate', 'demand'],
  status: ['status', 'available', 'availability', 'stock', 'available or sold'],
  notes: ['notes', 'note', 'details', 'box', 'accessories'],
};
const HEADERS = ['Model', 'Storage', 'Colour', 'Battery', 'Condition', 'PTA', 'Price', 'Status', 'Notes'];

function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(c => c.trim()));
}

function parsePrice(raw) {
  const s = String(raw || '').toLowerCase().replace(/pkr|rs\.?|rupees|\/-|,|\s/g, '');
  const m = s.match(/^(\d+(?:\.\d+)?)(k|lac|lakh|lacs|lakhs)?$/);
  if (!m) return null;
  const n = Math.round(Number(m[1]) * (m[2] === 'k' ? 1000 : m[2] ? 100000 : 1));
  return n >= 1000 ? n : null; // "185" typed for 185,000 is ambiguous, so it is reported
}

function parseBattery(raw) {
  const m = String(raw || '').match(/^(\d+(?:\.\d+)?)\s*%?$/);
  if (!m) return null;
  let n = Number(m[1]);
  if (n > 0 && n < 1) n = Math.round(n * 100);
  return n >= 1 && n <= 100 ? n : null;
}

function parseStorage(raw) {
  const m = String(raw || '').toLowerCase().match(/(\d+)\s*(tb|gb|g)?\s*$/);
  if (!m) return null;
  return m[2] === 'tb' ? Number(m[1]) * 1024 : Number(m[1]);
}

function parseStatus(raw) {
  const s = String(raw || '').toLowerCase().trim();
  if (['', 'available', 'yes', 'y', 'in stock', 'instock', 'haan', 'true'].includes(s)) return 'available';
  if (['sold', 'no', 'n', 'out of stock', 'reserved', 'hold', 'on hold', 'booked', 'not available', 'false', '0'].includes(s)) return 'sold';
  return null;
}

function readStock(csvText) {
  const rows = parseCsv(csvText);
  const warnings = [];
  if (!rows.length) return { phones: [], warnings: ['The stock list is empty.'] };
  const head = rows[0].map(h => h.toLowerCase().replace(/[().]/g, '').trim());
  const at = {};
  for (const [field, names] of Object.entries(COLUMNS)) at[field] = head.findIndex(h => names.includes(h));
  const missing = ['model', 'price'].filter(f => at[f] < 0);
  if (missing.length) throw new Error(`The stock list has no "${missing.join('" or "')}" column in its first row.`);
  if (at.status < 0) warnings.push('There is no Status column, so every phone counts as available.');

  const phones = [];
  rows.slice(1).forEach((r, i) => {
    if (r.every(c => c === '')) return;
    const line = i + 2;
    const raw = f => (at[f] >= 0 ? r[at[f]] || '' : '');
    if (!raw('model')) { warnings.push(`Row ${line} has no model, so the bot skips it.`); return; }
    const status = parseStatus(raw('status'));
    const p = {
      row: line,
      model: raw('model'),
      key: modelKey(raw('model')),
      storage: parseStorage(raw('storage')),
      storageText: raw('storage'),
      colour: raw('colour'),
      battery: parseBattery(raw('battery')),
      condition: raw('condition'),
      pta: raw('pta'),
      price: parsePrice(raw('price')),
      status: status || 'sold',
      notes: raw('notes'),
    };
    if (!status) warnings.push(`Row ${line} (${p.model}): status "${raw('status')}" is not Available or Sold, so the bot does not offer it.`);
    if (p.status === 'available') {
      if (p.price === null) warnings.push(`Row ${line} (${p.model}): the price "${raw('price')}" can't be read. The bot will say you'll confirm it.`);
      if (raw('battery') && p.battery === null) warnings.push(`Row ${line} (${p.model}): battery "${raw('battery')}" can't be read.`);
    }
    phones.push(p);
  });
  return { phones, warnings };
}

// Accepts the normal link from the browser's address bar or Share button.
function sheetCsvUrl(link) {
  const u = new URL(link);
  if (u.protocol !== 'https:' || u.hostname !== 'docs.google.com') throw new Error('googleSheetLink must be a docs.google.com link.');
  if (/\/pub$|output=csv|format=csv/.test(u.pathname + u.search)) { if (u.pathname.endsWith('/pub')) u.searchParams.set('output', 'csv'); return u.href; }
  const id = u.pathname.match(/\/spreadsheets\/d\/([\w-]+)/);
  if (!id) throw new Error('googleSheetLink is not a Google Sheets link.');
  const gid = (u.hash + u.search).match(/gid=(\d+)/);
  return `https://docs.google.com/spreadsheets/d/${id[1]}/export?format=csv${gid ? `&gid=${gid[1]}` : ''}`;
}

class Catalogue {
  constructor({ file, sheetLink = '', fetchImpl = fetch, refreshMs = 60000 }) {
    Object.assign(this, { file, sheetLink, fetchImpl, refreshMs });
    this.current = { phones: [], warnings: [] };
    this.error = '';
    this.updatedAt = null;
    this.checkedAt = 0;
  }

  async load() {
    if (this.sheetLink && Date.now() - this.checkedAt < this.refreshMs) return this.current;
    if (this.loading) return this.loading;
    this.loading = this.#refresh().finally(() => { this.loading = null; });
    return this.loading;
  }

  async #refresh() {
    this.checkedAt = Date.now();
    try {
      let text;
      if (this.sheetLink) {
        const res = await this.fetchImpl(sheetCsvUrl(this.sheetLink), { signal: AbortSignal.timeout(8000) });
        text = await res.text();
        if (!res.ok || /^\s*<(!doctype|html)/i.test(text)) throw new Error('Google did not return the sheet. Set its sharing to "Anyone with the link: Viewer".');
      } else text = fs.readFileSync(this.file, 'utf8');
      this.current = readStock(text);
      this.updatedAt = new Date().toISOString();
      this.error = '';
    } catch (e) {
      // Keep answering from the last good copy, and show the problem on the screen.
      this.error = e.message;
    }
    return this.current;
  }

  save(rows) {
    if (this.sheetLink) throw new Error('Stock comes from your Google Sheet, so change it there.');
    const esc = v => {
      const s = String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
      return /[",;\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const text = '\uFEFF' + [HEADERS, ...rows.map(r => HEADERS.map(h => r[h.toLowerCase()]))].map(r => r.map(esc).join(',')).join('\r\n') + '\r\n';
    readStock(text);
    try {
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file.replace(/\.csv$/, '') + '.backup.csv');
      fs.writeFileSync(this.file, text);
    } catch (e) {
      if (['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw new Error('catalogue.csv is open in another program such as Excel. Close it there and save again.');
      throw e;
    }
  }

  // The cells exactly as typed, for the editing screen.
  rawRows() {
    const rows = parseCsv(fs.readFileSync(this.file, 'utf8'));
    const head = (rows[0] || []).map(h => h.toLowerCase().replace(/[().]/g, '').trim());
    return rows.slice(1).filter(r => r.some(Boolean)).map(r => Object.fromEntries(HEADERS.map(h => {
      const i = head.findIndex(x => COLUMNS[h.toLowerCase()].includes(x));
      return [h.toLowerCase(), i < 0 ? '' : r[i] || ''];
    })));
  }
}

module.exports = { Catalogue, readStock, parseCsv, parsePrice, sheetCsvUrl };
