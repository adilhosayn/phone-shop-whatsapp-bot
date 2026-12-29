'use strict';
// Turns a customer's message (English, Roman Urdu or simple Urdu) into facts the bot can look up.

const URDU = [
  ['آئی فون', 'iphone'], ['ائی فون', 'iphone'], ['آیفون', 'iphone'], ['سام سنگ', 'samsung'], ['سامسنگ', 'samsung'],
  ['پرو', 'pro'], ['میکس', 'max'], ['پلس', 'plus'], ['منی', 'mini'], ['الٹرا', 'ultra'], ['ریڈمی', 'redmi'],
  ['قیمت', 'price'], ['بیٹری', 'battery'], ['دستیاب', 'available'], ['کتنے', 'kitne'], ['کتنی', 'kitni'], ['کتنا', 'kitna'],
  ['ہیں', 'hain'], ['ہے', 'hai'], ['کیا', 'kya'], ['سلام', 'salam'], ['لوکیشن', 'location'], ['ایڈریس', 'address'], ['جی بی', 'gb'], ['چاہیے', 'chahiye'],
];

const BRANDS = {
  iphone: 'iPhone', samsung: 'Samsung', xiaomi: 'Xiaomi', vivo: 'Vivo', oppo: 'Oppo', infinix: 'Infinix', tecno: 'Tecno',
  realme: 'Realme', oneplus: 'OnePlus', google: 'Google', huawei: 'Huawei', honor: 'Honor', nokia: 'Nokia',
  motorola: 'Motorola', itel: 'Itel', sony: 'Sony', nothing: 'Nothing',
};
const BRAND_WORDS = {
  ...Object.fromEntries(Object.keys(BRANDS).filter(b => b !== 'nothing').map(b => [b, b])),
  apple: 'iphone', galaxy: 'samsung', moto: 'motorola',
};
// A series word also tells us the brand.
const SERIES = { redmi: 'xiaomi', poco: 'xiaomi', mi: 'xiaomi', note: '', reno: 'oppo', find: 'oppo', hot: 'infinix', zero: 'infinix', smart: 'infinix', spark: 'tecno', camon: 'tecno', pova: 'tecno', pixel: 'google', nova: 'huawei', nord: 'oneplus', xperia: 'sony', fold: 'samsung', flip: 'samsung', z: 'samsung', narzo: 'realme', gt: '', neo: '' };
const VARIANTS = new Set(['pro', 'max', 'plus', 'mini', 'ultra', 'air', 'fe', 'lite', 'prime', 'e']);
const UNIT_AFTER = /^(days?|din|months?|mahin\w*|mah|years?|saal|baje|am|pm|tareekh|tarikh|%|percent|lac|lakhs?|lacs|hazar|k|pieces?|pcs|mp|inch|hours?|ghant\w*|minutes?|people)$/;

