// Voci offline (Piper): trasforma il testo in audio, senza internet.
importScripts("lib/piper/ort.wasm-core.min.js", "lib/piper/piper_phonemize.js");
const base = self.location.href.replace(/[^/]*$/, "");
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = base + "lib/piper/";

const sessions = {};
async function getBlob(url, id) {
  const cache = await caches.open("prova-copione-voci").catch(() => null);
  let r = cache && await cache.match(url);
  if (!r) {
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
  return r.blob();
}
async function load(voice, id) {
  if (sessions[voice]) return sessions[voice];
  sessions[voice] = (async () => {
    const cfg = JSON.parse(await (await getBlob(base + "voices/" + voice + ".onnx.json", id)).text());
    const model = await (await getBlob(base + "voices/" + voice + ".onnx", id)).arrayBuffer();
    const session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] });
    return { cfg, session };
  })();
  try { return await sessions[voice]; } catch (e) { delete sessions[voice]; throw e; }
}
// Fonemi di più pezzi in una volta
function phonemize(texts, lang) {
  return new Promise((resolve, reject) => {
    const out = [];
    createPiperPhonemize({
      print: d => { try { out.push(JSON.parse(d).phoneme_ids); } catch {} if (out.length === texts.length) resolve(out); },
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
  const { id, voice, texts, speed } = e.data;
  try {
    const { cfg, session } = await load(voice, id);
    const ids = await phonemize(texts, cfg.espeak.voice);
    const pcms = [];
    for (const p of ids) {
      const feeds = {
        input: new ort.Tensor("int64", p, [1, p.length]),
        input_lengths: new ort.Tensor("int64", [p.length]),
        scales: new ort.Tensor("float32", [cfg.inference.noise_scale, cfg.inference.length_scale / (speed || 1), cfg.inference.noise_w])
      };
      const r = await session.run(feeds);
      pcms.push(r.output.data);
    }
    postMessage({ type: "done", id, pcms, rate: cfg.audio.sample_rate });
  } catch (err) {
    postMessage({ type: "error", id, error: String(err && err.message || err) });
  }
};
