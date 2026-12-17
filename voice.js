// Voci naturali offline (Paola, Riccardo), pezzi di battuta, pause e tono.
(function (root) {
  // Voci naturali: tutte offline dopo il primo scaricamento
  const PIPER = [
    { id: "kokoro:if_sara", engine: "kokoro", file: "if_sara", name: "Sara (donna)", mb: 93 },
    { id: "kokoro:im_nicola", engine: "kokoro", file: "im_nicola", name: "Nicola (uomo)", mb: 93 },
    { id: "piper:serena", engine: "piper", file: "it_IT-serena-high", parts: 2, name: "Serena (donna)", mb: 114 },
    { id: "piper:paola", engine: "piper", file: "it_IT-paola-medium", name: "Paola (donna)", mb: 63 },
    { id: "piper:miro", engine: "piper", file: "miro_it-IT", name: "Miro (uomo)", mb: 64 },
    { id: "piper:riccardo", engine: "piper", file: "it_IT-riccardo-x_low", name: "Riccardo (uomo)", mb: 28 }
  ];
  let worker = null, seq = 0;
  const pending = {};
  let onProgress = () => {};
  function getWorker() {
    if (worker) return worker;
    worker = new Worker("voice-worker.js");
    worker.onmessage = e => {
      const m = e.data, p = pending[m.id];
      if (!p) return;
      if (m.type === "progress") onProgress(p.file, m.got, m.total);
      else { delete pending[m.id]; m.type === "done" ? p.res(m) : p.rej(new Error(m.error)); }
    };
    return worker;
  }
  function synth(file, texts, speed) {
    const v = PIPER.find(p => p.file === file) || {};
    return new Promise((res, rej) => {
      const id = ++seq;
      pending[id] = { res, rej, file };
      getWorker().postMessage({ id, engine: v.engine || "piper", voice: file, parts: v.parts || 0, texts, speed });
    });
  }
  const cache = new Map(), flying = new Map();
  // Ogni pezzo si genera una volta sola; le richieste uguali aspettano la stessa
  async function render(file, texts, speed) {
    const key = t => file + "|" + speed + "|" + t;
    const missing = [...new Set(texts.filter(t => !cache.has(key(t)) && !flying.has(key(t))))];
    if (missing.length) {
      const job = synth(file, missing, speed).then(r => { missing.forEach((t, i) => cache.set(key(t), { pcm: r.pcms[i], rate: r.rate })); });
      missing.forEach(t => flying.set(key(t), job));
      job.finally(() => missing.forEach(t => flying.delete(key(t)))).catch(() => {});
    }
    await Promise.all(texts.map(t => flying.get(key(t))).filter(Boolean));
    return texts.map(t => cache.get(key(t)));
  }
  function known(file, speed, text) { return cache.get(file + "|" + speed + "|" + text); }

  // Cambio di tono senza cambiare la velocità (allunga + ricampiona)
  function stretch(x, f, rate) {
    const N = Math.round(rate * 0.04) & ~1, Hs = N >> 1, Ha = Hs / f;
    const w = new Float32Array(N); for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const L = Math.ceil(x.length * f) + N, out = new Float32Array(L), nrm = new Float32Array(L);
    const tol = Hs >> 1;
    let prev = 0;
    for (let k = 0; ; k++) {
      let a = Math.round(k * Ha);
      if (a + N + tol >= x.length) break;
      if (k > 0) { // cerca il punto che si incastra meglio col pezzo precedente
        const nat = prev + Hs; let best = 0, bv = -Infinity;
        for (let d = -tol; d <= tol; d += 2) {
          const s = a + d; if (s < 0) continue;
          let c = 0; for (let i = 0; i < Hs; i += 4) c += x[s + i] * x[nat + i];
          if (c > bv) { bv = c; best = d; }
        }
        a = Math.max(0, a + best);
      }
      const s = k * Hs;
      for (let i = 0; i < N && s + i < L; i++) { out[s + i] += x[a + i] * w[i]; nrm[s + i] += w[i]; }
      prev = a;
    }
    for (let i = 0; i < L; i++) if (nrm[i] > 1e-3) out[i] /= nrm[i];
    return out;
  }
  function pitchShift(x, semis, rate) {
    if (!semis || Math.abs(semis) < 0.05) return x;
    const f = Math.pow(2, semis / 12);
    const y = stretch(x, f, rate);
    const n = Math.floor(x.length), out = new Float32Array(n);
    for (let i = 0; i < n; i++) { const p = i * f, i0 = p | 0, fr = p - i0; out[i] = (y[i0] || 0) * (1 - fr) + (y[i0 + 1] || 0) * fr; }
    return out;
  }

  // Battuta divisa in pezzi alla punteggiatura
  function pieces(text) {
    return (text.match(/[^,;:.!?…]+(?:\.\.\.|[,;:.!?…]+)?/g) || []).map(s => s.trim()).filter(s => /\p{L}|\d/u.test(s));
  }
  function defaultGap(p) {
    if (/(\.\.\.|…)$/.test(p)) return 0.65;
    if (/[.!?]$/.test(p)) return 0.45;
    if (/[;:]$/.test(p)) return 0.35;
    if (/,$/.test(p)) return 0.25;
    return 0.1;
  }

  root.Voce = { PIPER, render, known, pitchShift, pieces, defaultGap, setProgress: f => (onProgress = f) };
})(this);
