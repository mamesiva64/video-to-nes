/* nes.js — NTSC NES (2A03 / 2C02) + MMC5 (and MMC3) emulator, one file, no dependencies.
 *
 *   const NES = require('./nes.js');            // node; in a browser: <script src="nes.js"> gives a global NES
 *   const nes = new NES(romBytes, {sampleRate:48000, seed:1, strict:true});
 *   nes.pad[0] = 8; nes.frame(); nes.rgba(uint32_256x240); nes.takeAudio();
 *
 * Written from the nesdev wiki and forum measurements (no emulator source was used).
 * The CPU drives everything one bus cycle at a time.  The PPU and APU are run lazily: they catch up to the exact dot /
 * cycle whenever the CPU touches them or when something they do can be seen by the CPU (NMI, IRQ, DMA).
 *
 * Clocks: this.cyc counts CPU cycles, this.pclk counts PPU dots that are finished.  3 dots per cycle.  Both are moved
 * back towards 0 after every frame so they stay small integers.
 *
 * Options: sampleRate, seed, strict
 *   align        0..2   CPU/PPU phase at power-on, in dots (real consoles power up in a random one)
 *   apuAlign     0..1   get/put (APU) phase at power-on (random on real consoles)
 *   mmc5IrqDot   4..    dot at which /IRQ drops on the target line. 4 = wiki. Raise it to test how much slack a split has
 *   splitMode    'SL'   ('CL' = Nintendo's own boards: fine Y of the vertical split comes from the PPU, not from $5201)
 *   chrHi        true   false ignores $5130 (upper CHR bank bits), split true: false ignores $5200 (vertical split).
 *                       For testing ROMs that must survive incomplete MMC5 clones
 *   audio        true   false skips sound synthesis (CPU-visible APU state stays exact)
 *   expGain      1      volume of the MMC5 channels
 *   warmup       true   $2000/1/5/6 ignore writes until the first pre-render line after power-on
 *
 * Tools: nes.warnings (see warn()), nes.onExec = pc => {}, nes.regLog = [] (then every write to $2000-$2006, $4014 and the
 * MMC5 registers is logged as {frame, line, dot, pc, addr, val}), nes.slowOnly = true (reference mode for the tests).
 * "dot" is always the first dot that already sees the write.  A store whose last cycle is the k-th cycle after nes.dot was D
 * lands on dot D + 3k.  frame() stops at the first instruction boundary after line 241 dot 1.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NES = factory();
})(typeof self !== 'undefined' ? self : this, function () {
'use strict';

const PALETTE = ('626262 001fb2 2404c8 5200b2 730076 800024 730b00 522800 244400 005700 005c00 005324 003c76 000000 000000 000000 ' +
  'ababab 0d57ff 4b30ff 8a13ff bc08d6 d21269 c72e00 9d5400 607b00 209800 00a300 009942 007db4 000000 000000 000000 ' +
  'ffffff 53aeff 9085ff d365ff ff57ff ff5dcf ff7757 fa9e00 bdc700 7ae700 43f611 26ef7e 2cd5f6 4e4e4e 000000 000000 ' +
  'ffffff b6e1ff ced1ff e9c3ff ffbcff ffbdf4 ffc6c3 ffd59a e9e681 cef481 b6fb9a a9fac3 a9f0f4 b8b8b8 000000 000000')
  .split(' ').map(c => '#' + c);   // same table as NES in tools/hw.py

const CPU_HZ = 1789772.7272727273;
const INF = 0x3fffffff;
const LEN = new Uint8Array([10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14, 12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30]);
const DUTY = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
const NOISE_PER = new Int32Array([4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068]);
const DMC_PER = new Int32Array([428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54]);
const TRI = new Uint8Array([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
const PULSE_MIX = new Float64Array(31);
for (let i = 1; i < 31; i++) PULSE_MIX[i] = 95.88 / (8128 / i + 100);
const TND_MIX = new Float32Array(16 * 16 * 128);
for (let t = 0; t < 16; t++) for (let n = 0; n < 16; n++) for (let d = 0; d < 128; d++) {
  const s = t / 8227 + n / 12241 + d / 22638;
  TND_MIX[t << 11 | n << 7 | d] = s ? 159.79 / (1 / s + 100) : 0;
}
const PCM_STEP = (159.79 / (22638 / 127 + 100)) / 127;   // MMC5 DAC: same level as the APU's DMC for the same value, linear

// one bit plane byte -> eight nibbles holding 0/1, leftmost pixel in the top nibble
const SPREAD = new Int32Array(256), REV = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let w = 0, r = 0;
  for (let b = 0; b < 8; b++) if (i >> b & 1) { w |= 1 << (b * 4); r |= 128 >> b; }
  SPREAD[i] = w; REV[i] = r;
}

// band-limited impulse, 32 taps x 256 phases
const TAPS = 32, PHASES = 256;
const KERNEL = new Float32Array(TAPS * PHASES);
(function () {
  const fc = 0.44;
  for (let p = 0; p < PHASES; p++) {
    let sum = 0; const c = TAPS / 2 - 1 + p / PHASES;
    for (let i = 0; i < TAPS; i++) {
      const x = i - c, w = Math.abs(x) <= TAPS / 2 ? 0.42 + 0.5 * Math.cos(2 * Math.PI * x / TAPS) + 0.08 * Math.cos(4 * Math.PI * x / TAPS) : 0;
      const s = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      KERNEL[p * TAPS + i] = s * w; sum += s * w;
    }
    for (let i = 0; i < TAPS; i++) KERNEL[p * TAPS + i] /= sum;
  }
})();
const ACC_LEN = 16384;

// where inside a CPU cycle (in dots) registers are read / written and the interrupt lines are sampled
const OFF_RD = 2, OFF_WR = 3, OFF_INT = 3, MASK_DELAY = 3, V_DELAY = 2;
// frame counter steps, in CPU cycles after the counter was reset
const FC4 = new Int32Array([7457, 14913, 22371, 29828, 29829, 29830]);
const FC5 = new Int32Array([7457, 14913, 22371, 37281, 37282]);
const NOSAVE = new Set(['mem', 'warnings', 'warnMap', 'onExec', 'regLog', 'cpu', 'ciram', 'exram', 'strict', 'slowOnly', 'audioOn']);

const hex = (v, n) => '$' + v.toString(16).toUpperCase().padStart(n, '0');

class Pulse {
  constructor(ones, mmc) {
    this.ones = ones; this.mmc = mmc;     // ones: sweep negate uses ones' complement (APU pulse 1); mmc: MMC5 channel
    this.duty = 0; this.halt = 0; this.cvol = 0; this.vol = 0; this.per = 0; this.next = 0; this.seq = 0;
    this.len = 0; this.en = 0; this.envStart = 0; this.envDiv = 0; this.envDec = 0;
    this.swEn = 0; this.swPer = 0; this.swNeg = 0; this.swShift = 0; this.swDiv = 0; this.swRel = 0;
  }
  env() {
    if (this.envStart) { this.envStart = 0; this.envDec = 15; this.envDiv = this.vol; }
    else if (this.envDiv === 0) { this.envDiv = this.vol; if (this.envDec) this.envDec--; else if (this.halt) this.envDec = 15; }
    else this.envDiv--;
  }
  target() {
    const c = this.per >> this.swShift;
    return this.swNeg ? Math.max(0, this.per - c - this.ones) : this.per + c;
  }
  sweep() {
    if (this.swDiv === 0 && this.swEn && this.swShift && this.per >= 8) { const t = this.target(); if (t <= 0x7ff) this.per = t; }
    if (this.swDiv === 0 || this.swRel) { this.swDiv = this.swPer; this.swRel = 0; } else this.swDiv--;
  }
  level() {    // volume that comes out while the duty bit is 1
    if (this.len === 0) return 0;
    if (this.mmc === 0 && (this.per < 8 || this.target() > 0x7ff)) return 0;
    return this.cvol ? this.vol : this.envDec;
  }
}

class NES {
  constructor(rom, opts) {
    opts = opts || {};
    if (!(rom instanceof Uint8Array)) rom = new Uint8Array(rom);
    if (rom[0] !== 0x4e || rom[1] !== 0x45 || rom[2] !== 0x53 || rom[3] !== 0x1a) throw new Error('not an iNES file');
    this.sampleRate = opts.sampleRate || 48000;
    this.seed = opts.seed === undefined ? 1 : opts.seed | 0;
    this.strict = opts.strict !== false;
    this.align = (opts.align | 0) % 3;
    this.apuAlign = (opts.apuAlign | 0) & 1;
    this.mmcIrqDelay = Math.max(0, (opts.mmc5IrqDot === undefined ? 4 : opts.mmc5IrqDot) - 4);
    this.splitCL = opts.splitMode === 'CL'; this.hasHi = opts.chrHi !== false; this.hasSplit = opts.split !== false;
    this.audioOn = opts.audio !== false;
    this.expGain = opts.expGain === undefined ? 1 : opts.expGain;
    this.warmup = opts.warmup !== false;

    // ---- header
    const nes2 = (rom[7] & 0x0c) === 0x08;
    this.mapper = rom[6] >> 4 | rom[7] & 0xf0;
    let prg = rom[4], chr = rom[5];
    if (nes2) { this.mapper |= (rom[8] & 15) << 8; prg |= (rom[9] & 15) << 8; chr |= (rom[9] >> 4) << 8; }
    if ([0, 1, 2, 3, 4, 5].indexOf(this.mapper) < 0) throw new Error('mapper ' + this.mapper + ' is not supported');
    let wram;
    if (nes2) { const sz = n => n ? 64 << n : 0; wram = sz(rom[10] & 15) + sz(rom[10] >> 4); }
    else wram = this.mapper === 5 ? 65536 : 8192;
    let o = 16 + (rom[6] & 4 ? 512 : 0);
    this.prgSize = prg * 16384; const chrSize = chr * 8192;
    if (rom.length < o + prg * 16384 + chrSize) throw new Error('ROM file is shorter than its header says');
    if (!this.prgSize) throw new Error('no PRG ROM');
    const prgLen = this.prgSize; let pp = 16384; while (pp < prgLen) pp <<= 1; this.prgSize = pp;    // odd sizes are padded with copies of the last 16K
    this.wramSize = wram;
    // PRG ROM and PRG RAM sit in one array so a CPU page is just an offset
    this.mem = new Uint8Array(this.prgSize + wram + 1);
    this.mem.set(rom.subarray(o, o + prgLen)); for (let i = prgLen; i < pp; i += 16384) this.mem.copyWithin(i, prgLen - 16384, prgLen); o += prgLen;
    this.wram = this.mem.subarray(this.prgSize, this.prgSize + wram);
    this.wramInit = new Uint8Array(wram);
    this.chrRam = chrSize === 0;
    let cs = chrSize || (nes2 && rom[11] & 15 ? 64 << (rom[11] & 15) : 8192), cp = 1;
    while (cp < cs) cp <<= 1;
    this.chr = new Uint8Array(cp); this.chrMask = cp - 1;
    if (chrSize) { for (let i = 0; i < cp; i += cs) this.chr.set(rom.subarray(o, o + Math.min(cs, cp - i)), i); }
    this.hdrVert = rom[6] & 1;

    // ---- memories
    this.ram = new Uint8Array(2048); this.ramInit = new Uint8Array(2048);
    this.vram = new Uint8Array(0x1400);             // CIRAM 0, CIRAM 1, ExRAM, fill page, all-zero page
    this.ciram = this.vram.subarray(0, 0x800); this.exram = this.vram.subarray(0x800, 0xc00); this.exInit = new Uint8Array(1024);
    this.oam = new Uint8Array(256); this.palram = new Uint8Array(32); this.palOut = new Uint16Array(32);
    this.sec = new Uint8Array(32); this.line = new Uint8Array(264); this.spr = new Uint8Array(264);
    this.fb = new Uint16Array(256 * 240);
    this.pad = [0, 0];

    // ---- CPU
    this.a = 0; this.x = 0; this.y = 0; this.s = 0; this.pc = 0;
    this.fc = 0; this.fz = 0; this.fn = 0; this.fv = 0; this.fd = 0; this.fi = 1; this.ip = 1;
    this.cyc = 0; this.cycBase = 0; this.opPc = 0; this.bus = 0; this.quiet = 0; this.jam = 0;
    this.nmiLine = 0; this.nmiPrev = 0; this.nmiPend = 0; this.irqLine = 0; this.pollA = 0; this.pollB = 0;
    this.nmiActive = 0; this.nmiS = 0;
    this.syncAt = 0; this.frameDone = 0; this.frameCount = 0;
    this.prgOff = new Int32Array(8); this.prgRam = new Uint8Array(8); this.prgHook = 0;

    // ---- DMA
    this.dmaAt = INF; this.oamAt = INF; this.oamPage = 0; this.dmcDmaAt = INF; this.dmcAbort = 0;

    // ---- PPU
    this.pclk = 0; this.sl = 0; this.dt = 0; this.odd = 0; this.v = 0; this.t = 0; this.fx = 0; this.w = 0;
    this.mask = 0; this.ren = 0; this.bgOn = 0; this.sprOn = 0; this.bgL = 0; this.sprL = 0; this.maskNext = 0;
    this.pend = 0; this.maskAt = 0; this.vAt = 0; this.vNext = 0;
    this.nmiEn = 0; this.vinc = 1; this.sprTab = 0; this.bgTab = 0; this.big = 0; this.ctrl = 0;
    this.vbl = 0; this.vblSup = 0; this.hit = 0; this.ovf = 0; this.ovfDot = 0;
    this.oamAddr = 0; this.rbuf = 0; this.ioLatch = 0; this.ioTime = new Int32Array(8); this.ready = 0;
    this.cur = 0; this.nxt = 0; this.ntB = 0; this.atB = 0; this.ptL = 0; this.ptH = 0; this.addrLo = 0;
    this.sprCnt = 0; this.spr0 = 0; this.sprAny = 0; this.evalDone = 0; this.colX = 0;
    this.chrA = new Int32Array(8); this.chrB = new Int32Array(8); this.ntOff = new Int32Array(4);
    this.lastR7 = -9;

    // ---- MMC5
    this.m = new Uint8Array(0x400);                 // raw register values, index = address - $5000
    this.mW = new Uint8Array(0x400);                // 1 = written since power-on
    this.creg = new Int32Array(12);                 // the ten-bit CHR bank registers $5120-$512B
    this.exMode = 0; this.inFrame = 0; this.mmcCnt = 0; this.mmcLast = -1; this.mmcSc = 0; this.mmcCmp = 0;
    this.mmcPend = 0; this.mmcEn = 0; this.mmcLineAt = 0; this.mmcBig = 0; this.mmcSub = 0; this.lastSet = 0;
    this.splitOn = 0; this.splitR = 0; this.splitT = 0; this.splitY = 0; this.sub = 0; this.ext = 0; this.pcmIrq = 0;
    this.tail = 0; this.finewarn = 0;

    // ---- mapper 1-3
    this.m1sh = 0x10; this.m1ctl = 0x0c; this.m1c0 = 0; this.m1c1 = 0; this.m1p = 0; this.bank = 0; this.m1last = -9;
    // ---- mapper 4 (MMC3, Sharp behaviour: an IRQ whenever a clock leaves the counter at 0)
    this.m3r = new Uint8Array(8); this.m3sel = 0; this.m3nt = 0; this.m3lat = 0; this.m3cnt = 0; this.m3rel = 0; this.m3a12 = 0;

    // ---- APU
    this.p0 = new Pulse(1, 0); this.p1 = new Pulse(0, 0); this.p2 = new Pulse(0, 1); this.p3 = new Pulse(0, 1);
    this.apuCyc = 0; this.apuAt = INF; this.fcMode = 0; this.fcInh = 0; this.fcStep = 0; this.fcNext = 0; this.fcBase = 0; this.fcReset = INF; this.fcResetMode = 0; this.fcLast = 0;
    this.fcIrq = 0; this.fcIrqC = 0; this.lenClk = -9; this.lenPre = 0;
    this.trPer = 0; this.trNext = 0; this.trSeq = 0; this.trLen = 0; this.trEn = 0; this.trLin = 0; this.trRel = 0; this.trLoad = 0; this.trCtl = 0;
    this.noP = 4; this.noNext = 0; this.noLfsr = 1; this.noMode = 0;
    this.noi = new Pulse(0, 1);                     // only envelope and length are used
    this.dmPer = 428; this.dmNext = 0; this.dmBits = 8; this.dmSh = 0; this.dmSil = 1; this.dmFull = 0; this.dmBuf = 0; this.dmOut = 0;
    this.dmLoop = 0; this.dmIrqEn = 0; this.dmIrq = 0; this.dmAddr = 0; this.dmLen = 1; this.dmCurAddr = 0xc000; this.dmLeft = 0;
    this.mmcAud = 7424; this.pcm = 0;
    this.ratio = this.sampleRate / CPU_HZ; this.sPos = 0; this.mixLast = 0; this.integ = 0; this.hp = 0; this.hpIn = 0; this.lp = 0;
    this.acc = new Float32Array(ACC_LEN);
    this.hpK = Math.exp(-2 * Math.PI * (opts.highpass || 90) / this.sampleRate);
    this.lpK = 1 - Math.exp(-2 * Math.PI * (opts.lowpass || 14000) / this.sampleRate);

    // ---- pads
    this.strobe = 0; this.sh0 = 0; this.sh1 = 0; this.joyC0 = -9; this.joyC1 = -9; this.joyD0 = 0; this.joyD1 = 0;

    // ---- tooling
    this.warnings = []; this.warnMap = new Map(); this.onExec = null; this.regLog = null; this.slowOnly = false;
    const self = this;
    this.cpu = {
      get a() { return self.a; }, set a(v) { self.a = v & 255; }, get x() { return self.x; }, set x(v) { self.x = v & 255; },
      get y() { return self.y; }, set y(v) { self.y = v & 255; }, get s() { return self.s; }, set s(v) { self.s = v & 255; },
      get p() { return self.getP(0); }, set p(v) { self.setP(v); self.ip = self.fi; },
      get pc() { return self.pc; }, set pc(v) { self.pc = v & 0xffff; }, get cycles() { return self.cycBase + self.cyc; }
    };
    this.power();
  }

  // ------------------------------------------------------------------ power, frame, snapshots
  power() {
    let r = (this.seed * 0x9e3779b1 ^ 0x5bd1e995) | 0 || 1;
    const rnd = () => { r ^= r << 13; r ^= r >>> 17; r ^= r << 5; return r >>> 11 & 255; };
    const fill = a => { for (let i = 0; i < a.length; i++) a[i] = rnd(); };
    fill(this.ram); fill(this.wram); fill(this.ciram); fill(this.exram); fill(this.oam); fill(this.palram);
    for (let i = 0; i < 32; i++) this.palram[i] &= 63;
    for (let i = 16; i < 32; i += 4) this.palram[i] = this.palram[i - 16];
    this.ramInit.fill(0); this.wramInit.fill(0); this.exInit.fill(0); this.vram.fill(0, 0xc00);
    if (this.chrRam) fill(this.chr);
    this.fb.fill(0x0f); this.line.fill(0); this.spr.fill(0); this.sec.fill(255); this.acc.fill(0);
    this.warnings = []; this.warnMap = new Map();
    this.a = this.x = this.y = this.s = 0; this.setP(0x34); this.ip = 1; this.jam = 0;
    this.cyc = 0; this.cycBase = 0; this.bus = 0; this.nmiLine = this.nmiPrev = this.nmiPend = this.irqLine = this.pollA = this.pollB = 0; this.nmiActive = 0;
    this.frameCount = 0; this.dmaAt = this.oamAt = this.dmcDmaAt = INF; this.dmcAbort = 0;
    this.pclk = 0; this.sl = 0; this.dt = 0; this.odd = 0; this.v = this.t = this.fx = this.w = 0;
    this.pend = 0; this.mask = 0; this.maskNext = 0; this.applyMask(0); this.setCtrl(0); this.vbl = this.vblSup = this.hit = this.ovf = this.ovfDot = 0;
    this.oamAddr = 0; this.rbuf = 0; this.ioLatch = 0; this.ioTime.fill(0); this.ready = this.warmup ? 0 : 1;
    this.cur = this.nxt = 0; this.sprCnt = 0; this.spr0 = 0; this.sprAny = 0; this.colX = 0; this.evalDone = 0; this.lastR7 = -9; this.palUpdate();
    // MMC5: registers with reset detection get their reset value, all others are random
    this.m.fill(0); this.mW.fill(0);
    if (this.mapper === 5) {
      for (const a of [0x101, 0x105, 0x106, 0x107, 0x113, 0x114, 0x115, 0x116, 0x202, 0x203, 0x205, 0x206]) this.m[a] = rnd();
      this.m[0x100] = 3; this.m[0x102] = 1; this.m[0x103] = 2; this.m[0x104] = 3; this.m[0x117] = 0xff;
      for (let i = 0; i < 12; i++) this.creg[i] = rnd() | (rnd() & 3) << 8;
      this.exMode = 3; this.inFrame = 0; this.mmcCnt = 0; this.mmcSc = 0; this.mmcCmp = this.m[0x203]; this.mmcPend = 0; this.mmcEn = 0;
      this.mmcBig = 1; this.mmcSub = 0; this.lastSet = 0; this.splitOn = 0; this.splitR = 0; this.splitT = 0; this.splitY = 0; this.sub = 0; this.pcmIrq = 0; this.pcm = 0xff;
      this.fillPage();
    }
    this.tail = 0; this.prgHook = 0;
    this.m1sh = 0x10; this.m1ctl = 0x0c; this.m1c0 = this.m1c1 = this.m1p = this.bank = 0; this.m1last = -9;
    if (this.mapper === 4) { for (let i = 0; i < 8; i++) this.m3r[i] = rnd(); this.m3sel = rnd(); this.m3nt = rnd() & 1; this.m3lat = rnd(); this.m3cnt = rnd(); this.m3rel = 0; this.m3a12 = 0; this.mmcPend = 0; this.mmcEn = 0; }
    this.mapAll();
    for (const p of [this.p0, this.p1, this.p2, this.p3, this.noi]) {
      p.duty = p.halt = p.cvol = p.vol = p.per = p.next = p.seq = p.len = p.en = p.envStart = p.envDiv = p.envDec = 0;
      p.swEn = p.swPer = p.swNeg = p.swShift = p.swDiv = p.swRel = 0;
    }
    this.apuCyc = 0; this.fcMode = 0; this.fcInh = 0; this.fcLast = 0; this.fcStep = 0; this.fcBase = 0; this.fcReset = INF; this.fcIrq = 0; this.fcSched(); this.lenClk = -9;
    this.trPer = this.trNext = this.trSeq = this.trLen = this.trEn = this.trLin = this.trRel = this.trLoad = this.trCtl = 0;
    this.noP = 4; this.noNext = 0; this.noLfsr = 1; this.noMode = 0;
    this.dmPer = 428; this.dmNext = 428; this.dmBits = 8; this.dmSh = 0; this.dmSil = 1; this.dmFull = 0; this.dmBuf = 0; this.dmOut = 0;
    this.dmLoop = this.dmIrqEn = this.dmIrq = 0; this.dmAddr = 0xc000; this.dmLen = 1; this.dmCurAddr = 0xc000; this.dmLeft = 0;
    this.mmcAud = 7424; this.sPos = 0; this.integ = 0; this.hp = 0; this.lp = 0;
    this.mixLast = this.mapper === 5 ? -this.pcm * PCM_STEP * this.expGain : 0;
    this.mixLast += TND_MIX[15 << 11]; this.integ = this.mixLast; this.hpIn = this.mixLast;
    this.strobe = 0; this.sh0 = this.sh1 = 0; this.joyC0 = this.joyC1 = -9;
    this.frameDone = 0; this.calcSync();
    this.bootSeq();
  }
  reset() {
    // the CPU and APU are reset; memories and the mapper keep their state (the PPU is reset too on a front-loading NES)
    this.apuRun(this.cyc);
    this.wrApu(0x4015, 0); this.wrApu(0x4017, this.fcLast);     // the last $4017 value is written again
    this.fcIrq = 0; this.dmaAt = this.oamAt = this.dmcDmaAt = INF; this.jam = 0; this.nmiPend = 0; this.nmiActive = 0;
    this.ppuRun(this.cyc * 3 + 2);
    this.setCtrl(0); this.mask = 0; this.applyMask(0); this.palUpdate(); this.w = 0; this.fx = 0; this.t = 0; this.rbuf = 0; this.ready = this.warmup ? 0 : 1; this.nmiLine = 0; this.nmiPrev = 0; this.pend = 0;
    if (this.mapper === 5) { this.mmcEn = 0; this.wrMmc(0x5104, 3); this.wrMmc(0x5117, 0xff); this.wrMmc(0x5100, 3); this.wrMmc(0x5102, 1); this.wrMmc(0x5103, 2); this.wrMmc(0x5130, 0); this.wrMmc(0x5200, 0); this.wrMmc(0x5010, 0); }
    this.updIrq(); this.calcSync(); this.bootSeq();
  }
  bootSeq() {   // 7 cycles; the three pushes become reads
    this.quiet = 1;
    this.rd(this.pc); this.rd(this.pc);
    for (let i = 0; i < 3; i++) { this.rd(0x100 | this.s); this.s = this.s - 1 & 255; }
    this.fi = 1; this.ip = 1;
    const lo = this.rd(0xfffc); this.pc = lo | this.rd(0xfffd) << 8; this.quiet = 0;
  }
  frame() {
    this.frameDone = 0;
    while (this.frameDone === 0) this.step();
    this.endFrame();
  }
  endFrame() {
    this.frameCount++;
    this.apuRun(this.cyc - 1);
    if (this.sPos + this.cyc * this.ratio > ACC_LEN - 4096) this.drain(null);    // nobody takes the sound: throw it away
    const b = this.cyc & ~1;
    this.cycBase += b; this.cyc -= b; this.pclk -= b * 3; this.maskAt -= b * 3; this.vAt -= b * 3; this.mmcLineAt -= b * 3;
    const sub = t => t >= INF ? INF : t - b;
    this.dmaAt = sub(this.dmaAt); this.oamAt = sub(this.oamAt); this.dmcDmaAt = sub(this.dmcDmaAt); this.fcReset = sub(this.fcReset);
    this.joyC0 = Math.max(-9, this.joyC0 - b); this.joyC1 = Math.max(-9, this.joyC1 - b); this.lastR7 = Math.max(-9, this.lastR7 - b); this.m1last = Math.max(-9, this.m1last - b);
    this.lenClk = Math.max(-9, this.lenClk - b); this.apuCyc -= b; this.fcNext -= b; this.fcBase -= b; this.fcIrqC -= b; this.mmcAud -= b;
    this.p0.next -= b; this.p1.next -= b; this.p2.next -= b; this.p3.next -= b; this.trNext -= b; this.noNext -= b; this.dmNext -= b;
    this.sPos += b * this.ratio;
    this.calcSync();
  }
  save() {
    const o = {};
    for (const k of Object.keys(this)) {
      if (NOSAVE.has(k) || (k === 'chr' && !this.chrRam)) continue;
      const v = this[k];
      if (typeof v === 'number' || typeof v === 'boolean') o[k] = v;
      else if (v instanceof Pulse) o[k] = Object.assign({}, v);
      else if (ArrayBuffer.isView(v)) o[k] = v.slice();
      else if (Array.isArray(v)) o[k] = v.slice();
    }
    return o;
  }
  load(o) {
    for (const k of Object.keys(o)) {
      const v = o[k];
      if (typeof v === 'number' || typeof v === 'boolean') this[k] = v;
      else if (this[k] instanceof Pulse) Object.assign(this[k], v);
      else if (ArrayBuffer.isView(v)) this[k].set(v);
      else for (let i = 0; i < v.length; i++) this[k][i] = v[i];
    }
  }
  get scanline() { this.ppuRun(this.cyc * 3 + this.align); return this.sl; }
  get dot() { this.ppuRun(this.cyc * 3 + this.align); return this.dt; }

  rgba(out) {
    if (!(out instanceof Uint32Array)) out = out.buffer ? new Uint32Array(out.buffer, out.byteOffset, 61440) : new Uint32Array(out);
    const fb = this.fb; for (let i = 0; i < 61440; i++) out[i] = RGBA[fb[i]];
    return out;
  }
  warn(type, msg) {
    if (!this.strict) return;
    const key = type + ':' + this.opPc; let e = this.warnMap.get(key);
    const ln = this.sl, dt = this.dt;
    if (e !== undefined && this.warnings[e.i] === e) {
      e.count++; e.lastFrame = this.frameCount;
      if (dt < e.minDot) e.minDot = dt; if (dt > e.maxDot) e.maxDot = dt;
      if (ln < e.minLine) e.minLine = ln; if (ln > e.maxLine) e.maxLine = ln;
      return;
    }
    e = { type, frame: this.frameCount, line: ln, dot: dt, pc: this.opPc, msg, count: 1, lastFrame: this.frameCount, minDot: dt, maxDot: dt, minLine: ln, maxLine: ln, i: this.warnings.length };
    Object.defineProperty(e, 'i', { enumerable: false });
    this.warnMap.set(key, e); this.warnings.push(e);
  }

  // ------------------------------------------------------------------ CPU bus
  rd(a) {
    if (this.cyc >= this.dmaAt) this.runDma(a);
    let v;
    if (a < 0x2000) {
      a &= 0x7ff; v = this.ram[a];
      if (this.ramInit[a] === 0 && this.quiet === 0) this.warn('uninit-ram', 'read of RAM ' + hex(a, 4) + ' that was never written');
    } else if (a >= 0x8000) {
      const o = this.prgOff[a >> 13];
      v = o < 0 ? this.bus : this.mem[o + (a & 0x1fff)];
      if (a >= 0xfffa || this.prgHook !== 0) this.prgRead(a, v, o);
    } else v = this.rdIO(a);
    this.bus = v;
    if (this.cyc >= this.syncAt) this.sync();
    if (this.nmiLine !== this.nmiPrev) { if (this.nmiLine !== 0) this.nmiPend = 0x100; this.nmiPrev = this.nmiLine; }
    this.pollA = this.pollB; this.pollB = this.nmiPend | this.irqLine;
    this.cyc++;
    return v;
  }
  rdq(a) { this.quiet = 1; const v = this.rd(a); this.quiet = 0; return v; }   // dummy read: same bus access, no "uninitialised" warning
  wr(a, v) {
    this.bus = v;
    if (a < 0x2000) { a &= 0x7ff; this.ram[a] = v; this.ramInit[a] = 1; }
    else this.wrIO(a, v);
    if (this.cyc >= this.syncAt) this.sync();
    if (this.nmiLine !== this.nmiPrev) { if (this.nmiLine !== 0) this.nmiPend = 0x100; this.nmiPrev = this.nmiLine; }
    this.pollA = this.pollB; this.pollB = this.nmiPend | this.irqLine;
    this.cyc++;
  }
  sync() {
    this.ppuRun(this.cyc * 3 + OFF_INT + this.align);
    if (this.cyc >= this.apuAt) this.apuRun(this.cyc);
    this.updIrq(); this.calcSync();
  }
  updIrq() {
    let l = 0;
    if (this.fcIrq && this.cyc > this.fcIrqC) l |= 1;      // the line drops one cycle after the flag can be read
    if (this.dmIrq) l |= 2;
    if (this.mmcPend && this.mmcEn && this.pclk > this.mmcLineAt) l |= 4;
    if (this.pcmIrq && this.m[0x10] & 0x80) l |= 8;
    this.irqLine = l;
  }
  calcSync() {    // the next CPU cycle at which the PPU or APU may change something the CPU can feel. Early is fine, late is not.
    if (this.slowOnly) { this.apuAt = this.syncAt = this.cyc; return; }     // reference mode: look every cycle
    const pos = this.sl * 341 + this.dt;
    let e = 241 * 341 + 1 - pos; if (e < 0) e += 262 * 341 - 1;
    if (this.mapper === 5 && this.mmcEn) {
      let q = INF;
      if (this.mmcPend) q = this.irqLine & 4 ? (pos <= 240 * 341 + 9 ? 240 * 341 + 9 - pos : INF) : this.mmcLineAt - this.pclk;
      else if (this.mmcCmp !== 0 && (this.ren | (this.pend & 1 && this.maskNext & 0x18))) {
        const sl = this.sl, dt = this.dt;
        if (sl > 240) q = (262 - sl) * 341 - dt + 3;       // the first line of the next picture; one less for the odd-frame skip.  Line 240 is woken at (241,1)
        else if (sl < 240) q = dt <= 4 ? 4 - dt : sl < 239 ? 345 - dt : INF;
        if (this.inFrame && q < INF) q = this.mmcCmp > this.mmcSc ? q + (this.mmcCmp - this.mmcSc - 1) * 341 : INF;
      }
      if (q < e) e = q;
    }
    if (this.mapper === 4 && this.mmcEn) {
      let q = INF; const d = this.m3dot();
      if (this.mmcPend) q = this.irqLine & 4 ? INF : this.mmcLineAt - this.pclk;
      else if (this.ren | (this.pend & 1 && this.maskNext & 0x18)) { q = d - this.dt; if (q < 0) q += 341; }
      if (q < e) e = q;
    }
    // dot number pclk+e must be finished: cyc*3+OFF >= pclk+e+1
    let c = Math.floor((this.pclk + e + 1 - OFF_INT - this.align + 2) / 3);
    this.apuEvent();
    if (this.apuAt < c) c = this.apuAt;
    if (this.fcIrq && !(this.irqLine & 1) && this.fcIrqC + 1 < c) c = this.fcIrqC + 1;
    this.syncAt = c;
  }
  prgRead(a, v, o) {
    if (a >= 0xfffa) { if (a < 0xfffc && this.mapper === 5) { this.ppuRun(this.cyc * 3 + OFF_RD + this.align); this.mmcOut(1); this.updIrq(); this.calcSync(); } }
    if (this.prgHook !== 0) {
      if (o < 0) this.warn('open-bus', 'read of unmapped PRG RAM at ' + hex(a, 4));
      else if (o >= this.prgSize) this.wramCheck(o + (a & 0x1fff) - this.prgSize, a);
      if (this.mapper === 5 && a < 0xc000 && this.m[0x10] & 1) { this.apuRun(this.cyc); this.pcmWrite(v); }
    }
  }
  wramCheck(i, a) { if (this.wramInit[i] === 0 && this.quiet === 0) this.warn('uninit-wram', 'read of PRG RAM ' + hex(a, 4) + ' (offset ' + hex(i, 5) + ') that was never written'); }

  rdIO(a) {
    if (a < 0x4000) return this.rdPpu(a & 7, a);
    if (a < 0x4020) {
      if (a === 0x4015) {
        this.apuRun(this.cyc - 1);
        const v = (this.p0.len ? 1 : 0) | (this.p1.len ? 2 : 0) | (this.trLen ? 4 : 0) | (this.noi.len ? 8 : 0) | (this.dmLeft ? 16 : 0) | (this.fcIrq ? 64 : 0) | (this.dmIrq ? 128 : 0) | this.bus & 32;
        this.fcIrq = 0; this.updIrq(); this.calcSync();
        return v;
      }
      if (a === 0x4016 || a === 0x4017) return this.rdJoy(a & 1);
      if (this.quiet === 0) this.warn('open-bus', 'read of write-only register ' + hex(a, 4));
      return this.bus;
    }
    if (a >= 0x6000) {
      const o = this.prgOff[3];
      if (o < 0) { if (this.quiet === 0) this.warn('open-bus', 'read of ' + hex(a, 4) + ', no RAM there'); return this.bus; }
      this.wramCheck(o + (a & 0x1fff) - this.prgSize, a);
      return this.mem[o + (a & 0x1fff)];
    }
    if (this.mapper === 5) return this.rdMmc(a);
    if (this.quiet === 0) this.warn('open-bus', 'read of unmapped address ' + hex(a, 4));
    return this.bus;
  }
  wrIO(a, v) {
    if (a < 0x4000) { this.wrPpu(a & 7, v, a); return; }
    if (a < 0x4020) {
      if (a === 0x4014) {
        this.oamPage = v << 8; this.oamAt = this.cyc + 1; if (this.oamAt < this.dmaAt) this.dmaAt = this.oamAt;
        this.ppuRun(this.cyc * 3 + OFF_WR + this.align);
        if (this.regLog !== null) this.log(a, v);
        if (this.ren && (this.sl < 240 || this.sl === 261)) this.warn('dma-render', 'OAM DMA started while the PPU is rendering');
        if (this.mapper === 5) { this.mmcOut(1); this.updIrq(); this.calcSync(); }
      } else if (a === 0x4016) {
        const s = v & 1;
        if (this.strobe && !s) { this.sh0 = this.pad[0] & 255; this.sh1 = this.pad[1] & 255; }
        this.strobe = s; this.joyC0 = this.joyC1 = -9;
      } else if (a <= 0x4017) this.wrApu(a, v);
      return;
    }
    if (a >= 0x6000 && this.prgRam[a >> 13]) {
      const o = this.prgOff[a >> 13];
      if (o < 0) this.warn('open-bus', 'write to ' + hex(a, 4) + ', no RAM there');
      else if (this.mapper === 5 && (this.m[0x102] & 3) * 4 + (this.m[0x103] & 3) !== 9) this.warn('wram-protected', 'write to PRG RAM ' + hex(a, 4) + ' while $5102/$5103 protect it');
      else { this.mem[o + (a & 0x1fff)] = v; this.wramInit[o + (a & 0x1fff) - this.prgSize] = 1; }
      return;
    }
    if (this.mapper === 5) { if (a < 0x6000) this.wrMmc(a, v); else this.warn('rom-write', 'write of ' + hex(v, 2) + ' to PRG ROM ' + hex(a, 4)); return; }
    if (a >= 0x8000 && this.mapper !== 0) { this.wrMapper(a, v); return; }
    this.warn(a >= 0x8000 ? 'rom-write' : 'open-bus', 'write of ' + hex(v, 2) + ' to ' + hex(a, 4));
  }
  log(a, v) { this.regLog.push({ frame: this.frameCount, line: this.sl, dot: this.dt, pc: this.opPc, addr: a, val: v }); }
  peek(a) {
    a &= 0xffff;
    if (a < 0x2000) return this.ram[a & 0x7ff];
    if (a >= 0x6000) { const o = this.prgOff[a >> 13]; return o < 0 ? a >> 8 : this.mem[o + (a & 0x1fff)]; }
    if (a < 0x4000 || a === 0x5204) this.ppuRun(this.cyc * 3 + this.align);     // only catches up, changes nothing
    if (this.mapper === 5) {
      if (a >= 0x5c00) return this.exMode >= 2 ? this.exram[a & 0x3ff] : a >> 8;
      if (a === 0x5204) return (this.mmcPend ? 128 : 0) | (this.inFrame ? 64 : 0);
      if (a === 0x5205) return this.m[0x205] * this.m[0x206] & 255;
      if (a === 0x5206) return this.m[0x205] * this.m[0x206] >> 8;
    }
    if (a >= 0x2000 && a < 0x4000 && (a & 7) === 2) return (this.vbl ? 128 : 0) | (this.hit ? 64 : 0) | (this.ovf ? 32 : 0);
    return a >> 8;
  }

  // ------------------------------------------------------------------ pads and DMA
  rdJoy(n) {
    const last = n ? this.joyC1 : this.joyC0, c = this.cyc;
    if (n) this.joyC1 = c; else this.joyC0 = c;
    let d;
    if (this.strobe) d = this.pad[n] & 1;
    else if (n) { if (last === c - 1) d = this.joyD1; else { d = this.sh1 & 1; this.sh1 = this.sh1 >> 1 | 0x80; } }   // back-to-back reads are one clock (/OE stays low)
    else { if (last === c - 1) d = this.joyD0; else { d = this.sh0 & 1; this.sh0 = this.sh0 >> 1 | 0x80; } }
    if (n) this.joyD1 = d; else this.joyD0 = d;
    return this.bus & 0xe0 | d;
  }
  dmaTick() { // the tail of a bus cycle while the CPU is halted
    if (this.cyc >= this.syncAt) this.sync();
    if (this.nmiLine !== this.nmiPrev) { if (this.nmiLine !== 0) this.nmiPend = 0x100; this.nmiPrev = this.nmiLine; }
    this.pollA = this.pollB; this.pollB = this.nmiPend | this.irqLine;
    this.cyc++;
  }
  dmaRead(a) {
    if (a < 0x2000) return this.ram[a & 0x7ff];
    if (a >= 0x6000) { const o = this.prgOff[a >> 13]; return o < 0 ? this.bus : this.mem[o + (a & 0x1fff)]; }
    return this.rdIO(a);
  }
  runDma(a) {   // called at the start of a read cycle; repeats that read while the DMA units have nothing to do
    let dmcN = 0, oamOn = 0, oamHalt = 0, have = 0, idx = 0, val = 0, extra = 0;
    const io = a >= 0x2000 && a < 0x6000;
    if (this.strict && this.oamAt <= this.cyc) this.dmaSrcCheck();
    while (true) {
      const c = this.cyc, get = (c + this.apuAlign & 1) === 0;
      if (this.oamAt <= c) { this.oamAt = INF; oamOn = 1; oamHalt = 0; idx = 0; have = 0; }
      const dmc = this.dmcDmaAt <= c;
      if (dmc) dmcN++;
      if (dmc && this.dmcAbort) { this.dmcAbort = 0; this.dmcDmaAt = INF; dmcN = 0; if (!oamOn) { if (io) { this.quiet = 1; this.bus = this.rdIO(a); this.quiet = 0; } this.dmaTick(); break; } }
      if (dmc && dmcN > 2 && get) {
        // the DMC read
        const b = this.dmaRead(this.dmCurAddr); this.bus = b; this.dmcDmaAt = INF; dmcN = 0;
        this.dmaTick(); this.dmcGot(b);
      } else if (oamOn && oamHalt && get) { val = this.dmaRead(this.oamPage | idx); this.bus = val; have = 1; this.dmaTick(); }
      else if (oamOn && have && !get) { this.bus = val; this.wrPpu(4, val, 0x2004); have = 0; if (++idx === 256) oamOn = 0; this.dmaTick(); }
      else {
        if (io) { this.quiet = 1; this.bus = this.rdIO(a); this.quiet = 0; extra++; }
        this.dmaTick();
      }
      if (oamOn) oamHalt = 1;
      if (!oamOn && this.oamAt > this.cyc && this.dmcDmaAt > this.cyc && dmcN === 0) break;
    }
    if (extra && io) {
      if (a === 0x4016 || a === 0x4017) this.warn('dmc-controller', 'DMC DMA hit a read of ' + hex(a, 4) + ': the pad loses one bit');
      else if ((a & 0xe007) === 0x2007) this.warn('dmc-2007', 'DMC DMA hit a read of $2007: bytes are skipped');
    }
    this.dmaAt = Math.min(this.oamAt, this.dmcDmaAt);
  }
  dmaSrcCheck() {
    const p = this.oamPage;
    if (p < 0x2000) { for (let i = 0; i < 256; i++) if (!this.ramInit[(p | i) & 0x7ff]) { this.warn('uninit-dma', 'OAM DMA from page ' + hex(p >> 8, 2) + ' reads ' + hex(p | i, 4) + ' that was never written'); return; } }
    else if (p >= 0x2000 && p < 0x6000) this.warn('dma-source', 'OAM DMA from ' + hex(p, 4));
  }

  // ------------------------------------------------------------------ PPU registers
  setCtrl(v) {
    this.ctrl = v; this.nmiEn = v >> 7; this.vinc = v & 4 ? 32 : 1; this.sprTab = (v & 8) << 9; this.bgTab = (v & 16) << 8; this.big = v >> 5 & 1;
  }
  applyMask(v) {
    this.bgOn = v >> 3 & 1; this.sprOn = v >> 4 & 1; this.bgL = v >> 1 & 1; this.sprL = v >> 2 & 1;
    const r = this.bgOn | this.sprOn;
    if (this.ren && !r) { this.mmcCnt = 0; this.tail = 0; if (this.mapper === 5 && this.inFrame) this.inFrame = 0; }
    this.ren = r;
  }
  palUpdate() {
    const g = this.mask & 1 ? 0x30 : 0x3f, e = this.mask >> 5 << 6;
    for (let i = 0; i < 32; i++) this.palOut[i] = this.palram[i] & g | e;
  }
  flush(end) {   // turn pixels colX..end-1 of the current line into colours
    if (this.sl >= 240) return;
    const o = this.sl << 8, fb = this.fb, ln = this.line, p = this.palOut;
    if (end > 256) end = 256;
    for (let x = this.colX; x < end; x++) fb[o + x] = p[ln[x]];
    if (end > this.colX) this.colX = end;
  }
  rendering() { return this.ren !== 0 && (this.sl < 240 || this.sl === 261); }
  ioSet(v, m) { // refresh the PPU's own open-bus latch
    const f = this.frameCount; this.ioLatch = this.ioLatch & ~m | v & m;
    for (let i = 0; i < 8; i++) if (m >> i & 1) this.ioTime[i] = f;
  }
  ioGet() { let v = this.ioLatch; for (let i = 0; i < 8; i++) if (this.frameCount - this.ioTime[i] > 36) v &= ~(1 << i); this.ioLatch = v; return v; }

  rdPpu(r, a) {
    this.ppuRun(this.cyc * 3 + OFF_RD + this.align);
    let v;
    if (r === 2) {
      if (this.ovfDot !== 0 && this.dt > this.ovfDot && this.sl < 240) this.ovf = 1;
      v = (this.vbl ? 128 : 0) | (this.hit ? 64 : 0) | (this.ovf ? 32 : 0);
      if (this.sl === 241 && this.dt === 1) this.vblSup = 1;           // one dot too early: the flag is never set
      this.vbl = 0; this.nmiLine = 0; this.w = 0;
      if (a === 0x2002 && v & 128 && this.mapper === 5) this.mmcOut(0);
      this.ioSet(v, 0xe0); return this.ioGet() & 0x1f | v;
    }
    if (r === 4) {
      if (this.rendering()) v = this.oamBus();
      else { v = this.oam[this.oamAddr]; if ((this.oamAddr & 3) === 2) v &= 0xe3; }
      this.ioSet(v, 0xff); return v;
    }
    if (r === 7) {
      if (this.lastR7 === this.cyc - 1) return this.ioGet();      // a read on the cycle right after a counted one is lost
      this.lastR7 = this.cyc;
      const va = this.v & 0x3fff;
      if (this.rendering()) {
        if (this.quiet === 0) this.warn('2007-render', '$2007 read while rendering');
        v = this.rbuf; this.rbuf = this.ppuMem(0x2000 | va & 0xfff); this.incX(); this.incY(); this.ioSet(v, 0xff); return v;
      }
      if (va >= 0x3f00) { v = this.palram[va & 31] & (this.mask & 1 ? 0x30 : 0x3f) | this.ioGet() & 0xc0; this.rbuf = this.ppuMem(va - 0x1000); this.ioSet(v, 0x3f); }
      else { v = this.rbuf; this.rbuf = this.ppuMem(va); this.ioSet(v, 0xff); }
      this.v = this.v + this.vinc & 0x7fff;
      return v;
    }
    if (this.quiet === 0) this.warn('open-bus', 'read of write-only PPU register ' + hex(a, 4));
    return this.ioGet();
  }
  splitWarn(r, what) {   // a register write that changes the picture outside hblank
    if (this.sl >= 240 || !this.ren) return;
    const d = this.dt;
    if (d >= 257 && d <= 320) return;
    const late = d >= 321 || d <= 128;
    this.warn(late ? 'split-late' : 'split-early', '$200' + r + ' write (' + what + ') ' + (late ? 'after hblank' : 'before hblank') + ' at line ' + this.sl + ' dot ' + d);
  }
  wrPpu(r, v, a) {
    this.ppuRun(this.cyc * 3 + OFF_WR + this.align);
    this.ioSet(v, 0xff);
    if (this.regLog !== null && r !== 4 && r !== 7) this.log(a, v);
    if (this.ready === 0 && (r < 2 || r === 5 || r === 6)) {
      if (v !== 0) this.warn('ppu-warmup', 'write to $200' + r + ' is ignored: the PPU is still warming up');
      if (this.mapper === 5) this.mmcSnoop(a, v);
      return;
    }
    switch (r) {
      case 0: {
        const o = this.ctrl;
        if ((o ^ v) & 3 && this.ren && this.sl < 240 && this.dt >= 256 && this.dt <= 258) this.warn('dot257-race', '$2000 write lands on dot 257 while the PPU copies the scroll: real consoles glitch this line');
        this.setCtrl(v); this.t = this.t & ~0xc00 | (v & 3) << 10;
        this.nmiLine = this.vbl & this.nmiEn;
        if ((o ^ v) & 0x10) this.splitWarn(0, 'background pattern table');
        if (this.mapper === 5) this.mmcSnoop(a, v);
        this.calcSync(); break;
      }
      case 1:
        this.flush(this.dt - 4);
        if (this.strict && (this.mask ^ v) & 0x1e && this.sl < 240 && (this.ren || v & 0x18)) this.maskWarn(v);
        this.mask = v; this.palUpdate();
        this.maskNext = v; this.maskAt = this.pclk + MASK_DELAY; this.pend |= 1;
        if (this.mapper === 5) this.mmcSnoop(a, v);
        this.calcSync(); break;
      case 3: this.oamAddr = v; break;
      case 4:
        if (this.rendering()) { this.oamAddr = this.oamAddr + 4 & 0xfc; this.warn('oam-render', 'OAM write while rendering is ignored'); }
        else { this.oam[this.oamAddr] = v; this.oamAddr = this.oamAddr + 1 & 255; }
        break;
      case 5:
        if (this.w === 0) {
          if (this.ren && this.sl < 240 && this.dt >= 256 && this.dt <= 258 && (this.t & 31) !== v >> 3) this.warn('dot257-race', '$2005 write lands on dot 257 while the PPU copies the scroll');
          if (this.fx !== (v & 7) && this.dt >= 1 && this.dt <= 256) this.splitWarn(5, 'fine X changes at once');
          else if ((this.t & 31) !== v >> 3 && this.dt > 320) this.splitWarn(5, 'coarse X waits for the next line');
          this.t = this.t & ~31 | v >> 3; this.fx = v & 7; this.w = 1;
        } else { this.t = this.t & 0x0c1f | (v & 7) << 12 | (v & 0xf8) << 2; this.w = 0; }
        break;
      case 6:
        if (this.w === 0) { this.t = this.t & 0xff | (v & 0x3f) << 8; this.w = 1; }
        else {
          this.t = this.t & 0x7f00 | v; this.w = 0;
          if (this.ren) this.splitWarn(6, 'v is reloaded');
          this.vNext = this.t; this.vAt = this.pclk + V_DELAY; this.pend |= 2;
          if (this.mapper === 4 && !this.rendering()) this.m3bus(this.t);
        }
        break;
      case 7: {
        if (this.pend & 2) { this.v = this.vNext; this.pend &= ~2; }
        const va = this.v & 0x3fff;
        if (this.rendering()) { this.warn('2007-render', '$2007 write while rendering'); this.ppuPut(va, v); this.incX(); this.incY(); break; }
        this.ppuPut(va, v); this.v = this.v + this.vinc & 0x7fff; break;
      }
    }
  }
  maskWarn(v) {
    const on = (v & 0x18) !== 0, was = this.ren !== 0;
    if (on !== was) this.warn(on ? 'render-on-midframe' : 'render-off-midframe', 'rendering switched ' + (on ? 'on' : 'off') + ' at line ' + this.sl + ' dot ' + this.dt + (on ? '' : ': may corrupt OAM on real PPUs unless it lands in dots 240-256 or hblank'));
    else if (this.dt > 0 && this.dt <= 256) this.splitWarn(1, 'layers or left clip');
  }
  ppuMem(a) {
    a &= 0x3fff;
    if (a < 0x2000) return this.chr[this.dataSet()[a >> 10] + (a & 0x3ff)];
    return this.vram[this.ntOff[a >> 10 & 3] + (a & 0x3ff)];
  }
  ppuPut(a, v) {
    if (a >= 0x3f00) {
      if (this.ren && this.sl < 240) this.warn('palette-render', 'palette write while rendering');
      this.flush(this.dt - 4);
      a &= 31; v &= 63; this.palram[a] = v; if ((a & 3) === 0) this.palram[a ^ 16] = v;
      this.palUpdate(); return;
    }
    if (a < 0x2000) {
      if (this.chrRam) this.chr[this.dataSet()[a >> 10] + (a & 0x3ff)] = v;
      else this.warn('chr-write', 'write to CHR ROM ' + hex(a, 4));
      return;
    }
    const o = this.ntOff[a >> 10 & 3];
    if (o >= 0xc00) { this.warn('nt-write', 'write to nametable ' + hex(a, 4) + ' that is mapped to ' + (o === 0xc00 ? 'fill mode' : 'ExRAM in a non-nametable mode')); return; }
    this.vram[o + (a & 0x3ff)] = v; if (o === 0x800) this.exInit[a & 0x3ff] = 1;
  }
  // banks seen through $2007 (and by every fetch outside an MMC5 frame): the set written last in 8x16 mode, $5120-7 otherwise
  dataSet() { return this.mapper === 5 && this.mmcBig && (this.inFrame ? 1 : this.lastSet) ? this.chrB : this.chrA; }

  // ------------------------------------------------------------------ PPU, dot by dot
  incX() { const v = this.v; this.v = (v & 31) === 31 ? (v & ~31) ^ 0x400 : v + 1; }
  incY() {
    let v = this.v;
    if ((v & 0x7000) !== 0x7000) v += 0x1000;
    else {
      v &= 0x0fff; const y = v & 0x3e0;
      if (y === 0x3a0) v = v & ~0x3e0 ^ 0x800; else if (y === 0x3e0) v &= ~0x3e0; else v += 0x20;
    }
    this.v = v;
  }
  ppuRun(target) {      // finish every dot with a number below target
    let n;
    while ((n = target - this.pclk) > 0) {
      if (this.pend !== 0 || this.slowOnly) { this.ppuDot(); continue; }
      const sl = this.sl, dt = this.dt;
      if (sl >= 240 && sl !== 261) {
        let m;
        if (sl === 241 && dt < 2) { if (dt === 1) { this.ppuDot(); continue; } m = 1; }
        else if (sl === 240 && dt < 10) { if (dt === 9) { this.ppuDot(); continue; } m = 9 - dt; }
        else m = 341 - dt;
        this.skip(m < n ? m : n);
        continue;
      }
      if (this.ren === 0) {
        if (sl === 261 && dt < 2) { this.ppuDot(); continue; }
        let m = 341 - dt; if (m > n) m = n;
        if (sl < 240 && dt <= 256) {
          const c = (this.v & 0x3f00) === 0x3f00 ? this.v & 31 : 0, from = dt === 0 ? 0 : dt - 1, to = dt + m - 1 < 256 ? dt + m - 1 : 256;
          if (to > from) this.line.fill(c, from, to);
          if (dt <= 256 && dt + m > 256) this.ovfDot = 0;
        }
        this.skip(m); continue;
      }
      if (dt >= 1 && dt <= 249 && (dt & 7) === 1 && n >= 8 && (dt !== 1 || (this.mapper !== 5 && sl !== 261))) {
        const left = 257 - dt >> 3, k = n >> 3; this.bgTiles(k < left ? k : left); continue;
      }
      if (dt === 257 && n >= 64 && sl !== 261) {
        if (this.mapper === 4 && this.m3dot() === 260) this.m3clock(this.pclk + 3);
        this.at257(); for (let i = 0; i < this.sprCnt; i++) this.sprOne(i);
        this.dt = 321; this.pclk += 64; continue;
      }
      if (dt === 321 && n >= 16) { if (this.mapper === 4 && this.m3dot() === 324) this.m3clock(this.pclk + 3); this.preTiles(); continue; }
      this.ppuDot();
    }
  }
  skip(m) {
    this.pclk += m; this.dt += m;
    if (this.dt >= 341) this.lineEnd();
  }
  lineEnd() {
    if (this.sl < 240) this.flush(256);
    this.colX = 0; this.dt = 0;
    if (++this.sl === 262) { this.sl = 0; this.odd ^= 1; }
  }
  at257() {     // hblank begins: horizontal scroll reload, sprite unit reset
    this.v = this.v & ~0x41f | this.t & 0x41f;
    this.oamAddr = 0;
    if (this.sprAny) { this.spr.fill(0); this.sprAny = 0; }
    if (this.evalDone === 0) this.sprCnt = 0;
    this.evalDone = 0;
    if (this.mapper === 5 && this.inFrame) { const y = this.splitY; this.splitY = y === 239 || y === 255 ? 0 : y + 1; }
  }
  ppuDot() {
    if (this.pend !== 0) {
      if (this.pend & 1 && this.pclk >= this.maskAt) { this.pend &= ~1; this.applyMask(this.maskNext); }
      if (this.pend & 2 && this.pclk >= this.vAt) { this.pend &= ~2; this.v = this.vNext; }
    }
    const sl = this.sl, dt = this.dt;
    if (sl < 240 || sl === 261) {
      if (sl === 261) {
        if (dt === 1) { this.vbl = 0; this.hit = 0; this.ovf = 0; this.nmiLine = 0; this.nmiPrev = 0; }
        else if (dt === 0) this.ready = 1;
      }
      if (this.ren !== 0) this.renderDot(sl, dt);
      else if (sl < 240 && dt >= 1 && dt <= 256) {
        this.line[dt - 1] = (this.v & 0x3f00) === 0x3f00 ? this.v & 31 : 0;
        if (dt === 256) this.ovfDot = 0;
      }
    } else if (sl === 241) {
      if (dt === 1) {
        if (this.vblSup === 0) { this.vbl = 1; this.nmiLine = this.nmiEn; }
        this.vblSup = 0; this.frameDone = 1;
      }
    } else if (sl === 240 && dt === 9 && this.mapper === 5) {
      // no PPU read for three CPU cycles: the frame is over.  A scanline IRQ nobody took is dropped here.
      if (this.mmcPend && this.mmcEn) this.warn('irq-lost', 'MMC5 scanline IRQ was still pending when the picture ended');
      this.mmcOut(1); this.updIrq();
    }
    this.pclk++;
    if (++this.dt === 341) this.lineEnd();
    else if (sl === 261 && dt === 339 && this.odd && this.mask & 0x18) { this.dummyNT(1); this.dt = 0; this.sl = 0; this.odd = 0; this.colX = 0; }
  }
  renderDot(sl, dt) {
    if (dt === 0) return;
    if (this.mapper === 4 && dt === this.m3dot()) this.m3clock(this.pclk);
    if (dt <= 256) {
      if (sl < 240) {
        if (dt === 65) this.evalSprites();
        const x = dt - 1, i = this.fx + (x & 7);
        let p = i < 8 ? this.cur >>> 28 - 4 * i & 15 : this.nxt >>> 60 - 4 * i & 15;
        if (!this.bgOn || (x < 8 && !this.bgL)) p = 0;
        const s = this.sprOn && (x > 7 || this.sprL) ? this.spr[x] : 0;
        if (s !== 0) {
          if (p === 0) p = s & 31;
          else { if (s & 64 && x !== 255 && this.bgOn) this.hit = 1; if (!(s & 32)) p = s & 31; }
        }
        this.line[x] = p;
        if (dt === 256 && this.ovfDot !== 0) { this.ovf = 1; this.ovfDot = 0; }
      } else if (dt === 1 && this.oamAddr >= 8) this.warn('oamaddr', 'OAMADDR is ' + hex(this.oamAddr, 2) + ' when rendering starts: real PPUs copy 8 bytes over sprites 0-1');
      this.fetchDot(sl, dt, (dt >> 3) + 2);
      if (dt === 256) this.incY();
      return;
    }
    if (dt <= 320) {
      if (dt === 257) this.at257();
      if ((dt & 7) === 0) this.sprOne((dt - 264) >> 3);
      if (sl === 261 && dt >= 280 && dt <= 304) this.v = this.v & 0x041f | this.t & 0x7be0;
      if (dt === 320) this.oamAddr = 0;
      return;
    }
    if (dt <= 336) { this.fetchDot(sl, dt, dt < 329 ? 0 : 1); return; }
    if (dt === 338) this.dummyNT(0); else if (dt === 340) this.dummyNT(1);
  }
  fetchDot(sl, dt, tile) {
    switch (dt & 7) {
      case 2: this.fetchNT(tile, sl); break;
      case 4:
        if (dt === 4 && this.mapper === 5 && sl < 240) this.mmcDetect(sl);
        this.fetchAT(tile); break;
      case 6: this.ptL = this.fetchPT(0, tile, sl); break;
      case 0: {
        this.ptH = this.fetchPT(8, tile, sl);
        const lo = SPREAD[this.ptL], hi = SPREAD[this.ptH];
        this.cur = this.nxt; this.nxt = lo | hi << 1 | Math.imul(lo | hi, this.atB << 2);
        this.incX();
      }
    }
  }
  // the two nametable reads at the end of a line. which: 0 = dot 338, 1 = dot 340
  dummyNT(which) {
    const a = this.v & 0xfff;
    if (which === 0) { this.mmcCnt = 0; this.tail = 1; } else if (a === this.mmcLast) this.mmcCnt++; else this.mmcCnt = 0;
    this.mmcLast = a;
  }
  fetchNT(tile, sl) {
    const v = this.v;
    if (this.mapper === 5) {
      if (tile === 2) { const a = v & 0xfff; if (a === this.mmcLast) this.mmcCnt++; else this.mmcCnt = 0; }
      this.sub = 0;
      if (this.inFrame && this.mmcSub) {
        if (this.splitOn && this.exMode < 2 && (this.splitR ? tile >= this.splitT : tile < this.splitT)) {
          this.sub = 2; this.ntB = this.exram[this.splitY >> 3 << 5 | tile & 31]; return;
        }
        if (this.exMode === 1) { this.sub = 1; this.ext = this.exram[v & 0x3ff]; }
      }
    }
    this.ntB = this.vram[this.ntOff[v >> 10 & 3] + (v & 0x3ff)];
  }
  fetchAT(tile) {
    if (this.sub === 1) { this.atB = this.ext >> 6; return; }
    if (this.sub === 2) {
      const y = this.splitY, x = tile & 31;
      this.atB = this.exram[0x3c0 | y >> 5 << 3 | x >> 2] >> ((y >> 4 & 1) << 2 | (x >> 1 & 1) << 1) & 3; return;
    }
    const v = this.v;
    this.atB = this.vram[this.ntOff[v >> 10 & 3] + (0x3c0 | v >> 4 & 0x38 | v >> 2 & 7)] >> (v >> 4 & 4 | v & 2) & 3;
  }
  fetchPT(plane, tile, sl) {
    const f = this.v >> 12 & 7;
    if (this.sub === 1) return this.chr[((this.m[0x130] & 3) << 18 | (this.ext & 63) << 12 | this.ntB << 4 | plane | f) & this.chrMask];
    if (this.sub === 2) {
      if ((this.splitY ^ f) & 7) this.warnSplit();
      return this.chr[(this.m[0x202] << 12 | this.ntB << 4 | plane | (this.splitCL ? f : this.splitY & 7)) & this.chrMask];
    }
    const a = this.bgTab | this.ntB << 4 | plane | f;
    if (this.mapper === 5) {
      // line 0, first tile fetched after dot 0: the MMC5 still thinks "sprites" (measured by krzysiobal)
      const set = sl === 0 && tile === 2 && this.inFrame ? this.chrA : this.dataSet();
      return this.chr[set[a >> 10] + (a & 0x3ff)];
    }
    return this.chr[this.chrA[a >> 10] + (a & 0x3ff)];
  }
  warnSplit() { if (!this.finewarn) { this.finewarn = 1; this.warn('split-finey', 'the fine Y of the MMC5 vertical split differs from the PPU\'s: Nintendo boards (CL mode) show rolled tiles, only SL-wired boards and emulators get it right'); } }

  bgTiles(k) {          // whole tiles, dots dt .. dt+8k-1, dt = 1 mod 8.  Same result as renderDot, faster
    let v = this.v, cur = this.cur, nxt = this.nxt, dt = this.dt;
    const sl = this.sl, vis = sl < 240, line = this.line, spr = this.spr, fx4 = this.fx << 2;
    const vram = this.vram, ntOff = this.ntOff, chr = this.chr, bgTab = this.bgTab, bgOn = this.bgOn, sprOn = this.sprOn;
    const set = this.dataSet(), subOn = this.mapper === 5 && this.inFrame && this.mmcSub && (this.exMode === 1 || (this.splitOn && this.exMode < 2)) ? 1 : 0;
    let nb = 0, at = 0, pl = 0, ph = 0;
    this.pclk += k << 3;
    for (; k > 0; k--) {
      if (vis) {
        if (dt === 65) this.evalSprites();
        const x = dt - 1;
        let w = fx4 === 0 ? cur : cur << fx4 | nxt >>> 32 - fx4;
        if (!bgOn || (x === 0 && !this.bgL)) w = 0;
        if (this.sprAny && sprOn && (x !== 0 || this.sprL)) {
          for (let i = 0; i < 8; i++) {
            let p = w >>> 28 - (i << 2) & 15; const s = spr[x + i];
            if (s !== 0) {
              if (p === 0) p = s & 31;
              else { if (s & 64 && x + i !== 255) this.hit = 1; if (!(s & 32)) p = s & 31; }
            }
            line[x + i] = p;
          }
        } else {
          line[x] = w >>> 28; line[x + 1] = w >>> 24 & 15; line[x + 2] = w >>> 20 & 15; line[x + 3] = w >>> 16 & 15;
          line[x + 4] = w >>> 12 & 15; line[x + 5] = w >>> 8 & 15; line[x + 6] = w >>> 4 & 15; line[x + 7] = w & 15;
        }
      }
      if (subOn) {
        this.v = v; const tile = (dt >> 3) + 2;
        this.fetchNT(tile, sl); this.fetchAT(tile); pl = this.fetchPT(0, tile, sl); ph = this.fetchPT(8, tile, sl); nb = this.ntB; at = this.atB;
      } else {
        const nt = ntOff[v >> 10 & 3]; nb = vram[nt + (v & 0x3ff)]; const a = bgTab | nb << 4 | v >> 12 & 7, p = set[a >> 10] + (a & 0x3ff);
        at = vram[nt + (0x3c0 | v >> 4 & 0x38 | v >> 2 & 7)] >> (v >> 4 & 4 | v & 2) & 3;
        pl = chr[p]; ph = chr[p + 8];
      }
      const lo = SPREAD[pl], hi = SPREAD[ph];
      cur = nxt; nxt = lo | hi << 1 | Math.imul(lo | hi, at << 2);
      v = (v & 31) === 31 ? (v & ~31) ^ 0x400 : v + 1;
      dt += 8;
    }
    this.v = v; this.cur = cur; this.nxt = nxt; this.dt = dt; this.ntB = nb; this.atB = at; this.ptL = pl; this.ptH = ph;
    if (dt === 257) { if (vis && this.ovfDot !== 0) { this.ovf = 1; this.ovfDot = 0; } this.incY(); }
  }
  preTiles() {
    const sl = this.sl;
    for (let i = 0; i < 2; i++) {
      this.fetchNT(i, sl); this.fetchAT(i);
      const lo = SPREAD[this.ptL = this.fetchPT(0, i, sl)], hi = SPREAD[this.ptH = this.fetchPT(8, i, sl)];
      this.cur = this.nxt; this.nxt = lo | hi << 1 | Math.imul(lo | hi, this.atB << 2); this.incX();
    }
    this.pclk += 16; this.dt = 337;
  }

  evalSprites() {   // dots 65-256 for the next line, done at once; only the overflow flag needs its exact dot
    const sl = this.sl, h = this.big ? 16 : 8, oam = this.oam, sec = this.sec, a0 = this.oamAddr;
    let c = 0, dot = 65, a = a0; this.spr0 = 0; this.ovfDot = 0; this.evalDone = 1;
    for (; a < 256; a += 4) {
      const y = oam[a], d = sl - y;
      if (d >= 0 && d < h) {
        if (c === 8) break;
        const o = c << 2; sec[o] = y; sec[o + 1] = oam[a + 1 & 255]; sec[o + 2] = oam[a + 2 & 255]; sec[o + 3] = oam[a + 3 & 255];
        if (a === a0) this.spr0 = 1;
        c++; dot += 8;
        if (c === 8) { a += 4; break; }
      } else dot += 2;
    }
    this.sprCnt = c;
    if (c === 8) {
      let n = a >> 2, m = a & 3;
      while (n < 64) {              // the hardware bug: once 8 are found it walks diagonally through OAM
        const d = sl - oam[n << 2 | m];
        if (d >= 0 && d < h) { this.ovfDot = dot; break; }
        n++; m = m + 1 & 3; dot += 2;
      }
    }
  }
  oamBus() {        // what $2004 shows while the PPU is busy with sprites
    const dt = this.dt;
    if (dt <= 64) return 0xff;
    if (dt > 320 || dt === 0) return this.sec[0];
    if (dt > 256) { const n = dt - 257 >> 3, k = Math.min(3, dt - 257 & 7); return n < this.sprCnt ? this.sec[n << 2 | k] : 0xff; }
    const h = this.big ? 16 : 8, oam = this.oam; let d = 65, a = this.oamAddr, c = 0;
    while (d <= dt && a < 256) {
      const y = oam[a], r = this.sl - y, inr = r >= 0 && r < h && c < 8, len = inr ? 8 : 2;
      if (dt < d + len) return oam[a + (dt - d >> 1) & 255];
      d += len; if (inr) c++; a += 4;
    }
    return oam[a & 255];
  }
  sprOne(n) {       // pattern fetch of one sprite, drawn into the line buffer for the next line
    if (n >= this.sprCnt || this.sl === 261) return;
    const o = n << 2, sec = this.sec, at = sec[o + 2], x = sec[o + 3];
    let t = sec[o + 1], row = this.sl - sec[o], a;
    if (this.big) {
      row &= 15; if (at & 128) row = 15 - row;
      a = (t & 1) << 12 | (t & 0xfe) << 4 | (row & 8) << 1 | row & 7;
    } else { row &= 7; if (at & 128) row = 7 - row; a = this.sprTab | t << 4 | row; }
    const set = this.mapper === 5 && this.mmcBig && !this.inFrame && this.lastSet ? this.chrB : this.chrA;
    const p = set[a >> 10] + (a & 0x3ff);
    let lo = this.chr[p], hi = this.chr[p + 8];
    if ((lo | hi) === 0) return;
    if (at & 64) { lo = REV[lo]; hi = REV[hi]; }
    const base = 16 | (at & 3) << 2 | at & 32 | (n === 0 && this.spr0 ? 64 : 0), spr = this.spr;
    this.sprAny = 1;
    for (let i = 0; i < 8; i++) {
      const c = lo >> 7 - i & 1 | (hi >> 7 - i & 1) << 1;
      if (c !== 0 && x + i < 256 && spr[x + i] === 0) spr[x + i] = base | c;
    }
  }

  // ------------------------------------------------------------------ MMC5
  mmcOut(ack) { this.inFrame = 0; this.mmcSc = 0; this.mmcCnt = 0; this.finewarn = 0; if (ack) this.mmcPend = 0; }
  mmcDetect(sl) {   // dot 4: the read after three equal nametable reads
    if (this.mmcCnt !== 2) {
      if (this.tail) this.warn('mmc5-missed-line', 'the MMC5 did not see the start of line ' + sl + ' (v changed between dots 337 and 2): its scanline counter is now one behind');
      this.tail = 0; return;
    }
    this.tail = 0; this.mmcCnt = 0;
    if (this.inFrame === 0) {
      this.inFrame = 1; this.mmcSc = 0; this.mmcPend = 0; this.splitY = this.m[0x201];
      if (this.strict) this.line0Check();
      return;
    }
    this.mmcSc++;
    if (this.mmcSc === this.mmcCmp && this.mmcCmp !== 0) { this.mmcPend = 1; this.mmcLineAt = this.pclk + this.mmcIrqDelay; }
  }
  line0Check() {    // tiles 0-2 of line 0 are fetched before the MMC5 is in frame, so none of its background tricks apply to them
    if (this.sl !== 0) return;
    const l = [];
    if (this.exMode === 1) l.push('extended attributes');
    if (this.splitOn && this.exMode < 2 && !this.splitR && this.splitT > 0) l.push('the vertical split');
    if (this.mmcBig && this.lastSet === 0) l.push('the 8x16 background banks ($5128-$512B were not written last)');
    if (l.length) this.warn('mmc5-line0', 'on the real chip ' + l.join(', ') + ' do not reach the first three tiles (24 pixels) of scanline 0');
  }
  mmcSnoop(a, v) {
    if (a === 0x2000) { this.mmcBig = v >> 5 & 1; if (!this.mmcBig) this.lastSet = 0; }
    else if (a === 0x2001) {
      const on = v & 0x18 ? 1 : 0;
      if (!on) this.mmcOut(0); else if (!this.mmcSub) { this.mmcOut(1); this.updIrq(); if (this.strict) this.mmcInitCheck(); }
      this.mmcSub = on;
    }
  }
  mmcInitCheck() {
    const l = [0x5100, 0x5101, 0x5104, 0x5105, 0x5200, 0x5204].filter(a => !this.mW[a - 0x5000]);
    if (this.mmcBig ? !(this.mW[0x127] && this.mW[0x12b]) : !this.mW[0x127]) l.push(this.mmcBig ? 0x512b : 0x5127);
    if (l.length) this.warn('mmc5-uninit', 'rendering starts but these MMC5 registers were never written: ' + l.map(a => hex(a, 4)).join(' '));
  }
  fillPage() { const c = this.m[0x107] & 3; this.vram.fill(this.m[0x106], 0xc00, 0xfc0); this.vram.fill(c * 0x55, 0xfc0, 0x1000); }
  mapNT5() {
    const v = this.m[0x105];
    for (let i = 0; i < 4; i++) { const s = v >> i * 2 & 3; this.ntOff[i] = s === 2 ? this.exMode < 2 ? 0x800 : 0x1000 : s << 10; }
  }
  wramOff(b) {
    const s = this.wramSize, k = b & 3, hi = b & 4;
    let o;
    if (s === 0) return -1;
    if (s <= 8192) o = hi ? -1 : 0;
    else if (s <= 16384) o = hi ? 0x2000 : 0;
    else if (s <= 32768) o = hi ? -1 : k << 13;
    else if (s <= 65536) o = (b & 7) << 13;
    else o = (b & 15) << 13;
    return o < 0 ? -1 : this.prgSize + o;
  }
  mapPrg5() {
    const m = this.m, off = this.prgOff, ram = this.prgRam, mode = m[0x100] & 3, mask = this.prgSize - 1;
    const set = (pg, reg, sub, rom) => {     // sub: low bank bits that come from the CPU address
      const r = m[reg]; let b = r & 0x7f;
      if (sub === 1) b = b & 0x7e | pg & 1; else if (sub === 3) b = b & 0x7c | pg & 3;
      if (rom || r & 0x80) { off[pg] = (b << 13) & mask; ram[pg] = 0; } else { off[pg] = this.wramOff(b); ram[pg] = 1; }
    };
    off[3] = this.wramOff(m[0x113]); ram[3] = 1;
    if (mode === 0) for (let i = 4; i < 8; i++) set(i, 0x117, 3, true);
    else {
      if (mode === 3) { set(4, 0x114, 0, false); set(5, 0x115, 0, false); } else { set(4, 0x115, 1, false); set(5, 0x115, 1, false); }
      if (mode === 1) { set(6, 0x117, 1, true); set(7, 0x117, 1, true); } else { set(6, 0x116, 0, false); set(7, 0x117, 0, true); }
    }
    this.prgHook = ram[4] | ram[5] | ram[6] | m[0x10] & 1;
  }
  mapChr5() {
    const c = this.creg, A = this.chrA, B = this.chrB, mode = this.m[0x101] & 3, k = this.chrMask;
    for (let i = 0; i < 8; i++) {
      let a, b;
      if (mode === 3) { a = c[i] << 10; b = c[8 + (i & 3)] << 10; }
      else if (mode === 2) { a = c[i | 1] >> 1 << 11 | (i & 1) << 10; b = c[8 + (i & 2 | 1)] >> 1 << 11 | (i & 1) << 10; }
      else if (mode === 1) { a = c[i | 3] >> 2 << 12 | (i & 3) << 10; b = c[11] >> 2 << 12 | (i & 3) << 10; }
      else { a = c[7] >> 3 << 13 | i << 10; b = c[11] >> 3 << 13 | i << 10; }
      A[i] = a & k; B[i] = b & k;
    }
  }
  rdMmc(a) {
    if (a >= 0x5c00) {
      const i = a & 0x3ff;
      if (this.exMode < 2) { if (this.quiet === 0) this.warn('exram-read', 'ExRAM read in mode ' + this.exMode + ' returns open bus'); return this.bus; }
      if (this.strict) {
        this.ppuRun(this.cyc * 3 + OFF_RD + this.align);
        if (this.exInit[i] === 0 && this.quiet === 0) this.warn('uninit-exram', 'read of ExRAM ' + hex(a, 4) + ' that was never written');
      }
      return this.exram[i];
    }
    switch (a) {
      case 0x5010: { this.apuRun(this.cyc); const v = (this.pcmIrq && this.m[0x10] & 0x80 ? 0x80 : 0) | 1 | this.bus & 0x7e; this.pcmIrq = 0; this.updIrq(); return v; }
      case 0x5015: this.apuRun(this.cyc); return (this.p2.len ? 1 : 0) | (this.p3.len ? 2 : 0) | this.bus & 0xfc;
      case 0x5204: {
        this.ppuRun(this.cyc * 3 + OFF_RD + this.align);
        const v = (this.mmcPend ? 128 : 0) | (this.inFrame ? 64 : 0);
        this.mmcPend = 0; this.updIrq(); this.calcSync(); return v;       // bits 0-5 read as 0 here; the wiki does not define them
      }
      case 0x5205: return this.m[0x205] * this.m[0x206] & 255;
      case 0x5206: return this.m[0x205] * this.m[0x206] >> 8;
    }
    if (this.quiet === 0) this.warn('open-bus', 'read of ' + hex(a, 4) + ', not a readable MMC5 register');
    return this.bus;
  }
  wrMmc(a, v) {
    if (a < 0x5016) { this.wrMmcAudio(a, v); return; }
    this.ppuRun(this.cyc * 3 + OFF_WR + this.align);
    if (a >= 0x5c00) {
      const i = a & 0x3ff, md = this.exMode;
      if (md === 3) { this.warn('exram-write', 'ExRAM write in mode 3 (read only) is ignored'); return; }
      if (md < 2 && !this.inFrame) { this.warn('exram-write', 'ExRAM write in mode ' + md + ' outside rendering stores 0'); v = 0; }
      this.exram[i] = v; this.exInit[i] = 1; return;
    }
    const i = a - 0x5000;
    if (this.regLog !== null) this.log(a, v);
    this.mW[i] = 1;
    if (a >= 0x5120 && a <= 0x512b) {
      const k = a - 0x5120, mode = this.m[0x101] & 3, up = this.m[0x130] & 3;
      this.creg[k] = (mode === 3 ? up << 8 | v : mode === 2 ? (up << 9 | v << 1 | v & 1) : mode === 1 ? v << 2 | v & 1 : v << 3 | v & 1) & 0x3ff;
      if (k < 8) this.lastSet = 0; else if (this.mmcBig) this.lastSet = 1;
      this.mapChr5(); return;
    }
    switch (a) {
      case 0x5100: this.m[i] = v & 3; this.mapPrg5(); break;
      case 0x5101: this.m[i] = v & 3; this.mapChr5(); break;
      case 0x5102: case 0x5103: this.m[i] = v & 3; break;
      case 0x5104: this.m[i] = v & 3; this.exMode = v & 3; this.mapNT5(); break;
      case 0x5105: this.m[i] = v; this.mapNT5(); break;
      case 0x5106: case 0x5107: this.m[i] = v; this.fillPage(); break;
      case 0x5113: case 0x5114: case 0x5115: case 0x5116: case 0x5117: this.m[i] = v; this.mapPrg5(); break;
      case 0x5130: this.m[i] = this.hasHi ? v & 3 : 0; break;
      case 0x5200: this.m[i] = v; this.splitOn = this.hasSplit ? v >> 7 : 0; this.splitR = v >> 6 & 1; this.splitT = v & 31; break;
      case 0x5201: if (this.inFrame && this.splitOn && v !== this.m[i]) this.warn('split-scroll', '$5201 is only taken over at the start of the next frame'); this.m[i] = v; break;
      case 0x5202: this.m[i] = v; break;
      case 0x5203:
        this.m[i] = v; this.mmcCmp = v; this.calcSync();
        break;
      case 0x5204: this.mmcEn = v >> 7; this.updIrq(); this.calcSync(); break;
      case 0x5205: case 0x5206: this.m[i] = v; break;
      case 0x5207: case 0x5208: case 0x5209: case 0x520a: this.warn('mmc5a', hex(a, 4) + ' exists only on the MMC5A and is not emulated'); break;
      default: this.warn('open-bus', 'write to ' + hex(a, 4) + ', not an MMC5 register');
    }
  }

  // ------------------------------------------------------------------ small mappers (for test ROMs)
  mapAll() {
    if (this.mapper === 5) { this.mapPrg5(); this.mapChr5(); this.mapNT5(); return; }
    const off = this.prgOff, n = this.prgSize - 1, b16 = (pg, b) => { off[pg] = (b << 14) & n; off[pg + 1] = ((b << 14) & n) + 0x2000; };
    off[3] = this.wramSize ? this.prgSize : -1; this.prgRam[3] = this.wramSize ? 1 : 0;
    let nt = this.hdrVert ? 0x44 : 0x50, c0 = 0, c1 = 0x1000;
    if (this.mapper === 1) {
      const c = this.m1ctl, p = this.m1p & 15; nt = [0, 0x55, 0x44, 0x50][c & 3];
      if ((c & 8) === 0) { b16(4, p & 14); b16(6, p | 1); } else if (c & 4) { b16(4, p); b16(6, 15); } else { b16(4, 0); b16(6, p); }
      if (c & 16) { c0 = this.m1c0 << 12; c1 = this.m1c1 << 12; } else { c0 = (this.m1c0 & 30) << 12; c1 = c0 | 0x1000; }
    } else if (this.mapper === 4) {
      const g = this.m3r, x = this.m3sel & 128 ? 4 : 0, y = this.m3sel & 64 ? 2 : 0, b8 = (pg, b) => { off[pg] = (b << 13) & n; };
      b8(4 + y, g[6] & 63); b8(5, g[7] & 63); b8(6 - y, 254); b8(7, 255);
      const c = [g[0] & 254, g[0] | 1, g[1] & 254, g[1] | 1, g[2], g[3], g[4], g[5]];
      for (let i = 0; i < 8; i++) this.chrA[i ^ x] = c[i] << 10 & this.chrMask;
      nt = this.m3nt ? 0x50 : 0x44; for (let i = 0; i < 4; i++) this.ntOff[i] = (nt >> i * 2 & 3) << 10;
      return;
    } else { b16(4, this.mapper === 2 ? this.bank : 0); b16(6, 255); if (this.mapper === 3) { c0 = this.bank << 13; c1 = c0 | 0x1000; } }
    for (let i = 0; i < 4; i++) { this.chrA[i] = c0 + (i << 10) & this.chrMask; this.chrA[i + 4] = c1 + (i << 10) & this.chrMask; this.ntOff[i] = (nt >> i * 2 & 3) << 10; }
  }
  wrMapper(a, v) {
    this.ppuRun(this.cyc * 3 + OFF_WR + this.align);
    if (this.mapper === 1) {
      const c = this.m1last; this.m1last = this.cyc; if (c === this.cyc - 1) return;
      if (v & 128) { this.m1sh = 16; this.m1ctl |= 12; this.mapAll(); return; }
      const f = this.m1sh & 1; this.m1sh = this.m1sh >> 1 | (v & 1) << 4;
      if (!f) return;
      const r = this.m1sh; this.m1sh = 16;
      if (a < 0xa000) this.m1ctl = r; else if (a < 0xc000) this.m1c0 = r; else if (a < 0xe000) this.m1c1 = r; else this.m1p = r;
    } else if (this.mapper === 4) {
      if (this.regLog !== null) this.log(a, v);
      switch (a & 0xe001) {
        case 0x8000: this.m3sel = v; this.mapAll(); break;
        case 0x8001: if ((this.m3sel & 7) < 6 && v !== this.m3r[this.m3sel & 7]) this.m3mid(); this.m3r[this.m3sel & 7] = v; this.mapAll(); break;
        case 0xa000: this.m3nt = v & 1; this.mapAll(); break;
        case 0xa001: break;                               // PRG RAM protect
        case 0xc000: this.m3lat = v; break;
        case 0xc001: this.m3cnt = 0; this.m3rel = 1; break;
        case 0xe000: this.mmcEn = 0; this.mmcPend = 0; this.updIrq(); this.calcSync(); break;
        case 0xe001: this.mmcEn = 1; this.calcSync(); break;
      }
      return;
    } else this.bank = v;
    this.mapAll();
  }
  // MMC3: the counter is clocked when PPU A12 rises after being low for a while.  With 8x8 sprites and the two layers in
  // different pattern tables that is once per rendered line: dot 260 (sprites at $1000) or dot 324 (background at $1000).
  // Both layers in one table, or 8x16 sprites, clock it in ways that are not emulated.
  m3dot() { return this.bgTab ? 324 : 260; }
  m3clock(at) {
    if (this.ren && !this.big && (this.bgTab >> 12) === (this.sprTab >> 12)) { this.warn('mmc3-a12', 'background and sprites use the same pattern table: the MMC3 scanline counter does not run'); return; }
    if (this.m3cnt === 0 || this.m3rel) { this.m3cnt = this.m3lat; this.m3rel = 0; } else this.m3cnt--;
    if (this.m3cnt === 0 && this.mmcEn && !this.mmcPend) { this.mmcPend = 1; this.mmcLineAt = at; }
  }
  m3bus(a) { const h = a >> 12 & 1; if (h && !this.m3a12) this.m3clock(this.pclk); this.m3a12 = h; }   // $2006 outside rendering
  m3mid() {   // a pattern bank changes while the picture is being drawn
    if (this.ren && this.sl < 240 && !(this.dt >= 256 && this.dt <= 321)) this.warn('chr-midline', 'pattern bank change at line ' + this.sl + ' dot ' + this.dt + ', outside hblank');
  }

  // ------------------------------------------------------------------ APU
  fcSched() { this.fcNext = this.fcBase + (this.fcMode ? FC5[this.fcStep] : FC4[this.fcStep]); }
  apuEvent() {
    let e = INF;
    if (this.fcMode === 0 && this.fcInh === 0 && this.fcIrq === 0) { e = this.fcStep < 3 ? this.fcBase + FC4[3] : this.fcNext; if (this.fcReset < INF && this.fcReset < e) e = this.fcReset; }
    else if (this.fcReset < INF) e = this.fcReset;
    if (this.dmLeft > 0 && this.dmFull) { const d = this.dmNext + (this.dmBits - 1) * this.dmPer; if (d < e) e = d; }
    this.apuAt = e;
  }
  quarter() {
    this.p0.env(); this.p1.env(); this.noi.env();
    if (this.trRel) this.trLin = this.trLoad; else if (this.trLin) this.trLin--;
    if (!this.trCtl) this.trRel = 0;
  }
  half(c) {
    const p0 = this.p0, p1 = this.p1, no = this.noi;
    this.lenClk = c; this.lenPre = (p0.len ? 1 : 0) | (p1.len ? 2 : 0) | (this.trLen ? 4 : 0) | (no.len ? 8 : 0);
    if (p0.len && !p0.halt) p0.len--; if (p1.len && !p1.halt) p1.len--; if (this.trLen && !this.trCtl) this.trLen--; if (no.len && !no.halt) no.len--;
    p0.sweep(); p1.sweep();
  }
  apuRun(to) {          // everything that happens at cycles <= to
    while (this.apuCyc <= to) {
      let t = to, k = 0;
      if (this.fcNext <= t) { t = this.fcNext; k = 1; }
      if (this.fcReset <= t) { t = this.fcReset; k = 2; }
      if (this.mapper === 5 && this.mmcAud <= t) { t = this.mmcAud; k = 3; }
      if (t >= this.apuCyc) this.synth(t);
      this.apuCyc = t;
      if (k === 0) { this.apuCyc = to + 1; break; }
      if (k === 1) {
        const s = this.fcStep;
        if (this.fcMode === 0) {
          if (s === 0 || s === 2) this.quarter(); else if (s === 1 || s === 4) { this.quarter(); this.half(t); }
          if (s >= 3 && this.fcInh === 0 && this.fcIrq === 0) { this.fcIrq = 1; this.fcIrqC = t; }
          if (s === 5) { this.fcStep = 0; this.fcBase += FC4[5]; } else this.fcStep = s + 1;
        } else {
          if (s === 0 || s === 2) this.quarter(); else if (s === 1 || s === 3) { this.quarter(); this.half(t); }
          if (s === 4) { this.fcStep = 0; this.fcBase += FC5[4]; } else this.fcStep = s + 1;
        }
        this.fcSched();
      } else if (k === 2) {
        this.fcReset = INF; this.fcMode = this.fcResetMode; this.fcStep = 0; this.fcBase = t; this.fcSched();
        if (this.fcMode) { this.quarter(); this.half(t); }
      } else {
        this.mmcAud += 7424; const a = this.p2, b = this.p3;
        a.env(); b.env(); if (a.len && !a.halt) a.len--; if (b.len && !b.halt) b.len--;
      }
    }
  }
  skipTo(next, per, to) { return next > to ? next : next + (Math.floor((to - next) / per) + 1) * per; }
  synth(to) {           // run the sound channels up to and including cycle `to`
    if (!this.audioOn) { while (this.dmNext <= to) { const t = this.dmNext; this.dmNext += this.dmPer; this.dmcTick(t); } return; }
    const p0 = this.p0, p1 = this.p1, p2 = this.p2, p3 = this.p3, no = this.noi, m5 = this.mapper === 5;
    const v0 = p0.level(), v1 = p1.level(), v2 = m5 ? p2.level() : 0, v3 = m5 ? p3.level() : 0;
    const vn = no.len ? no.cvol ? no.vol : no.envDec : 0, tOn = this.trLen > 0 && this.trLin > 0 && this.trPer > 1;
    const s0 = 2 * (p0.per + 1), s1 = 2 * (p1.per + 1), s2 = 2 * (p2.per + 1), s3 = 2 * (p3.per + 1), st = this.trPer + 1, sn = this.noP;
    const from = this.apuCyc - 1;
    // idle channels only keep their phase
    if (!v0) { const n = this.skipTo(p0.next, s0, to); p0.seq = p0.seq - (n - p0.next) / s0 & 7; p0.next = n; }
    if (!v1) { const n = this.skipTo(p1.next, s1, to); p1.seq = p1.seq - (n - p1.next) / s1 & 7; p1.next = n; }
    if (m5 && !v2) { const n = this.skipTo(p2.next, s2, to); p2.seq = p2.seq - (n - p2.next) / s2 & 7; p2.next = n; }
    if (m5 && !v3) { const n = this.skipTo(p3.next, s3, to); p3.seq = p3.seq - (n - p3.next) / s3 & 7; p3.next = n; }
    if (!vn) this.noNext = this.skipTo(this.noNext, sn, to);
    if (!tOn) this.trNext = this.skipTo(this.trNext, st, to);
    if (p0.next <= from) p0.next = from + 1; if (p1.next <= from) p1.next = from + 1; if (p2.next <= from) p2.next = from + 1; if (p3.next <= from) p3.next = from + 1;
    let n0 = v0 ? p0.next : INF, n1 = v1 ? p1.next : INF, n2 = v2 ? p2.next : INF, n3 = v3 ? p3.next : INF, nn = vn ? this.noNext : INF, nt = tOn ? this.trNext : INF, nd = this.dmNext;
    let o0 = v0 * DUTY[p0.duty << 3 | p0.seq], o1 = v1 * DUTY[p1.duty << 3 | p1.seq], o2 = v2 * DUTY[p2.duty << 3 | p2.seq], o3 = v3 * DUTY[p3.duty << 3 | p3.seq];
    let on = this.noLfsr & 1 ? 0 : vn, ot = TRI[this.trSeq];
    const pcm = m5 ? this.pcm * PCM_STEP : 0, g = this.expGain;
    let t = from + 1;
    while (true) {
      let mix = PULSE_MIX[o0 + o1] + TND_MIX[ot << 11 | on << 7 | this.dmOut];
      if (m5) mix -= g * (PULSE_MIX[o2 + o3] + pcm);
      if (mix !== this.mixLast) { this.blep(t, mix - this.mixLast); this.mixLast = mix; }
      t = n0; if (n1 < t) t = n1; if (n2 < t) t = n2; if (n3 < t) t = n3; if (nn < t) t = nn; if (nt < t) t = nt; if (nd < t) t = nd;
      if (t > to) break;
      if (n0 === t) { p0.seq = p0.seq - 1 & 7; n0 += s0; o0 = v0 * DUTY[p0.duty << 3 | p0.seq]; }
      if (n1 === t) { p1.seq = p1.seq - 1 & 7; n1 += s1; o1 = v1 * DUTY[p1.duty << 3 | p1.seq]; }
      if (n2 === t) { p2.seq = p2.seq - 1 & 7; n2 += s2; o2 = v2 * DUTY[p2.duty << 3 | p2.seq]; }
      if (n3 === t) { p3.seq = p3.seq - 1 & 7; n3 += s3; o3 = v3 * DUTY[p3.duty << 3 | p3.seq]; }
      if (nt === t) { this.trSeq = this.trSeq + 1 & 31; nt += st; ot = TRI[this.trSeq]; }
      if (nn === t) { const l = this.noLfsr; this.noLfsr = l >> 1 | ((l ^ l >> (this.noMode ? 6 : 1)) & 1) << 14; nn += sn; on = this.noLfsr & 1 ? 0 : vn; }
      if (nd === t) { this.dmNext = nd += this.dmPer; this.dmcTick(t); }
    }
    if (v0) p0.next = n0; if (v1) p1.next = n1; if (v2) p2.next = n2; if (v3) p3.next = n3; if (vn) this.noNext = nn; if (tOn) this.trNext = nt;
  }
  blep(t, d) {
    const pos = this.sPos + t * this.ratio, i = Math.floor(pos), acc = this.acc;
    const k = Math.floor((pos - i) * PHASES) * TAPS;
    if (i < 0 || i + TAPS > ACC_LEN) return;
    for (let j = 0; j < TAPS; j++) acc[i + j] += d * KERNEL[k + j];
  }
  drain(out) {          // integrate, filter and hand out the finished samples
    const n = Math.min(ACC_LEN - TAPS, Math.floor(this.sPos + this.cyc * this.ratio));
    if (n <= 0) return 0;
    const acc = this.acc; let s = this.integ, hp = this.hp, hi = this.hpIn, lp = this.lp;
    if (out === null) out = new Float32Array(n);
    for (let i = 0; i < n; i++) { s += acc[i]; hp = this.hpK * (hp + s - hi); hi = s; lp += this.lpK * (hp - lp); out[i] = lp; }
    this.integ = s; this.hp = hp; this.hpIn = hi; this.lp = lp;
    acc.copyWithin(0, n); acc.fill(0, ACC_LEN - n); this.sPos -= n;
    return n;
  }
  takeAudio() {
    this.apuRun(this.cyc - 1);
    const n = Math.max(0, Math.min(ACC_LEN - TAPS, Math.floor(this.sPos + this.cyc * this.ratio))), out = new Float32Array(n);
    if (n > 0) this.drain(out);
    return out;
  }

  dmcTick(t) {
    if (!this.dmSil) {
      if (this.dmSh & 1) { if (this.dmOut <= 125) this.dmOut += 2; } else if (this.dmOut >= 2) this.dmOut -= 2;
    }
    this.dmSh >>= 1;
    if (--this.dmBits === 0) {
      this.dmBits = 8;
      if (this.dmFull) { this.dmSil = 0; this.dmSh = this.dmBuf; this.dmFull = 0; if (this.dmLeft > 0) this.dmcAsk(t + 1, 1); }
      else this.dmSil = 1;
    }
  }
  dmcAsk(c, put) {      // ask for a DMC DMA; it tries to halt on the first put (reload) or get (load) cycle from c on
    if ((c + this.apuAlign & 1) !== put) c++;
    this.dmcDmaAt = c; if (c < this.dmaAt) this.dmaAt = c;
  }
  dmcGot(b) {
    this.apuRun(this.cyc - 1); this.dmBuf = b; this.dmFull = 1;
    if (this.dmLeft > 0) {
      this.dmCurAddr = this.dmCurAddr === 0xffff ? 0x8000 : this.dmCurAddr + 1;
      if (--this.dmLeft === 0) { if (this.dmLoop) { this.dmCurAddr = this.dmAddr; this.dmLeft = this.dmLen; } else if (this.dmIrqEn) this.dmIrq = 1; }
    }
    this.updIrq(); this.calcSync();
  }
  wrPulse(p, r, v, bit) {
    if (r === 0) { p.duty = v >> 6; p.halt = v >> 5 & 1; p.cvol = v >> 4 & 1; p.vol = v & 15; }
    else if (r === 1) { p.swEn = v >> 7; p.swPer = v >> 4 & 7; p.swNeg = v >> 3 & 1; p.swShift = v & 7; p.swRel = 1; }
    else if (r === 2) p.per = p.per & 0x700 | v;
    else { p.per = p.per & 0xff | (v & 7) << 8; p.seq = 0; p.envStart = 1; if (p.en && this.lenOk(bit)) p.len = LEN[v >> 3]; }
  }
  lenOk(bit) { return !(bit && this.lenClk === this.cyc && this.lenPre & bit); }     // a reload on the very cycle of a length clock is lost
  wrApu(a, v) {
    this.apuRun(this.cyc);
    if (a < 0x4004) this.wrPulse(this.p0, a & 3, v, 1);
    else if (a < 0x4008) this.wrPulse(this.p1, a & 3, v, 2);
    else switch (a) {
      case 0x4008: this.trCtl = v >> 7; this.trLoad = v & 127; break;
      case 0x400a: this.trPer = this.trPer & 0x700 | v; break;
      case 0x400b: this.trPer = this.trPer & 0xff | (v & 7) << 8; this.trRel = 1; if (this.trEn && this.lenOk(4)) this.trLen = LEN[v >> 3]; break;
      case 0x400c: this.noi.halt = v >> 5 & 1; this.noi.cvol = v >> 4 & 1; this.noi.vol = v & 15; break;
      case 0x400e: this.noP = NOISE_PER[v & 15]; this.noMode = v >> 7; break;
      case 0x400f: this.noi.envStart = 1; if (this.noi.en && this.lenOk(8)) this.noi.len = LEN[v >> 3]; break;
      case 0x4010: this.dmIrqEn = v >> 7; this.dmLoop = v >> 6 & 1; this.dmPer = DMC_PER[v & 15]; if (!this.dmIrqEn) this.dmIrq = 0; break;
      case 0x4011: this.dmOut = v & 127; break;
      case 0x4012: this.dmAddr = 0xc000 | v << 6; break;
      case 0x4013: this.dmLen = v << 4 | 1; break;
      case 0x4015:
        this.p0.en = v & 1; this.p1.en = v >> 1 & 1; this.trEn = v >> 2 & 1; this.noi.en = v >> 3 & 1;
        if (!this.p0.en) this.p0.len = 0; if (!this.p1.en) this.p1.len = 0; if (!this.trEn) this.trLen = 0; if (!this.noi.en) this.noi.len = 0;
        this.dmIrq = 0;
        if (v & 16) {
          if (this.dmLeft === 0) {
            this.dmCurAddr = this.dmAddr; this.dmLeft = this.dmLen;
            if (!this.dmFull && this.dmcDmaAt === INF) this.dmcAsk(this.cyc + 3, 0);
          }
        } else {
          this.dmLeft = 0;
          if (this.dmcDmaAt < INF) {       // stopped just before a scheduled DMA
            if (this.dmcDmaAt <= this.cyc + 3) this.dmcAbort = 1; else { this.dmcDmaAt = INF; this.dmaAt = this.oamAt; }
          } else if (this.dmFull && this.dmBits === 1) { const d = this.dmNext + 1; if (d - this.cyc <= 3) { this.dmcAsk(d, 1); this.dmcAbort = 1; } }
        }
        break;
      case 0x4017:
        this.fcLast = v; this.fcInh = v >> 6 & 1; if (this.fcInh) this.fcIrq = 0;
        this.fcResetMode = v >> 7; this.fcReset = this.cyc + (this.cyc + this.apuAlign & 1 ? 2 : 3); break;
    }
    this.updIrq(); this.calcSync();
  }
  pcmWrite(v) { if (v === 0) this.pcmIrq = 1; else { this.pcmIrq = 0; this.pcm = v; } this.updIrq(); }
  wrMmcAudio(a, v) {
    this.apuRun(this.cyc);
    if (a < 0x5004) { if (a !== 0x5001) this.wrPulse(this.p2, a & 3, v, 0); if (a === 0x5003 && this.p2.en) this.p2.len = LEN[v >> 3] & 254; }
    else if (a < 0x5008) { if (a !== 0x5005) this.wrPulse(this.p3, a & 3, v, 0); if (a === 0x5007 && this.p3.en) this.p3.len = LEN[v >> 3] & 254; }
    else if (a === 0x5010) { this.m[0x10] = v; this.mapPrg5(); this.updIrq(); }
    else if (a === 0x5011) { if (!(this.m[0x10] & 1)) this.pcmWrite(v); }
    else if (a === 0x5015) { this.p2.en = v & 1; this.p3.en = v >> 1 & 1; if (!this.p2.en) this.p2.len = 0; if (!this.p3.en) this.p3.len = 0; }
    else this.warn('open-bus', 'write to ' + hex(a, 4) + ', not an MMC5 register');
  }

  // ------------------------------------------------------------------ CPU
  getP(b) { return this.fc | (this.fz ? 2 : 0) | this.fi << 2 | this.fd << 3 | b << 4 | 32 | this.fv << 6 | (this.fn ? 128 : 0); }
  setP(v) { this.fc = v & 1; this.fz = v >> 1 & 1; this.fi = v >> 2 & 1; this.fd = v >> 3 & 1; this.fv = v >> 6 & 1; this.fn = v & 128; }
  push(v) { const s = this.s; this.wr(0x100 | s, v); if (s === 0) this.warn('stack-wrap', 'push at S=$00: the stack wrapped'); this.s = s - 1 & 255; }
  pull() { const s = this.s = this.s + 1 & 255; if (s === 0) this.warn('stack-wrap', 'pull at S=$FF: the stack wrapped'); return this.rd(0x100 | s); }
  nz(v) { this.fn = v & 128; this.fz = v === 0 ? 1 : 0; return v; }
  interrupt() {
    this.rdq(this.pc); this.rdq(this.pc);
    this.push(this.pc >> 8); this.push(this.pc & 255); this.push(this.getP(0));
    this.vector();
  }
  vector() {            // cycles 6 and 7; an NMI that arrived by the end of cycle 4 takes the sequence over
    let a = 0xfffe;
    if (this.pollA & 0x100) {
      a = 0xfffa; this.nmiPend = 0; this.pollB &= 0xff;
      if (this.nmiActive) this.warn('nmi-reentry', 'NMI arrived while the previous NMI handler had not returned');
      this.nmiActive = 1; this.nmiS = this.s;
    }
    const lo = this.rd(a); this.fi = 1; this.ip = 1; this.pc = lo | this.rd(a + 1) << 8;
  }
  imm() { const v = this.rd(this.pc); this.pc = this.pc + 1 & 0xffff; return v; }
  abs() { const l = this.imm(); return l | this.imm() << 8; }
  zpi(i) { const a = this.imm(); this.rdq(a); return a + i & 255; }
  ari(i) { const b = this.abs(), a = b + i & 0xffff; if ((a ^ b) & 0xff00) this.rdq(b & 0xff00 | a & 255); return a; }       // read: extra cycle only when a page is crossed
  awi(i) { const b = this.abs(), a = b + i & 0xffff; this.rdq(b & 0xff00 | a & 255); return a; }                              // write / modify: always
  izx() { const z = this.zpi(this.x), l = this.rd(z); return l | this.rd(z + 1 & 255) << 8; }
  izp() { const z = this.imm(), l = this.rd(z); return l | this.rd(z + 1 & 255) << 8; }
  iry() { const b = this.izp(), a = b + this.y & 0xffff; if ((a ^ b) & 0xff00) this.rdq(b & 0xff00 | a & 255); return a; }
  iwy() { const b = this.izp(), a = b + this.y & 0xffff; this.rdq(b & 0xff00 | a & 255); return a; }
  adc(v) { const a = this.a, r = a + v + this.fc; this.fc = r >> 8; this.fv = (~(a ^ v) & (a ^ r)) >> 7 & 1; this.a = this.nz(r & 255); }
  cmp(r, v) { const d = r - v; this.fc = d >= 0 ? 1 : 0; this.nz(d & 255); }
  asl(v) { this.fc = v >> 7; return this.nz(v << 1 & 255); }
  lsr(v) { this.fc = v & 1; return this.nz(v >> 1); }
  rol(v) { const c = this.fc; this.fc = v >> 7; return this.nz(v << 1 & 255 | c); }
  ror(v) { const c = this.fc; this.fc = v & 1; return this.nz(v >> 1 | c << 7); }
  bit(v) { this.fn = v & 128; this.fv = v >> 6 & 1; this.fz = (this.a & v) === 0 ? 1 : 0; }
  modify(a, k) {
    let v = this.rd(a); this.wr(a, v);
    switch (k) { case 0: v = this.asl(v); break; case 1: v = this.rol(v); break; case 2: v = this.lsr(v); break; case 3: v = this.ror(v); break; case 6: v = this.nz(v - 1 & 255); break; default: v = this.nz(v + 1 & 255); }
    this.wr(a, v); return v;
  }
  branch(c) {
    const o = this.imm();
    if (!c) return;
    const p = this.pollA, pc = this.pc, t = pc + (o << 24 >> 24) & 0xffff;    // p: lines before the operand fetch
    this.rdq(pc);
    if ((t ^ pc) & 0xff00) { this.rdq(pc & 0xff00 | t & 255); this.pollA |= p; } else this.pollA = p;
    this.pc = t;
  }
  step() {
    const pc = this.pc;
    if (this.onExec !== null) this.onExec(pc);
    this.opPc = pc;
    if (pc < 0x8000 && this.strict) this.warn('exec-low', 'code runs at ' + hex(pc, 4));
    const op = this.rd(pc);
    if (this.jam) return;
    this.pc = pc + 1 & 0xffff;
    switch (op) {
      // loads and stores
      case 0xa9: this.a = this.nz(this.imm()); break;
      case 0xa5: this.a = this.nz(this.rd(this.imm())); break;
      case 0xb5: this.a = this.nz(this.rd(this.zpi(this.x))); break;
      case 0xad: this.a = this.nz(this.rd(this.abs())); break;
      case 0xbd: this.a = this.nz(this.rd(this.ari(this.x))); break;
      case 0xb9: this.a = this.nz(this.rd(this.ari(this.y))); break;
      case 0xa1: this.a = this.nz(this.rd(this.izx())); break;
      case 0xb1: this.a = this.nz(this.rd(this.iry())); break;
      case 0xa2: this.x = this.nz(this.imm()); break;
      case 0xa6: this.x = this.nz(this.rd(this.imm())); break;
      case 0xb6: this.x = this.nz(this.rd(this.zpi(this.y))); break;
      case 0xae: this.x = this.nz(this.rd(this.abs())); break;
      case 0xbe: this.x = this.nz(this.rd(this.ari(this.y))); break;
      case 0xa0: this.y = this.nz(this.imm()); break;
      case 0xa4: this.y = this.nz(this.rd(this.imm())); break;
      case 0xb4: this.y = this.nz(this.rd(this.zpi(this.x))); break;
      case 0xac: this.y = this.nz(this.rd(this.abs())); break;
      case 0xbc: this.y = this.nz(this.rd(this.ari(this.x))); break;
      case 0x85: this.wr(this.imm(), this.a); break;
      case 0x95: this.wr(this.zpi(this.x), this.a); break;
      case 0x8d: this.wr(this.abs(), this.a); break;
      case 0x9d: this.wr(this.awi(this.x), this.a); break;
      case 0x99: this.wr(this.awi(this.y), this.a); break;
      case 0x81: this.wr(this.izx(), this.a); break;
      case 0x91: this.wr(this.iwy(), this.a); break;
      case 0x86: this.wr(this.imm(), this.x); break;
      case 0x96: this.wr(this.zpi(this.y), this.x); break;
      case 0x8e: this.wr(this.abs(), this.x); break;
      case 0x84: this.wr(this.imm(), this.y); break;
      case 0x94: this.wr(this.zpi(this.x), this.y); break;
      case 0x8c: this.wr(this.abs(), this.y); break;
      // arithmetic and logic
      case 0x69: this.adc(this.imm()); break;
      case 0x65: this.adc(this.rd(this.imm())); break;
      case 0x75: this.adc(this.rd(this.zpi(this.x))); break;
      case 0x6d: this.adc(this.rd(this.abs())); break;
      case 0x7d: this.adc(this.rd(this.ari(this.x))); break;
      case 0x79: this.adc(this.rd(this.ari(this.y))); break;
      case 0x61: this.adc(this.rd(this.izx())); break;
      case 0x71: this.adc(this.rd(this.iry())); break;
      case 0xe9: this.adc(this.imm() ^ 255); break;
      case 0xe5: this.adc(this.rd(this.imm()) ^ 255); break;
      case 0xf5: this.adc(this.rd(this.zpi(this.x)) ^ 255); break;
      case 0xed: this.adc(this.rd(this.abs()) ^ 255); break;
      case 0xfd: this.adc(this.rd(this.ari(this.x)) ^ 255); break;
      case 0xf9: this.adc(this.rd(this.ari(this.y)) ^ 255); break;
      case 0xe1: this.adc(this.rd(this.izx()) ^ 255); break;
      case 0xf1: this.adc(this.rd(this.iry()) ^ 255); break;
      case 0x29: this.a = this.nz(this.a & this.imm()); break;
      case 0x25: this.a = this.nz(this.a & this.rd(this.imm())); break;
      case 0x35: this.a = this.nz(this.a & this.rd(this.zpi(this.x))); break;
      case 0x2d: this.a = this.nz(this.a & this.rd(this.abs())); break;
      case 0x3d: this.a = this.nz(this.a & this.rd(this.ari(this.x))); break;
      case 0x39: this.a = this.nz(this.a & this.rd(this.ari(this.y))); break;
      case 0x21: this.a = this.nz(this.a & this.rd(this.izx())); break;
      case 0x31: this.a = this.nz(this.a & this.rd(this.iry())); break;
      case 0x09: this.a = this.nz(this.a | this.imm()); break;
      case 0x05: this.a = this.nz(this.a | this.rd(this.imm())); break;
      case 0x15: this.a = this.nz(this.a | this.rd(this.zpi(this.x))); break;
      case 0x0d: this.a = this.nz(this.a | this.rd(this.abs())); break;
      case 0x1d: this.a = this.nz(this.a | this.rd(this.ari(this.x))); break;
      case 0x19: this.a = this.nz(this.a | this.rd(this.ari(this.y))); break;
      case 0x01: this.a = this.nz(this.a | this.rd(this.izx())); break;
      case 0x11: this.a = this.nz(this.a | this.rd(this.iry())); break;
      case 0x49: this.a = this.nz(this.a ^ this.imm()); break;
      case 0x45: this.a = this.nz(this.a ^ this.rd(this.imm())); break;
      case 0x55: this.a = this.nz(this.a ^ this.rd(this.zpi(this.x))); break;
      case 0x4d: this.a = this.nz(this.a ^ this.rd(this.abs())); break;
      case 0x5d: this.a = this.nz(this.a ^ this.rd(this.ari(this.x))); break;
      case 0x59: this.a = this.nz(this.a ^ this.rd(this.ari(this.y))); break;
      case 0x41: this.a = this.nz(this.a ^ this.rd(this.izx())); break;
      case 0x51: this.a = this.nz(this.a ^ this.rd(this.iry())); break;
      case 0xc9: this.cmp(this.a, this.imm()); break;
      case 0xc5: this.cmp(this.a, this.rd(this.imm())); break;
      case 0xd5: this.cmp(this.a, this.rd(this.zpi(this.x))); break;
      case 0xcd: this.cmp(this.a, this.rd(this.abs())); break;
      case 0xdd: this.cmp(this.a, this.rd(this.ari(this.x))); break;
      case 0xd9: this.cmp(this.a, this.rd(this.ari(this.y))); break;
      case 0xc1: this.cmp(this.a, this.rd(this.izx())); break;
      case 0xd1: this.cmp(this.a, this.rd(this.iry())); break;
      case 0xe0: this.cmp(this.x, this.imm()); break;
      case 0xe4: this.cmp(this.x, this.rd(this.imm())); break;
      case 0xec: this.cmp(this.x, this.rd(this.abs())); break;
      case 0xc0: this.cmp(this.y, this.imm()); break;
      case 0xc4: this.cmp(this.y, this.rd(this.imm())); break;
      case 0xcc: this.cmp(this.y, this.rd(this.abs())); break;
      case 0x24: this.bit(this.rd(this.imm())); break;
      case 0x2c: this.bit(this.rd(this.abs())); break;
      // read-modify-write
      case 0x0a: this.rdq(this.pc); this.a = this.asl(this.a); break;
      case 0x2a: this.rdq(this.pc); this.a = this.rol(this.a); break;
      case 0x4a: this.rdq(this.pc); this.a = this.lsr(this.a); break;
      case 0x6a: this.rdq(this.pc); this.a = this.ror(this.a); break;
      case 0x06: this.modify(this.imm(), 0); break;
      case 0x16: this.modify(this.zpi(this.x), 0); break;
      case 0x0e: this.modify(this.abs(), 0); break;
      case 0x1e: this.modify(this.awi(this.x), 0); break;
      case 0x26: this.modify(this.imm(), 1); break;
      case 0x36: this.modify(this.zpi(this.x), 1); break;
      case 0x2e: this.modify(this.abs(), 1); break;
      case 0x3e: this.modify(this.awi(this.x), 1); break;
      case 0x46: this.modify(this.imm(), 2); break;
      case 0x56: this.modify(this.zpi(this.x), 2); break;
      case 0x4e: this.modify(this.abs(), 2); break;
      case 0x5e: this.modify(this.awi(this.x), 2); break;
      case 0x66: this.modify(this.imm(), 3); break;
      case 0x76: this.modify(this.zpi(this.x), 3); break;
      case 0x6e: this.modify(this.abs(), 3); break;
      case 0x7e: this.modify(this.awi(this.x), 3); break;
      case 0xc6: this.modify(this.imm(), 6); break;
      case 0xd6: this.modify(this.zpi(this.x), 6); break;
      case 0xce: this.modify(this.abs(), 6); break;
      case 0xde: this.modify(this.awi(this.x), 6); break;
      case 0xe6: this.modify(this.imm(), 7); break;
      case 0xf6: this.modify(this.zpi(this.x), 7); break;
      case 0xee: this.modify(this.abs(), 7); break;
      case 0xfe: this.modify(this.awi(this.x), 7); break;
      // registers and flags
      case 0xaa: this.rdq(this.pc); this.x = this.nz(this.a); break;
      case 0xa8: this.rdq(this.pc); this.y = this.nz(this.a); break;
      case 0x8a: this.rdq(this.pc); this.a = this.nz(this.x); break;
      case 0x98: this.rdq(this.pc); this.a = this.nz(this.y); break;
      case 0xba: this.rdq(this.pc); this.x = this.nz(this.s); break;
      case 0x9a: this.rdq(this.pc); this.s = this.x; break;
      case 0xe8: this.rdq(this.pc); this.x = this.nz(this.x + 1 & 255); break;
      case 0xc8: this.rdq(this.pc); this.y = this.nz(this.y + 1 & 255); break;
      case 0xca: this.rdq(this.pc); this.x = this.nz(this.x - 1 & 255); break;
      case 0x88: this.rdq(this.pc); this.y = this.nz(this.y - 1 & 255); break;
      case 0x18: this.rdq(this.pc); this.fc = 0; break;
      case 0x38: this.rdq(this.pc); this.fc = 1; break;
      case 0xb8: this.rdq(this.pc); this.fv = 0; break;
      case 0xd8: this.rdq(this.pc); this.fd = 0; break;
      case 0xf8: this.rdq(this.pc); this.fd = 1; break;
      case 0x58: this.rdq(this.pc); this.fi = 0; break;
      case 0x78: this.rdq(this.pc); this.fi = 1; break;
      case 0xea: this.rdq(this.pc); break;
      // stack and jumps
      case 0x48: this.rdq(this.pc); this.push(this.a); break;
      case 0x08: this.rdq(this.pc); this.push(this.getP(1)); break;
      case 0x68: this.rdq(this.pc); this.rdq(0x100 | this.s); this.a = this.nz(this.pull()); break;
      case 0x28: this.rdq(this.pc); this.rdq(0x100 | this.s); this.setP(this.pull()); break;
      case 0x4c: this.pc = this.abs(); break;
      case 0x6c: { const p = this.abs(), l = this.rd(p); this.pc = l | this.rd(p & 0xff00 | p + 1 & 255) << 8; break; }
      case 0x20: { const l = this.imm(); this.rdq(0x100 | this.s); this.push(this.pc >> 8); this.push(this.pc & 255); this.pc = l | this.rd(this.pc) << 8; break; }
      case 0x60: { this.rdq(this.pc); this.rdq(0x100 | this.s); const l = this.pull(), h = this.pull(); this.pc = l | h << 8; this.rdq(this.pc); this.pc = this.pc + 1 & 0xffff; break; }
      case 0x40: {
        this.rdq(this.pc); if (this.nmiActive && this.s === this.nmiS) this.nmiActive = 0;
        this.rdq(0x100 | this.s); this.setP(this.pull()); this.ip = this.fi;
        const l = this.pull(); this.pc = l | this.pull() << 8; break;
      }
      case 0x00:
        this.warn('brk', 'BRK at ' + hex(pc, 4));
        this.rdq(this.pc); this.pc = this.pc + 1 & 0xffff; this.push(this.pc >> 8); this.push(this.pc & 255); this.push(this.getP(1));
        this.vector(); return;
      case 0x10: this.branch(!this.fn); break;
      case 0x30: this.branch(this.fn); break;
      case 0x50: this.branch(!this.fv); break;
      case 0x70: this.branch(this.fv); break;
      case 0x90: this.branch(!this.fc); break;
      case 0xb0: this.branch(this.fc); break;
      case 0xd0: this.branch(!this.fz); break;
      case 0xf0: this.branch(this.fz); break;
      default: this.illegal(op, pc);
    }
    const q = this.pollA;
    if (q !== 0 && ((q & 0x100) !== 0 || this.ip === 0)) this.interrupt();
    this.ip = this.fi;
  }
  illegal(op, pc) {
    this.warn('illegal', 'illegal opcode ' + hex(op, 2) + ' at ' + hex(pc, 4));
    const lo = op & 31, y = (op & 0xc0) === 0x80;       // SAX/LAX-style ops index with Y where others use X
    if ((op & 3) === 3) {
      const k = op >> 5;
      if (lo === 0x0b) {
        const v = this.imm();
        switch (k) {
          case 0: case 1: this.a = this.nz(this.a & v); this.fc = this.a >> 7; return;                   // ANC
          case 2: this.a = this.lsr(this.a & v); return;                                                  // ALR
          case 3: { const t = this.a & v; this.a = this.nz(t >> 1 | this.fc << 7); this.fc = this.a >> 6 & 1; this.fv = (this.a >> 6 ^ this.a >> 5) & 1; return; }   // ARR
          case 4: this.a = this.nz((this.a | 0xee) & this.x & v); return;                                 // XAA, unstable
          case 5: this.a = this.x = this.nz((this.a | 0xff) & v); return;                                 // LXA, unstable
          case 6: { const t = (this.a & this.x) - v; this.fc = t >= 0 ? 1 : 0; this.x = this.nz(t & 255); return; }  // AXS
          default: this.adc(v ^ 255); return;
        }
      }
      if (lo === 0x1b && (k === 4 || k === 5)) {
        if (k === 5) { const v = this.rd(this.ari(this.y)) & this.s; this.a = this.x = this.s = this.nz(v); return; }          // LAS
        this.s = this.a & this.x; this.shx(this.y, this.s); return;                                                           // TAS
      }
      if (k === 4 && (lo === 0x13 || lo === 0x1f)) { if (lo === 0x1f) this.shx(this.y, this.a & this.x); else { const b = this.izp(); this.shs(b, this.y, this.a & this.x); } return; }
      const w = k !== 5; let a;
      switch (lo) {
        case 0x03: a = this.izx(); break;
        case 0x07: a = this.imm(); break;
        case 0x0f: a = this.abs(); break;
        case 0x13: a = w ? this.iwy() : this.iry(); break;
        case 0x17: a = this.zpi(y ? this.y : this.x); break;
        case 0x1b: a = w ? this.awi(this.y) : this.ari(this.y); break;
        default: a = w ? this.awi(this.x) : this.ari(this.y);
      }
      if (k === 4) { this.wr(a, this.a & this.x); return; }                       // SAX
      if (k === 5) { this.a = this.x = this.nz(this.rd(a)); return; }             // LAX
      const v = this.modify(a, k);
      if (k === 0) this.a = this.nz(this.a | v); else if (k === 1) this.a = this.nz(this.a & v); else if (k === 2) this.a = this.nz(this.a ^ v);
      else if (k === 3) this.adc(v); else if (k === 6) this.cmp(this.a, v); else this.adc(v ^ 255);
      return;
    }
    if (op === 0x9c) { this.shx(this.x, this.y); return; }
    if (op === 0x9e) { this.shx(this.y, this.x); return; }
    if ((op & 31) === 0x12 || (op & 0x9f) === 0x02) { this.jam = 1; this.pc = pc; this.warn('jam', 'the CPU stopped at ' + hex(pc, 4)); return; }
    // NOPs with an operand
    switch (lo) {
      case 0x00: case 0x02: case 0x09: this.imm(); break;
      case 0x04: this.rdq(this.imm()); break;
      case 0x0c: this.rdq(this.abs()); break;
      case 0x14: this.rdq(this.zpi(this.x)); break;
      case 0x1c: this.rdq(this.ari(this.x)); break;
      default: this.rdq(this.pc);
    }
  }
  shx(i, r) { this.shs(this.abs(), i, r); }
  shs(b, i, r) { let a = b + i & 0xffff; this.rdq(b & 0xff00 | a & 255); const v = r & (b >> 8) + 1; if ((a ^ b) & 0xff00) a = a & 255 | v << 8; this.wr(a, v & 255); }
}


NES.PALETTE = PALETTE;
const RGBA = new Uint32Array(512);
for (let i = 0; i < 512; i++) {
  const c = parseInt(PALETTE[i & 63].slice(1), 16), e = i >> 6, k = 0.746;
  let r = c >> 16, g = c >> 8 & 255, b = c & 255;
  if ((i & 15) < 14) { if (e & 6) r *= k; if (e & 5) g *= k; if (e & 3) b *= k; }
  RGBA[i] = (255 << 24 | Math.round(b) << 16 | Math.round(g) << 8 | Math.round(r)) >>> 0;
}
return NES;
});
