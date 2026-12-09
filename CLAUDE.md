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

He then sent a photo of a restaurant tablet: a gold QR on a black screen, with glare. The iPhone camera read it, QRed said "No code found". The copy he sent read fine here, so the phone's failure was not reproduced; version 3 hardened every suspect. If it happens again, ask for a screenshot of what QRed shows and whether he used Take photo or Choose from Photos.

Then he asked to "stress test the reader and improve" it (version 4). The benchmark (below) showed version 3 weak on 1D codes at an angle, in shadow, light on dark or small, and on Data Matrix, Aztec and MaxiCode. Version 4 adds zxing-cpp and the steps below.

- `js/scan.js` sends the photo at up to 4096 px (16 MP, within Safari's canvas limit), shrunk in halves with `imageSmoothingQuality = 'high'` when it must be. If the worker dies, the app says "QRed couldn't read this photo" with the error, not "No code found". On Android, Chrome's own `BarcodeDetector` answers first; the worker always runs too and the lists are merged. Safari has no BarcodeDetector ([caniuse](https://caniuse.com/mdn-api_barcodedetector)).
- `js/decode-worker.js` works on `full` (as sent) and `base` (at most 2048 px), sending new codes as it finds them (the app shows "Looking for more codes…"). In order:
  1. **zxing-cpp** (`js/vendor/zxing-cpp.wasm`, below) on base (try harder, turned, inverted, smaller copies), then on the full photo for small codes (try harder only: with every option a 12 MP photo takes it 2 s), then on an inverted copy of base (its own inverted try misses 1D codes and PDF417). Each find is sent at once.
  2. **Barcodes at any angle** (`readBarAreas`): structure tensor on 8x8 blocks of base, blocks with strong parallel edges grouped by angle, each group cut out of the full photo turned upright (`uprightCut`), checked to look like bars (`barsLike`: 18+ light/dark changes on 2 of 3 rows), widened 2-3x when bars are about a pixel wide, then read by zxing-cpp and ZXing-js plain, light evened along the row, and inverted. At most 1.5 s.
  3. Nothing found yet: zxing-cpp on base with the light evened out (`evened`: each pixel between the darkest and brightest within about 15 px, from 4x4 block extremes) for shadow, glare and grey on grey, then sharpened copies (`unsharp`, box blur radius 1 then 2) for blur.
  4. ZXing-js on a 1280 px copy (and, if nothing yet, other binarizer, inverted, turned). Without zxing-cpp also full size and inverted, as in version 3.
  5. `regions()` splits what is left into patches: dark pixels against the local brightness; long thin lines erased (table borders, frames, the edge of a sheet; found on the "ink" map for faint grey lines and the "dark" map for sheet edges; thin = at most ~3% of its length, measured at nine uneven points; lines with other long lines close by are big barcode bars and stay); a grid of cells with dark pixels and edges (thick bar insides count only between edge cells, so dark backgrounds don't swallow everything); cut again and again along empty rows and columns ("XY cut"); pieces of one code split by a wide space glued back. Each patch is labelled: `linH`/`linV` (rows of bars: many edges and each row like the next), `mat` (2D block) or `other` (captions, text).
  6. `readPatches()`: phase 1, zxing-cpp on each patch alone (neighbours blanked, so a code at the edge gets its quiet zone), then ZXing-js told the family (1D or 2D; text-like patches get 2D readers only, because 1D readers "found" an EAN-8 in letters), then inverted. Phase 2 for patches still empty: with neighbours; the other family; for 1D a sharpened copy and a black-and-white copy; for 2D zxing-cpp at two other sizes; turned a quarter; QRed's own readers; square and PDF417-shaped windows along long rows (zxing-cpp). Without zxing-cpp the version 3 steps run instead (ZXing-js size sweep, MaxiCode).
  7. Nothing found at all: ZXing-js at 800 px, then "try harder" (results checked, below). Last: overlapping parts of the full photo read by zxing-cpp.
  - A found code is painted white in base (zxing-cpp gives corners: painted with a small margin; 1D: the usual band) so the next steps find the others; if ZXing-js finds the same code again, its paint grows.
  - **Against wrong reads**: ITF needs 6+ digits, Code 39/93 3+ characters, Codabar 4+. ITF, Code 39 and Codabar (no fixed length, no check digit) must have been read across the bars (`acrossBars`: the bars' direction at that spot, from the structure tensor, within about 17 degrees of the reading row), because a row crossing a slanted code from its top edge to its bottom edge reads it in part. EAN, UPC, ITF, Codabar and Code 39 found on a reworked copy (evened, sharpened, a cut-out read evened, inverted or widened), in the last-resort passes, or as EAN-8/UPC-E from ZXing-js must be read again by zxing-cpp around the same spot (`readAgain`: plain, sharpened, evened). In the benchmark these rules removed every wrong read seen without losing right ones (one 4-digit ITF aside).
  - One code, one entry: `keyOf` gives UPC-A and EAN-13 with a leading 0 the same key, and DataBar with or without brackets and separators.
  - Each found code carries `via` (the step that found it) for tests; `self.QRED_STATS` gives time per stage, `self.QRED_BOXES` and `self.QRED_DEBUG` the patches and maps.
- **zxing-cpp** ([github.com/zxing-cpp/zxing-cpp](https://github.com/zxing-cpp/zxing-cpp) v3.2.1, Apache 2.0) built for WebAssembly without emscripten: clang 18 for wasm32-wasip1, a hand-built wasi-libc, libc++/libc++abi with WebAssembly exceptions (LLVM 18.1.3, one patch) and only the WebAssembly part of libunwind. Recipe: `tools/zxing-cpp/build.sh`; the bridge `tools/zxing-cpp/qred_zx.cpp` exports `zx_read(gray, w, h, flags, maxSymbols, formats)` returning JSON (format, text, readable form, UPC-E's printed digits, corners). No link-time optimisation (with it, exceptions thrown inside zxing-cpp escape the catch). About 970 KB (400 KB gzipped). Loaded by the worker with `fetch`; if WebAssembly is missing or fails, everything runs on ZXing-js as in version 3. The content security policy allows `'wasm-unsafe-eval'` for it. Text conventions are mapped to ZXing-js's (UPC-A as 12 digits, UPC-E as the 8 printed digits, DataBar as 14 digits, DataBar Expanded in its readable "(01)..." form, add-ons ignored).
- `js/extra-readers.js`: 1D kinds measured on nine rows, both by threshold crossings (to a fraction of a pixel) and by how dark each pixel is (bars thinner than a pixel); narrow/wide split by the tightest two groups, for bars and spaces together and apart. A result must agree on 2 rows, 3 if it has no check digit (Code 11 and MSI often don't). Plessey needs its CRC, Code 11 its check digits or 3 rows, POSTNET/PLANET their check digit, Royal Mail its check character, Australia Post a known FCC (11, 45, 59, 62, 87, 92; tracker-bar padding in a short DPID is allowed, as on the owner's sample).
- `fixText` turns UTF-8 read as Latin-1 ("CafÃ©") back into "Café" (both readers do this when a code has no character set marker). Code 39 full ASCII (+A = a) is converted when every pair is valid (ZXing-js results; zxing-cpp converts on its own).
- `js/vendor/zxing.js` is a trimmed bundle of [zxing-js/library](https://github.com/zxing-js/library) 0.23.0 (Apache 2.0, licence next to it): compiled with `tsc` (CommonJS) from an entry that exports only what the worker uses, three `console.warn` lines removed, `ts-custom-error` replaced by a 6-line class, then wrapped in a tiny module loader that sets `self.ZXing`. Entry exports: `MultiFormatReader`, `BarcodeFormat`, `DecodeHintType`, `BinaryBitmap`, `HybridBinarizer`, `GlobalHistogramBinarizer`, `RGBLuminanceSource`, `InvertedLuminanceSource`, `ResultMetadataType`, `EncodeHintType`, `QRCodeEncoder` (core/qrcode/encoder/Encoder), `QRCodeErrorCorrectionLevel`, `PDF417Reader`.
  - **Patched UPC-E** (the port never read one): `UPCEReader.decodeMiddle` returns `{rowOffset, resultString}` with the number system and check digit, `determineNumSysAndCheckDigit` returns a string, `convertUPCEtoUPCA` compares characters, and `UPCEANReader.decodeRow` calls the subclass's own `decodeEnd`/`checkChecksum` when it has them. Redo these if the library is rebuilt.
  - Always `decodeWithState`: `decode(image)` without hints clears the reader's settings.
  - Its Data Matrix and Aztec finders look near the middle of what they are given: that is why patches and windows exist.
  - UPC-E has a weak check, so it is only read in 1D-looking patches, never on the whole photo.

## Benchmark (version 4)

Not in the repo (third-party photos; big). To redo it in a new session:
- Real photos: `git clone --depth 1 --filter=blob:none --sparse https://github.com/zxing/zxing` then `git sparse-checkout set core/src/test/resources/blackbox`, and `git clone --depth 1 https://github.com/zxing-cpp/zxing-cpp` (`test/samples`). About 1,700 phone photos with the expected text next to each, plus photos with no code (false finds).
- Hard cases: made-up 2048 px photos of 11 code kinds under 20 conditions (angle 30/45, tilt, blur, motion, shadow, glare, low contrast, low light, noise, curved, inverted, dark screen, coloured, damaged, clutter, small, tiny, upside down), 3 each, drawn with zxing-cpp's writer and OpenCV; and 4032 px ones with small codes for the full-size path.
- The worker runs in Node (vm context, `importScripts` mapped to `js/`, `self.QRED_WASM` = the .wasm bytes); compare the found text with the expected one (EAN/UPC, DataBar and Codabar compared without leading zeros, brackets or start/stop letters).
- Results on 2026-12-09, version 3 → version 4: real photos 81% → 91% (Data Matrix 60 → 98%, Aztec 62 → 100%, MaxiCode 8 → 100%, Code 128 83 → 98%, EAN/UPC 71 → 83%, QR 92 → 95%), false finds on photos with no code 8 → 0 of 153; hard cases 72% → 94% (angle 30/45: 30 → 100%, shadow 42 → 100%, light on dark 67 → 100%, blur 58 → 91%, tiny 12 → 61%), wrong reads 5 → 0; 12 MP photos with small codes 50% → 98%. Right answer shown after 0.2 s (median; 0.5 s for 90%) on the hard cases in Node; the whole search takes 2-3 s.

## House rules

- Light and dark follow the phone; no switch.
- No tracking, accounts, ads or outside servers. The content security policy in `index.html` allows only the app's own files (`img-src blob:` for the photo, `'wasm-unsafe-eval'` for zxing-cpp). No inline `style=""` attributes: set styles from JS (`el.style`), which the policy allows.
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
- `NO_PROXY=127.0.0.1,localhost python3 tests/browser_test.py --shots /tmp/shots`: headless Chrome at 390 and 320 px, iPhone and Android looks, light and dark. Scans the photos in `tests/images` (expected kinds in `EXPECT`; `extra_kinds.png`, drawn by a script, holds Code 11, MSI, 2 of 5, POSTNET, Royal Mail and UPC-E; `screen_qr.jpg` and `inverted.png`, drawn by `tests/draw_screen_qr.py`, hold a gold QR on a dark tablet beside a printed EAN-13, and a white-on-black code; `angled_barcode.jpg`, drawn by `tests/draw_angled_barcode.py`: an EAN-13 turned 35 degrees, half in shadow, which version 3 missed), history (search, swipe delete, undo, clear, back button), Make, install button in a tab and hidden in home-screen mode, update check (newer, same, offline), offline reload and scan, a reader that stops (shows the crash message), zxing-cpp running (normal, offline, real policy), Chrome's BarcodeDetector (mocked), and the real content security policy. Look at the screenshots too.

## How it is published

Single branch `gh-pages`, pushed straight (standing permission). Before saying it is live: `gh api repos/hichamAbd/QRed --jq .has_pages` is true and the latest "pages build and deployment" run in `gh api repos/hichamAbd/QRed/actions/runs` succeeded. Shelf entry: repo `hichamAbd/Shelf`, `js/apps.js`, icon `icons/apps/qred.svg`; update it if the name, purpose or address changes.

## Not tested on a real phone yet

Add to Contacts (.vcf) and Add to Calendar (.ics) downloads, share sheet with the PNG, and the otpauth link: they rely on what iOS and Android do with those files and links. If the owner reports one doesn't work, look there first.

## Log

- 2026-12-06: version 1.
- 2026-12-06 (later): version 2. The owner's two sample sheets read only partly: patches (XY cut with table lines erased), patch families, retries and windows; QRed's own readers for Code 11, MSI, Plessey, 2 of 5 and four postal codes; MaxiCode on; UPC-E fixed in the ZXing port; Chrome's reader merged with the worker; results in reading order; no phone links inside long numbers.
- 2026-12-09: version 3. A gold QR on a dark restaurant tablet gave "No code found" on his iPhone: light-on-dark codes are now looked for on the whole photo every time and in every patch (phase 1 retries inverted), big photos are shrunk in halves with high-quality smoothing, a stopped reader says so, and the service worker fetches files with `cache: 'reload'` so an update never mixes old and new files. Test photos made neutral (no names).
- 2026-12-09 (later): version 4. Owner asked to stress test and improve the reader. Benchmark of about 1,700 real photos (zxing test sets) and 660 made-up hard cases; zxing-cpp (WebAssembly, built here) reads first; barcodes at any angle; light evened out and sharpened copies; inverted copy; full 12 MP photos; checks against wrong reads. Numbers in the Benchmark section.
