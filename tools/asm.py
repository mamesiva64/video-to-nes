"""6502 アセンブラ（ファミコンの ROM を作る道具）。追加のライブラリは要らない。

  a = Asm(charmap={'A': 1}, defs={'DEBUG': 0}); a.file('main.s'); banks, sym = a.build()

書き方（ca65 に近いが、次がちがう）
- 1行に命令をいくつも書ける。区切りは前後に空白のある「 : 」。行のはじめの `名前:` はラベル
- `@名前` は直前のふつうのラベルの中だけで通じる。マクロの中の `@名前` は、呼ぶたびに別物になる
- 分岐が届かないときは、自動で「逆の分岐＋jmp」に変える
- if / else / end、loop / until / forever / break / continue。条件は eq ne cs cc mi pl vs vc（lt=cc ge=cs）
    lda hp : if eq : jsr die : else : dec hp : end
- .bank 番号,$8000   その 8K に置く（番号だけなら続きから）。jsr/jmp が別の差しかえバンクを指すと止まる
- .zp .ram .wram .segend  変数の置き場。`名前: .res 2`
- .byte .word .text .res .align .incbin .include .assert、.macro/.endm、.if/.else/.endif、.for i,0,8/.endfor
- 式は Python。`$1f` `%0101` `'A'`、頭の `<` `>` は下位・上位バイト、`bank(名前)` はバンク番号、`pc` はいまの番地
"""
import math, re, sys
from pathlib import Path

_OP = """adc imm69 zp65 zpx75 abs6d absx7d absy79 indx61 indy71|and imm29 zp25 zpx35 abs2d absx3d absy39 indx21 indy31|asl acc0a zp06 zpx16 abs0e absx1e
bcc rel90|bcs relb0|beq relf0|bmi rel30|bne reld0|bpl rel10|bvc rel50|bvs rel70|bit zp24 abs2c|brk imp00|clc imp18|cld impd8|cli imp58|clv impb8
cmp immc9 zpc5 zpxd5 abscd absxdd absyd9 indxc1 indyd1|cpx imme0 zpe4 absec|cpy immc0 zpc4 abscc|dec zpc6 zpxd6 absce absxde|dex impca|dey imp88
eor imm49 zp45 zpx55 abs4d absx5d absy59 indx41 indy51|inc zpe6 zpxf6 absee absxfe|inx impe8|iny impc8|jmp abs4c ind6c|jsr abs20
lda imma9 zpa5 zpxb5 absad absxbd absyb9 indxa1 indyb1|ldx imma2 zpa6 zpyb6 absae absybe|ldy imma0 zpa4 zpxb4 absac absxbc|lsr acc4a zp46 zpx56 abs4e absx5e
nop impea|ora imm09 zp05 zpx15 abs0d absx1d absy19 indx01 indy11|pha imp48|php imp08|pla imp68|plp imp28|rol acc2a zp26 zpx36 abs2e absx3e|ror acc6a zp66 zpx76 abs6e absx7e
rti imp40|rts imp60|sbc imme9 zpe5 zpxf5 absed absxfd absyf9 indxe1 indyf1|sec imp38|sed impf8|sei imp78|sta zp85 zpx95 abs8d absx9d absy99 indx81 indy91
stx zp86 zpy96 abs8e|sty zp84 zpx94 abs8c|tax impaa|tay impa8|tsx impba|txa imp8a|txs imp9a|tya imp98"""
OPS = {}
for _l in _OP.replace('\n', '|').split('|'):
    _w = _l.split(); OPS[_w[0]] = {t[:-2]: int(t[-2:], 16) for t in _w[1:]}
SIZE = dict(imp=1, acc=1, imm=2, zp=2, zpx=2, zpy=2, indx=2, indy=2, rel=2, abs=3, absx=3, absy=3, ind=3)
CC = dict(eq='beq', ne='bne', cs='bcs', cc='bcc', mi='bmi', pl='bpl', vs='bvs', vc='bvc', ge='bcs', lt='bcc')
INV = dict(beq='bne', bne='beq', bcs='bcc', bcc='bcs', bmi='bpl', bpl='bmi', bvs='bvc', bvc='bvs')


class AsmError(Exception): pass


