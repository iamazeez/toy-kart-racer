// Toy Kart Racer — all sound is synthesised with Web Audio: no audio files.
// Buses: music, ambience, sfx and engine -> compressor -> speakers, with a shared reverb.

const THEMES = {
  //            tempo  root (MIDI)  scale (semitones)      lead wave   ambience
  meadow:   { bpm: 120, root: 60, scale: [0, 2, 4, 7, 9],    lead: 'square',   amb: 'meadow' },
  candy:    { bpm: 132, root: 65, scale: [0, 2, 4, 7, 9],    lead: 'triangle', amb: 'candy' },
  snow:     { bpm: 104, root: 62, scale: [0, 2, 4, 7, 9],    lead: 'sine',     amb: 'snow', bells: true },
  beach:    { bpm: 112, root: 57, scale: [0, 2, 4, 7, 9],    lead: 'marimba',  amb: 'beach' },
  city:     { bpm: 124, root: 58, scale: [0, 3, 5, 7, 10],   lead: 'sawtooth', amb: 'city' },
};
const PROG = [[0, 4, 7], [7, 11, 14], [9, 12, 16], [5, 9, 12]]; // I  V  vi  IV
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

export function createAudio() {
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; }
  const now = () => ctx.currentTime;

  // ---------- mixing ----------
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
  const master = ctx.createGain(); master.gain.value = 0.8;
  master.connect(comp); comp.connect(ctx.destination);
  const bus = (v) => { const g = ctx.createGain(); g.gain.value = v; g.connect(master); return g; };
  const musicBus = bus(0.16), ambBus = bus(0.22), sfxBus = bus(0.55), engineBus = bus(0.5);
  // reverb: a generated 2.2 s impulse
  const verb = ctx.createConvolver();
  const len = ctx.sampleRate * 2.2, ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3; }
  verb.buffer = ir;
  const verbOut = ctx.createGain(); verbOut.gain.value = 0.35; verb.connect(verbOut); verbOut.connect(master);
  const send = (node, amt) => { const g = ctx.createGain(); g.gain.value = amt; node.connect(g); g.connect(verb); };
  send(musicBus, 0.25); send(ambBus, 0.4); send(sfxBus, 0.15);

  // white noise buffer shared by everything
  const nbuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  { const d = nbuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const noiseSrc = () => { const s = ctx.createBufferSource(); s.buffer = nbuf; s.loop = true; return s; };

  // ---------- one-shot helpers ----------
  function tone(out, freq, t, dur, { type = 'sine', vol = 0.3, slide = 0, attack = 0.005, vib = 0 } = {}) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    if (vib) { const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = 6; lg.gain.value = freq * vib; l.connect(lg); lg.connect(o.frequency); l.start(t); l.stop(t + dur + 0.1); }
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.05);
  }
  function burst(out, t, dur, { vol = 0.3, type = 'bandpass', from = 1000, to = 0, q = 1 } = {}) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = nbuf; f.type = type; f.Q.value = q; f.frequency.setValueAtTime(from, t);
    if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(out); s.start(t, Math.random()); s.stop(t + dur + 0.05);
  }
  // marimba-ish pluck: sine + quiet octave, fast decay
  function pluck(out, freq, t, vol) {
    tone(out, freq, t, 0.35, { vol, attack: 0.002 });
    tone(out, freq * 4, t, 0.08, { vol: vol * 0.25, attack: 0.002 });
  }

  // ---------- engine (continuous) ----------
  const eng = {};
  {
    eng.o1 = ctx.createOscillator(); eng.o1.type = 'sawtooth';
    eng.o2 = ctx.createOscillator(); eng.o2.type = 'sawtooth'; eng.o2.detune.value = 14;
    eng.sub = ctx.createOscillator(); eng.sub.type = 'sine';
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256); for (let i = 0; i < 256; i++) { const x = i / 128 - 1; curve[i] = Math.tanh(x * 2.5); }
    shaper.curve = curve;
    eng.lp = ctx.createBiquadFilter(); eng.lp.type = 'lowpass'; eng.lp.Q.value = 3;
    eng.chug = ctx.createGain(); eng.chug.gain.value = 0.7;          // putt-putt amplitude wobble
    eng.lfo = ctx.createOscillator(); eng.lfo.type = 'sine';
    const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 0.3; eng.lfo.connect(lfoAmt); lfoAmt.connect(eng.chug.gain);
    eng.out = ctx.createGain(); eng.out.gain.value = 0;
    const mix = ctx.createGain(); mix.gain.value = 0.35;
    [eng.o1, eng.o2].forEach((o) => o.connect(mix));
    const subG = ctx.createGain(); subG.gain.value = 0.6; eng.sub.connect(subG); subG.connect(eng.lp);
    mix.connect(shaper); shaper.connect(eng.lp); eng.lp.connect(eng.chug); eng.chug.connect(eng.out); eng.out.connect(engineBus);
    [eng.o1, eng.o2, eng.sub, eng.lfo].forEach((o) => o.start());
    // tyre screech, off-road rumble, boost wind
    const mk = (type, freq, q) => { const s = noiseSrc(), f = ctx.createBiquadFilter(), g = ctx.createGain(); f.type = type; f.frequency.value = freq; f.Q.value = q; g.gain.value = 0; s.connect(f); f.connect(g); g.connect(sfxBus); s.start(); return { f, g }; };
    eng.screech = mk('bandpass', 2600, 9);
    eng.rumble = mk('lowpass', 180, 1);
    eng.wind = mk('highpass', 1200, 0.7);
  }

  // ---------- music sequencer ----------
  let theme = THEMES.meadow, step = 0, nextT = 0, playing = false, melody = [];
  function makeMelody(seed) {
    let s = seed; const r = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const notes = []; let deg = 2;
    for (let i = 0; i < 64; i++) {                       // 4 bars x 16 sixteenths
      if (i % 2) { notes.push(null); continue; }          // eighth-note melody
      if (r() < 0.22) { notes.push(null); continue; }
      deg = Math.max(0, Math.min(9, deg + Math.round((r() - 0.5) * 4)));
      notes.push(deg);
    }
    return notes;
  }
  function scheduleStep(t) {
    const spb = 60 / theme.bpm / 4, bar = Math.floor(step / 16) % 4, s16 = step % 16;
    const chord = PROG[bar], root = theme.root;
    // drums
    if (s16 % 8 === 0) tone(musicBus, 120, t, 0.18, { vol: 0.9, slide: 0.35 });                  // kick
    if (s16 === 4 || s16 === 12) burst(musicBus, t, 0.14, { vol: 0.35, from: 1800, q: 0.8 });       // snare
    if (s16 % 2 === 0) burst(musicBus, t, theme.bells ? 0.12 : 0.04, { vol: theme.bells ? 0.12 : 0.1, type: 'highpass', from: theme.bells ? 6000 : 8000 }); // hat / sleigh bells
    // bass on the beat
    if (s16 % 4 === 0) tone(musicBus, mtof(root - 24 + chord[0] + (s16 === 8 ? 7 : 0)), t, spb * 3.5, { type: 'triangle', vol: 0.55 });
    // chord stabs on the off-beat
    if (s16 % 8 === 4) chord.forEach((n) => tone(musicBus, mtof(root + n), t, spb * 2, { type: 'triangle', vol: 0.08 }));
    // melody
    const m = melody[step % 64];
    if (m !== null) {
      const oct = Math.floor(m / 5), f = mtof(root + 12 + theme.scale[m % 5] + oct * 12);
      if (theme.lead === 'marimba') pluck(musicBus, f, t, 0.22);
      else tone(musicBus, f, t, spb * 1.8, { type: theme.lead, vol: theme.lead === 'square' || theme.lead === 'sawtooth' ? 0.06 : 0.16, vib: 0.006 });
    }
    step++;
  }
  setInterval(() => {
    if (!playing || ctx.state !== 'running') return;
    if (nextT < now()) nextT = now() + 0.05;
    while (nextT < now() + 0.15) { scheduleStep(nextT); nextT += 60 / theme.bpm / 4; }
  }, 30);

  // ---------- ambience ----------
  const amb = { breeze: null, waves: null, wind: null, hum: null };
  {
    const mk = (type, freq) => { const s = noiseSrc(), f = ctx.createBiquadFilter(), g = ctx.createGain(); f.type = type; f.frequency.value = freq; g.gain.value = 0; s.connect(f); f.connect(g); g.connect(ambBus); s.start(); return { f, g }; };
    amb.breeze = mk('lowpass', 500);
    amb.waves = mk('lowpass', 700);
    amb.wind = mk('bandpass', 500); amb.wind.f.Q.value = 2;
    amb.hum = mk('lowpass', 260);   // far-off traffic
  }
  let ambName = '', nextCritter = 0;
  function ambienceTick() {
    const t = now();
    // slow swells
    if (ambName === 'beach') amb.waves.g.gain.setTargetAtTime(0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 0.7)), t, 0.3);
    if (ambName === 'snow') { amb.wind.f.frequency.setTargetAtTime(380 + 260 * Math.sin(t * 0.4) + 80 * Math.sin(t * 1.3), t, 0.2); }
    if (t < nextCritter) return;
    if (ambName === 'meadow') {             // birds: two or three quick chirps
      const base = 2400 + Math.random() * 1600, n = 2 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) tone(ambBus, base, t + i * 0.11, 0.08, { vol: 0.12, slide: 1.4 + Math.random() * 0.3 });
      nextCritter = t + 1 + Math.random() * 3;
    } else if (ambName === 'candy') {       // twinkly sparkles
      const f = mtof(84 + [0, 2, 4, 7, 9, 12][Math.floor(Math.random() * 6)]);
      tone(ambBus, f, t, 1.2, { vol: 0.08 }); tone(ambBus, f * 2, t + 0.08, 0.8, { vol: 0.03 });
      nextCritter = t + 0.5 + Math.random() * 1.5;
    } else if (ambName === 'snow') {        // distant sleigh bells
      for (let i = 0; i < 6; i++) burst(ambBus, t + i * 0.09, 0.15, { vol: 0.06, type: 'bandpass', from: 5200 + Math.random() * 800, q: 12 });
      nextCritter = t + 5 + Math.random() * 6;
    } else if (ambName === 'beach') {       // seagulls
      const f = 900 + Math.random() * 300;
      tone(ambBus, f, t, 0.25, { type: 'triangle', vol: 0.09, slide: 1.5 });
      tone(ambBus, f * 1.4, t + 0.27, 0.35, { type: 'triangle', vol: 0.08, slide: 0.6 });
      nextCritter = t + 4 + Math.random() * 6;
    } else if (ambName === 'city') {        // toy-town toots and a bicycle bell
      if (Math.random() < 0.6) { const f = 330 + Math.random() * 140; tone(ambBus, f, t, 0.18, { type: 'square', vol: 0.035 }); tone(ambBus, f * 1.26, t + 0.22, 0.22, { type: 'square', vol: 0.03 }); }
      else for (let i = 0; i < 2; i++) tone(ambBus, 2350, t + i * 0.16, 0.3, { vol: 0.05 });
      nextCritter = t + 3 + Math.random() * 5;
    }
  }
  setInterval(() => { if (ctx.state === 'running' && ambName) ambienceTick(); }, 100);
  function setAmbience(name) {
    ambName = name;
    const t = now();
    amb.breeze.g.gain.setTargetAtTime(name === 'meadow' || name === 'candy' ? 0.12 : 0, t, 0.5);
    amb.waves.g.gain.setTargetAtTime(name === 'beach' ? 0.4 : 0, t, 0.5);
    amb.wind.g.gain.setTargetAtTime(name === 'snow' ? 0.5 : 0, t, 0.5);
    amb.hum.g.gain.setTargetAtTime(name === 'city' ? 0.3 : 0, t, 0.5);
  }

  // ---------- public API ----------
  const sfx = {
    beep: () => tone(sfxBus, 660, now(), 0.22, { type: 'square', vol: 0.18 }),
    go: () => { const t = now(); tone(sfxBus, 1320, t, 0.6, { type: 'square', vol: 0.18 }); tone(sfxBus, 1980, t, 0.6, { vol: 0.12 }); burst(sfxBus, t, 0.6, { vol: 0.2, from: 800, to: 4000 }); },
    star: () => { const t = now(); [1047, 1319, 1568].forEach((f, i) => tone(sfxBus, f, t + i * 0.05, 0.25, { type: 'triangle', vol: 0.18 })); },
    boost: () => { const t = now(); burst(sfxBus, t, 0.9, { vol: 0.45, from: 300, to: 5000, q: 1.5 }); tone(sfxBus, 220, t, 0.7, { type: 'sawtooth', vol: 0.12, slide: 4 }); },
    bonk: () => { const t = now(); tone(sfxBus, 180, t, 0.25, { vol: 0.5, slide: 0.45 }); tone(sfxBus, 90, t, 0.2, { type: 'triangle', vol: 0.4 }); burst(sfxBus, t, 0.08, { vol: 0.3, type: 'lowpass', from: 600 }); },
    cone: () => { const t = now(); tone(sfxBus, 500, t, 0.18, { type: 'triangle', vol: 0.25, slide: 2 }); burst(sfxBus, t, 0.1, { vol: 0.2, from: 2000 }); },
    honk: () => { const t = now(); for (const d of [0, 0.26]) { tone(sfxBus, 392, t + d, 0.22, { type: 'square', vol: 0.13 }); tone(sfxBus, 494, t + d, 0.22, { type: 'square', vol: 0.1 }); } },
    lap: () => { const t = now(); [784, 988, 1175, 1568].forEach((f, i) => tone(sfxBus, f, t + i * 0.08, 0.3, { type: 'triangle', vol: 0.2 })); },
    cheer: (big = false) => {
      const t = now(), d = big ? 3 : 1.6;
      // crowd "yay": band-passed noise swelling, plus scattered claps
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = nbuf; s.loop = true; f.type = 'bandpass'; f.frequency.value = 1100; f.Q.value = 0.7;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(big ? 0.5 : 0.3, t + 0.3); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      s.connect(f); f.connect(g); g.connect(sfxBus); s.start(t); s.stop(t + d + 0.1);
      for (let i = 0; i < (big ? 40 : 18); i++) burst(sfxBus, t + Math.random() * d * 0.8, 0.05, { vol: 0.12 + Math.random() * 0.1, from: 1500 + Math.random() * 1500, q: 1.5 });
    },
    win: () => { const t = now(); [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(sfxBus, f, t + i * 0.12, 0.35, { type: 'square', vol: 0.12 })); },
    pop: () => tone(sfxBus, 900, now(), 0.08, { vol: 0.2, slide: 2.2 }),
  };

  return {
    ctx, sfx,
    resume: () => ctx.resume?.(),
    pause(p) { if (p) ctx.suspend?.(); else ctx.resume?.(); },
    setMuted(m) { master.gain.setTargetAtTime(m ? 0 : 0.8, now(), 0.05); },
    setTheme(id) {
      const th = THEMES[id] || THEMES.meadow;
      if (th !== theme) { theme = th; step = 0; }
      melody = makeMelody(Object.keys(THEMES).indexOf(id) * 977 + 13);
      setAmbience(th.amb);
      playing = true;
    },
    setMusicLevel(v) { musicBus.gain.setTargetAtTime(v, now(), 0.3); },
    // called every frame with the player's state
    update({ speed = 0, steer = 0, offroad = false, boost = false, active = false }) {
      const t = now(), sp = Math.abs(speed);
      const f = 48 + sp * 3.6;
      eng.o1.frequency.setTargetAtTime(f, t, 0.06); eng.o2.frequency.setTargetAtTime(f, t, 0.06); eng.sub.frequency.setTargetAtTime(f / 2, t, 0.06);
      eng.lfo.frequency.setTargetAtTime(7 + sp * 0.5, t, 0.1);
      eng.lp.frequency.setTargetAtTime(350 + sp * 45 + (boost ? 1200 : 0), t, 0.08);
      eng.out.gain.setTargetAtTime(active ? 0.1 + sp * 0.004 : 0, t, 0.15);
      const skid = active && !offroad && sp > 14 ? Math.max(0, Math.abs(steer) - 0.55) * (sp / 36) : 0;
      eng.screech.g.gain.setTargetAtTime(skid * 0.22, t, 0.05);
      eng.rumble.g.gain.setTargetAtTime(active && offroad ? Math.min(0.6, sp / 30) : 0, t, 0.08);
      eng.wind.g.gain.setTargetAtTime(active ? (boost ? 0.12 : sp / 36 * 0.03) : 0, t, 0.15);
    },
  };
}
