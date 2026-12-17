# End-to-end check in a headless phone-sized browser (Playwright + Chrome, preinstalled in sessions).
# Run from the repo root:  NO_PROXY=127.0.0.1,localhost python3 tests/browser_test.py [--shots DIR]
# Exits non-zero on the first failed check.
import asyncio, functools, http.server, json, os, sys, threading
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = os.path.join(ROOT, 'tests', 'images')
SHOTS = sys.argv[sys.argv.index('--shots') + 1] if '--shots' in sys.argv else None
PORT = 8765
URL = f'http://127.0.0.1:{PORT}/index.html'
IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
ANDROID = 'Mozilla/5.0 (Linux; Android 15; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0 Mobile Safari/537.36'
CHROME = '/usr/bin/google-chrome' if os.path.exists('/usr/bin/google-chrome') else None

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()

EXPECT = {  # photo -> expected kinds (in any order)
    'qr_url.png': ['url'], 'photo_wifi.jpg': ['wifi'], 'multi.jpg': ['product', 'contact', 'gs1'], 'ean13.png': ['product'],
    'aztec_boarding.png': ['boarding'], 'small_qr.jpg': ['text'], 'inverted.png': ['otp'], 'ean_vertical.png': ['book'],
    'nocode.jpg': [], 'sepa.png': ['payment'], 'two_qr.png': ['url', 'geo'],
    # a gold QR on a dark tablet screen next to a printed dark barcode: both must be found
    'screen_qr.jpg': ['url', 'product'],
    # a product barcode turned 35 degrees, half in shadow (QRed's any-angle step)
    'angled_barcode.jpg': ['product'],
    # a QR on a bright screen at a steep angle, a window and a webcam mirrored on it (QRed's own QR finder)
    'mirrored_screen.jpg': ['url'],
    # Code 11, Industrial 2 of 5, MSI (text), POSTNET and Royal Mail (mail codes), UPC-E (product)
    'extra_kinds.png': ['text', 'text', 'text', 'postal', 'postal', 'product'],
}
fails = 0
def check(cond, msg):
    global fails
    print(('  ok   ' if cond else '  FAIL ') + msg)
    if not cond: fails += 1

async def shot(pg, name):
    if SHOTS: await pg.screenshot(path=os.path.join(SHOTS, name + '.png'))

