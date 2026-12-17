// Voci offline: Piper (Paola, Riccardo, Serena, Miro) e Kokoro (Sara, Nicola).
const base = self.location.href.replace(/[^/]*$/, "");
// Con più processori a disposizione le voci si generano molto più in fretta
const THREADS = self.crossOriginIsolated ? Math.max(1, Math.min(4, navigator.hardwareConcurrency || 1)) : 1;
importScripts(THREADS > 1 ? "lib/piper/ort.wasm.min.js" : "lib/piper/ort.wasm-core.min.js", "lib/piper/piper_phonemize.js");
ort.env.wasm.numThreads = THREADS;
ort.env.wasm.wasmPaths = base + "lib/piper/";
const KVOCAB = {"$": 0, ";": 1, ":": 2, ",": 3, ".": 4, "!": 5, "?": 6, "—": 9, "…": 10, "\"": 11, "(": 12, ")": 13, "“": 14, "”": 15, " ": 16, "̃": 17, "ʣ": 18, "ʥ": 19, "ʦ": 20, "ʨ": 21, "ᵝ": 22, "ꭧ": 23, "A": 24, "I": 25, "O": 31, "Q": 33, "S": 35, "T": 36, "W": 39, "Y": 41, "ᵊ": 42, "a": 43, "b": 44, "c": 45, "d": 46, "e": 47, "f": 48, "h": 50, "i": 51, "j": 52, "k": 53, "l": 54, "m": 55, "n": 56, "o": 57, "p": 58, "q": 59, "r": 60, "s": 61, "t": 62, "u": 63, "v": 64, "w": 65, "x": 66, "y": 67, "z": 68, "ɑ": 69, "ɐ": 70, "ɒ": 71, "æ": 72, "β": 75, "ɔ": 76, "ɕ": 77, "ç": 78, "ɖ": 80, "ð": 81, "ʤ": 82, "ə": 83, "ɚ": 85, "ɛ": 86, "ɜ": 87, "ɟ": 90, "ɡ": 92, "ɥ": 99, "ɨ": 101, "ɪ": 102, "ʝ": 103, "ɯ": 110, "ɰ": 111, "ŋ": 112, "ɳ": 113, "ɲ": 114, "ɴ": 115, "ø": 116, "ɸ": 118, "θ": 119, "œ": 120, "ɹ": 123, "ɾ": 125, "ɻ": 126, "ʁ": 128, "ɽ": 129, "ʂ": 130, "ʃ": 131, "ʈ": 132, "ʧ": 133, "ʊ": 135, "ʋ": 136, "ʌ": 138, "ɣ": 139, "ɤ": 140, "χ": 142, "ʎ": 143, "ʒ": 147, "ʔ": 148, "ˈ": 156, "ˌ": 157, "ː": 158, "ʰ": 162, "ʲ": 164, "↓": 169, "→": 171, "↗": 172, "↘": 173, "ᵻ": 177};

const loaded = {};
async function getBlob(url, id) {
  const cache = await caches.open("prova-copione-voci").catch(() => null);
  let r = cache && await cache.match(url);
  if (r) return r.blob();
  r = await fetch(url);
  if (!r.ok) throw new Error("download " + r.status);
  const total = Number(r.headers.get("content-length")) || 0;
  const reader = r.body.getReader(); const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    parts.push(value); got += value.length;
    postMessage({ type: "progress", id, got, total });
  }
  const blob = new Blob(parts);
  if (cache) await cache.put(url, new Response(blob)).catch(() => {});
  return blob;
}
async function getModel(file, parts, id) {
  if (!parts) return (await getBlob(base + "voices/" + file, id)).arrayBuffer();
  const blobs = [];
  for (let i = 0; i < parts; i++) blobs.push(await getBlob(base + "voices/" + file + ".part" + i, id));
  return new Blob(blobs).arrayBuffer();
}
function once(key, fn) {
  if (!loaded[key]) loaded[key] = fn().catch(e => { delete loaded[key]; throw e; });
  return loaded[key];
}
const loadPiper = (voice, parts, id) => once("p:" + voice, async () => {
  const cfg = JSON.parse(await (await getBlob(base + "voices/" + voice + ".onnx.json", id)).text());
  const session = await ort.InferenceSession.create(await getModel(voice + ".onnx", parts, id), { executionProviders: ["wasm"] });
  return { cfg, session };
});
const loadKokoro = id => once("kokoro", async () =>
  ort.InferenceSession.create(await getModel("kokoro/model_quantized.onnx", 0, id), { executionProviders: ["wasm"] }));
