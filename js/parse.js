// What a scanned code holds, worked out from its text.
// parse(text, format, platform) returns:
//   { kind, label, icon, title, fields: [{label, value, copy, mono, secret, href}],
//     url (for links), actions: [{label, icon, href | copy | file}], warnings: [] }
// Everything here is pure (no DOM), so tests/parse.test.js can run it in Node.

export const FORMAT_NAMES = {
  QR_CODE: 'QR code', MICRO_QR_CODE: 'Micro QR code', DATA_MATRIX: 'Data Matrix',
  AZTEC: 'Aztec code', PDF_417: 'PDF417', MAXICODE: 'MaxiCode',
  EAN_13: 'EAN-13', EAN_8: 'EAN-8', UPC_A: 'UPC-A', UPC_E: 'UPC-E',
  CODE_128: 'Code 128', CODE_39: 'Code 39', CODE_93: 'Code 93', ITF: 'ITF',
  CODABAR: 'Codabar', RSS_14: 'GS1 DataBar', RSS_EXPANDED: 'GS1 DataBar Expanded',
  UPC_EAN_EXTENSION: 'UPC/EAN add-on', TEXT: 'Text',
  CODE_11: 'Code 11', MSI: 'MSI Plessey', PLESSEY: 'Plessey', INDUSTRIAL_25: 'Industrial 2 of 5', IATA_25: 'IATA 2 of 5',
  POSTNET: 'POSTNET', PLANET: 'PLANET', RM4SCC: 'Royal Mail 4-State', AUSPOST: 'Australia Post 4-State',
};
export const formatName = (f) => FORMAT_NAMES[f] || f || 'Code';
const ONE_D = new Set(['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'CODE_39', 'CODE_93', 'ITF', 'CODABAR', 'RSS_14', 'RSS_EXPANDED',
  'CODE_11', 'MSI', 'PLESSEY', 'INDUSTRIAL_25', 'IATA_25', 'POSTNET', 'PLANET', 'RM4SCC', 'AUSPOST']);
export const isLinear = (f) => ONE_D.has(f);

// ---------- small helpers ----------
const enc = encodeURIComponent;
function qs(s) {
  const out = {};
  (s || '').replace(/^\?/, '').split('&').forEach((p) => {
    if (!p) return;
    const i = p.indexOf('=');
    const k = i < 0 ? p : p.slice(0, i);
    const v = i < 0 ? '' : p.slice(i + 1);
    try { out[decodeURIComponent(k).toLowerCase()] = decodeURIComponent(v.replace(/\+/g, ' ')); }
    catch { out[k.toLowerCase()] = v; }
  });
  return out;
}
function dec(s) { try { return decodeURIComponent(s); } catch { return s; } }
// Splits "A:1;B:2;;" on unescaped separators (MECARD, WIFI, MATMSG).
function splitEscaped(s, sep) {
  const parts = []; let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
    if (c === sep) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}
function keyed(body) {
  // "N:Doe;TEL:123;TEL:456" -> [['N','Doe'],['TEL','123'],...]
  const raw = []; let cur = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && i + 1 < body.length) { cur += c + body[++i]; continue; }
    if (c === ';') { raw.push(cur); cur = ''; continue; }
    cur += c;
  }
  raw.push(cur);
  return raw.filter(Boolean).map((p) => {
    const i = p.indexOf(':');
    if (i < 0) return [p.toUpperCase(), ''];
    return [p.slice(0, i).toUpperCase().trim(), p.slice(i + 1).replace(/\\(.)/g, '$1')];
  });
}
const digits = (s) => (s || '').replace(/\D/g, '');
function telHref(n) { const c = (n || '').replace(/[^\d+]/g, ''); return c ? 'tel:' + c : null; }
function smsHref(n, body, platform) {
  const num = (n || '').replace(/[^\d+]/g, '');
  if (!body) return 'sms:' + num;
  return 'sms:' + num + (platform === 'ios' ? '&' : '?') + 'body=' + enc(body);
}
function mailHref(to, sub, body) {
  const q = [];
  if (sub) q.push('subject=' + enc(sub));
  if (body) q.push('body=' + enc(body));
  return 'mailto:' + (to || '') + (q.length ? '?' + q.join('&') : '');
}
function mapsHref(lat, lon, label, platform) {
  if (platform === 'android') return `geo:${lat},${lon}?q=${lat},${lon}${label ? '(' + enc(label) + ')' : ''}`;
  return `https://maps.apple.com/?ll=${lat},${lon}&q=${enc(label || `${lat},${lon}`)}`;
}
const field = (label, value, o = {}) => (value === undefined || value === null || value === '' ? null : { label, value: String(value), ...o });
const clean = (arr) => arr.filter(Boolean);
function ibanPretty(s) { return (s || '').replace(/\s+/g, '').toUpperCase().replace(/(.{4})/g, '$1 ').trim(); }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ---------- links ----------
const SHORTENERS = new Set(['bit.ly', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'rebrand.ly', 'cutt.ly', 'shorturl.at', 'tiny.cc', 'rb.gy', 'qrco.de', 'qr.codes', 's.id', 'bl.ink', 'shorte.st', 'adf.ly', 'lnkd.in', 'trib.al', 'urlz.fr', 'me-qr.com', 'qrfy.io', 'l.ead.me']);
const SECOND_LEVEL = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'ne.jp', 'or.jp', 'com.br', 'com.mx', 'co.za', 'com.tr', 'co.in', 'gouv.fr', 'asso.fr', 'com.cn', 'com.hk', 'co.kr', 'co.ma', 'gov.ma', 'ac.ma', 'press.ma', 'com.sg', 'co.il', 'com.ar', 'com.es', 'co.id']);
export function registrable(host) {
  const h = (host || '').replace(/\.$/, '').toLowerCase();
  if (/^[\d.]+$/.test(h) || h.includes(':')) return h;
  const p = h.split('.');
  if (p.length <= 2) return h;
  const last2 = p.slice(-2).join('.');
  return SECOND_LEVEL.has(last2) ? p.slice(-3).join('.') : last2;
}
export function analyzeUrl(href) {
  let u;
  try { u = new URL(href); } catch { return null; }
  const host = u.hostname;
  const reg = registrable(host);
  const i = host.lastIndexOf(reg);
  const out = {
    href: u.href, scheme: u.protocol.replace(':', ''),
    sub: i > 0 ? host.slice(0, i) : '', domain: reg,
    port: u.port ? ':' + u.port : '',
    rest: (u.pathname === '/' && !u.search && !u.hash ? '' : u.pathname) + u.search + u.hash,
    user: u.username ? u.username + (u.password ? ':' + u.password : '') + '@' : '',
    warnings: [],
  };
  if (/(^|\.)xn--/.test(host)) out.warnings.push('This address uses look-alike letters. Check it carefully before opening.');
  if (u.username) out.warnings.push(`The part before the @ is not the site. This link goes to ${host}.`);
  if (/^[\d.]+$/.test(host) || host.startsWith('[')) out.warnings.push('This link goes to a number address, not a named site.');
  if (SHORTENERS.has(reg) || SHORTENERS.has(host)) out.warnings.push('This is a short link: where it really goes only shows once it opens.');
  if (u.protocol === 'http:') out.warnings.push('Not secure: this link doesn\u2019t use https.');
  return out;
}

