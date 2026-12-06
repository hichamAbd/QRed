# QRed: notes for future sessions

## What it is

A web app that reads QR codes and barcodes from a photo and shows what they hold: the text in a box with Copy and Share, tappable links, emails and phone numbers, and its own buttons for special codes. It also makes QR codes. Main action: take a photo (or pick one from Photos) and read the result.

Live at https://hichamabd.github.io/QRed/ (single branch `gh-pages`). Listed on the owner's Shelf.

The owner is not a developer and works from an iPhone (no Mac). Write to him in short, plain messages, and give a link for every fact about what a phone or GitHub allows.

## Decisions from the interview (do not ask again)

- **Name**: "QRed" in text; the icon reads "QR'd", the apostrophe drawn as a QR corner square (`icons/icon.svg`; PNGs rendered from it). Blue gradient, white geometric letters.
- **Language**: English.
- **Camera**: snap a photo with the phone's own camera (`<input capture="environment">`), not a live viewfinder (owner's choice: no camera permission prompt). "Choose from Photos" too. One photo at a time.
- **Every code type**: QR, Data Matrix, Aztec, PDF417, EAN-13/8, UPC-A/E, Code 128/39/93, ITF, Codabar, GS1 DataBar. Micro QR and MaxiCode are left out on purpose (they produced false reads, see below). Several codes per photo are all listed, numbered on the photo.
- **Links**: shown in full first (site name in bold, warnings for look-alike letters, `user@host` tricks, number addresses, short links, http), opened only on tap.
- **Special codes, each with its own card** ("all kinds you know of"): link, app link, Wi-Fi (Copy password; a web app can't join Wi-Fi), contact (vCard, MeCard: Add to Contacts = .vcf download), calendar event (Add to Calendar = .ics download), place (geo: Apple Maps on iPhone, geo: on Android), email (mailto, MATMSG), text message (sms, SMSTO), phone, two-factor setup (otpauth), crypto payments, UPI, SEPA transfer (EPC "BCD"), Swiss QR-bill, shop payment code (EMV "000201"), product barcodes, books (ISBN), GS1 data (medicine boxes: expiry, batch, serial; French CIP 34009...), boarding pass (IATA BCBP). Plain text is linkified. All in `js/parse.js`.
- **Product lookups**: "Search the web" (Google) and "Open Food Facts" on the French site (`fr.openfoodfacts.org/produit/<EAN-13>`), owner's request. No Open Food Facts for books, medicines, shop labels. Only open when tapped.
- **History**: recent scans and codes made, kept on the phone only (`localStorage` key `qred-history`, max 300, newest first, the same code moves to the top). Swipe left to delete with Undo; Clear with confirm and Undo; search from 6 items. Not worth the encrypted GitHub save: nothing he'd hate to lose.
- **Make**: text or link, or Wi-Fi (name, password, security, hidden). Share as a PNG image, or Full screen to show someone. Made codes go to history tagged "Made".
- **Look**: owner rejected the three proposed directions and asked for "a modern iOS look" on iPhone and "a modern One UI Samsung look" on Android. `js/platform.js` puts `.ios` or `.android` on `<html>` (from the user agent; `?look=android` forces it for testing). iOS: large titles, floating glass tab bar with icons, bottom sheets, capsule buttons, system blue. One UI: big title lower on the screen, text-only bottom tabs with a pill, result as a full page with a back arrow, floating dialogs, 26 px cards. System fonts only (the native look; no font files).
- **NFC**: owner said no.

## How reading works

- `js/scan.js` draws the photo (max 2048 px) and first tries Chrome's own `BarcodeDetector` (Android); if it isn't there or finds nothing, the worker does it. Safari has no BarcodeDetector ([caniuse](https://caniuse.com/mdn-api_barcodedetector)).
- `js/decode-worker.js` runs ZXing (`js/vendor/zxing.js`) off the main thread. Quick passes (1280 px, full size, other binarizer, inverted, 800 px, rotated, then a "try harder" reader) send a first answer; then busy patches (`candidates()`) and overlapping quarters look for more codes, with every found code painted white first. The app shows "Looking for more codes…" and adds any extra codes.
  - ZXing's `decode(image)` without hints clears the reader's settings: always `decodeWithState`.
  - Its Data Matrix detector only finds codes near the middle of the picture; that is why the patch search exists.
  - `fixText` turns UTF-8 read as Latin-1 ("CafÃ©") back into "Café".
- `js/vendor/zxing.js` is a trimmed bundle of [zxing-js/library](https://github.com/zxing-js/library) 0.23.0 (Apache 2.0, licence next to it): compiled with `tsc` (CommonJS) from an entry that exports only the readers and the QR encoder, three `console.warn` lines removed, `ts-custom-error` replaced by a 6-line class, then wrapped in a tiny module loader. To rebuild: clone the library, add an entry file exporting `MultiFormatReader`, `BarcodeFormat`, `DecodeHintType`, `BinaryBitmap`, `HybridBinarizer`, `GlobalHistogramBinarizer`, `RGBLuminanceSource`, `InvertedLuminanceSource`, `EncodeHintType`, `QRCodeEncoder` (core/qrcode/encoder/Encoder) and `QRCodeErrorCorrectionLevel`, compile, and wrap so that it sets `self.ZXing`.

## House rules

- Light and dark follow the phone; no switch.
- No tracking, accounts, ads or outside servers. The content security policy in `index.html` allows only the app's own files (`img-src blob:` for the photo). No inline `style=""` attributes: set styles from JS (`el.style`), which the policy allows.
- Works offline once opened (`sw.js`, cache-first). `version.json` is never cached.
- Public repo: nothing personal in code, tests or commits.
- All the owner's web apps share one address: storage keys and cache names start with `qred-`.
- No zoom: viewport `maximum-scale=1, user-scalable=no`, `touch-action: manipulation`, and pinch gestures cancelled in `js/platform.js`. Nothing needs zoom (the full-screen code is already big).
- Add to Home Screen button on Scan, only in a browser tab (hidden in home-screen mode). Android Chrome: the browser's own prompt. iPhone: steps for iOS 26 Safari (••• next to the address bar, Share, Add to Home Screen, keep Open as Web App on, Add; [MacRumors](https://www.macrumors.com/how-to/save-safari-bookmark-web-app-iphone-home-screen/)) and "Don't see Share? Open this page in Safari" with Copy link. Samsung Internet: menu, Add page to, Home screen.
- Check for updates in the About sheet (the (i) button): fetches `version.json` with `no-store`; latest / version N available + Update / offline.
- iPhone fit: safe areas, 16 px+ text in fields, 44 px targets, reduced motion respected.
- Plain HTML, CSS and JavaScript, no build step, relative links. `package.json` only runs the tests.

## Every change

Bump the version in three places together: `APP_VERSION` in `js/app.js`, `version.json` (with a one-line "notes" of what's new), `CACHE` in `sw.js`. Add any new file to `FILES` in `sw.js`. Run both tests. Add a line to the log below.

## Tests

- `npm test`: what `js/parse.js` recognises (Node 20+).
- `NO_PROXY=127.0.0.1,localhost python3 tests/browser_test.py --shots /tmp/shots`: headless Chrome at 390 and 320 px, iPhone and Android looks, light and dark. Scans the photos in `tests/images` (expected kinds in `EXPECT`), history (search, swipe delete, undo, clear, back button), Make, install button in a tab and hidden in home-screen mode, update check (newer, same, offline), offline reload and scan, Chrome's BarcodeDetector (mocked), and the real content security policy. Look at the screenshots too.

## How it is published

Single branch `gh-pages`, pushed straight (standing permission). Before saying it is live: `gh api repos/hichamAbd/QRed --jq .has_pages` is true and the latest "pages build and deployment" run in `gh api repos/hichamAbd/QRed/actions/runs` succeeded. Shelf entry: repo `hichamAbd/Shelf`, `js/apps.js`, icon `icons/apps/qred.svg`; update it if the name, purpose or address changes.

## Not tested on a real phone yet

Add to Contacts (.vcf) and Add to Calendar (.ics) downloads, share sheet with the PNG, and the otpauth link: they rely on what iOS and Android do with those files and links. If the owner reports one doesn't work, look there first.

## Log

- 2026-12-06: version 1.
