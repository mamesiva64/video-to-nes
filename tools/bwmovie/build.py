"""再生プログラムを組んで player.json（変換器が読む）にし、変換器のページ bwmovie.html を1枚にまとめる。
  python3 build.py [ページの置き場所.html]"""
import base64, json, subprocess, sys
from pathlib import Path
D = Path(__file__).resolve().parent; sys.path.insert(0, str(D.parent)); import asm

def player(src, out, kit):
    a = asm.Asm(base=D); a.file(src); banks, sym = a.build(); b64 = lambda b: base64.b64encode(bytes(b)).decode()
    want = [k for k in sym if k.startswith('cfg') or k in ('slips', 'shown', 'fin', 'tk', 'pcs', 'pcc')]
    (D / out).write_text(json.dumps(dict(banks={k: b64(v) for k, v in banks.items()}, sym={k: sym[k] for k in want}, drums=kit)))
    print(src, 'バンク', {k: len(v) for k, v in banks.items()}, {k: hex(sym[k]) for k in ('slips', 'shown', 'fin')})

def main():
    kit = json.loads(subprocess.run(['node', '-e', f"const D=require({json.dumps(str(D / 'drums.js'))});console.log(JSON.stringify(Object.entries(D.S).map(([k,v])=>[k,v.lev,v.b.toString('base64')])))"], check=True, capture_output=True, text=True).stdout)
    player('player.s', 'player.json', kit); player('player3.s', 'player3.json', kit)
    if (D / 'page.html').exists():
        t = (D / 'page.html').read_text(); js = lambda p: p.read_text().replace('</script', '<\\/script')
        for k, v in (('/*NES*/', js(D.parent / 'nes.js')), ('/*CORE*/', js(D / 'core.js') + js(D / 'mmc3.js')), ('/*COLOR*/', js(D / 'color.js')), ('/*MIDI*/', js(D / 'midi.js')), ('/*PCM*/', js(D / 'pcm.js')), ('/*EMU*/', js(D / 'emu.js')), ('/*PLAYER*/null', (D / 'player.json').read_text()), ('/*PLAYER3*/null', (D / 'player3.json').read_text()), ('/*SAMPLE*/null', (D / 'sample.json').read_text())): assert k in t, k; t = t.replace(k, v, 1)
        o = Path(sys.argv[1]) if len(sys.argv) > 1 and __name__ == '__main__' else D / 'bwmovie.html'; o.write_text(t); print(o.name, len(t) // 1024, 'KB')

def play(rom, out, title, note, link=''):
    """できた ROM を、開くだけで見られる1枚のページにする"""
    import gzip
    t = (D / 'play.html').read_text(); js = lambda p: p.read_text().replace('</script', '<\\/script')
    for k, v in (('/*TITLE*/', title), ('/*FILE*/', Path(rom).name), ('/*NOTE*/', note), ('/*LINK*/', link), ('/*NES*/', js(D.parent / 'nes.js')), ('/*EMU*/', js(D / 'emu.js')), ('/*ROM*/', base64.b64encode(gzip.compress(Path(rom).read_bytes(), 9, mtime=0)).decode())): assert k in t, k; t = t.replace(k, v, 1)
    Path(out).write_text(t); print(Path(out).name, len(t) // 1024, 'KB')
if __name__ == '__main__': main()