// ---------- linkify (text box) ----------
// phone numbers: never a piece of a longer run of digits (product numbers, references)
const LINK_RE = /((?:https?:\/\/|www\.)[^\s<>"'`]+)|([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})|((?<![\d+])(?:(?:\+|00)\d[\d\s.\-()]{6,18}\d|0\d(?:[\s.\-]?\d{2}){4}|\(\d{3}\)\s?\d{3}[\s.\-]\d{4}|\d{3}[\s.\-]\d{3}[\s.\-]\d{4})(?!\d))/gi;
export function linkify(text, opts = {}) {
  const out = []; let last = 0; let m;
  LINK_RE.lastIndex = 0;
  while ((m = LINK_RE.exec(text))) {
    let v = m[0]; const start = m.index;
    if (m[1]) {
      // drop trailing punctuation, keep balanced brackets
      while (/[.,;:!?'"\]>]$/.test(v) || (v.endsWith(')') && (v.match(/\(/g) || []).length < (v.match(/\)/g) || []).length)) v = v.slice(0, -1);
    }
    if (m[3]) { const d = digits(v); if (opts.noPhones || d.length < 8 || d.length > 15) continue; }
    if (start > last) out.push({ t: 'text', v: text.slice(last, start) });
    if (m[1]) out.push({ t: 'url', v, href: /^www\./i.test(v) ? 'https://' + v : v });
    else if (m[2]) out.push({ t: 'email', v, href: 'mailto:' + v });
    else out.push({ t: 'tel', v, href: telHref(v.replace(/^00/, '+')) });
    last = start + v.length;
    LINK_RE.lastIndex = last;
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) });
  return out;
}

// ---------- vCard / MeCard ----------
function unfold(text) { return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, ''); }
function vUnescape(s) { return s.replace(/\\n/gi, '\n').replace(/\\([,;\\:])/g, '$1'); }
function parseVProps(text) {
  const props = [];
  for (const line of unfold(text).split('\n')) {
    const i = line.indexOf(':');
    if (i < 1) continue;
    const head = line.slice(0, i); const value = line.slice(i + 1);
    const [nameRaw, ...params] = head.split(';');
    const name = nameRaw.replace(/^item\d+\./i, '').toUpperCase();
    const types = params.join(';').toUpperCase();
    props.push({ name, types, value });
  }
  return props;
}
const TEL_TYPES = [['CELL', 'Mobile'], ['WORK', 'Work'], ['HOME', 'Home'], ['FAX', 'Fax']];
function telLabel(types) { for (const [k, v] of TEL_TYPES) if (types.includes(k)) return v; return 'Phone'; }

