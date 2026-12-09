# Run: python3 tests/draw_screen_qr.py (needs Pillow and Node). Rewrites tests/images/screen_qr.jpg
# and tests/images/inverted.png.
# screen_qr.jpg: a made-up photo of a dark tablet showing a gold QR code (light on dark, with a
# screen grid, glare and a slight tilt), next to a printed card with an ordinary dark barcode.
# QRed must find both: the dark code must not stop it looking for the light one.
import json, os, random, subprocess
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
random.seed(7)

def qr(text):  # QR matrix from the app's own encoder (js/decode-worker.js, 'encode')
    js = r"""
const fs=require('fs'),vm=require('vm'),path=require('path');const root=process.argv[1];
const ctx={TextDecoder,TextEncoder,console,performance,Uint8ClampedArray,Map,Set,Math};ctx.self=ctx;
ctx.importScripts=(...f)=>f.forEach(x=>vm.runInContext(fs.readFileSync(path.join(root,'js',x),'utf8'),ctx));
let out;ctx.postMessage=(m)=>{out=m};vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root,'js','decode-worker.js'),'utf8'),ctx);
ctx.onmessage({data:{id:1,type:'encode',text:process.argv[2]}});
console.log(JSON.stringify({size:out.size,data:Array.from(out.data)}));"""
    r = json.loads(subprocess.check_output(['node', '-e', js, ROOT, text]))
    n = r['size']; return [r['data'][i * n:(i + 1) * n] for i in range(n)]

def draw_qr(d, m, x, y, mod, fg):
    for j, row in enumerate(m):
        for i, v in enumerate(row):
            if v: d.rectangle([x + i * mod, y + j * mod, x + (i + 1) * mod - 1, y + (j + 1) * mod - 1], fill=fg)

L = {'0':'0001101','1':'0011001','2':'0010011','3':'0111101','4':'0100011','5':'0110001','6':'0101111','7':'0111011','8':'0110111','9':'0001011'}
G = {k: ''.join('1' if c == '0' else '0' for c in v)[::-1] for k, v in L.items()}
R = {k: ''.join('1' if c == '0' else '0' for c in v) for k, v in L.items()}
FIRST = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL']
def ean13(s12):
    t = sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s12)); s = s12 + str((10 - t % 10) % 10)
    bits = '101' + ''.join((L if p == 'L' else G)[c] for p, c in zip(FIRST[int(s[0])], s[1:7])) + '01010' + ''.join(R[c] for c in s[7:]) + '101'
    return s, bits

# --- the photo ---------------------------------------------------------------------------
W, H = 1600, 1200
im = Image.new('RGB', (W, H))
px = im.load()
for y in range(H):  # warm wooden table, darker at the back
    for x in range(W):
        g = 0.75 + 0.25 * y / H; v = 18 * ((x * 3 + y // 9) % 41 > 20)
        px[x, y] = (int((150 + v) * g), int((105 + v * 0.7) * g), int((70 + v * 0.4) * g))
d = ImageDraw.Draw(im)

# tablet: bezel, then a black screen with gold text lines and a gold QR
tab = Image.new('RGBA', (760, 1000), (0, 0, 0, 0)); td = ImageDraw.Draw(tab)
td.rounded_rectangle([0, 0, 759, 999], 46, fill=(24, 24, 26, 255))
td.rounded_rectangle([28, 28, 731, 971], 18, fill=(6, 6, 8, 255))
gold = (205, 168, 92, 255)
for k, w in enumerate([420, 300, 360]):  # a title and two lines of "text"
    td.rectangle([(760 - w) // 2, 90 + k * 44, (760 + w) // 2, 90 + k * 44 + (22 if k == 0 else 12)], fill=gold)
m = qr('https://example.com/menu/table-12')
mod = 14; side = len(m) * mod
draw_qr(td, m, (760 - side) // 2, 300, mod, gold)
td.rounded_rectangle([230, 800, 530, 850], 25, outline=gold, width=3)  # a "button" under the code
grid = Image.new('RGBA', tab.size, (0, 0, 0, 0)); gd = ImageDraw.Draw(grid)  # the screen's pixel grid
for x in range(28, 732, 3): gd.line([x, 28, x, 971], fill=(0, 0, 0, 70))
for y in range(28, 972, 3): gd.line([28, y, 731, y], fill=(0, 0, 0, 50))
tab = Image.alpha_composite(tab, grid)
tab = tab.rotate(-6, resample=Image.BICUBIC, expand=True)
pad = Image.new('RGBA', (tab.width + 120, tab.height + 60), (0, 0, 0, 0)); pad.paste(tab, (60, 30)); tab = pad
tab = tab.transform(tab.size, Image.PERSPECTIVE, (1, 0.04, -10, 0, 1, 0, 0.00003, 0), resample=Image.BICUBIC)  # slight tilt
im.paste(tab, (60, 40), tab)

# glare: a soft bright band across the screen
glare = Image.new('L', (W, H), 0); gl = ImageDraw.Draw(glare)
gl.polygon([(380, 80), (560, 80), (260, 1150), (90, 1150)], fill=70)
glare = glare.filter(ImageFilter.GaussianBlur(40))
im = Image.composite(Image.new('RGB', (W, H), (235, 235, 240)), im, glare)

# a printed card with an ordinary dark barcode
card = Image.new('RGBA', (560, 300), (246, 244, 238, 255)); cd = ImageDraw.Draw(card)
num, bits = ean13('376009800123')
x0 = 46
for i, b in enumerate(bits):
    if b == '1': cd.rectangle([x0 + i * 5, 40, x0 + i * 5 + 4, 230], fill=(20, 20, 20, 255))
card = card.rotate(4, resample=Image.BICUBIC, expand=True)
im.paste(card, (990, 760), card)

im = im.filter(ImageFilter.GaussianBlur(1.1))
px = im.load()
for _ in range(220000):  # sensor noise
    x, y = random.randrange(W), random.randrange(H); r, g, b = px[x, y]; n = random.randint(-14, 14)
    px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n)), max(0, min(255, b + n)))
im.save(os.path.join(HERE, 'images', 'screen_qr.jpg'), quality=78)
print('screen_qr.jpg: QR https://example.com/menu/table-12 + EAN-13', num)

# --- inverted.png: a two-factor setup code, white on black ---------------------------------
m = qr('otpauth://totp/Example:alex@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example')
mod = 8; q = 4; side = (len(m) + 2 * q) * mod
inv = Image.new('L', (side, side), 0)
draw_qr(ImageDraw.Draw(inv), m, q * mod, q * mod, mod, 255)
inv.save(os.path.join(HERE, 'images', 'inverted.png'))
print('inverted.png: otpauth, white on black')
