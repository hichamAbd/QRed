# Run: python3 tests/draw_mirrored_screen.py (needs Pillow and Node). Rewrites
# tests/images/mirrored_screen.jpg: a made-up photo of a QR code on a bright screen, taken at a
# steep angle, with a window mirrored across it and a dark object mirrored over one corner
# square. zxing-cpp and ZXing-js both miss it; QRed's own QR finder (js/qr-rescue.js) reads it.
import json, os, random, subprocess
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
random.seed(5)
# (BARS, BARF, BARW, PANE: the mirrored window's frame bars, their strength and width, the panes' brightness)
BARS = [int(v) for v in os.environ.get('BARS', '650,735,1010').split(',')]; BARF = int(os.environ.get('BARF', '100'))
BARW = int(os.environ.get('BARW', '12')); PANE = int(os.environ.get('PANE', '65'))

def qr(text):  # QR matrix from the app's own encoder
    js = r"""
const fs=require('fs'),vm=require('vm'),path=require('path');const root=process.argv[1];
const ctx={TextDecoder,TextEncoder,console,performance,Uint8ClampedArray,Map,Set,Math,Date};ctx.self=ctx;
ctx.importScripts=(...f)=>f.forEach(x=>vm.runInContext(fs.readFileSync(path.join(root,'js',x),'utf8'),ctx));
let out;ctx.postMessage=(m)=>{out=m};vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root,'js','decode-worker.js'),'utf8'),ctx);
ctx.onmessage({data:{id:1,type:'encode',text:process.argv[2]}}).then(()=>console.log(JSON.stringify({size:out.size,data:Array.from(out.data)})));"""
    r = json.loads(subprocess.check_output(['node', '-e', js, ROOT, text]))
    n = r['size']; return [r['data'][i * n:(i + 1) * n] for i in range(n)]

m = qr('https://example.com/quiz/join'); n = len(m); M = 30; q = 2
screen = Image.new('L', ((n + 2 * q) * M, (n + 2 * q) * M), 236); d = ImageDraw.Draw(screen)
for r, row in enumerate(m):
    for c, v in enumerate(row):
        if v: d.rectangle([(q + c) * M, (q + r) * M, (q + c + 1) * M - 1, (q + r + 1) * M - 1], fill=178)  # grey squares
S = screen.size[0]
W, H = 1512, 2016
photo = Image.new('L', (W, H), 200)
# the screen seen from the side: squashed across, taller at the near edge
quad = [(430, 380), (960, 330), (930, 1340), (410, 1290)]  # top-left, top-right, bottom-right, bottom-left
def coeffs(src, dst):  # PIL's perspective transform maps output to input
    import numpy as np
    A = []; B = []
    for (x, y), (X, Y) in zip(dst, src):
        A.append([x, y, 1, 0, 0, 0, -X * x, -X * y]); B.append(X)
        A.append([0, 0, 0, x, y, 1, -Y * x, -Y * y]); B.append(Y)
    return list(np.linalg.solve(np.array(A, float), np.array(B, float)))
warp = screen.transform((W, H), Image.PERSPECTIVE, coeffs([(0, 0), (S, 0), (S, S), (0, S)], quad), Image.BICUBIC, fillcolor=0)
mask = Image.new('L', screen.size, 255).transform((W, H), Image.PERSPECTIVE, coeffs([(0, 0), (S, 0), (S, S), (0, S)], quad), Image.BICUBIC, fillcolor=0)
photo.paste(warp, (0, 0), mask)
# the window behind the photographer, mirrored on the glass: bright panes, darker bars
refl = Image.new('L', (W, H), 0); rd = ImageDraw.Draw(refl)
rd.rectangle([520, 560, 980, 780], fill=PANE); rd.rectangle([300, 880, 720, 1160], fill=PANE - 10)
for y in (640, 700, 1000): rd.line([(300, y), (1100, y + 10)], fill=0, width=1)
photo = Image.composite(Image.new('L', (W, H), 255), photo, refl.filter(ImageFilter.GaussianBlur(6)))
bars = Image.new('L', (W, H), 0); bd = ImageDraw.Draw(bars)
for y in BARS: bd.line([(300, y), (1100, y + 12)], fill=BARF, width=BARW)
photo = Image.composite(Image.new('L', (W, H), 120), photo, bars.filter(ImageFilter.GaussianBlur(4)))
# the webcam above the screen, mirrored over the top-left corner square
blob = Image.new('L', (W, H), 0); ImageDraw.Draw(blob).ellipse([400, 395, 600, 480], fill=235)
photo = Image.composite(Image.new('L', (W, H), 15), photo, blob.filter(ImageFilter.GaussianBlur(3)))
photo = photo.filter(ImageFilter.GaussianBlur(1.2))
px = photo.load()
for _ in range(200000):
    x, y = random.randrange(W), random.randrange(H); px[x, y] = max(0, min(255, px[x, y] + random.randint(-8, 8)))
photo.convert('RGB').save(os.path.join(HERE, 'images', 'mirrored_screen.jpg'), quality=85)
print('mirrored_screen.jpg: QR https://example.com/quiz/join,', n, 'squares a side')
