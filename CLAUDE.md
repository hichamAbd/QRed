# QRed: notes for future sessions

## What it is

A web app that reads QR codes and barcodes from a photo and shows what they hold: the text in a box with Copy and Share, tappable links, emails and phone numbers, and its own buttons for special codes. It also makes QR codes. Main action: take a photo (or pick one from Photos) and read the result.

Live at https://hichamabd.github.io/QRed/ (single branch `gh-pages`). Listed on the owner's Shelf.

The owner is not a developer and works from an iPhone (no Mac). Write to him in short, plain messages, and give a link for every fact about what a phone or GitHub allows.

## Decisions from the interview (do not ask again)

- **Name**: "QRed" in text; the icon reads "QR'd", the apostrophe drawn as a QR corner square (`icons/icon.svg`; PNGs rendered from it). Blue gradient, white geometric letters.
- **Language**: English.
- **Camera**: snap a photo with the phone's own camera (`<input capture="environment">`), not a live viewfinder (owner's choice: no camera permission prompt). "Choose from Photos" too. One photo at a time.
- **Every code type**: QR, Data Matrix, Aztec, PDF417, MaxiCode, EAN-13/8, UPC-A/E, Code 128/39 (full ASCII too)/93, ITF, Codabar, GS1 DataBar (ZXing); Code 11, MSI Plessey, Plessey, Industrial and IATA 2 of 5, POSTNET, PLANET, Royal Mail 4-State, Australia Post (QRed's own readers, `js/extra-readers.js`). Micro QR is left out on purpose (it "found" codes in bits of a Data Matrix). Every code in a photo is listed, in reading order and numbered on the photo; the same code twice is listed once.
- **Links**: shown in full first (site name in bold, warnings for look-alike letters, `user@host` tricks, number addresses, short links, http), opened only on tap.
- **Special codes, each with its own card** ("all kinds you know of"): mail codes (US ZIP, UK postcode, Australia Post DPID), shipping labels (MaxiCode: postal code, country, tracking number), link, app link, Wi-Fi (Copy password; a web app can't join Wi-Fi), contact (vCard, MeCard: Add to Contacts = .vcf download), calendar event (Add to Calendar = .ics download), place (geo: Apple Maps on iPhone, geo: on Android), email (mailto, MATMSG), text message (sms, SMSTO), phone, two-factor setup (otpauth), crypto payments, UPI, SEPA transfer (EPC "BCD"), Swiss QR-bill, shop payment code (EMV "000201"), product barcodes, books (ISBN), GS1 data (medicine boxes: expiry, batch, serial; French CIP 34009...), boarding pass (IATA BCBP). Plain text is linkified. All in `js/parse.js`.
- **Product lookups**: "Search the web" (Google) and "Open Food Facts" on the French site (`fr.openfoodfacts.org/produit/<EAN-13>`), owner's request. No Open Food Facts for books, medicines, shop labels. Only open when tapped.
- **History**: recent scans and codes made, kept on the phone only (`localStorage` key `qred-history`, max 300, newest first, the same code moves to the top). Swipe left to delete with Undo; Clear with confirm and Undo; search from 6 items. Not worth the encrypted GitHub save: nothing he'd hate to lose.
- **Make**: text or link, or Wi-Fi (name, password, security, hidden). Share as a PNG image, or Full screen to show someone. Made codes go to history tagged "Made".
- **Look**: owner rejected the three proposed directions and asked for "a modern iOS look" on iPhone and "a modern One UI Samsung look" on Android. `js/platform.js` puts `.ios` or `.android` on `<html>` (from the user agent; `?look=android` forces it for testing). iOS: large titles, floating glass tab bar with icons, bottom sheets, capsule buttons, system blue. One UI: big title lower on the screen, text-only bottom tabs with a pill, result as a full page with a back arrow, floating dialogs, 26 px cards. System fonts only (the native look; no font files).
- **NFC**: owner said no.

## How reading works

The owner tested version 1 with two printed sample sheets (about 30 and 20 codes each, many tiny) and it read only a few; version 2 reads every code on them except two whose bars are thinner than a pixel in his pictures (a GS1-128 on the first, a Plessey on the second). Keep it that way: rerun those sheets if he sends them again.

He then sent a photo of a restaurant tablet: a gold QR on a black screen, with glare. The iPhone camera read it, QRed said "No code found". The copy he sent read fine here (inverted pass), so the phone's failure was not reproduced; version 3 hardens every suspect (below). If it happens again, ask for a screenshot of what QRed shows and whether he used Take photo or Choose from Photos.

- `js/scan.js` draws the photo (max 2048 px), shrinking it in halves with `imageSmoothingQuality = 'high'`: one big jump from a 12 MP photo can turn a photographed screen's pixel grid into stripes. If the worker dies, the app says "QRed couldn't read this photo" with the error, not "No code found". On Android, Chrome's own `BarcodeDetector` answers first; the worker always runs too and the lists are merged. Safari has no BarcodeDetector ([caniuse](https://caniuse.com/mdn-api_barcodedetector)).
- `js/decode-worker.js` (ZXing in `js/vendor/zxing.js` plus `js/extra-readers.js`), in order, sending new codes as it finds them (the app shows "Looking for more codes…"):
  1. Quick passes on the whole photo: inverted (light code on a dark screen or label) always, even after a dark code is found; then, if nothing yet, other binarizer, both inverted, turned.
  2. `regions()` splits what is left into patches: dark pixels against the local brightness; long thin lines erased (table borders, frames, the edge of a sheet; found on the "ink" map for faint grey lines and the "dark" map for sheet edges; thin = at most ~3% of its length, measured at nine uneven points; lines with other long lines close by are big barcode bars and stay); a grid of cells with dark pixels and edges (thick bar insides count only between edge cells, so dark backgrounds don't swallow everything); cut again and again along empty rows and columns ("XY cut"); pieces of one code split by a wide space glued back. Each patch is labelled: `linH`/`linV` (rows of bars: many edges and each row like the next), `mat` (2D block) or `other` (captions, text).
  3. `readPatches()`: phase 1, ZXing on each patch alone (neighbours blanked, so a code at the edge gets its quiet zone), told the family (1D or 2D; text-like patches get 2D readers only, because 1D readers "found" an EAN-8 in letters), then the same inverted (light on dark). Phase 2 for patches still empty: with neighbours; the other family; for 1D a sharpened copy and a black-and-white copy; for 2D other sizes and thresholds (ZXing's Aztec reader is picky about size); turned a quarter; MaxiCode; QRed's own readers; square and PDF417-shaped windows along long rows. ("Try harder" per patch was dropped: seconds for nothing.)
  4. A found code is painted white (in the work copy and the full picture) so the next pass finds the others; if the same code comes back, its paint grows. Bands for 1D codes are kept small so a close neighbour above or below survives.
- `js/extra-readers.js`: 1D kinds measured on nine rows, both by threshold crossings (to a fraction of a pixel) and by how dark each pixel is (bars thinner than a pixel); narrow/wide split by the tightest two groups, for bars and spaces together and apart. A result must agree on 2 rows, 3 if it has no check digit (Code 11 and MSI often don't). Plessey needs its CRC, Code 11 its check digits or 3 rows, POSTNET/PLANET their check digit, Royal Mail its check character, Australia Post a known FCC (11, 45, 59, 62, 87, 92; tracker-bar padding in a short DPID is allowed, as on the owner's sample).
- `fixText` turns UTF-8 read as Latin-1 ("CafÃ©") back into "Café". Code 39 full ASCII (+A = a) is converted when every pair is valid.
- `js/vendor/zxing.js` is a trimmed bundle of [zxing-js/library](https://github.com/zxing-js/library) 0.23.0 (Apache 2.0, licence next to it): compiled with `tsc` (CommonJS) from an entry that exports only what the worker uses, three `console.warn` lines removed, `ts-custom-error` replaced by a 6-line class, then wrapped in a tiny module loader that sets `self.ZXing`. Entry exports: `MultiFormatReader`, `BarcodeFormat`, `DecodeHintType`, `BinaryBitmap`, `HybridBinarizer`, `GlobalHistogramBinarizer`, `RGBLuminanceSource`, `InvertedLuminanceSource`, `ResultMetadataType`, `EncodeHintType`, `QRCodeEncoder` (core/qrcode/encoder/Encoder), `QRCodeErrorCorrectionLevel`, `PDF417Reader`.
  - **Patched UPC-E** (the port never read one): `UPCEReader.decodeMiddle` returns `{rowOffset, resultString}` with the number system and check digit, `determineNumSysAndCheckDigit` returns a string, `convertUPCEtoUPCA` compares characters, and `UPCEANReader.decodeRow` calls the subclass's own `decodeEnd`/`checkChecksum` when it has them. Redo these if the library is rebuilt.
  - Always `decodeWithState`: `decode(image)` without hints clears the reader's settings.
  - Its Data Matrix and Aztec finders look near the middle of what they are given: that is why patches and windows exist.
  - UPC-E has a weak check, so it is only read in 1D-looking patches, never on the whole photo.
- Hooks for tests: `self.QRED_STATS` (time per stage), `self.QRED_BOXES` and `self.QRED_DEBUG` (patches, maps) when set.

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
- The worker runs in Node too (vm context with `importScripts` mapped to reading `js/`): handy to time stages on a photo and see `QRED_STATS`.
- `NO_PROXY=127.0.0.1,localhost python3 tests/browser_test.py --shots /tmp/shots`: headless Chrome at 390 and 320 px, iPhone and Android looks, light and dark. Scans the photos in `tests/images` (expected kinds in `EXPECT`; `extra_kinds.png`, drawn by a script, holds Code 11, MSI, 2 of 5, POSTNET, Royal Mail and UPC-E; `screen_qr.jpg` and `inverted.png`, drawn by `tests/draw_screen_qr.py`, hold a gold QR on a dark tablet beside a printed EAN-13, and a white-on-black code), history (search, swipe delete, undo, clear, back button), Make, install button in a tab and hidden in home-screen mode, update check (newer, same, offline), offline reload and scan, a reader that stops (shows the crash message), Chrome's BarcodeDetector (mocked), and the real content security policy. Look at the screenshots too.

## How it is published

Single branch `gh-pages`, pushed straight (standing permission). Before saying it is live: `gh api repos/hichamAbd/QRed --jq .has_pages` is true and the latest "pages build and deployment" run in `gh api repos/hichamAbd/QRed/actions/runs` succeeded. Shelf entry: repo `hichamAbd/Shelf`, `js/apps.js`, icon `icons/apps/qred.svg`; update it if the name, purpose or address changes.

## Not tested on a real phone yet

Add to Contacts (.vcf) and Add to Calendar (.ics) downloads, share sheet with the PNG, and the otpauth link: they rely on what iOS and Android do with those files and links. If the owner reports one doesn't work, look there first.

## Log

- 2026-12-06: version 1.
- 2026-12-06 (later): version 2. The owner's two sample sheets read only partly: patches (XY cut with table lines erased), patch families, retries and windows; QRed's own readers for Code 11, MSI, Plessey, 2 of 5 and four postal codes; MaxiCode on; UPC-E fixed in the ZXing port; Chrome's reader merged with the worker; results in reading order; no phone links inside long numbers.
- 2026-12-09: version 3. A gold QR on a dark restaurant tablet gave "No code found" on his iPhone: light-on-dark codes are now looked for on the whole photo every time and in every patch (phase 1 retries inverted), big photos are shrunk in halves with high-quality smoothing, a stopped reader says so, and the service worker fetches files with `cache: 'reload'` so an update never mixes old and new files. Test photos made neutral (no names).
