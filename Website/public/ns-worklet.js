// Voice Clean v1 — spectral noise suppressor (ANC) for the rider microphone. Runs on the audio thread.
//
// Why: the browser's own noise suppression is tuned for a quiet office. On a bike the noise (engine, wind, road,
// helmet hiss) is much louder than the voice. This stage works per frequency band, so it removes the noise
// UNDER the voice too, not only between words.
//
//  - 512-point FFT, 50 % overlap, sqrt-Hann windows (perfect reconstruction): about 8 ms delay.
//  - Noise is tracked per band with "minimum statistics": the quietest level of each band over the last ~1.5 s
//    is the noise floor, so it follows engine revs and wind by itself and never mistakes a long vowel for noise.
//  - Wiener gain with a decision-directed a-priori SNR (Ephraim-Malah): smooth, no "birdie" / musical noise.
//  - Gains are smoothed over frequency and time, with a fast attack so the first syllable is not softened.
//  - Level: 0 = off (same delay, dry), 1 = standard, 2 = max. Changing level never clicks (20 ms cross-fade).
//
// The DSP core (VoiceClean) has no Web Audio dependency, so it can be unit-tested in Node.
'use strict';

const VC_LEVELS = [
  { mix: 0, gmin: 1,     os: 1    },   // 0 off
  { mix: 1, gmin: 0.12,  os: 1.0  },   // 1 standard: noise floor about -18 dB, voice left natural
  { mix: 1, gmin: 0.04,  os: 1.25 }    // 2 max:      noise floor about -28 dB (tuned so the voice is not eaten: more over-subtraction made it worse)
];