function contactResult(c, vcf, platform) {
  const name = c.name || c.org || 'Contact';
  const fields = clean([
    field('Name', c.name),
    field('Company', c.org),
    field('Job title', c.title),
    ...c.tels.map((t) => field(t.label, t.value, { href: telHref(t.value), copy: true })),
    ...c.emails.map((e) => field('Email', e, { href: 'mailto:' + e, copy: true })),
    ...c.urls.map((u) => field('Website', u, { href: /^https?:/i.test(u) ? u : 'https://' + u })),
    ...c.adrs.map((a) => field('Address', a, { copy: true, href: platform === 'android' ? 'geo:0,0?q=' + enc(a) : 'https://maps.apple.com/?q=' + enc(a) })),
    field('Birthday', c.bday),
    field('Note', c.note),
  ]);
  const actions = [{ label: 'Add to Contacts', icon: 'contact', file: { name: (name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'contact') + '.vcf', type: 'text/vcard', content: vcf }, primary: true }];
  if (c.tels[0]) actions.push({ label: 'Call', icon: 'phone', href: telHref(c.tels[0].value) });
  if (c.emails[0]) actions.push({ label: 'Email', icon: 'mail', href: 'mailto:' + c.emails[0] });
  return { kind: 'contact', label: 'Contact', icon: 'contact', title: name, fields, actions, warnings: [] };
}
function parseVCard(text, platform) {
  const c = { tels: [], emails: [], urls: [], adrs: [] };
  for (const p of parseVProps(text)) {
    const v = vUnescape(p.value).trim();
    if (!v) continue;
    switch (p.name) {
      case 'FN': c.name = v; break;
      case 'N': if (!c.name) { const [last, first, mid, pre, suf] = p.value.split(';').map(vUnescape); c.name = [pre, first, mid, last, suf].filter(Boolean).join(' ').trim(); } break;
      case 'ORG': c.org = p.value.split(';').map(vUnescape).filter(Boolean).join(', '); break;
      case 'TITLE': c.title = v; break;
      case 'TEL': c.tels.push({ label: telLabel(p.types), value: v.replace(/^tel:/i, '') }); break;
      case 'EMAIL': c.emails.push(v.replace(/^mailto:/i, '')); break;
      case 'URL': c.urls.push(v); break;
      case 'ADR': c.adrs.push(p.value.split(';').map(vUnescape).map((s) => s.trim()).filter(Boolean).join(', ')); break;
      case 'BDAY': c.bday = prettyDate(v); break;
      case 'NOTE': c.note = v; break;
    }
  }
  let vcf = unfold(text).replace(/\n/g, '\r\n');
  if (!/END:VCARD/i.test(vcf)) vcf += '\r\nEND:VCARD';
  return contactResult(c, vcf, platform);
}
function vEsc(s) { return String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1'); }
function parseMeCard(text, platform) {
  const c = { tels: [], emails: [], urls: [], adrs: [] };
  for (const [k, v] of keyed(text.replace(/^MECARD:/i, ''))) {
    if (!v) continue;
    if (k === 'N') { const [last, first] = v.split(','); c.name = [first, last].filter(Boolean).map((s) => s.trim()).join(' '); }
    else if (k === 'TEL' || k === 'TEL-AV') c.tels.push({ label: 'Phone', value: v });
    else if (k === 'EMAIL') c.emails.push(v);
    else if (k === 'URL') c.urls.push(v);
    else if (k === 'ADR') c.adrs.push(v.split(',').map((s) => s.trim()).filter(Boolean).join(', '));
    else if (k === 'ORG') c.org = v;
    else if (k === 'NOTE' || k === 'MEMO') c.note = v;
    else if (k === 'BDAY') c.bday = prettyDate(v);
    else if (k === 'NICKNAME' && !c.name) c.name = v;
  }
  const lines = ['BEGIN:VCARD', 'VERSION:3.0'];
  if (c.name) { const parts = c.name.split(' '); const last = parts.length > 1 ? parts.pop() : ''; lines.push('N:' + vEsc(last) + ';' + vEsc(parts.join(' ')) + ';;;', 'FN:' + vEsc(c.name)); }
  else lines.push('N:;;;;', 'FN:' + vEsc(c.org || 'Contact'));
  if (c.org) lines.push('ORG:' + vEsc(c.org));
  c.tels.forEach((t) => lines.push('TEL:' + t.value));
  c.emails.forEach((e) => lines.push('EMAIL:' + e));
  c.urls.forEach((u) => lines.push('URL:' + u));
  c.adrs.forEach((a) => lines.push('ADR:;;' + vEsc(a) + ';;;;'));
  if (c.note) lines.push('NOTE:' + vEsc(c.note));
  lines.push('END:VCARD');
  return contactResult(c, lines.join('\r\n'), platform);
}

// ---------- dates (calendar) ----------
function icsDate(v) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec((v || '').trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  if (h === undefined) return { date: new Date(+y, +mo - 1, +d), allDay: true };
  const date = z ? new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s || 0))) : new Date(+y, +mo - 1, +d, +h, +mi, +(s || 0));
  return { date, allDay: false };
}
function fmtWhen(x) {
  if (!x) return '';
  const opt = x.allDay ? { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }
    : { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  try { return new Intl.DateTimeFormat('en-GB', opt).format(x.date); } catch { return x.date.toString(); }
}
function prettyDate(v) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(v || '');
  if (!m) return v;
  return `${+m[3]} ${MONTHS[+m[2] - 1] || m[2]} ${m[1]}`;
}
function parseEvent(text) {
  const props = parseVProps(text);
  const get = (n) => { const p = props.find((x) => x.name === n); return p ? vUnescape(p.value).trim() : ''; };
  const start = icsDate(get('DTSTART')); const end = icsDate(get('DTEND'));
  const title = get('SUMMARY') || 'Event';
  let body = unfold(text).trim();
  if (!/BEGIN:VCALENDAR/i.test(body)) body = 'BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//QRed//EN\n' + body + '\nEND:VCALENDAR';
  if (!/END:VEVENT/i.test(body)) body = body.replace(/END:VCALENDAR/i, 'END:VEVENT\nEND:VCALENDAR');
  const ics = body.replace(/\n/g, '\r\n');
  return {
    kind: 'event', label: 'Calendar event', icon: 'calendar', title,
    fields: clean([field('Event', title), field('Starts', fmtWhen(start)), field('Ends', fmtWhen(end)),
      field('Where', get('LOCATION'), { copy: true }), field('Details', get('DESCRIPTION')), field('Link', get('URL'), { href: get('URL') })]),
    actions: [{ label: 'Add to Calendar', icon: 'calendar', primary: true, file: { name: (title.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'event') + '.ics', type: 'text/calendar', content: ics } }],
    warnings: [],
  };
}

// ---------- Wi-Fi ----------
function parseWifi(text) {
  const f = {};
  for (const [k, v] of keyed(text.replace(/^WIFI:/i, ''))) if (!(k in f)) f[k] = v;
  const t = (f.T || '').toUpperCase();
  const sec = !t || t === 'NOPASS' ? (f.P ? 'WPA/WPA2' : 'None (open network)') : t === 'SAE' ? 'WPA3' : t === 'WEP' ? 'WEP' : t.includes('EAP') || f.E ? 'WPA Enterprise' : 'WPA/WPA2/WPA3';
  const name = f.S || 'Wi-Fi network';
  const fields = clean([field('Network', name, { copy: true }), field('Password', f.P, { copy: true, mono: true }), field('Security', sec),
    f.H && /true/i.test(f.H) ? field('Hidden network', 'Yes: type the name in Settings, Wi-Fi, Other') : null,
    field('Username', f.I || f.A), field('Method', f.E)]);
  const actions = f.P ? [{ label: 'Copy password', icon: 'copy', copy: f.P, primary: true }] : [];
  return {
    kind: 'wifi', label: 'Wi-Fi network', icon: 'wifi', title: name, fields, actions,
    note: f.P ? `Copy the password, then open Settings, Wi-Fi, and pick \u201c${name}\u201d.` : `Open Settings, Wi-Fi, and pick \u201c${name}\u201d.`,
    warnings: [],
  };
}

// ---------- email, sms, phone ----------
function emailResult(to, sub, body) {
  return {
    kind: 'email', label: 'Email', icon: 'mail', title: to || 'Email',
    fields: clean([field('To', to, { copy: true }), field('Subject', sub), field('Message', body)]),
    actions: [{ label: 'Write email', icon: 'mail', href: mailHref(to, sub, body), primary: true }], warnings: [],
  };
}
function parseEmail(text) {
  if (/^mailto:/i.test(text)) {
    const [addr, q] = text.slice(7).split('?');
    const p = qs(q);
    return emailResult(dec(addr || p.to || ''), p.subject, p.body);
  }
  if (/^MATMSG:/i.test(text)) {
    const f = Object.fromEntries(keyed(text.slice(7)));
    return emailResult(f.TO, f.SUB, f.BODY);
  }
  const [, to, sub, ...body] = text.split(':');
  return emailResult(to, sub, body.join(':'));
}
function smsResult(num, body, platform) {
  return {
    kind: 'sms', label: 'Text message', icon: 'message', title: num || 'Text message',
    fields: clean([field('To', num, { copy: true, href: telHref(num) }), field('Message', body)]),
    actions: clean([{ label: 'Send text', icon: 'message', href: smsHref(num, body, platform), primary: true }, num ? { label: 'Call', icon: 'phone', href: telHref(num) } : null]), warnings: [],
  };
}
function parseSms(text, platform) {
  if (/^(SMSTO|MMSTO):/i.test(text)) { const [, num, ...body] = text.split(':'); return smsResult(num, body.join(':'), platform); }
  const rest = text.replace(/^(sms|mms):/i, '');
  const m = /^([^?&]*)[?&]?(.*)$/.exec(rest);
  return smsResult(dec(m[1]), qs(m[2]).body, platform);
}
function telResult(num, platform) {
  return {
    kind: 'tel', label: 'Phone number', icon: 'phone', title: num,
    fields: [field('Number', num, { copy: true })],
    actions: [{ label: 'Call', icon: 'phone', href: telHref(num), primary: true }, { label: 'Send text', icon: 'message', href: smsHref(num, '', platform) }], warnings: [],
  };
}