class Asm:
    def __init__(self, charmap=None, defs=None, base='.'):
        self.st = []; self.mac = {}; self.sym = {}; self.lbank = {}; self.cm = charmap or {}; self.base = Path(base); self.consts = dict(defs or {})
        self.n = 0; self.blk = []; self.glob = ''; self.seg = {}; self.code = {}; self.files = []; self.cur = None

    # ---- 読む ----
    def file(self, p):
        p = self.base / p; self.files.append(str(p)); self.lines([(r, f'{p.name}:{i + 1}') for i, r in enumerate(p.read_text().split('\n'))])

    def text(self, s, name='text'): self.lines([(r, f'{name}:{i + 1}') for i, r in enumerate(s.split('\n'))])

    def _err(self, w, m): raise AsmError(f'{w}: {m}')

    @staticmethod
    def _strip(r):
        o = []; q = None
        for i, c in enumerate(r):
            if q: q = None if c == q else q
            elif c == '"' or (c == "'" and re.match(r"'.'", r[i:i + 3])): q = c
            elif c == ';': break
            o.append(c)
        return ''.join(o).rstrip()

    @staticmethod
    def _split(s, sep):
        out = ['']; q = None; d = 0; i = 0
        while i < len(s):
            c = s[i]
            if q: q = None if c == q else q
            elif c == '"' or (c == "'" and re.match(r"'.'", s[i:i + 3])): q = c
            elif c in '([': d += 1
            elif c in ')]': d -= 1
            elif d == 0 and s.startswith(sep, i): out.append(''); i += len(sep); continue
            out[-1] += c; i += 1
        return out

    def lines(self, L):
        i = 0
        while i < len(L):
            r, w = L[i]; i += 1; r = self._strip(r); s = r.strip()
            if not s: continue
            m = re.match(r'\.(macro|for|if)\b\s*(.*)', s)
            if m:
                k, a = m[1], m[2]; e = {'macro': 'endm', 'for': 'endfor', 'if': 'endif'}[k]; d = 1; body = []; alt = None
                while True:
                    if i >= len(L): self._err(w, f'.{k} が閉じていない')
                    b = self._strip(L[i][0]).strip(); q = L[i]; i += 1
                    if re.match(rf'\.{k}\b', b): d += 1
                    if re.match(rf'\.{e}\b', b):
                        d -= 1
                        if d == 0: break
                    if k == 'if' and d == 1 and re.match(r'\.else\b', b): alt = []; continue
                    (body if alt is None else alt).append(q)
                if k == 'macro':
                    n, *p = a.split(None, 1); self.mac[n] = ([v.strip() for v in p[0].split(',')] if p else [], body)
                elif k == 'for':
                    v, lo, hi = [t.strip() for t in self._split(a, ',')]
                    for n in range(self.const(lo, w), self.const(hi, w)): self.lines([(re.sub(rf'\\{v}\b', str(n), t), u) for t, u in body])
                else: self.lines(body if self.const(a, w) else (alt or []))
                continue
            m = re.match(r'(@?[A-Za-z_]\w*):(?=\s|$)\s*(.*)', s)
            if m:
                n = m[1]
                if n[0] == '@': n = self.glob + n
                else: self.glob = n
                self.emit('label', n, w); s = m[2].strip()
                if not s: continue
                if re.match(r'\.(macro|for|if)\b', s): L = L[:i] + [(s, w)] + L[i:]; continue
            m = re.match(r'([A-Za-z_]\w*)\s*=\s*(.+)', s)
            if m and m[1] not in OPS:
                try: self.consts[m[1]] = self.const(m[2], w)
                except KeyError: self.emit('set', (m[1], self.expr(m[2], w)), w)
                continue
            for t in self._split(s, ' : '):
                t = t.strip()
                if t: self.stmt(t, w)

    def const(self, e, w):
        c = self.expr(e, w)[0]
        try: return eval(c, {'__builtins__': {}, **self._fn()}, dict(self.consts))
        except NameError as k: raise KeyError(str(k)) from None

    def _fn(self): return dict(len=len, min=min, max=max, int=int, abs=abs, round=round, sin=math.sin, cos=math.cos, pi=math.pi)

    def emit(self, k, v, w): self.st.append((k, v, w))

    def stmt(self, t, w):
        m = re.match(r'(\.?[A-Za-z_]\w*)\s*(.*)', t, re.S)
        if not m: self._err(w, f'読めない: {t}')
        o, a = m[1], m[2].strip(); lo = o.lower()
        if o in self.mac:
            ps, body = self.mac[o]; A = [v.strip()[1:-1] if len(v.strip()) > 1 and v.strip()[0] == v.strip()[-1] == '"' else v.strip() for v in self._split(a, ',')] if a else []
            if len(A) > len(ps): self._err(w, f'{o} の引数が多い')
            A += [''] * (len(ps) - len(A)); self.n += 1; tag = f'_m{self.n}'; loc = set()
            for r, _ in body: loc |= set(re.findall(r'(@\w+):', r))
            out = []
            for r, u in body:
                for p, v in zip(ps, A): r = re.sub(rf'\\{p}\b', lambda _: v, r)
                for l in loc: r = re.sub(re.escape(l) + r'\b', l + tag, r)
                out.append((r, f'{w}>{o}'))
            self.lines(out); return
        if lo == 'if':
            self.n += 1; L = f'__i{self.n}'
            for c in a.split()[:-1]: self._err(w, f'if {a}')
            self.emit('br', (INV[CC[a]], L + 'e'), w); self.blk.append(['if', L, False, w]); return
        if lo == 'else':
            b = self.blk[-1]; assert b[0] == 'if', w; self.emit('ins', ('jmp', 'abs', self.expr(b[1] + 'x', w)), w); self.emit('label', b[1] + 'e', w); b[2] = True; return
        if lo == 'end':
            if not self.blk: self._err(w, 'end が余っている')
            b = self.blk.pop()
            if b[0] != 'if': self._err(w, 'end が loop に当たっている')
            self.emit('label', b[1] + ('x' if b[2] else 'e'), w); return
        if lo == 'loop': self.n += 1; L = f'__l{self.n}'; self.emit('label', L + 's', w); self.blk.append(['loop', L, 0, w]); return
        if lo in ('until', 'forever'):
            b = self.blk.pop()
            if b[0] != 'loop': self._err(w, f'{lo} が if に当たっている')
            if lo == 'until': self.emit('br', (INV[CC[a]], b[1] + 's'), w)
            else: self.emit('ins', ('jmp', 'abs', self.expr(b[1] + 's', w)), w)
            self.emit('label', b[1] + 'x', w); return
        if lo in ('break', 'continue'):
            b = next(x for x in reversed(self.blk) if x[0] == 'loop'); L = b[1] + ('x' if lo == 'break' else 's')
            if a: self.emit('br', (CC[a], L), w)
            else: self.emit('ins', ('jmp', 'abs', self.expr(L, w)), w)
            return
        if lo in OPS: return self.ins(lo, a, w)
        if lo[0] != '.': self._err(w, f'知らない命令 {o}')
        d = lo[1:]
        if d in ('byte', 'word', 'lo', 'hi'):
            out = []
            for v in self._split(a, ','):
                v = v.strip()
                if v and v[0] == '"': out += [self.expr(str(x), w) for x in self.enc(v[1:-1], w)]
                elif v: out.append(self.expr(v, w))
            self.emit(d, out, w)
        elif d == 'text':
            m = re.match(r'"(.*)"', a); self.emit('byte', [self.expr(str(x), w) for x in self.enc(m[1], w)], w)
        elif d == 'include': self.file(a.strip('"'))
        elif d == 'incbin':
            v = self._split(a, ','); self.emit('raw', (self.base / v[0].strip().strip('"')).read_bytes(), w)
        elif d == 'res': self.emit('res', [self.expr(v, w) for v in self._split(a, ',')], w)
        elif d == 'align': self.emit('align', self.expr(a, w), w)
        elif d == 'bank':
            v = [self.const(x, w) for x in self._split(a, ',')]; self.emit('bank', (v[0], v[1] if len(v) > 1 else None), w)
        elif d in ('zp', 'ram', 'wram', 'segend'): self.emit('seg', (d, self.const(a, w) if a else None), w)
        elif d == 'assert': v = self._split(a, ','); self.emit('assert', (self.expr(v[0], w), v[1] if len(v) > 1 else a), w)
        elif d == 'code': self.emit('code', None, w)
        else: self._err(w, f'知らない指定 {o}')

    def enc(self, s, w):
        try: return [self.cm[c] for c in s]
        except KeyError as e: self._err(w, f'文字の表にない字 {e}')

    def ins(self, o, a, w):
        M = OPS[o]
        if 'rel' in M:
            n = self.glob + a if a[0] == '@' else a; self.emit('br', (o, n), w); return
        if a == '' or a.lower() == 'a':
            m = 'acc' if 'acc' in M else 'imp'
            if m not in M: self._err(w, f'{o} に引数がない')
            self.emit('ins', (o, m, None), w); return
        if a[0] == '#': m, e = 'imm', a[1:]
        else:
            q = re.match(r'\((.*),\s*[xX]\)$', a); r = re.match(r'\((.*)\)\s*,\s*[yY]$', a); s = re.match(r'(.*),\s*([xXyY])$', a)
            if q: m, e = 'indx', q[1]
            elif r: m, e = 'indy', r[1]
            elif s: m, e = 'abs' + s[2].lower(), s[1]
            elif o == 'jmp' and a[0] == '(' and a[-1] == ')': m, e = 'ind', a[1:-1]
            else: m, e = 'abs', a
        if m not in M and not (m[:3] == 'abs' and 'zp' + m[3:] in M): self._err(w, f'{o} に {m} はない')
        self.emit('ins', (o, m, self.expr(e, w)), w)

    # ---- 式 ----
    def expr(self, s, w):
        s = s.strip(); pre = ''
        if s and s[0] in '<>': pre = s[0]; s = s[1:]
        s = re.sub(r"'(.)'", lambda m: str(self.cm.get(m[1], ord(m[1]))), s)
        s = re.sub(r'\$([0-9A-Fa-f]+)', r'0x\1', s); s = re.sub(r'(?<![\w)\s])\s*%([01]+)\b', r'0b\1', s) if not re.match(r'\s*%[01]+', s) else re.sub(r'^\s*%([01]+)\b', r'0b\1', s)
        s = re.sub(r'(?<![\w@])@(\w+)', lambda m: '_L_' + re.sub(r'\W', '_', self.glob) + '__' + m[1], s)
        s = re.sub(r'\bbank\(\s*(\w+)\s*\)', r'_bk_\1', s)
        if pre: s = f'({s})&255' if pre == '<' else f'(({s})>>8)&255'
        try: return (compile(s, w, 'eval'), s)
        except SyntaxError: self._err(w, f'式が読めない: {s}')

    @staticmethod
    def mang(n):
        if '@' in n: g, l = n.split('@', 1); return f'_L_{g}__{l}'
        return n

    # ---- 組む ----
    def build(self, passes=40):
        if self.blk: self._err(self.blk[-1][3], 'if / loop が閉じていない')
        long = set(); zpm = {}; sym = dict(self.consts); fn = {'__builtins__': {}, **self._fn()}; prev = None
        class S(dict):
            def __missing__(s, k):
                if k.startswith('_bk_'): return self.lbank.get(k[4:], 0) or 0
                raise KeyError(k)
        for ps in range(passes):
            final = prev is not None and prev == (sym, len(long)); prev = (dict(sym), len(long)); env = S(sym); bk = {}; seg = {'zp': [0, 0x100], 'ram': [0x300, 0x800], 'wram': [0x6000, 0x8000]}
            org = {}; cur = None; insg = None; out = {}; new = dict(self.consts); full = {}
            def ev(e, w, d=0xffff):
                env['pc'] = pc()
                try: return eval(e[0], fn, env)
                except (KeyError, NameError) as k:
                    if final or ps > 6: self._err(w, f'知らない名前 {k}（{e[1]}）')
                    return d
            def pc():
                if insg: return seg[insg][0]
                return org[cur] + len(out[cur]) if cur is not None else 0
            for idx, (k, v, w) in enumerate(self.st):
                if k == 'label':
                    n = self.mang(v)
                    if n in new and n not in self.consts and not n.startswith('__'): self._err(w, f'{v} が2回ある')
                    new[n] = env[n] = pc(); self.lbank[n] = None if insg else cur
                elif k == 'ins':
                    o, m, e = v
                    if insg: self._err(w, '変数の置き場に命令')
                    b = out[cur]
                    if e is None: b.append(OPS[o][m]); continue
                    x = ev(e, w)
                    if m == 'imm':
                        if final and not -128 <= x <= 255: self._err(w, f'#{x} が1バイトに入らない（{e[1]}）')
                        b += bytes((OPS[o][m], x & 255)); continue
                    if m in ('indx', 'indy'):
                        if final and not 0 <= x <= 255: self._err(w, f'({x:x}) がゼロページにない（{e[1]}）')
                        b += bytes((OPS[o][m], x & 255)); continue
                    z = 'zp' + m[3:] if m[:3] == 'abs' else None
                    if z in OPS[o] and 0 <= x < 256 and (ps == 0 or zpm.get(idx, 1)): zpm[idx] = 1; b += bytes((OPS[o][z], x)); continue
                    if zpm.get(idx): zpm[idx] = 0
                    if m not in OPS[o]: self._err(w, f'{o} {x:x} はゼロページでないと使えない（{e[1]}）')
                    if final and not 0 <= x <= 0xffff: self._err(w, f'番地 {x:x}')
                    if final and o in ('jsr', 'jmp') and m == 'abs' and 0x8000 <= x < 0xc000:
                        t = self.lbank.get(e[1])
                        if t is not None and t != cur: self._err(w, f'{o} {e[1]} は別のバンク {t}（いま {cur}）。farcall を使う')
                    b += bytes((OPS[o][m], x & 255, x >> 8 & 255))
                elif k == 'br':
                    o, n = v; n = self.mang(n); t = env.get(n, None)
                    if t is None:
                        if final: self._err(w, f'知らない行き先 {n}')
                        t = pc() + 2
                    b = out[cur]; d = t - (pc() + 2)
                    if idx not in long and not -128 <= d <= 127: long.add(idx)
                    if idx in long: b += bytes((OPS[INV[o]]['rel'], 3, 0x4c, t & 255, t >> 8 & 255))
                    else: b += bytes((OPS[o]['rel'], d & 255))
                elif k in ('byte', 'lo', 'hi'):
                    for e in v:
                        x = ev(e, w, 0)
                        if k == 'lo': x &= 255
                        elif k == 'hi': x = x >> 8 & 255
                        if final and not -128 <= x <= 255: self._err(w, f'.byte {x}（{e[1]}）')
                        out[cur].append(x & 255)
                elif k == 'word':
                    for e in v: x = ev(e, w, 0); out[cur] += bytes((x & 255, x >> 8 & 255))
                elif k == 'raw': out[cur] += v
                elif k == 'res':
                    n = ev(v[0], w, 0)
                    if insg:
                        seg[insg][0] += n
                        if seg[insg][0] > seg[insg][1]: self._err(w, f'{insg} があふれた（{seg[insg][0]:x}）')
                    else: out[cur] += bytes([ev(v[1], w, 0) & 255 if len(v) > 1 else 0]) * n
                elif k == 'align':
                    n = ev(v, w, 1)
                    if insg: seg[insg][0] = -(-seg[insg][0] // n) * n
                    else:
                        while pc() % n: out[cur].append(0xff)
                elif k == 'bank':
                    insg = None; cur = v[0]
                    if cur not in org: org[cur] = v[1] if v[1] is not None else 0x8000; out[cur] = bytearray()
                elif k == 'seg':
                    insg = None if v[0] == 'segend' else v[0]
                    if v[1] is not None: seg[insg][0] = v[1]
                elif k == 'set': new[v[0]] = env[v[0]] = ev(v[1], w)
                elif k == 'assert':
                    if final and not ev(v[0], w): self._err(w, f'assert {v[1]}')
            for b, d in out.items():
                if len(d) > 0x2000 and (final or ps > 8): self._err(f'bank {b}', f'{len(d)} バイト。8192 を {len(d) - 8192} 超えた')
            sym = new
            if final: break
        else: raise AsmError('番地が決まらない')
        self.sym = {k: v for k, v in sym.items() if not k.startswith('__')}; self.used = {b: len(d) for b, d in out.items()}; self.segs = {k: v[0] for k, v in seg.items()}; self.org = org
        return {b: bytes(d) for b, d in out.items()}, self.sym


if __name__ == '__main__':
    a = Asm(charmap={chr(i): i for i in range(32, 127)})
    a.text("""
.zp
foo: .res 2
tab: .res 1
.segend
.bank 0,$8000
.macro add16 d,v
 clc : lda \\d : adc #<(\\v) : sta \\d
 bcc @s
 inc \\d+1
@s:
.endm
start: ldx #0
 loop : lda msg,x : break eq : sta $200,x : inx : until eq
 add16 foo,300
 add16 foo,3
 lda foo : if ne : lda #>start : else : lda #%101 : end
 lda (foo),y : jmp (foo)
@w: bit $2002 : bpl @w
 beq far
 lda #bank(start) : sta foo,x : ldx foo,y
 .res 200
far: rts
msg: .byte "HI",0,$ff,-1
 .word start,msg-start
""")
    b, s = a.build(); print(b[0][:60].hex(' ')); print(s); assert b[0][:2] == b'\xa2\x00'
