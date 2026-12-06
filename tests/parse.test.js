// Run: npm test (Node 20+). Checks what QRed recognises in a code's text.
import assert from 'node:assert/strict';
import { parse, linkify, analyzeUrl, upcEtoA, parseGs1Elements } from '../js/parse.js';

let n = 0;
function t(name, fn) { try { fn(); n++; } catch (e) { console.error('FAIL', name); throw e; } }
const f = (r, label) => (r.fields.find((x) => x.label === label) || {}).value;

t('link', () => {
  const r = parse('https://www.cafe-lumiere.fr/menu?table=12');
  assert.equal(r.kind, 'url'); assert.equal(r.url.domain, 'cafe-lumiere.fr'); assert.equal(r.title, 'cafe-lumiere.fr');
  assert.equal(r.warnings.length, 0);
});
t('link warnings', () => {
  assert.ok(parse('http://bit.ly/abc').warnings.length >= 2);
  assert.ok(parse('https://paypal.com@evil.example/x').warnings.some((w) => w.includes('evil.example')));
  assert.ok(parse('https://xn--pypal-4ve.com').warnings[0].includes('look-alike'));
  assert.equal(analyzeUrl('https://a.b.bbc.co.uk/x').domain, 'bbc.co.uk');
});
t('bare domain and www', () => {
  assert.equal(parse('www.example.com').kind, 'url');
  assert.equal(parse('example.com/page').kind, 'url');
  assert.equal(parse('1.2.3').kind, 'text');
});
t('wifi', () => {
  const r = parse('WIFI:T:WPA;S:Caf\\;e;P:p@ss\\:word;H:true;;');
  assert.equal(r.kind, 'wifi'); assert.equal(r.title, 'Caf;e'); assert.equal(f(r, 'Password'), 'p@ss:word');
  assert.equal(r.actions[0].copy, 'p@ss:word');
  assert.equal(parse('WIFI:S:Open;T:nopass;;').fields.find((x) => x.label === 'Security').value, 'None (open network)');
});
t('vcard', () => {
  const v = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Doe;John;;;\r\nFN:John Doe\r\nORG:Acme\r\nTEL;TYPE=CELL:+33 6 12 34 56 78\r\nEMAIL:john@acme.fr\r\nADR:;;1 rue de la Paix;Paris;;75002;France\r\nEND:VCARD';
  const r = parse(v);
  assert.equal(r.kind, 'contact'); assert.equal(r.title, 'John Doe'); assert.equal(f(r, 'Mobile'), '+33 6 12 34 56 78');
  assert.equal(f(r, 'Address'), '1 rue de la Paix, Paris, 75002, France');
  assert.ok(r.actions[0].file.content.includes('END:VCARD'));
});
t('mecard', () => {
  const r = parse('MECARD:N:Doe,Jane;TEL:0612345678;EMAIL:jane@x.fr;;');
  assert.equal(r.kind, 'contact'); assert.equal(r.title, 'Jane Doe');
  assert.ok(r.actions[0].file.content.startsWith('BEGIN:VCARD'));
});
t('event', () => {
  const r = parse('BEGIN:VEVENT\nSUMMARY:Dinner\nDTSTART:20261224T190000\nDTEND:20261224T230000\nLOCATION:Home\nEND:VEVENT');
  assert.equal(r.kind, 'event'); assert.equal(r.title, 'Dinner'); assert.ok(f(r, 'Starts').includes('24 December 2026'));
  assert.ok(r.actions[0].file.content.includes('BEGIN:VCALENDAR'));
});
t('geo', () => {
  const r = parse('geo:48.8584,2.2945?q=Tour Eiffel', 'QR_CODE', 'ios');
  assert.equal(r.kind, 'geo'); assert.equal(r.title, 'Tour Eiffel'); assert.ok(r.actions[0].href.startsWith('https://maps.apple.com/'));
  assert.ok(parse('geo:48.8584,2.2945', 'QR_CODE', 'android').actions[0].href.startsWith('geo:'));
});
t('email sms tel', () => {
  assert.equal(parse('mailto:a@b.fr?subject=Hi&body=Yo').fields[1].value, 'Hi');
  assert.equal(parse('MATMSG:TO:a@b.fr;SUB:Hi;BODY:Yo;;').title, 'a@b.fr');
  const s = parse('SMSTO:+33612345678:Coucou', 'QR_CODE', 'ios');
  assert.equal(s.kind, 'sms'); assert.equal(s.actions[0].href, 'sms:+33612345678&body=Coucou');
  assert.equal(parse('sms:+33612345678?body=Hi', 'QR_CODE', 'android').actions[0].href, 'sms:+33612345678?body=Hi');
  assert.equal(parse('tel:+33123456789').kind, 'tel');
  assert.equal(parse('+33 6 12 34 56 78').kind, 'tel');
  assert.equal(parse('john@acme.fr').kind, 'email');
});
t('otp', () => {
  const r = parse('otpauth://totp/GitHub:hicham?secret=JBSWY3DPEHPK3PXP&issuer=GitHub');
  assert.equal(r.kind, 'otp'); assert.equal(r.title, 'GitHub'); assert.equal(f(r, 'Account'), 'hicham');
  assert.equal(f(r, 'Secret key'), 'JBSWY3DPEHPK3PXP');
});
t('crypto, sepa, swiss, emv, upi', () => {
  const b = parse('bitcoin:bc1qxyz?amount=0.01&label=Coffee');
  assert.equal(b.kind, 'crypto'); assert.equal(f(b, 'Amount'), '0.01');
  const s = parse('BCD\n002\n1\nSCT\nBNPAFRPP\nJean Dupont\nFR7630006000011234567890189\nEUR12.5\n\n\nLoyer décembre');
  assert.equal(s.kind, 'payment'); assert.equal(f(s, 'IBAN'), 'FR76 3000 6000 0112 3456 7890 189'); assert.equal(f(s, 'Amount'), '12.50 €');
  assert.equal(f(s, 'Message'), 'Loyer décembre');
  const sw = parse('SPC\n0200\n1\nCH4431999123000889012\nS\nRobert Schneider AG\nRue du Lac\n1268\n2501\nBiel\nCH\n\n\n\n\n\n\n\n1949.75\nCHF\nS\nPia\n\n\n\n\n\nQRR\n210000000003139471430009017\nInvoice 1\nEPD');
  assert.equal(sw.title, 'Robert Schneider AG'); assert.equal(f(sw, 'Amount'), '1949.75 CHF');
  const e = parse('00020101021229300012D156000000000510A93FO3230Q31280012D15600000001030812345678520441115802CN5914BEST TRANSPORT6007BEIJING64200002ZH0104最佳运输0202北京540523.7253031565502016233030412340603***0708A60086670902ME91320016A0112233449988770708123456786304A13A');
  assert.ok(['payment', 'text'].includes(e.kind));
  assert.equal(parse('upi://pay?pa=shop@bank&pn=Shop&am=10').kind, 'payment');
});
t('products', () => {
  const r = parse('3017620422003', 'EAN_13');
  assert.equal(r.kind, 'product'); assert.equal(f(r, 'Registered in'), 'France or Monaco');
  assert.ok(r.actions.some((a) => a.href === 'https://fr.openfoodfacts.org/produit/3017620422003'));
  assert.ok(r.actions.some((a) => a.href === 'https://www.google.com/search?q=3017620422003'));
  const book = parse('9782070612758', 'EAN_13');
  assert.equal(book.kind, 'book'); assert.equal(f(book, 'ISBN-10'), '2070612759');
  assert.equal(upcEtoA('04252614'), '042100005264');
  assert.equal(parse('3400936404816', 'EAN_13').kind, 'product'); // CIP13
  assert.equal(parse('3400936404816', 'EAN_13').label, 'Medicine');
  assert.equal(parse('3017620422004', 'EAN_13').warnings.length, 1);
  assert.equal(parse('2000123012345', 'EAN_13').label, 'Shop label');
});
t('gs1 medicine data matrix', () => {
  const raw = '010340093640481617270331101234AB\x1d21XYZ9876';
  assert.deepEqual(parseGs1Elements(raw), [['01', '03400936404816'], ['17', '270331'], ['10', '1234AB'], ['21', 'XYZ9876']]);
  const r = parse(raw, 'DATA_MATRIX');
  assert.equal(r.kind, 'gs1'); assert.equal(r.label, 'Medicine box'); assert.equal(r.title, 'Expires 31 March 2027');
  const p = parse('(01)03017620422003(17)270100(10)L42', 'RSS_EXPANDED');
  assert.equal(p.kind, 'gs1'); assert.equal(f(p, 'Expires'), 'January 2027');
});
t('boarding pass', () => {
  const r = parse('M1DUPONT/JEAN         EABC123 CDGRAKAF 1234 100Y012A0015 100', 'PDF_417');
  assert.equal(r.kind, 'boarding'); assert.equal(f(r, 'Passenger'), 'Jean Dupont'); assert.equal(r.title, 'AF1234 · CDG → RAK');
  assert.equal(f(r, 'Seat'), '12A');
});
t('plain text and linkify', () => {
  const r = parse('Menu: www.cafe.fr\nCall 01 42 00 00 00 or mail hi@cafe.fr. Thanks!');
  assert.equal(r.kind, 'text');
  const segs = linkify(r.text);
  assert.deepEqual(segs.filter((s) => s.t !== 'text').map((s) => [s.t, s.v]), [['url', 'www.cafe.fr'], ['tel', '01 42 00 00 00'], ['email', 'hi@cafe.fr']]);
  assert.equal(linkify('see https://a.fr/x).')[1].v, 'https://a.fr/x');
  assert.equal(linkify('Order 2026-12-06 #12345').length, 1);
  assert.equal(parse('ABC-123', 'CODE_128').kind, 'text');
  assert.equal(linkify('0150068458000459').length, 1); // not a phone number
  assert.equal(linkify('call 0612345678.')[1].t, 'tel');
  assert.equal(linkify('0612345678', { noPhones: true }).length, 1);
});
t('mail codes, shipping labels, Codabar, GTIN-14', () => {
  assert.equal(parse('60202', 'POSTNET').title, 'ZIP 60202');
  const rm = parse('NG250PR9Z', 'RM4SCC'); assert.equal(rm.title, 'NG25 0PR'); assert.equal(f(rm, 'Delivery point'), '9Z');
  assert.equal(f(parse('1112345678', 'AUSPOST'), 'Delivery point ID'), '12345678');
  const mx = parse('[)>\u001e01\u001d9651147\u001d840\u001d001\u001d1Z00004951\u001dUPSN', 'MAXICODE');
  assert.equal(mx.kind, 'shipping'); assert.equal(f(mx, 'Country'), 'United States'); assert.equal(f(mx, 'Tracking number'), '1Z00004951');
  assert.equal(parse('A1234567A', 'CODABAR').title, '1234567');
  assert.equal(parse('0150068458000459', 'CODE_128').label, 'Case of products (GTIN-14)');
  assert.equal(parse('02100074', 'UPC_E').kind, 'product');
});
console.log(`parse: ${n} groups passed`);