async def new_ctx(b, ua=IOS, width=390, scheme='light', csp_off=True, init=None):
    ctx = await b.new_context(viewport={'width': width, 'height': 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                              user_agent=ua, color_scheme=scheme, bypass_csp=csp_off, service_workers='allow')
    if init: await ctx.add_init_script(init)
    pg = await ctx.new_page(); errs = []
    pg.on('console', lambda m: errs.append(m.text + ' @ ' + str(m.location.get('url', ''))) if m.type == 'error' and 'version.json' not in str(m.location.get('url', '')) else None)
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.on('requestfailed', lambda r: errs.append('requestfailed: ' + r.url) if not r.url.endswith('version.json') else None)
    return ctx, pg, errs

async def scan(pg, name):
    await pg.set_input_files('#in-photos', os.path.join(IMG, name))
    await pg.wait_for_function("!document.querySelector('#result-body .reading') && !document.querySelector('#result-body .more')", timeout=60000)
    await pg.wait_for_timeout(300)
    return await pg.evaluate("""() => [...document.querySelectorAll('#result-body .rcard .kicon')].map(k => [...k.classList].find(c => c.startsWith('k-')).slice(2))""")

async def close_result(pg):
    await pg.keyboard.press('Escape'); await pg.wait_for_timeout(550)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME) if CHROME else await p.chromium.launch()

        print('Scanning (iPhone look)')
        ctx, pg, errs = await new_ctx(b)
        await pg.goto(URL); await pg.wait_for_timeout(400)
        await shot(pg, 'ios-scan-empty')
        info = await pg.evaluate('window.QRED.reader()')
        check(info.get('cpp') is True, f'zxing-cpp (WebAssembly) runs in the worker: {info}')
        for name, kinds in EXPECT.items():
            got = await scan(pg, name)
            check(sorted(got) == sorted(kinds), f'{name}: {got}')
            if name in ('multi.jpg', 'photo_wifi.jpg', 'nocode.jpg'): await shot(pg, 'ios-result-' + name.split('.')[0])
            await close_result(pg)
        hist = await pg.evaluate("JSON.parse(localStorage.getItem('qred-history')).map(x => x.format + ' ' + x.text.slice(0, 24))")
        n = len(hist)
        check(n == 22, f'history has every code found, the repeated EAN once ({n}): {hist}')
        check(any('Café Lumi' in h for h in hist), 'accented Wi-Fi name read right (UTF-8, not "CafÃ©")')
        check(await pg.is_visible('#last-scan'), 'last scan shows on Scan')
        await shot(pg, 'ios-scan-with-last')

        print('History')
        await pg.click('.tab-btn[data-tab=history]'); await pg.wait_for_timeout(300)
        rows = await pg.locator('#history-list .row').count()
        check(rows == n, f'{rows} rows')
        check(await pg.is_visible('#history-search'), 'search shown')
        await pg.fill('#history-search', 'eiffel'); await pg.wait_for_timeout(200)
        check(await pg.locator('#history-list .row').count() == 1, 'search finds the place')
        await pg.fill('#history-search', ''); await pg.wait_for_timeout(200)
        await shot(pg, 'ios-history')
        box = await pg.locator('#history-list .row').first.bounding_box()
        await pg.mouse.move(box['x'] + box['width'] - 20, box['y'] + 30); await pg.mouse.down()
        for i in range(1, 15): await pg.mouse.move(box['x'] + box['width'] - 20 - i * 25, box['y'] + 30)
        await pg.mouse.up(); await pg.wait_for_timeout(500)
        check(await pg.locator('#history-list .row').count() == n - 1, 'swipe left deletes')
        check(await pg.is_visible('#toast-action'), 'undo offered')
        await pg.click('#toast-action'); await pg.wait_for_timeout(200)
        check(await pg.locator('#history-list .row').count() == n, 'undo restores')
        await pg.locator('#history-list .row').nth(2).click(); await pg.wait_for_timeout(600)
        check(await pg.is_visible('#sheet-result'), 'tapping a row opens it')
        await pg.go_back(); await pg.wait_for_timeout(600)
        check(not await pg.is_visible('#sheet-result'), 'back button closes the sheet')
        await pg.click('#btn-clear'); await pg.wait_for_timeout(500)
        await pg.click('#confirm-yes'); await pg.wait_for_timeout(500)
        check(await pg.is_visible('#history-empty'), 'clear empties history')
        await pg.click('#toast-action'); await pg.wait_for_timeout(300)
        check(await pg.locator('#history-list .row').count() == n, 'undo brings it back')

        print('Make')
        await pg.click('.tab-btn[data-tab=make]')
        await pg.fill('#make-text', 'https://hichamabd.github.io/QRed/'); await pg.wait_for_timeout(500)
        d = await pg.get_attribute('#qr-svg path', 'd')
        check(bool(d) and len(d) > 200, 'code drawn')
        check(await pg.is_enabled('#btn-make-share'), 'share enabled')
        await pg.click('[data-mode=wifi]'); await pg.fill('#wifi-ssid', 'Maison'); await pg.fill('#wifi-pass', 'p;ss'); await pg.wait_for_timeout(500)
        check('join' in (await pg.text_content('#qr-hint')), 'wifi hint')
        await shot(pg, 'ios-make-wifi')
        await pg.click('#btn-make-full'); await pg.wait_for_timeout(300)
        check(await pg.is_visible('#fullscreen'), 'full screen opens')
        await shot(pg, 'ios-fullscreen')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(300)
        check(not await pg.is_visible('#fullscreen'), 'full screen closes')
        made = await pg.evaluate("JSON.parse(localStorage.getItem('qred-history'))[0]")
        check(made.get('made') == 1 and made['text'] == 'WIFI:T:WPA;S:Maison;P:p\\;ss;;', 'made code saved: ' + made['text'])
        await pg.fill('#wifi-ssid', ''); await pg.click('[data-mode=text]'); await pg.fill('#make-text', 'x' * 3000); await pg.wait_for_timeout(600)
        check('Too long' in (await pg.text_content('#qr-hint')), 'too long is explained')

        print('Install button and updates')
        await pg.click('.tab-btn[data-tab=scan]')
        check(await pg.is_visible('#btn-install'), 'Add to Home Screen shows in a browser tab')
        await pg.click('#btn-install'); await pg.wait_for_timeout(500)
        txt = await pg.text_content('#install-body')
        check('Add to Home Screen' in txt and 'Open as Web App' in txt and 'Safari' in txt, 'iPhone steps')
        await shot(pg, 'ios-install')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(500)
        cur = await pg.evaluate('window.QRED.version')
        for ver, expect in [(cur + 1, f'Version {cur + 1} is available'), (cur, 'latest version'), (None, 'offline')]:
            await pg.unroute('**/version.json')
            if ver is None: await pg.route('**/version.json', lambda r: r.abort())
            else:
                body = json.dumps({'version': ver, 'notes': 'New bits.'})
                await pg.route('**/version.json', lambda r, req, body=body: r.fulfill(status=200, content_type='application/json', body=body))
            await pg.click('#btn-about'); await pg.wait_for_timeout(400)
            await pg.click('#btn-update'); await pg.wait_for_timeout(500)
            st = await pg.text_content('#update-status')
            check(expect in st, f'update check ({ver}): {st.strip()}')
            if ver == cur + 1: await shot(pg, 'ios-update')
            await pg.keyboard.press('Escape'); await pg.wait_for_timeout(500)
        await pg.unroute('**/version.json')

        print('Offline')
        await pg.evaluate("navigator.serviceWorker.ready.then(() => true)")
        await pg.reload(); await pg.wait_for_timeout(800)
        ok = await pg.evaluate("!!navigator.serviceWorker.controller")
        check(ok, 'service worker in control')
        await ctx.set_offline(True)
        await pg.reload(); await pg.wait_for_timeout(800)
        check(await pg.is_visible('#btn-camera'), 'opens offline')
        got = await scan(pg, 'qr_url.png')
        check(got == ['url'], 'scans offline')
        info = await pg.evaluate('window.QRED.reader()')
        check(info.get('cpp') is True, f'zxing-cpp loads offline too: {info}')
        await ctx.set_offline(False)
        check(not errs, f'no console errors {errs}')
        await ctx.close()

        print('A reader that stops says so (not "No code found")')
        ctx, pg, errs = await new_ctx(b)
        await ctx.route('**/js/decode-worker.js', lambda r, req: r.fulfill(status=200, content_type='text/javascript', body="throw new Error('test stop');"))
        await pg.goto(URL); await pg.wait_for_timeout(400)
        await scan(pg, 'qr_url.png')
        head = await pg.text_content('#result-body .none-found h3')
        check('couldn’t read this photo' in head, f'crash message: {head}')
        await shot(pg, 'ios-reader-stopped')
        await ctx.close()

        print('Home screen mode hides the install button')
        ctx, pg, errs = await new_ctx(b, init="window.matchMedia = ((m) => (q) => q.includes('standalone') ? { matches: true, media: q, addEventListener(){}, addListener(){} } : m(q))(window.matchMedia.bind(window));")
        await pg.goto(URL); await pg.wait_for_timeout(400)
        check(not await pg.is_visible('#btn-install'), 'install button hidden when installed')
        await ctx.close()

        print('Android look, dark, Chrome\'s own barcode reader')
        mock = """window.BarcodeDetector = class { static async getSupportedFormats() { return ['qr_code','ean_13']; }
          async detect() { return [{ rawValue: 'https://www.cafe-lumiere.fr/menu?table=12', format: 'qr_code', cornerPoints: [{x:10,y:10},{x:200,y:10},{x:200,y:200},{x:10,y:200}] }]; } };"""
        ctx, pg, errs = await new_ctx(b, ua=ANDROID, scheme='dark', init=mock)
        await pg.goto(URL); await pg.wait_for_timeout(400)
        check(await pg.evaluate("document.documentElement.classList.contains('android')"), 'android look')
        await shot(pg, 'android-scan')
        got = await scan(pg, 'qr_url.png')
        check(got == ['url'], 'native reader result shown, merged with the worker\'s')
        await shot(pg, 'android-result')
        await close_result(pg)
        await pg.click('#btn-install'); await pg.wait_for_timeout(400)
        check('Add page to' in (await pg.text_content('#install-body')), 'Samsung Internet steps')
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(400)
        await pg.click('.tab-btn[data-tab=history]'); await pg.wait_for_timeout(300)
        await shot(pg, 'android-history')
        await pg.click('.tab-btn[data-tab=make]'); await pg.fill('#make-text', 'Hello'); await pg.wait_for_timeout(400)
        await shot(pg, 'android-make')
        check(not errs, f'no console errors {errs}')
        await ctx.close()

        print('Narrow phone (320 px), with the real content security policy')
        for look, ua in [('ios', IOS), ('android', ANDROID)]:
            ctx, pg, errs = await new_ctx(b, ua=ua, width=320, csp_off=False)
            await pg.goto(URL); await pg.wait_for_timeout(400)
            info = await pg.evaluate('window.QRED.reader()')
            check(info.get('cpp') is True, f'{look}: zxing-cpp runs with the real content security policy: {info}')
            await pg.set_input_files('#in-photos', os.path.join(IMG, 'multi.jpg'))
            await pg.wait_for_selector('#result-body .rcard', timeout=60000); await pg.wait_for_timeout(2500)
            await shot(pg, f'{look}-320-result')
            over = await pg.evaluate("document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll('#result-body *')].some(e => e.getBoundingClientRect().right > innerWidth + 1)")
            check(not over, f'{look}: nothing wider than the screen')
            check(not errs, f'{look}: no console or policy errors {errs}')
            await ctx.close()

        await b.close()
    print('\nAll checks passed' if not fails else f'\n{fails} check(s) failed')
    sys.exit(1 if fails else 0)

asyncio.run(main())
