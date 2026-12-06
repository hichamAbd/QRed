# Run: python3 tests/draw_extra_kinds.py (needs Pillow). Rewrites tests/images/extra_kinds.png.
# Draws a test sheet of the kinds QRed reads with its own readers (and a UPC-E).
from PIL import Image, ImageDraw
W, H = 1400, 1100
im = Image.new('L', (W, H), 255); d = ImageDraw.Draw(im)
def bars(x, y, widths, h, m):  # widths alternate bar, space, starting with a bar
    for i, w in enumerate(widths):
        if i % 2 == 0: d.rectangle([x, y, x + w * m - 1, y + h], fill=0)
        x += w * m
    return x
# Code 11 "123456789" with check digit C
C11 = {'0':'00001','1':'10001','2':'01001','3':'11000','4':'00101','5':'10100','6':'01100','7':'00011','8':'10010','9':'10000','-':'00100','*':'00110'}
def c11c(s, mw):
    t=0; w=1
    for ch in reversed(s):
        t += (10 if ch=='-' else int(ch))*w; w = 1 if w==mw else w+1
    v=t%11; return '-' if v==10 else str(v)
data='123456789'; full='*'+data+c11c(data,10)+'*'
ws=[]
for k,ch in enumerate(full):
    ws += [3 if b=='1' else 1 for b in C11[ch]]
    if k < len(full)-1: ws.append(1)
bars(60, 60, ws, 120, 3)
# MSI "8052" + Luhn
def luhn(s):
    t=0
    for i,ch in enumerate(reversed(s)):
        v=int(ch)
        if i%2==0:
            v*=2
            if v>9: v-=9
        t+=v
    return str((10-t%10)%10)
msi='8052'; msi += luhn(msi)
ws=[2,1]
for ch in msi:
    for b in format(int(ch),'04b'): ws += ([2,1] if b=='1' else [1,2])
ws += [1,2,1]
bars(760, 60, ws, 120, 3)
# Industrial 2 of 5 "4711"
T25={'0':'00110','1':'10001','2':'01001','3':'11000','4':'00101','5':'10100','6':'01100','7':'00011','8':'10010','9':'01010'}
seq='110'+''.join(T25[c] for c in '4711')+'101'
ws=[]
for i,b in enumerate(seq):
    ws.append(3 if b=='1' else 1)
    if i < len(seq)-1: ws.append(1)
bars(60, 320, ws, 120, 3)
# POSTNET 75201 + check
PN=['11000','00011','00101','00110','01001','01010','01100','10001','10010','10100']
z='75201'; c=str((10-sum(map(int,z))%10)%10); bitsP='1'+''.join(PN[int(x)] for x in z+c)+'1'
x=760
for b in bitsP:
    hh = 50 if b=='1' else 20
    d.rectangle([x, 380+50-hh, x+3, 430], fill=0); x += 9
# RM4SCC "SW1A1AA" + check
RM_PAT=['0011','0101','0110','1001','1010','1100']; CH='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'
txt='SW1A1AA'; rs=cs=0; codes=[]
for ch in txt:
    i=CH.index(ch); r,cc=i//6, i%6; rs+=r+1; cs+=cc+1; codes.append((r,cc))
cr=rs%6 or 6; ccc=cs%6 or 6; codes.append((cr-1,ccc-1))
states=['A']
for r,cc in codes:
    top=RM_PAT[r]; bot=RM_PAT[cc]
    for k in range(4):
        t=top[k]=='1'; b=bot[k]=='1'; states.append('F' if t and b else 'A' if t else 'D' if b else 'T')
states.append('F')
x=60
for s_ in states:
    y0 = 560 if s_ in 'FA' else 580; y1 = 640 if s_ in 'FD' else 620
    d.rectangle([x, y0, x+3, y1], fill=0); x += 9
# UPC-E 02100074 (number system 0, check 4)
L=['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011']
G=[''.join('1' if c=='0' else '0' for c in s)[::-1] for s in L]
digs=[2,1,0,0,0,7]; par='EOEEOO'; s_='101'+''.join((G if par[i]=='E' else L)[dd] for i,dd in enumerate(digs))+'010101'
x=760
for b in s_:
    if b=='1': d.rectangle([x, 560, x+3, 680], fill=0)
    x+=4
im.save(__import__('os').path.join(__import__('os').path.dirname(__import__('os').path.abspath(__file__)), 'images', 'extra_kinds.png'), optimize=True)
print(msi, full, 'postnet', z+c)