class VoiceClean {
  constructor(sr, block) {
    this.sr = sr || 48000;
    const Q = block || 128, N = this.sr > 60000 ? 1024 : 512, H = N >> 1, B = H + 1;
    this.N = N; this.H = H; this.B = B;
    this.P = (H % Q === 0) ? N - Q : N - 1;                  // output delay in samples (dry path uses the same delay)
    // windows + FFT tables
    this.win = new Float32Array(N);
    for (let i = 0; i < N; i++) this.win[i] = Math.sqrt(0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
    this.cs = new Float64Array(H); this.sn = new Float64Array(H);
    for (let i = 0; i < H; i++) { const a = -2 * Math.PI * i / N; this.cs[i] = Math.cos(a); this.sn[i] = Math.sin(a); }
    this.rev = new Uint16Array(N);
    for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); this.rev[i] = r; }
    this.re = new Float32Array(N); this.im = new Float32Array(N);
    // streaming buffers
    this.ring = new Float32Array(N); this.rw = 0; this.hc = 0; this.started = false;
    this.ola = new Float32Array(N);
    this.F = new Float32Array(N * 4); this.fr = 0; this.fw = 0; this.fn = 0;                // wet FIFO
    for (let i = 0; i < this.P; i++) { this.F[this.fw] = 0; this.fw = (this.fw + 1) % this.F.length; this.fn++; }
    this.dry = new Float32Array(Math.max(1, this.P)); this.dw = 0;                           // dry delay line
    // per-band state
    this.ps = new Float32Array(B); this.cur = new Float32Array(B); this.noise = new Float32Array(B);
    this.U = 6; this.hist = new Float32Array(this.U * B).fill(1e30); this.hi = 0;           // 6 sub-windows ~ 1.5 s
    this.subLen = Math.max(8, Math.round(0.25 * this.sr / H)); this.sub = 0;
    this.avg = new Float32Array(B); this.ms = new Float32Array(B); this.hang = 0;
    this.k1 = Math.max(1, Math.round(500 * N / this.sr)); this.k2 = Math.min(H - 1, Math.round(3500 * N / this.sr));   // speech band used to spot pauses: 500 Hz and up, so a gust / rev that only raises the low rumble is not mistaken for a voice
    this.Pw = new Float32Array(B); this.gr = new Float32Array(B).fill(1); this.gt = new Float32Array(B).fill(1);
    this.ap = new Float32Array(B);
    this.frames = 0; this.first = true;
    this.a = 0.8; this.bias = 1.7; this.beta = 0.96; this.thr = 4; this.cap = 10; this.rate = 0.12;   // pause threshold (x noise floor), max noise vs min-stat, mean-tracking speed
    this.warm = Math.round(0.5 * this.sr / H);                                               // no suppression while the first noise estimate settles
    this.m = 0; this.mt = 0; this.step = 1 / (0.02 * this.sr);
    this.setLevel(1); this.m = this.mt;
  }
  setLevel(l) {
    l = l | 0; if (l < 0) l = 0; if (l >= VC_LEVELS.length) l = VC_LEVELS.length - 1;
    const v = VC_LEVELS[l]; this.level = l; this.mt = v.mix; this.gmin = v.gmin; this.os = v.os;
  }
  fft(re, im, inv) {
    const N = this.N, rev = this.rev, cs = this.cs, sn = this.sn;
    for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const wr = cs[k], wi = inv ? -sn[k] : sn[k], a = i + j, b = a + half;
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
  }
  frame() {
    const N = this.N, H = this.H, B = this.B, re = this.re, im = this.im, win = this.win, ring = this.ring;
    for (let i = 0, r = this.rw; i < N; i++) { re[i] = ring[r] * win[i]; im[i] = 0; if (++r >= N) r = 0; }
    this.fft(re, im, false);
    const P = this.Pw, ps = this.ps, cur = this.cur, hist = this.hist, noise = this.noise, a = this.a, U = this.U;
    for (let k = 0; k < B; k++) P[k] = re[k] * re[k] + im[k] * im[k];
    // 1) noise floor per band: smoothed power -> minimum over ~1.5 s
    for (let k = 0; k < B; k++) {
      const pf = (k > 0 && k < H) ? 0.25 * P[k - 1] + 0.5 * P[k] + 0.25 * P[k + 1] : P[k];
      if (this.first) { ps[k] = pf; cur[k] = pf; } else ps[k] = a * ps[k] + (1 - a) * pf;
      if (ps[k] < cur[k]) cur[k] = ps[k];
    }
    this.first = false;
    if (++this.sub >= this.subLen) { this.sub = 0; hist.set(cur, this.hi * B); this.hi = (this.hi + 1) % U; cur.set(ps); }
    const ms = this.ms, avg = this.avg;
    for (let k = 0; k < B; k++) { let m = cur[k]; for (let u = 0; u < U; u++) { const h = hist[u * B + k]; if (h < m) m = h; } ms[k] = m * this.bias + 1e-10; }
    // 1b) minimum statistics under-estimates noise that moves between bands (engine revs, gusts). So, while nobody talks
    //     (frame power in the speech band close to the noise floor) the real MEAN noise power is tracked as well.
    let sp = 0, sn = 0; for (let k = this.k1; k <= this.k2; k++) { sp += P[k]; sn += ms[k]; }
    if (this.frames === 0) avg.set(ms);
    if (sp < this.thr * sn) { if (this.hang > 0) this.hang--; else for (let k = 0; k < B; k++) { const pf = (k > 0 && k < H) ? 0.25 * P[k - 1] + 0.5 * P[k] + 0.25 * P[k + 1] : P[k]; avg[k] += (pf - avg[k]) * this.rate; } }
    else this.hang = Math.round(0.1 * this.sr / H);                       // speech just started: wait 100 ms before trusting the next pause
    for (let k = 0; k < B; k++) { const lo = 0.7 * ms[k], hi = this.cap * ms[k]; noise[k] = avg[k] < lo ? lo : (avg[k] > hi ? hi : avg[k]); }
    // 2) Wiener gain with decision-directed a-priori SNR
    const gr = this.gr, gt = this.gt, ap = this.ap, os = this.os, beta = this.beta;
    const wv = this.frames < this.warm ? this.frames / this.warm : 1, gmin = 1 - wv * (1 - this.gmin);
    for (let k = 0; k < B; k++) {
      const lam = noise[k] * os, gam = P[k] / lam, inst = gam - 1;
      let xi = beta * ap[k] / lam + (1 - beta) * (inst > 0 ? inst : 0);
      if (inst > 5 && xi < 0.5 * inst) xi = 0.5 * inst;                 // clear speech onset: trust the instant SNR, do not soften the first syllable
      let g = xi / (1 + xi); if (g < gmin) g = gmin;
      gr[k] = g;
    }
    for (let k = 0; k < B; k++) {
      const g = (k > 0 && k < H) ? 0.2 * gr[k - 1] + 0.6 * gr[k] + 0.2 * gr[k + 1] : gr[k];   // smooth over frequency
      const t = gt[k]; gt[k] = g > t ? g : t * 0.55 + g * 0.45;                                // fast attack, short release
      const f = gt[k]; ap[k] = f * f * P[k];
      re[k] *= f; im[k] *= f; if (k > 0 && k < H) { re[N - k] *= f; im[N - k] *= f; }
    }
    this.frames++;
    // 3) back to time domain, overlap-add
    this.fft(re, im, true);
    const ola = this.ola, F = this.F, FL = F.length, inv = 1 / N;
    for (let i = 0; i < N; i++) ola[i] += re[i] * win[i] * inv;
    for (let i = 0; i < H; i++) { F[this.fw] = ola[i]; this.fw = (this.fw + 1) % FL; }
    this.fn += H;
    ola.copyWithin(0, H); ola.fill(0, H);
  }
  process(x, y) {
    const n = x.length, N = this.N, H = this.H, ring = this.ring;
    for (let i = 0; i < n; i++) {                                         // 1) feed the analysis ring, run a frame every H samples
      let s = x[i]; if (!(s === s) || s > 4 || s < -4) s = 0;             // never let NaN / garbage into the filter state
      ring[this.rw] = s; if (++this.rw >= N) this.rw = 0;
      if (++this.hc >= (this.started ? H : N)) { this.hc = 0; this.started = true; this.frame(); }
    }
    const F = this.F, FL = F.length, dry = this.dry, DL = dry.length;
    for (let i = 0; i < n; i++) {                                         // 2) output = cross-fade of delayed dry and processed voice
      let w = 0; if (this.fn > 0) { w = F[this.fr]; this.fr = (this.fr + 1) % FL; this.fn--; }
      let xi = x[i]; if (!(xi === xi) || xi > 4 || xi < -4) xi = 0;
      const d = dry[this.dw]; dry[this.dw] = xi; if (++this.dw >= DL) this.dw = 0;
      if (this.m < this.mt) { this.m += this.step; if (this.m > this.mt) this.m = this.mt; }
      else if (this.m > this.mt) { this.m -= this.step; if (this.m < this.mt) this.m = this.mt; }
      y[i] = d + (w - d) * this.m;
    }
  }
}

if (typeof AudioWorkletProcessor !== 'undefined' && typeof registerProcessor === 'function') {
  class VoiceCleanProcessor extends AudioWorkletProcessor {
    constructor(o) {
      super();
      const po = (o && o.processorOptions) || {};
      this.c = new VoiceClean(sampleRate, 128);
      this.c.setLevel(typeof po.level === 'number' ? po.level : 1); this.c.m = this.c.mt;
      this.port.onmessage = e => { const d = e.data; if (d && typeof d.level === 'number') this.c.setLevel(d.level); };
    }
    process(inputs, outputs) {
      const x = inputs[0] && inputs[0][0], o = outputs[0];
      if (!o || !o[0]) return true;
      const y = o[0];
      if (!x) { y.fill(0); return true; }
      try { this.c.process(x, y); } catch (e) { y.set(x); }               // never break the call: on any error just pass the voice through
      for (let c = 1; c < o.length; c++) o[c].set(y);
      return true;
    }
  }
  registerProcessor('voice-clean', VoiceCleanProcessor);
}
if (typeof module !== 'undefined' && module.exports) module.exports = { VoiceClean, VC_LEVELS };