const loadStyle = (voice, id) => once("k:" + voice, async () =>
  new Float32Array(await (await getBlob(base + "voices/kokoro/" + voice + ".bin", id)).arrayBuffer()));

// Fonemi (espeak) di più pezzi
function phonemize(texts, lang) {
  return new Promise((resolve, reject) => {
    const out = [];
    createPiperPhonemize({
      print: d => { try { out.push(JSON.parse(d)); } catch {} if (out.length === texts.length) resolve(out); },
      printErr: () => {},
      locateFile: u => base + "lib/piper/" + (u.endsWith(".wasm") ? "piper_phonemize.wasm" : u.endsWith(".data") ? "piper_phonemize.data" : u)
    }).then(m => {
      try {
        for (const t of texts) m.callMain(["-l", lang, "--input", JSON.stringify([{ text: t }]), "--espeak_data", "/espeak-ng-data"]);
      } catch (e) { if (out.length < texts.length) reject(e); }
      setTimeout(() => out.length < texts.length && reject(new Error("fonemi")), 15000);
    }, reject);
  });
}
onmessage = async e => {
  if (e.data.type === "info") return postMessage({ type: "info", threads: THREADS, isolated: !!self.crossOriginIsolated });
  const { id, engine, voice, parts, texts, speed } = e.data;
  try {
    const pcms = [];
    let rate;
    if (engine === "kokoro") {
      const session = await loadKokoro(id);
      const style = await loadStyle(voice, id);
      const ph = await phonemize(texts, "it");
      rate = 24000;
      for (let i = 0; i < ph.length; i++) {
        // la punteggiatura finale del pezzo aiuta l'intonazione
        const end = (texts[i].match(/(\.\.\.|[,;:.!?…])$/) || [""])[0].replace("...", "…");
        let s = ph[i].phonemes.join("").replace(/[,;:.!?…]+$/, "") + end;
        const ids = [...s].map(c => KVOCAB[c]).filter(v => v !== undefined).slice(0, 510);
        const n = Math.min(ids.length, 509);
        const feeds = {
          input_ids: new ort.Tensor("int64", BigInt64Array.from([0, ...ids, 0].map(BigInt)), [1, ids.length + 2]),
          style: new ort.Tensor("float32", style.slice(n * 256, n * 256 + 256), [1, 256]),
          speed: new ort.Tensor("float32", [speed || 1], [1])
        };
        const r = await session.run(feeds);
        pcms.push(r.waveform.data);
      }
    } else {
      const { cfg, session } = await loadPiper(voice, parts, id);
      rate = cfg.audio.sample_rate;
      const ph = await phonemize(texts, cfg.espeak.voice);
      for (const o of ph) {
        const p = o.phoneme_ids;
        const feeds = {
          input: new ort.Tensor("int64", p, [1, p.length]),
          input_lengths: new ort.Tensor("int64", [p.length]),
          scales: new ort.Tensor("float32", [cfg.inference.noise_scale, cfg.inference.length_scale / (speed || 1), cfg.inference.noise_w])
        };
        const r = await session.run(feeds);
        pcms.push(r.output.data);
      }
    }
    postMessage({ type: "done", id, pcms, rate });
  } catch (err) {
    postMessage({ type: "error", id, error: String(err && err.message || err) });
  }
};
