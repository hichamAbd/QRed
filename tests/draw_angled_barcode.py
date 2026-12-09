# Run: python3 tests/draw_angled_barcode.py (needs Pillow). Rewrites tests/images/angled_barcode.jpg:
# a made-up photo of a product barcode turned 35 degrees, half in shadow. ZXing reads 1D codes
# along rows (or turned a quarter), so this one needs QRed's "barcodes at any angle" step.
import os, random
from PIL import Image, ImageDraw, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
random.seed(11)
L = {'0':'0001101','1':'0011001','2':'0010011','3':'0111101','4':'0100011','5':'0110001','6':'0101111','7':'0111011','8':'0110111','9':'0001011'}
G = {k: ''.join('1' if c == '0' else '0' for c in v)[::-1] for k, v in L.items()}
R = {k: ''.join('1' if c == '0' else '0' for c in v) for k, v in L.items()}
FIRST = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL']
s12 = '761234567890'
t = sum(int(c) * (3 if i % 2 else 1) for i, c in enumerate(s12)); s = s12 + str((10 - t % 10) % 10)
bits = '101' + ''.join((L if p == 'L' else G)[c] for p, c in zip(FIRST[int(s[0])], s[1:7])) + '01010' + ''.join(R[c] for c in s[7:]) + '101'

M = 4  # pixels per module on the label
lab = Image.new('L', ((len(bits) + 22) * M, 70 * M), 242); d = ImageDraw.Draw(lab)
for i, b in enumerate(bits):
    if b == '1': d.rectangle([(11 + i) * M, 6 * M, (12 + i) * M - 1, 62 * M], fill=25)
lab = lab.rotate(35, resample=Image.BICUBIC, expand=True, fillcolor=0)
mask = Image.new('L', ((len(bits) + 22) * M, 70 * M), 255).rotate(35, resample=Image.BICUBIC, expand=True, fillcolor=0)

W, H = 1600, 1200
im = Image.new('L', (W, H), 150)
px = im.load()
for y in range(H):
    for x in range(W):
        px[x, y] = 140 + (12 if (x // 6 + y // 40) % 2 else 0)  # a ribbed table
im.paste(lab, (520, 300), mask)
shade = Image.new('L', (W, H), 255); sd = ImageDraw.Draw(shade)
sd.polygon([(0, 0), (900, 0), (500, H), (0, H)], fill=110)  # a shadow over the left half
shade = shade.filter(ImageFilter.GaussianBlur(30))
im = Image.composite(im, Image.new('L', (W, H), 0), shade)
im = im.filter(ImageFilter.GaussianBlur(0.8))
px = im.load()
for _ in range(150000):
    x, y = random.randrange(W), random.randrange(H); px[x, y] = max(0, min(255, px[x, y] + random.randint(-12, 12)))
im.convert('RGB').save(os.path.join(HERE, 'images', 'angled_barcode.jpg'), quality=82)
print('angled_barcode.jpg: EAN-13', s)