// ---------- maps ----------
function parseGeo(text, platform) {
  const m = /^geo:([-+]?\d+(?:\.\d+)?),([-+]?\d+(?:\.\d+)?)(?:,[-+]?\d+(?:\.\d+)?)?([^?]*)(?:\?(.*))?$/i.exec(text.trim());
  if (!m) return null;
  const lat = +m[1]; const lon = +m[2];
  let label = qs(m[4]).q || '';
  if (/^[-+]?\d+(\.\d+)?,[-+]?\d+(\.\d+)?$/.test(label)) label = '';
  label = label.replace(/^[-+\d.,]+\((.*)\)$/, '$1');
  const coords = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  return {
    kind: 'geo', label: 'Place', icon: 'pin', title: label || coords,
    fields: clean([field('Coordinates', coords, { copy: true, mono: true })]),
    actions: [{ label: 'Open in Maps', icon: 'pin', href: mapsHref(lat, lon, label, platform), primary: true }], warnings: [],
  };
}

// ---------- two-factor ----------
function parseOtp(text) {
  if (/^otpauth-migration:/i.test(text)) {
    return { kind: 'otp', label: 'Authenticator export', icon: 'key', title: 'Accounts from an authenticator app', fields: [], actions: [{ label: 'Open in authenticator app', icon: 'key', href: text, primary: true }],
      warnings: ['This code holds the keys to two-factor sign-in for several accounts. Don\u2019t share it or a screenshot of it.'] };
  }
  let u; try { u = new URL(text); } catch { return null; }
  const type = u.hostname || u.pathname.replace(/^\/\//, '').split('/')[0];
  const label = dec(u.pathname.replace(/^\/+/, '').replace(/^(totp|hotp)\//i, ''));
  const p = qs(u.search);
  let issuer = p.issuer || ''; let account = label;
  if (label.includes(':')) { const [a, ...b] = label.split(':'); issuer = issuer || a; account = b.join(':').trim(); }
  const kindTxt = /hotp/i.test(type) ? 'Counter-based' : `Time-based, ${p.digits || 6} digits every ${p.period || 30} s`;
  return {
    kind: 'otp', label: 'Two-factor setup', icon: 'key', title: issuer || account || 'Two-factor code',
    fields: clean([field('Service', issuer), field('Account', account, { copy: true }), field('Type', kindTxt), field('Secret key', p.secret, { copy: true, mono: true })]),
    actions: [{ label: 'Add to an authenticator', icon: 'key', href: text, primary: true }],
    warnings: ['This code unlocks two-factor sign-in for this account. Don\u2019t share it or a screenshot of it.'],
  };
}

// ---------- payments ----------
const COINS = { bitcoin: 'Bitcoin', ethereum: 'Ethereum', litecoin: 'Litecoin', bitcoincash: 'Bitcoin Cash', dogecoin: 'Dogecoin', monero: 'Monero', lightning: 'Lightning', solana: 'Solana', dash: 'Dash', zcash: 'Zcash', ripple: 'XRP', cardano: 'Cardano', tron: 'TRON' };
function parseCrypto(text) {
  let scheme = ''; let rest = text;
  const m = /^([a-z]+):(?:\/\/)?(.*)$/i.exec(text);
  if (m) { scheme = m[1].toLowerCase(); rest = m[2]; } else scheme = 'lightning';
  const [addrRaw, q] = rest.split('?');
  const p = qs(q);
  const addr = addrRaw.replace(/@\d+$/, '');
  const coin = COINS[scheme] || scheme;
  const amount = p.amount || p.value || p.tx_amount;
  return {
    kind: 'crypto', label: scheme === 'lightning' ? 'Lightning invoice' : `${coin} payment`, icon: 'wallet',
    title: amount ? `${amount} ${scheme === 'ethereum' && p.value ? 'wei' : coin}` : coin,
    fields: clean([field(scheme === 'lightning' ? 'Invoice' : 'Address', addr, { copy: true, mono: true }), field('Amount', amount), field('For', p.label), field('Message', p.message || p.memo)]),
    actions: [{ label: 'Open in wallet app', icon: 'wallet', href: m ? text : 'lightning:' + text, primary: true }, { label: scheme === 'lightning' ? 'Copy invoice' : 'Copy address', icon: 'copy', copy: addr }],
    warnings: ['Check the address before paying: crypto payments can\u2019t be undone.'],
  };
}
function parseUpi(text) {
  const p = qs(text.split('?')[1]);
  return {
    kind: 'payment', label: 'UPI payment', icon: 'wallet', title: p.pn || p.pa || 'UPI payment',
    fields: clean([field('Pay to', p.pn), field('UPI ID', p.pa, { copy: true, mono: true }), field('Amount', p.am ? `${p.am} ${p.cu || 'INR'}` : ''), field('Note', p.tn)]),
    actions: [{ label: 'Open in payment app', icon: 'wallet', href: text, primary: true }], warnings: [],
  };
}
function parseSepa(text) {
  const l = text.split(/\r?\n/).map((s) => s.trim());
  const amt = (l[7] || '').match(/^([A-Z]{3})(\d+(?:\.\d+)?)$/);
  return {
    kind: 'payment', label: 'Bank transfer (SEPA)', icon: 'bank', title: l[5] || 'Bank transfer',
    fields: clean([field('Pay to', l[5]), field('IBAN', ibanPretty(l[6]), { copy: true, mono: true, copyValue: (l[6] || '').replace(/\s/g, '') }), field('BIC', l[4], { copy: true, mono: true }),
      field('Amount', amt ? `${Number(amt[2]).toFixed(2)} ${amt[1] === 'EUR' ? '\u20ac' : amt[1]}` : '', { copy: true, copyValue: amt ? amt[2] : '' }),
      field('Reference', l[9], { copy: true, mono: true }), field('Message', l[10], { copy: true }), field('Purpose', l[8])]),
    actions: clean([l[6] ? { label: 'Copy IBAN', icon: 'copy', copy: l[6].replace(/\s/g, ''), primary: true } : null]),
    warnings: [],
  };
}
function parseSwissBill(text) {
  const l = text.split(/\r?\n/).map((s) => s.trim());
  const creditor = l[5]; const amount = l[18]; const cur = l[19];
  const addr = l[4] === 'S' ? [l[6] && `${l[6]} ${l[7] || ''}`.trim(), [l[8], l[9]].filter(Boolean).join(' '), l[10]] : [l[6], l[7], l[10]];
  return {
    kind: 'payment', label: 'Swiss QR-bill', icon: 'bank', title: creditor || 'QR-bill',
    fields: clean([field('Pay to', creditor), field('Address', addr.filter(Boolean).join(', ')), field('IBAN', ibanPretty(l[3]), { copy: true, mono: true, copyValue: (l[3] || '').replace(/\s/g, '') }),
      field('Amount', amount ? `${amount} ${cur || ''}`.trim() : '', { copy: true, copyValue: amount }), field('Reference', l[28], { copy: true, mono: true }), field('Message', l[29], { copy: true })]),
    actions: clean([l[3] ? { label: 'Copy IBAN', icon: 'copy', copy: l[3].replace(/\s/g, ''), primary: true } : null]), warnings: [],
  };
}
const CURRENCIES = { '978': 'EUR', '840': 'USD', '826': 'GBP', '504': 'MAD', '756': 'CHF', '356': 'INR', '702': 'SGD', '764': 'THB', '360': 'IDR', '458': 'MYR', '156': 'CNY', '392': 'JPY', '124': 'CAD', '036': 'AUD', '986': 'BRL', '484': 'MXN', '704': 'VND', '608': 'PHP', '410': 'KRW', '344': 'HKD', '949': 'TRY', '682': 'SAR', '784': 'AED', '818': 'EGP', '012': 'DZD', '788': 'TND' };
function tlv(s) {
  const out = {}; let i = 0;
  while (i + 4 <= s.length) {
    const tag = s.slice(i, i + 2); const len = parseInt(s.slice(i + 2, i + 4), 10);
    if (!/^\d{2}$/.test(tag) || isNaN(len) || i + 4 + len > s.length) return null;
    out[tag] = s.slice(i + 4, i + 4 + len); i += 4 + len;
  }
  return i === s.length ? out : null;
}
function parseEmv(text) {
  const t = tlv(text.trim());
  if (!t || t['00'] !== '01') return null;
  const cur = CURRENCIES[t['53']] || t['53'] || '';
  return {
    kind: 'payment', label: 'Shop payment code', icon: 'wallet', title: t['59'] || 'Payment code',
    fields: clean([field('Shop', t['59']), field('City', t['60']), field('Country', t['58']), field('Amount', t['54'] ? `${t['54']} ${cur}` : ''), field('Currency', !t['54'] ? cur : '')]),
    actions: [], note: 'A payment code for banking or wallet apps (EMV QR). Pay from your bank\u2019s app if it supports it.', warnings: [],
  };
}

// ---------- product barcodes ----------
// GS1 company prefixes: where the barcode was registered, not where the product was made.
// Source: https://www.gs1.org/standards/id-keys/company-prefix
const GS1 = [
  [0, 19, 'United States or Canada'], [20, 29, 'store'], [30, 39, 'United States (medicines)'], [40, 49, 'store'], [50, 59, 'coupon'], [60, 139, 'United States or Canada'],
  [200, 299, 'store'], [300, 379, 'France or Monaco'], [380, 380, 'Bulgaria'], [383, 383, 'Slovenia'], [385, 385, 'Croatia'], [387, 387, 'Bosnia and Herzegovina'], [389, 389, 'Montenegro'],
  [400, 440, 'Germany'], [450, 459, 'Japan'], [460, 469, 'Russia'], [470, 470, 'Kyrgyzstan'], [471, 471, 'Taiwan'], [474, 474, 'Estonia'], [475, 475, 'Latvia'], [476, 476, 'Azerbaijan'],
  [477, 477, 'Lithuania'], [478, 478, 'Uzbekistan'], [479, 479, 'Sri Lanka'], [480, 480, 'Philippines'], [481, 481, 'Belarus'], [482, 482, 'Ukraine'], [484, 484, 'Moldova'], [485, 485, 'Armenia'],
  [486, 486, 'Georgia'], [487, 487, 'Kazakhstan'], [488, 488, 'Tajikistan'], [489, 489, 'Hong Kong'], [490, 499, 'Japan'], [500, 509, 'United Kingdom'], [520, 521, 'Greece'], [528, 528, 'Lebanon'],
  [529, 529, 'Cyprus'], [530, 530, 'Albania'], [531, 531, 'North Macedonia'], [535, 535, 'Malta'], [539, 539, 'Ireland'], [540, 549, 'Belgium or Luxembourg'], [560, 560, 'Portugal'],
  [569, 569, 'Iceland'], [570, 579, 'Denmark'], [590, 590, 'Poland'], [594, 594, 'Romania'], [599, 599, 'Hungary'], [600, 601, 'South Africa'], [603, 603, 'Ghana'], [604, 604, 'Senegal'],
  [608, 608, 'Bahrain'], [609, 609, 'Mauritius'], [611, 611, 'Morocco'], [613, 613, 'Algeria'], [615, 615, 'Nigeria'], [616, 616, 'Kenya'], [618, 618, 'C\u00f4te d\u2019Ivoire'], [619, 619, 'Tunisia'],
  [620, 620, 'Tanzania'], [621, 621, 'Syria'], [622, 622, 'Egypt'], [624, 624, 'Libya'], [625, 625, 'Jordan'], [626, 626, 'Iran'], [627, 627, 'Kuwait'], [628, 628, 'Saudi Arabia'],
  [629, 629, 'United Arab Emirates'], [640, 649, 'Finland'], [690, 699, 'China'], [700, 709, 'Norway'], [729, 729, 'Israel'], [730, 739, 'Sweden'], [740, 740, 'Guatemala'], [741, 741, 'El Salvador'],
  [742, 742, 'Honduras'], [743, 743, 'Nicaragua'], [744, 744, 'Costa Rica'], [745, 745, 'Panama'], [746, 746, 'Dominican Republic'], [750, 750, 'Mexico'], [754, 755, 'Canada'], [759, 759, 'Venezuela'],
  [760, 769, 'Switzerland or Liechtenstein'], [770, 771, 'Colombia'], [773, 773, 'Uruguay'], [775, 775, 'Peru'], [777, 777, 'Bolivia'], [778, 779, 'Argentina'], [780, 780, 'Chile'], [784, 784, 'Paraguay'],
  [786, 786, 'Ecuador'], [789, 790, 'Brazil'], [800, 839, 'Italy'], [840, 849, 'Spain or Andorra'], [850, 850, 'Cuba'], [858, 858, 'Slovakia'], [859, 859, 'Czechia'], [860, 860, 'Serbia'],
  [865, 865, 'Mongolia'], [868, 869, 'T\u00fcrkiye'], [870, 879, 'Netherlands'], [880, 881, 'South Korea'], [884, 884, 'Cambodia'], [885, 885, 'Thailand'], [888, 888, 'Singapore'], [890, 890, 'India'],
  [893, 893, 'Vietnam'], [896, 896, 'Pakistan'], [899, 899, 'Indonesia'], [900, 919, 'Austria'], [930, 939, 'Australia'], [940, 949, 'New Zealand'], [955, 955, 'Malaysia'], [958, 958, 'Macao'],
  [977, 977, 'issn'], [978, 979, 'isbn'], [980, 980, 'refund'], [981, 984, 'coupon'], [990, 999, 'coupon'],
];
function gs1Country(ean13) {
  const p = +ean13.slice(0, 3);
  for (const [a, b, c] of GS1) if (p >= a && p <= b) return c;
  return null;
}
function checkDigitOk(code) {
  const d = code.split('').map(Number); const check = d.pop();
  let sum = 0;
  d.reverse().forEach((n, i) => { sum += n * (i % 2 === 0 ? 3 : 1); });
  return (10 - (sum % 10)) % 10 === check;
}
export function upcEtoA(e) {
  const d = e.padStart(8, '0').split('');
  const [ns, a, b, c, x, y, z, check] = d;
  let m;
  if (z <= '2') m = `${a}${b}${z}0000${c}${x}${y}`;
  else if (z === '3') m = `${a}${b}${c}00000${x}${y}`;
  else if (z === '4') m = `${a}${b}${c}${x}00000${y}`;
  else m = `${a}${b}${c}${x}${y}0000${z}`;
  return ns + m + check;
}
function isbn10(ean) {
  if (!ean.startsWith('978')) return null;
  const core = ean.slice(3, 12); let s = 0;
  for (let i = 0; i < 9; i++) s += (10 - i) * +core[i];
  const c = (11 - (s % 11)) % 11;
  return core + (c === 10 ? 'X' : String(c));
}
function lookups(gtin13, food) {
  const a = [{ label: 'Search the web', icon: 'search', href: 'https://www.google.com/search?q=' + gtin13 }];
  if (food) a.push({ label: 'Open Food Facts', icon: 'leaf', href: 'https://fr.openfoodfacts.org/produit/' + gtin13 });
  return a;
}
function parseProduct(code, format) {
  let gtin = format === 'UPC_E' ? upcEtoA(code) : code;
  const valid = checkDigitOk(gtin);
  if (gtin.length === 12) gtin = '0' + gtin;
  if (gtin.length === 14 && gtin.startsWith('0')) gtin = gtin.slice(1);
  const where = gtin.length === 13 ? gs1Country(gtin) : null;
  const warnings = valid ? [] : ['The check digit doesn\u2019t match: this number may be misread. Scan it again.'];
  if (where === 'isbn') {
    const i10 = isbn10(gtin);
    return { kind: 'book', label: 'Book (ISBN)', icon: 'book', title: gtin,
      fields: clean([field('ISBN-13', gtin, { copy: true, mono: true }), field('ISBN-10', i10, { copy: true, mono: true })]),
      actions: [{ label: 'Search the web', icon: 'search', href: 'https://www.google.com/search?q=ISBN+' + gtin }], warnings };
  }
  if (where === 'issn') {
    return { kind: 'product', label: 'Magazine (ISSN)', icon: 'book', title: gtin, fields: [field('Barcode number', gtin, { copy: true, mono: true }), field('ISSN', gtin.slice(3, 10))].filter(Boolean),
      actions: lookups(gtin, false), warnings };
  }
  if (where === 'store' || where === 'coupon' || where === 'refund') {
    const what = where === 'store' ? 'The shop\u2019s own code (a price or weight label), so it only means something at that shop.' : where === 'coupon' ? 'A coupon code.' : 'A refund receipt code.';
    return { kind: 'product', label: where === 'store' ? 'Shop label' : 'Coupon', icon: 'barcode', title: code, fields: [field('Barcode number', code, { copy: true, mono: true })], note: what, actions: [], warnings };
  }
  if (gtin.length === 14) {
    return { kind: 'product', label: 'Case of products (GTIN-14)', icon: 'barcode', title: gtin,
      fields: [field('Number', gtin, { copy: true, mono: true })], note: 'A carton or pallet code: the first digit tells the packaging level.',
      actions: [{ label: 'Search the web', icon: 'search', href: 'https://www.google.com/search?q=' + gtin }], warnings };
  }
  const medicine = gtin.startsWith('34009');
  const fields = clean([field('Barcode number', code, { copy: true, mono: true }), gtin !== code ? field('GTIN', gtin, { copy: true, mono: true }) : null,
    medicine ? field('Type', 'Medicine sold in France (CIP code)') : null,
    where ? field('Registered in', where) : null]);
  return {
    kind: 'product', label: medicine ? 'Medicine' : 'Product', icon: medicine ? 'pill' : 'barcode', title: code, fields,
    note: where && !medicine ? 'The country is where the brand registered the barcode, not always where the product was made.' : '',
    actions: lookups(gtin, !medicine), warnings,
  };
}

// ---------- GS1 element strings (medicine boxes, logistics labels) ----------
// AI table: [ai, fixed length or 0 for variable, label, type]
const AIS = [
  ['00', 18, 'Shipping container (SSCC)'], ['01', 14, 'Product number (GTIN)', 'gtin'], ['02', 14, 'Contained product (GTIN)', 'gtin'],
  ['10', 0, 'Batch'], ['11', 6, 'Made on', 'date'], ['12', 6, 'Due date', 'date'], ['13', 6, 'Packed on', 'date'], ['15', 6, 'Best before', 'date'], ['16', 6, 'Sell by', 'date'], ['17', 6, 'Expires', 'date'],
  ['20', 2, 'Variant'], ['21', 0, 'Serial number'], ['22', 0, 'Consumer product variant'], ['240', 0, 'Extra product ID'], ['241', 0, 'Customer part number'], ['30', 0, 'Count'], ['37', 0, 'Count of items'],
  ['400', 0, 'Order number'], ['410', 13, 'Ship to (GLN)'], ['414', 13, 'Location (GLN)'], ['422', 3, 'Country of origin'], ['7003', 10, 'Expires (date and time)'],
  ['710', 0, 'German drug code (PZN)'], ['711', 0, 'French drug code (CIP)'], ['712', 0, 'Spanish drug code'], ['713', 0, 'Brazilian drug code'], ['714', 0, 'Portuguese drug code'],
  ['8008', 0, 'Made at'], ['8020', 0, 'Payment reference'],
];
function aiDate(v) {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(v);
  if (!m) return v;
  const y = 2000 + +m[1]; const mo = +m[2]; const d = +m[3];
  if (mo < 1 || mo > 12) return v;
  return d === 0 ? `${MONTHS[mo - 1]} ${y}` : `${d} ${MONTHS[mo - 1]} ${y}`;
}
export function parseGs1Elements(raw) {
  let s = raw.replace(/^\](d2|C1|Q3|e0|J1)/, '').replace(/^\x1d/, '');
  const out = [];
  if (/^\(\d{2,4}\)/.test(s)) {
    const re = /\((\d{2,4})\)([^(]*)/g; let m;
    while ((m = re.exec(s))) out.push([m[1], m[2]]);
    return out.length ? out : null;
  }
  while (s.length) {
    let ai = null; let def = null;
    for (const len of [2, 3, 4]) {
      const cand = s.slice(0, len);
      def = AIS.find((a) => a[0] === cand);
      if (def) { ai = cand; break; }
      if (/^(31|32|33|34|35|36)\d\d/.test(s.slice(0, 4)) && len === 4) { ai = s.slice(0, 4); def = [ai, 6, 'Measure']; break; }
      if (/^(9[0-9])/.test(s.slice(0, 2)) && len === 2) { ai = s.slice(0, 2); def = [ai, 0, 'Internal']; break; }
    }
    if (!ai) return out.length ? out : null;
    s = s.slice(ai.length);
    let v;
    if (def[1]) { v = s.slice(0, def[1]); s = s.slice(def[1]); if (s[0] === '\x1d') s = s.slice(1); }
    else { const g = s.indexOf('\x1d'); v = g < 0 ? s : s.slice(0, g); s = g < 0 ? '' : s.slice(g + 1); }
    out.push([ai, v]);
  }
  return out;
}
function parseGs1(text, format) {
  const els = parseGs1Elements(text);
  if (!els || !els.length || !els.some(([ai]) => ['01', '02', '00'].includes(ai))) return null;
  if (els.length === 1 && els[0][0] === '01') {
    const g = els[0][1]; return parseProduct(g.startsWith('0') ? g.slice(1) : g, 'EAN_13');
  }
  let gtin = null; let medicine = false;
  const fields = els.map(([ai, v]) => {
    const def = AIS.find((a) => a[0] === ai) || [ai, 0, ai.startsWith('9') ? 'Internal code' : `Data (${ai})`];
    if (def[3] === 'gtin' && !gtin) gtin = v.startsWith('0') ? v.slice(1) : v;
    if (ai === '711') medicine = true;
    return field(def[2], def[3] === 'date' ? aiDate(v) : v, { copy: true, mono: def[3] !== 'date' });
  });
  if (gtin && gtin.startsWith('34009')) medicine = true;
  const exp = els.find(([ai]) => ai === '17');
  return {
    kind: 'gs1', label: medicine ? 'Medicine box' : 'Product details', icon: medicine ? 'pill' : 'barcode',
    title: exp ? `Expires ${aiDate(exp[1])}` : gtin || 'GS1 data', fields: clean(fields),
    actions: gtin ? lookups(gtin, !medicine) : [], warnings: [],
  };
}

// ---------- boarding passes (IATA BCBP) ----------
function parseBoarding(text) {
  if (!/^M[1-4]/.test(text) || text.length < 58) return null;
  const name = text.slice(2, 22).trim(); const pnr = text.slice(23, 30).trim();
  const from = text.slice(30, 33); const to = text.slice(33, 36); const carrier = text.slice(36, 39).trim();
  const flight = text.slice(39, 44).trim().replace(/^0+/, ''); const jd = +text.slice(44, 47);
  const seat = text.slice(48, 52).trim().replace(/^0+/, ''); const seq = text.slice(52, 57).trim().replace(/^0+/, '');
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return null;
  let date = '';
  if (jd >= 1 && jd <= 366) {
    const now = new Date(); let y = now.getFullYear();
    let d = new Date(y, 0, jd);
    if (d - now > 200 * 864e5) d = new Date(y - 1, 0, jd);
    if (now - d > 165 * 864e5) d = new Date(y + 1, 0, jd);
    date = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  }
  const [last, first] = name.split('/');
  const who = first ? `${first} ${last}`.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : name;
  return {
    kind: 'boarding', label: 'Boarding pass', icon: 'plane', title: `${carrier}${flight} \u00b7 ${from} \u2192 ${to}`,
    fields: clean([field('Passenger', who), field('Flight', `${carrier} ${flight}`), field('From', from), field('To', to), field('Date', date), field('Seat', seat), field('Booking reference', pnr, { copy: true, mono: true }), field('Boarding number', seq)]),
    actions: [], warnings: [],
  };
}

// ---------- mail codes ----------
function parsePostal(t, format) {
  if (format === 'POSTNET') {
    const zip = t.slice(0, 5); const plus = t.slice(5, 9); const dp = t.slice(9, 11);
    return { kind: 'postal', label: 'US mail code', icon: 'mail', title: 'ZIP ' + zip + (plus ? '-' + plus : ''),
      fields: clean([field('ZIP code', zip, { copy: true, mono: true }), field('ZIP+4', plus ? zip + '-' + plus : '', { copy: true, mono: true }), field('Delivery point', dp)]), actions: [], warnings: [] };
  }
  if (format === 'PLANET') return { kind: 'postal', label: 'US mail tracking (PLANET)', icon: 'mail', title: t, fields: [field('Number', t, { copy: true, mono: true })], actions: [], warnings: [] };
  if (format === 'RM4SCC') {
    // a UK postcode, often followed by a 2-character delivery point
    let pc = t; let dps = '';
    const m = /^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})(\d[A-Z])?$/.exec(t);
    if (m) { pc = m[1] + ' ' + m[2]; dps = m[3] || ''; }
    return { kind: 'postal', label: 'UK mail code', icon: 'mail', title: pc,
      fields: clean([field('Postcode', pc, { copy: true }), field('Delivery point', dps)]), actions: [], warnings: [] };
  }
  if (format === 'AUSPOST') {
    const FCC = { 11: 'Standard customer barcode', 45: 'Reply Paid', 59: 'Customer barcode 2', 62: 'Customer barcode 3', 87: 'Routing', 92: 'Redirection' };
    const fcc = t.slice(0, 2); const dpid = t.slice(2);
    return { kind: 'postal', label: 'Australia Post', icon: 'mail', title: 'DPID ' + dpid,
      fields: clean([field('Type', (FCC[fcc] || 'Code') + ' (' + fcc + ')'), field('Delivery point ID', dpid, { copy: true, mono: true })]), actions: [], warnings: [] };
  }
  return null;
}
// MaxiCode and other carrier labels: "[)>" RS "01" GS "96" postal code GS country GS service ...
const COUNTRIES = { 840: 'United States', 250: 'France', 826: 'United Kingdom', 124: 'Canada', 276: 'Germany', 380: 'Italy', 724: 'Spain', 504: 'Morocco', 56: 'Belgium', 756: 'Switzerland', 528: 'Netherlands' };
function parseCarrier(t) {
  const m = /^\[\)>\x1e01\x1d(\d\d)?(.*)$/s.exec(t);
  if (!m) return null;
  const f = m[2].split('\x1d');
  const tracking = f.find((x) => /^1Z[0-9A-Z]{6,}/.test(x)) || f[3];
  return {
    kind: 'shipping', label: 'Shipping label', icon: 'barcode', title: tracking ? 'Parcel ' + tracking : 'Shipping label',
    fields: clean([field('Postal code', f[0], { copy: true, mono: true }), field('Country', COUNTRIES[+f[1]] || f[1]), field('Service', f[2]),
      field('Tracking number', tracking, { copy: true, mono: true })]),
    actions: tracking ? [{ label: 'Search the web', icon: 'search', href: 'https://www.google.com/search?q=' + enc(tracking) }] : [], warnings: [],
  };
}

// ---------- links ----------
function urlResult(href) {
  const a = analyzeUrl(href);
  if (!a) return null;
  const web = a.scheme === 'http' || a.scheme === 'https';
  if (!web) {
    return { kind: 'link', label: 'App link', icon: 'link', title: a.scheme + ':', fields: [], url: null,
      actions: [{ label: 'Open', icon: 'external', href, primary: true }], warnings: ['This opens another app on your phone.'] };
  }
  return { kind: 'url', label: 'Link', icon: 'link', title: (a.sub + a.domain).replace(/^www\./, ''), url: a, fields: [],
    actions: [{ label: 'Open link', icon: 'external', href: a.href, primary: true }], warnings: a.warnings };
}

// ---------- main ----------
export function parse(raw, format = 'QR_CODE', platform = 'ios') {
  const text = (raw || '').replace(/^\uFEFF/, '');
  const t = text.trim();
  const base = (r) => ({ fields: [], actions: [], warnings: [], note: '', ...r, format, text });

  if (['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E'].includes(format) && /^\d{8,13}$/.test(t)) return base(parseProduct(t, format));
  if ((format === 'ITF' || format === 'RSS_14') && /^\d{14}$/.test(t)) return base(parseProduct(t.startsWith('0') ? t.slice(1) : t, 'EAN_13'));
  if (['POSTNET', 'PLANET', 'RM4SCC', 'AUSPOST'].includes(format)) { const p = parsePostal(t, format); if (p) return base(p); }
  if (/^\[\)>\x1e01\x1d/.test(text)) { const c = parseCarrier(text); if (c) return base(c); }
  if (format === 'CODABAR' && /^[A-D].+[A-D]$/i.test(t)) {
    // Codabar wraps its data in start and stop letters (A to D)
    const d = t.slice(1, -1);
    return base({ kind: 'text', label: 'Text', icon: 'text', title: d, fields: [field('Data', d, { copy: true, mono: true }), field('Start and stop', t[0] + ' \u2026 ' + t.slice(-1))] });
  }
  if (/^WIFI:/i.test(t)) return base(parseWifi(t));
  if (/^BEGIN:VCARD/i.test(t)) return base(parseVCard(t, platform));
  if (/^MECARD:/i.test(t)) return base(parseMeCard(t, platform));
  if (/^BEGIN:(VCALENDAR|VEVENT)/i.test(t)) return base(parseEvent(t));
  if (/^geo:/i.test(t)) { const g = parseGeo(t, platform); if (g) return base(g); }
  if (/^(mailto:|MATMSG:|SMTP:)/i.test(t)) return base(parseEmail(t));
  if (/^(sms|smsto|mms|mmsto):/i.test(t)) return base(parseSms(t, platform));
  if (/^tel:/i.test(t)) return base(telResult(dec(t.slice(4)), platform));
  if (/^otpauth(-migration)?:/i.test(t)) { const o = parseOtp(t); if (o) return base(o); }
  if (/^(bitcoin|ethereum|litecoin|bitcoincash|dogecoin|monero|lightning|solana|dash|zcash|ripple|cardano|tron):/i.test(t) || /^ln(bc|tb|bcrt)\d*[0-9a-z]{20,}$/i.test(t)) return base(parseCrypto(t));
  if (/^upi:\/\/pay/i.test(t)) return base(parseUpi(t));
  if (/^BCD\r?\n/.test(t)) return base(parseSepa(t));
  if (/^SPC\r?\n/.test(t)) return base(parseSwissBill(t));
  if (/^000201/.test(t)) { const e = parseEmv(t); if (e) return base(e); }
  if (/^M[1-4]/.test(text)) { const b = parseBoarding(text); if (b) return base(b); }
  if (/^(\](d2|C1|Q3|e0)|\x1d|\(0[012]\)|0[12]\d{14})/.test(text) && format !== 'QR_CODE' || /^\](d2|C1|Q3)/.test(text)) { const g = parseGs1(text, format); if (g) return base(g); }
  if (/^https?:\/\//i.test(t) && !/\s/.test(t)) { const u = urlResult(t); if (u) return base(u); }
  if (/^www\.[^\s]+\.[^\s]+$/i.test(t)) { const u = urlResult('https://' + t); if (u) return base(u); }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,12}(\/\S*)?$/i.test(t) && !/^\d+(\.\d+)+$/.test(t)) { const u = urlResult('https://' + t); if (u) return base(u); }
  if (/^[a-z][a-z0-9+.-]{1,30}:\/\/\S+$/i.test(t)) { const u = urlResult(t); if (u) return base(u); }
  if (/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i.test(t)) return base(emailResult(t));
  if (/^\+?[\d\s().-]{8,20}$/.test(t) && digits(t).length >= 8 && digits(t).length <= 15 && !isLinear(format)) return base(telResult(t, platform));

  const firstLine = t.split('\n').find((l) => l.trim()) || '';
  return base({ kind: 'text', label: 'Text', icon: 'text', title: firstLine.length > 60 ? firstLine.slice(0, 57) + '\u2026' : firstLine || '(empty)' });
}

// A one-line summary for the history list.
export function summary(r) {
  return { title: r.title || r.text.slice(0, 60), sub: r.label };
}