function normalise(text) {
  let s = String(text || '').toLowerCase().slice(0, 1000);
  for (const [u, r] of URDU) s = s.split(u).join(` ${r} `);
  s = s.replace(/[۰-۹]/g, d => d.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x0660);
  s = s.replace(/(\d),(?=\d{2,3}\b)/g, '$1').replace(/[’'`]/g, '');
  s = s.replace(/\bi[\s-]?(?:ph?one?|phn|fone?|hpone)(?=s?\b|\d)s?/g, ' iphone ').replace(/\bip\s?(?=1[1-9]\b|1[1-9]p|x)/g, ' iphone ');
  s = s.replace(/\b(?:samsng|samsang|sumsung|samsong|samung)\b/g, 'samsung').replace(/\bone plus\b/g, 'oneplus').replace(/\binfinx\b/g, 'infinix').replace(/\bredme\b/g, 'redmi');
  s = s.replace(/\bpro\s?max\b|\bpromx\b|\bpromax\b/g, ' pro max ').replace(/(\d)\s?pro\s?max/g, '$1 pro max ');
  s = s.replace(/(iphone\s+1[1-9])\s?pm\b/g, '$1 pro max ').replace(/\b(1[3-9])pm\b/g, '$1 pro max ');
  s = s.replace(/\b([a-z]{0,2}\d{1,2})(pro|max|plus|mini|ultra|air|fe|e)\b/g, '$1 $2');
  s = s.replace(/\b(s2\d)u\b/g, '$1 ultra').replace(/\b((?:s|a)?\d{1,2})\+(?=\s|$|\?)/g, (m, c, i, all) => /battery|health/.test(all) && /^\d+$/.test(c) ? m : `${c} plus `);
  s = s.replace(/\b(s|a)\s(\d{2})\b(?!\s?(?:%|gb))/g, '$1$2').replace(/(redmi|reno|spark|camon|hot|pixel|poco|note)(\d)/g, '$1 $2');
  return s.replace(/\s+/g, ' ').trim();
}

const words = s => s.match(/[a-z]+\d+[a-z]*|\d+[a-z]+|\d+(?:\.\d+)?|[a-z]+|%/g) || [];

function takeStorage(s) {
  let storage = null;
  const grab = (re, f) => { s = s.replace(re, (...m) => { storage ??= f(m); return ' , '; }); };
  grab(/\b\d{1,2}\s*(?:gb)?\s*[/+]\s*(64|128|256|512)\s*(?:gb|g)?\b/g, m => Number(m[1]));
  grab(/\b([12])\s*tb\b/g, m => Number(m[1]) * 1024);
  grab(/\b(32|64|128|256|512|1024)\s*(?:gbs?|gigs?|g)?\b(?!\s*(?:k|hazar|lac))/g, m => Number(m[1]));
  return [s, storage];
}

function takeBudget(s) {
  let budget = null;
  const grab = (re, f) => { s = s.replace(re, (...m) => { const v = f(m); if (v === null) return m[0]; budget ??= v; return ' , '; }); };
  grab(/\b(\d+(?:\.\d+)?)\s*(?:lacs?|lakhs?)\b/g, m => Math.round(m[1] * 100000));
  grab(/\b(\d{1,3})\s*(?:hazar|hazaar|thousand)\b/g, m => m[1] * 1000);
  grab(/(iphone\s+)?\b(\d{1,3})(\s*)k\b/g, m => (m[1] || (m[3] && m[2] < 18) ? null : m[2] * 1000));
  grab(/\b(\d{5,7})\b/g, m => Number(m[1]));
  return [s, budget];
}

function findModels(s) {
  const t = words(s);
  const out = [];
  let lastBrand = '';
  for (let i = 0; i < t.length; i++) {
    let j = i, brand = '', series = [];
    while (BRAND_WORDS[t[j]]) { brand = BRAND_WORDS[t[j]]; j++; }
    // Words like "hot", "find" and "note" only mean a phone when a model number follows.
    while (t[j] in SERIES && (/\d/.test(t[j + 1] || '') || t[j + 1] in SERIES)) { series.push(t[j]); brand ||= SERIES[t[j]]; j++; }
    if (series.includes('note') && !brand) {
      if (/^(8|9|20)$/.test(t[j] || '')) brand = 'samsung';
      else { brand = 'xiaomi'; series.unshift('redmi'); }
    }
    const c = t[j] || '', next = t[j + 1] || '';
    let core = '';
    // "iPad 11", "Watch Series 10" and "iOS 18" are not iPhones.
    if (/^(ipad|watch|series|ios|macbook|airpods?|air|gen|android|laptop|tab)$/.test(t[i - 1] || '')) continue;
    if (/^\d{1,2}[a-z]?$/.test(c) || /^[a-z]{1,2}\d{1,3}[a-z]?$/.test(c)) core = c;
    if ((brand === 'iphone' || !brand) && /^(xr|xs)$/.test(c)) core = c;
    if (brand === 'iphone' && /^(x|se)$/.test(c)) core = c;
    if (/^\d*[gk]$/.test(core) || /^(rs|no|ok|cs|ho|hi)\d+/.test(core)) core = '';
    if (core && !brand) {
      const n = Number(core);
      if (/^x[rs]$/.test(core)) brand = 'iphone';
      else if (/^[sam]\d{1,2}[a-z]?$/.test(core)) brand = 'samsung';
      else if (n >= 11 && n <= 19 && !UNIT_AFTER.test(next)) brand = lastBrand || 'iphone';
      else core = '';
    }
    if (core && brand) {
      j++;
      const v = [];
      while (VARIANTS.has(t[j]) || /^[45]g$/.test(t[j] || '')) { if (VARIANTS.has(t[j]) && !v.includes(t[j])) v.push(t[j]); j++; }
      const ser = series.filter(x => x !== 'mi');
      out.push({ brand, core, variants: v, series: ser, key: [brand, ser.join(' '), core, [...v].sort().join(' ')].join('|'), name: nameOf(brand, ser, core, v) });
      lastBrand = brand;
      i = j - 1;
    } else if (j > i) i = j - 1;
  }
  return out.filter((m, i) => out.findIndex(x => x.key === m.key) === i);
}

const cap = w => w[0].toUpperCase() + w.slice(1);
function nameOf(brand, series, core, variants) {
  const b = brand === 'samsung' ? 'Samsung Galaxy' : series.some(x => x === 'redmi' || x === 'poco') ? '' : BRANDS[brand];
  const c = /^(xr|xs|x|se)$/.test(core) || /^[a-z]\d/.test(core) ? core.toUpperCase() : core;
  return [b, ...series.map(cap), c, ...variants.map(v => (v === 'fe' ? 'FE' : v === 'e' ? 'e' : cap(v)))].filter(Boolean).join(' ').replace(/ e$/, 'e');
}

function modelKey(name) {
  const s = normalise(name);
  const m = findModels(takeStorage(s)[0])[0];
  return m ? m.key : `other||${s}|`;
}

const has = (s, re) => re.test(s);
const INTENTS = {
  complaint: /\b(complain\w*|complaint|(?:kharab|kharaab) (?:ho|nikl)\w*|fraud|scam|dhoka|refund|paise wapis|wapis kar\w*|return karna|cheat\w*|fake nikl\w*|issue aa\w*|mas(?:la|le|ley) (?:aa|ho|kar|de)\w*|not working|stopped working)\b/,
  human: /\b(human|real person|agent|owner|malik|call me|call kar\w*|baat kar(?:ni|na|wa)\w*|talk to|speak to|representative|call please)\b/,
  exchange: /\b(exchange|trade ?in|swap|badal\w*|sell my|sell mine|bech\w+|mera phone (?:le|lo)\w*|do you buy|khareed(?:te|oge|enge))\b/,
  installment: /\b(instal\w*|qist\w*|kist\w*|emi|monthly payment|asaan)\b/,
  bargain: /\b(discount|final|last price|last rate|best price|kam (?:kar\w*|ho\w*|kr\w*|price)|kuch kam|thora kam|thoda kam|negotiab\w*|gunjaish|offer price|lower price|reduce|concession|rate kam|price kam|kam nahi|kam nhi|will you take|de ?do|(?:mein|me|main) (?:do|dedo|dein|dedein)|my offer)\b/,
  buy: /\b(book (?:it|kar\w*|kr\w*|this)|reserve|hold (?:it|kar\w*|kr\w*)|ill take|i will take|i want to buy it|le lunga|le lun ga|le lungi|lena hai ye|order kar\w*|confirm kar\w*|deal done|done deal)\b/,
  photos: /\b(pics?|pictures?|photos?|images?|videos?|tasveer\w*)\b/,
  location: /\b(locat\w*|address|kahan|kaha|kidhar|where|shop kidhar|map)\b/,
  hours: /\b(timings?|hours|open(?! hua| hui)|close|closed|khul\w*|band|kab tak|kitne baje)\b/,
  delivery: /\b(deliver\w*|cod|bhejte|cash on delivery|courier|tcs|leopards?|ship\w*)\b/,
  payment: /\b(payment|jazzcash|easypaisa|bank transfer|card|cash)\b/,
  warranty: /\b(warranty|waranty|guarantee|garanti|checking|check warranty)\b/,
  battery: /\b(battery|batery|battry|betry|bettery|health|bh)\b/,
  price: /\b(price|prize|prise|rate|cost|kitne|kitna|kitni|how much|pric\w*|demand|kimat|qeemat)\b/,
  storage: /\b(storage|memory|gb|gbs|kitne gb)\b/,
  colour: /\b(colou?rs?|rang)\b/,
  condition: /\b(kharab|masla|fault\w*|condition|conditon|scratch\w*|original|genuine|repair\w*|open hua|khula|dent\w*|kit|panel changed)\b/,
  pta: /\b(pta|approved?|aprov\w*|jv|factory unlocked|non active|sim chal\w*|tax)\b/,
  box: /\b(box|charger|cable|accessor\w*|dabba)\b/,
  cheapest: /\b(cheap\w*|sasta|saste|sasti|lowest|minimum price|kam se kam)\b/,
  list: /\b(list|catalog(?:ue)?|all phones|stock|kya kya|kia kia|konse|kaunse|kon kon|which phones|what phones|phones available|phones hai\w*|mobiles?|show me|aur kya|other phones?|phones?)\b/,
  available: /\b(sold|still|availab\w*|avail|avlbl|in stock|hai|he|ha|hain|milega|mil jaye\w*|mil sakta|mojood|have|got|chahiye|chaiye|chahye|need|want)\b/,
  thanks: /\b(thanks?|thank you|thx|shukriya|shukria|jazak\w*|ok|okay|okey|acha|achha|theek|thik|great|nice|good|done|welcome|allah hafiz|bye|hmm+)\b/,
  greeting: /\b(hi+|hello+|hey+|helo|aoa|a o a|salam|salaam|assalam\w*|asalam\w*|asslam\w*|good (?:morning|evening|afternoon))\b/,
};
const ROMAN_URDU = /\b(hai|hain|he|kya|kia|kitn[aei]|ka|ki|ke|mujhe|mujhy|chahiye|chaiye|chahye|wala|wali|bhai|bhae|aap|ap|nahi|nhi|milega|kar|karo|krdo|kahan|kidhar|aur|koi|mein|se|tak|sasta|konsa|acha|theek|mera|apka|salam|assalam\w*|aoa|shukriya|batao|bata|bta|dein|do na)\b/;
const COLOURS = ['black', 'white', 'blue', 'green', 'red', 'pink', 'purple', 'gold', 'silver', 'graphite', 'midnight', 'starlight', 'yellow', 'natural', 'titanium', 'desert', 'grey', 'gray', 'orange', 'kala', 'safed', 'neela'];
const COLOUR_ALIAS = { kala: 'black', safed: 'white', neela: 'blue', gray: 'grey' };
const ORDINAL = { first: 1, pehla: 1, pehli: 1, pehle: 1, second: 2, doosra: 2, dusra: 2, doosri: 2, dusri: 2, third: 3, teesra: 3, tisra: 3, teesri: 3 };

function understand(text) {
  const s = normalise(text);
  let [rest, storage] = takeStorage(s.replace(/(?:\+?\b92|\b0)\s?3\d{2}[\s-]?\d{7}\b/g, ' , '));
  let budget, minBattery = null;
  if (has(s, INTENTS.battery)) rest = rest.replace(/\b([5-9]\d|100)\s*(%|percent|\+|plus|se upar|above|or above|se zyada)?/g, (m, n) => { minBattery ??= Number(n); return ' , '; });
  [rest, budget] = takeBudget(rest);
  const models = findModels(rest);
  const t = words(rest);
  const intents = new Set(Object.keys(INTENTS).filter(k => has(s, INTENTS[k])));
  // "battery kitni hai" asks about the battery, not the price.
  if (['battery', 'storage'].some(k => intents.has(k)) && !has(s.replace(/\bkitn[aei]\b/g, ''), INTENTS.price)) intents.delete('price');
  const brands = [...new Set(t.map(w => BRAND_WORDS[w] || (['redmi', 'poco', 'pixel'].includes(w) ? SERIES[w] : '')).filter(Boolean))];
  const only = s.replace(/[^a-z0-9 ]/g, ' ').trim();
  let pick = null;
  const num = only.match(/^(?:no|number|option)?\s*([1-9])(?:\s*(?:st|nd|rd|th))?(?:\s*(?:wala|wali|no|number|one|please|plz))*$/);
  if (num) pick = Number(num[1]);
  else if (!models.length) for (const w of t) if (ORDINAL[w]) { pick = ORDINAL[w]; break; }
  if (pick === null && /\b(last|akhri) (one|wala|wali)\b/.test(s)) pick = -1;
  const colour = t.find(w => COLOURS.includes(w)) || null;
  return {
    text: s, models, nonPta: /\bnon[\s-]?pta\b|\bnot pta\b/.test(s) && !/\b(ya|or)\b/.test(s),
    nudge: /^(ok |acha |yar |bhai )*(batao|batain|batayen|bata ?do|bta ?do|bta|bata|tell me|reply|reply karo|jawab do|jaldi|jaldi batao|kab tak|kab|when|waiting|plz|please|\?+)( na| yar| bhai| please| plz| jaldi)*[ ?.!]*$/.test(s),
    stillThere: /\b(sold|still|abhi|avail\w*|mojood|milega)\b/.test(s),
    otherItem: /\b(airpods?|ipads?|tablets?|tab|watch\w*|covers?|casing|pouch|protector|glass|laptops?|macbook|hand ?free|handsfree|earbuds?|buds|power ?bank|repairing|screen change|panel change)\b/.test(s),
    ack: !/\d/.test(s) && s.replace(/[^a-z ]/g, '').trim() !== '' && s.replace(/[^a-z ]/g, ' ').replace(/\b(ok+|okay|okey|acha|achha|theek|thik|hai|he|ha|g|ji|bhai|sir|great|nice|good|done|hmm+|great|bye|allah hafiz|phir|baad mein batata hoon|thanks?|thank you|thx|you|so much|shukriya|shukria|jazak\w*|allah|khair)\b/g, '').trim() === '',
    storage, budget, minBattery, intents, brands, pick,
    colour: colour && (COLOUR_ALIAS[colour] || colour),
    lang: ROMAN_URDU.test(s) ? 'ur' : /[a-z]{3}/.test(s.replace(/\b(iphone|samsung|pro|max|plus|ultra|gb|price|battery|available|storage|location|health)\b/g, '')) ? 'en' : null,
  };
}

module.exports = { understand, normalise, findModels, modelKey, BRANDS };
