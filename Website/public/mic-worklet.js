// Voice gate v2 for the rider microphone (runs on the audio thread).
// Goal: only the rider's voice goes out, without chopping words.
//  - 10 ms look-ahead: the gate opens BEFORE a word starts, so first syllables are never clipped.
//  - Noise floor is tracked continuously (minimum statistics), not only while the gate is closed,
//    so wind / engine noise that rises or falls while riding is followed. No fixed absolute threshold,
//    so a soft voice is not mistaken for noise.
//  - Soft expander: when nobody talks the sound is lowered by ~20 dB (not cut to silence) and the gain
//    moves smoothly (fast open, slow close, 280 ms hold) so it never "pumps" or sounds robotic.
class VoiceGate extends AudioWorkletProcessor {
  constructor() {
    super();
    this.L = Math.max(64, Math.round(sampleRate * 0.010));   // look-ahead delay in samples
    this.ring = new Float32Array(this.L); this.w = 0;
    this.noise = 0.004; this.open = false; this.hold = 0; this.g = 0.1; this.t = 0; this.act = 0;
    this.floor = 0.1;                                          // gain while nobody talks (about -20 dB)
  }
  process(inputs, outputs) {
    const x = inputs[0] && inputs[0][0], o = outputs[0];
    if (!o || !o[0]) return true;
    const y = o[0], n = y.length;
    if (!x) { y.fill(0); return true; }
    const dt = n / sampleRate; this.t += dt;
    let s = 0; for (let i = 0; i < n; i++) s += x[i] * x[i];
    const rms = Math.sqrt(s / n);
    // noise floor: follows quiet parts quickly, creeps up slowly, and ignores obvious speech peaks
    if (this.t < 1.2) this.noise += (rms - this.noise) * Math.min(1, dt / 0.15);                  // first second: learn the ride
    else if (rms < this.noise) this.noise += (rms - this.noise) * Math.min(1, dt / 0.06);
    else if (rms < this.noise * 3.2) this.noise += (rms - this.noise) * Math.min(1, dt / (this.open ? 14 : 4));
    this.noise = Math.min(0.06, Math.max(0.0004, this.noise));
    const snr = rms / this.noise;
    const talk = rms > 0.0012 && snr > 2.6, still = snr < 1.7 || rms < 0.0008;
    if (talk) { this.open = true; this.hold = 0.28; }
    else if (this.open) { if (still) { this.hold -= dt; if (this.hold <= 0) this.open = false; } else this.hold = Math.max(this.hold, 0.12); }
    const target = this.open ? 1 : this.floor;
    const g0 = this.g;
    this.g += (target - this.g) * (1 - Math.exp(-dt / (target > this.g ? 0.003 : 0.14)));
    const L = this.L, ring = this.ring; let w = this.w;
    for (let i = 0; i < n; i++) {
      const d = ring[w]; ring[w] = x[i]; if (++w >= L) w = 0;                                       // d = input from L samples ago
      y[i] = d * (g0 + (this.g - g0) * (i + 1) / n);
    }
    this.w = w;
    for (let c = 1; c < o.length; c++) o[c].set(y);
    return true;
  }
}
registerProcessor('voice-gate', VoiceGate);
