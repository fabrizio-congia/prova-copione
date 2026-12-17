{
const C = window.Copione;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- Memoria locale ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem("pc_" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pc_" + k, JSON.stringify(v)); return true; } catch { return false; } }
};
let scripts = store.get("scripts", []);
let settings = Object.assign({ rate: 1, wait: 5, prec: 85 }, store.get("settings", {}));
const saveScripts = () => { if (!store.set("scripts", scripts)) alertBox("Spazio pieno: non riesco a salvare il copione."); };
const saveSettings = () => store.set("settings", settings);
function alertBox(t) { const m = $("model"); m.textContent = t; m.className = "status err"; }

// ---------- Navigazione ----------
let current = null; // copione aperto
function show(id) {
  for (const s of ["home", "setup", "run"]) $(s).classList.toggle("hidden", s !== id);
  $("back").classList.toggle("hidden", id === "home");
  $("title").textContent = id === "home" ? "Prova copione" : current ? current.title : "Prova copione";
  window.scrollTo(0, 0);
}
$("back").onclick = () => {
  if (!$("run").classList.contains("hidden")) { stopAll(); show("setup"); }
  else show("home");
};

// ---------- Riconoscimento vocale (offline) ----------
let model = null, modelErr = "";
const DESKTOP = location.protocol === "copione:" || location.protocol === "https:" && /capacitor/i.test(navigator.userAgent) || location.hostname === "localhost" && /Android/i.test(navigator.userAgent);
const modelBox = $("model");
async function loadModel() {
  modelBox.className = "status";
  modelBox.textContent = DESKTOP ? "Riconoscimento vocale: caricamento… La prima volta ci mette qualche secondo in più." : "Riconoscimento vocale: caricamento… La prima volta scarica la voce italiana (circa 50 MB): può volerci qualche minuto. Dopo funziona anche senza internet.";
  try {
    model = await Vosk.createModel(new URL("model/it.tar.gz", location.href).href);
    modelBox.className = "status ready";
    modelBox.textContent = "Riconoscimento vocale pronto. Funziona anche senza internet.";
  } catch (e) {
    modelErr = String(e && e.message || e);
    modelBox.className = "status err";
    modelBox.textContent = "Il riconoscimento vocale non si è caricato. Se è la prima volta, serve internet per scaricarlo: riapri l'app quando sei connesso. Puoi comunque provare il copione con i pulsanti.";
  }
}
loadModel();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

let audioCtx = null, micStream = null, procNode = null, rec = null, feeding = false;
async function startMic() {
  if (audioCtx) { if (audioCtx.state === "suspended") await audioCtx.resume(); return true; }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
  } catch (e) {
    alertBox("Non posso usare il microfono: controlla di aver dato il permesso all'app.");
    return false;
  }
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const src = audioCtx.createMediaStreamSource(micStream);
  procNode = audioCtx.createScriptProcessor(4096, 1, 1);
  procNode.onaudioprocess = ev => { if (feeding && rec) { try { rec.acceptWaveform(ev.inputBuffer); } catch {} } };
  const mute = audioCtx.createGain(); mute.gain.value = 0;
  src.connect(procNode); procNode.connect(mute); mute.connect(audioCtx.destination);
  return true;
}
function grammarFor(items) {
  // Frasi del copione (aiutano a riconoscere le battute) + singole parole
  const toks = t => {
    const out = [];
    for (let tok of C.speakable(t).toLowerCase().replace(/[’`´]/g, "'").split(/[^\p{L}0-9']+/u)) {
      tok = tok.replace(/^'+|'+$/g, "");
      if (!tok) continue;
      if (!vocabRaw || vocabRaw.has(tok)) out.push(tok);
      else for (const p of tok.split("'")) if (p && vocabRaw.has(p)) out.push(p);
    }
    return out;
  };
  const phrases = new Set(), single = new Set();
  for (const x of items) if (x.type === "say") { const t = toks(x.text); if (t.length) phrases.add(t.join(" ")); t.forEach(w => single.add(w)); }
  return JSON.stringify([...phrases, ...single, "[unk]"]);
}
let grammar = null, vocabRaw = null, vocabNorm = null;
const vocabReady = fetch("lib/words.txt").then(r => r.text()).then(t => {
  vocabRaw = new Set(t.split("\n"));
  vocabNorm = new Set();
  for (const w of vocabRaw) for (const n of C.norm(w)) vocabNorm.add(n);
}).catch(() => {});
const known = w => !vocabNorm || vocabNorm.has(w);
function newRecognizer() {
  if (rec) { try { rec.remove(); } catch {} rec = null; }
  if (!model || !audioCtx) return null;
  rec = grammar ? new model.KaldiRecognizer(audioCtx.sampleRate, grammar) : new model.KaldiRecognizer(audioCtx.sampleRate);
  return rec;
}

// ---------- Voce che legge ----------
let voices = [];
const TONES = [["1", "Normale"], ["0.75", "Grave"], ["1.3", "Acuto"], ["0.55", "Molto grave"], ["1.6", "Molto acuto"]];
function loadVoices() {
  voices = (window.speechSynthesis && speechSynthesis.getVoices() || []).filter(v => /^it/i.test(v.lang));
  // Prima le voci che funzionano senza internet
  voices.sort((a, b) => (b.localService === true) - (a.localService === true));
  if (current && !$("setup").classList.contains("hidden")) renderVoices();
}
if ("speechSynthesis" in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
const voiceExists = id => Voce.PIPER.some(p => p.id === id) || voices.some(v => v.voiceURI === id);
// Voce e tono di ogni personaggio: assegnati in automatico, modificabili
function castVoices() {
  if (!current) return {};
  current.voices = current.voices || {};
  const others = C.characters(items).map(c => c[0]).filter(n => !current.mine.includes(n));
  // In automatico: prima le voci naturali, poi quelle del dispositivo che vanno senza internet
  const local = voices.filter(v => v.localService !== false).map(v => v.voiceURI);
  const pool = [...Voce.PIPER.map(p => p.id), ...local];
  const n = pool.length;
  const sig = pool.join("|");
  const redo = current.voicePoolSig !== sig;
  current.voicePoolSig = sig;
  let k = 0;
  for (const name of others) {
    const cv = current.voices[name];
    const keep = cv && cv.auto === false && voiceExists(cv.voice);
    if (!keep && (redo || !cv || !voiceExists(cv.voice)))
      current.voices[name] = { voice: pool[k % n], pitch: TONES[Math.floor(k / n) % TONES.length][0], auto: true };
    k++;
  }
  return current.voices;
}
function voiceFor(who) {
  const vs = current && current.voices || {};
  const part = who && (vs[who] ? who : C.splitWho(who).find(p => vs[p]));
  const cv = part ? vs[part] : null;
  const piper = cv && Voce.PIPER.find(p => p.id === cv.voice);
  return { piper, v: (cv && voices.find(v => v.voiceURI === cv.voice)) || voices[0], pitch: cv ? Number(cv.pitch) : 1 };
}
function renderVoices() {
  castVoices(); saveScripts();
  const others = C.characters(items).map(c => c[0]).filter(n => !current.mine.includes(n));
  $("voicesHint").textContent = DESKTOP ? "Le «voci naturali» (Sara, Nicola, Serena, Paola, Miro, Riccardo) sono già dentro l'app e funzionano senza internet. Le altre sono le voci del dispositivo." : "Le «voci naturali» (Sara, Nicola, Serena, Paola, Miro, Riccardo) si scaricano la prima volta che le usi, poi funzionano anche senza internet. Sara e Nicola insieme 93 MB, Serena 114 MB, Paola 63 MB, Miro 64 MB, Riccardo 28 MB. Le altre sono le voci del dispositivo.";
  const nice = n => n.replace(/^Microsoft\s+/i, "").replace(/\s*-\s*Italian.*$/i, "").replace(/\(Natural\)/i, "(naturale)");
  const vOpts = `<optgroup label="Voci naturali">${Voce.PIPER.map(p => `<option value="${p.id}">${p.name}</option>`).join("")}</optgroup>` +
    (voices.length ? `<optgroup label="Voci del dispositivo">${voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(nice(v.name))}${v.localService === false ? " (solo con internet)" : ""}</option>`).join("")}</optgroup>` : "");
  const tOpts = TONES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  $("voices").innerHTML = others.map(n => `<div class="vrow" data-who="${esc(n)}"><b>${esc(n)}</b>
    <label>Voce<select data-k="voice">${vOpts}</select></label>
    <label>Tono<select data-k="pitch">${tOpts}</select></label>
    <button data-try="1">▶ Ascolta</button></div>`).join("");
  for (const row of $("voices").children) {
    const cv = current.voices[row.dataset.who];
    row.querySelector("[data-k=voice]").value = cv.voice;
    row.querySelector("[data-k=pitch]").value = cv.pitch;
  }
}
// Preparazione delle voci in anticipo, con avanzamento
let prepTimer = null;
$("prepAll").onclick = () => {
  prepared = "";
  prefetch(Number($("from").value) || 0);
  clearInterval(prepTimer);
  let tot = 0;
  const upd = () => {
    const n = Voce.busyCount();
    tot = Math.max(tot, n);
    $("prepInfo").textContent = n ? `Preparo le voci: ${tot - n} battute pronte su ${tot}. Puoi anche iniziare la prova: le altre si preparano mentre provi.` : "Tutte le voci sono pronte. Restano salvate: la prossima volta partono subito.";
    if (!n) clearInterval(prepTimer);
  };
  $("prepInfo").textContent = "Preparo le voci…";
  prepTimer = setInterval(upd, 1000);
};
$("voices").onchange = e => {
  const row = e.target.closest(".vrow"); if (!row) return;
  current.voices[row.dataset.who][e.target.dataset.k] = e.target.value;
  current.voices[row.dataset.who].auto = false;
  saveScripts();
};
$("voices").onclick = e => {
  const row = e.target.closest(".vrow");
  if (row && e.target.dataset.try) { const n = row.dataset.who; playLine({ who: n, text: "Sono " + n.toLowerCase() + ", e questa è la mia voce." }); }
};

// ---------- Battuta a pezzi: pause e tono ----------
let outCtx = null, playToken = 0, sources = [];
function getOut() {
  if (!outCtx) outCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (outCtx.state === "suspended") outCtx.resume().catch(() => {});
  return outCtx;
}
function sleep(ms, tok) {
  return new Promise(res => { const end = Date.now() + ms; const t = setInterval(() => { if (Date.now() >= end || tok !== playToken) { clearInterval(t); res(); } }, 30); });
}
function stopLine() { playToken++; stopSpeak(); for (const s of sources) { try { s.stop(); } catch {} } sources = []; }
// Le modifiche di una battuta (pause dopo ogni pezzo, tono di ogni pezzo)
function lineEdits(x) {
  const ps = Voce.pieces(C.speakable(x.text));
  const saved = x.id != null && current && current.edits && current.edits[x.id];
  if (saved && saved.text === x.text && saved.gaps.length === ps.length) return { ps, e: saved };
  return { ps, e: { text: x.text, gaps: ps.map(Voce.defaultGap), pitch: ps.map(() => 0) } };
}
Voce.setProgress((file, got, total) => {
  const p = Voce.PIPER.find(v => v.file === file);
  modelBox.className = "status";
  modelBox.textContent = DESKTOP ? `Carico la voce ${p ? p.name.split(" ")[0] : ""}…` : `Scarico la voce ${p ? p.name.split(" ")[0] : ""} (solo la prima volta): ${total && got < total ? Math.round(got / total * 100) + "%" : Math.round(got / 1e6) + " MB"}`;
});
function speakPiece(text, vf, semis) {
  return new Promise(res => {
    if (!("speechSynthesis" in window)) return res();
    const u = new SpeechSynthesisUtterance(text);
    if (vf.v) { u.voice = vf.v; u.lang = vf.v.lang; } else u.lang = "it-IT";
    u.rate = settings.rate;
    u.pitch = Math.max(0.1, Math.min(2, vf.pitch * Math.pow(2, (semis || 0) / 12)));
    u.onend = () => res(); u.onerror = () => res();
    speechSynthesis.speak(u);
  });
}
async function playLine(x, opts = {}) {
  stopLine();
  const my = playToken;
  getOut();
  const { ps, e } = opts.edit || lineEdits(x);
  if (!ps.length) return true;
  const vf = voiceFor(x.who);
  if (vf.piper) {
    let rs = null;
    try {
      if (opts.onPrepare) opts.onPrepare();
      rs = await Voce.render(vf.piper.file, ps, settings.rate);
      restoreModelBox();
    } catch (err) {
      alertBox("La voce " + vf.piper.name + " non si è caricata: uso la voce del dispositivo.");
    }
    if (my !== playToken) return false;
    if (rs) {
      const ctx = getOut();
      const baseSemi = 12 * Math.log2(vf.pitch) * 0.6;
      let t = ctx.currentTime + 0.08;
      rs.forEach((r, i) => {
        const pcm = Voce.pitchShift(r.pcm, baseSemi + (e.pitch[i] || 0), r.rate);
        const b = ctx.createBuffer(1, pcm.length, r.rate); b.copyToChannel(pcm, 0);
        const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(t); sources.push(s);
        if (opts.onPiece) { const at = t; setTimeout(() => my === playToken && opts.onPiece(i), Math.max(0, (at - ctx.currentTime) * 1000)); }
        t += b.duration + (i < rs.length - 1 ? e.gaps[i] : 0);
      });
      await sleep((t - ctx.currentTime) * 1000 + 50, my);
      if (opts.onPiece && my === playToken) opts.onPiece(-1);
      return my === playToken;
    }
  }
  for (let i = 0; i < ps.length; i++) {
    if (opts.onPiece) opts.onPiece(i);
    await speakPiece(ps[i], vf, e.pitch[i]);
    if (my !== playToken) return false;
    if (i < ps.length - 1) await sleep(e.gaps[i] * 1000, my);
    if (my !== playToken) return false;
  }
  if (opts.onPiece) opts.onPiece(-1);
  return true;
}
function chunks(t) {
  const parts = t.match(/[^.!?…]+[.!?…]*\s*/g) || [t];
  const out = []; let buf = "";
  for (const p of parts) { if ((buf + p).length > 180 && buf) { out.push(buf); buf = ""; } buf += p; }
  if (buf.trim()) out.push(buf);
  return out;
}
let speakToken = 0;
function speak(text, rateMul = 1, who = "") {
  return new Promise(res => {
    if (!("speechSynthesis" in window) || !text.trim()) return res(true);
    speechSynthesis.cancel();
    const my = ++speakToken;
    const { v, pitch } = voiceFor(who);
    void pitch;
    const list = chunks(text);
    let i = 0;
    const next = () => {
      if (my !== speakToken) return res(false);
      if (i >= list.length) return res(true);
      const u = new SpeechSynthesisUtterance(list[i++]);
      if (v) u.voice = v;
      u.lang = v ? v.lang : "it-IT";
      u.rate = settings.rate * rateMul;
      u.onend = next; u.onerror = next;
      speechSynthesis.speak(u);
    };
    next();
  });
}
function stopSpeak() { speakToken++; if ("speechSynthesis" in window) speechSynthesis.cancel(); }

// ---------- Apertura file ----------
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function pdfText(buf) {
  if (!window.pdfjsLib) await loadScript("lib/pdf.min.js");
  pdfjsLib.GlobalWorkerOptions.workerSrc = "lib/pdf.worker.min.js";
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  let out = "";
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    let lastY = null, line = "";
    const lines = [];
    for (const it of tc.items) {
      const y = it.transform ? Math.round(it.transform[5]) : lastY;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2 && line) { lines.push(line); line = ""; }
      line += it.str;
      if (it.hasEOL) { lines.push(line); line = ""; }
      lastY = y;
    }
    if (line) lines.push(line);
    out += lines.join("\n") + "\n";
  }
  return out;
}
async function docxText(buf) {
  if (!window.mammoth) await loadScript("lib/mammoth.browser.min.js");
  const r = await mammoth.extractRawText({ arrayBuffer: buf });
  return r.value;
}
$("openFile").onclick = () => $("file").click();
$("file").onchange = async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  const name = f.name.replace(/\.[^.]+$/, "").trim();
  modelBox.className = "status"; modelBox.textContent = "Leggo il copione…";
  try {
    const buf = await f.arrayBuffer();
    let text;
    if (/\.pdf$/i.test(f.name)) text = await pdfText(buf);
    else if (/\.docx$/i.test(f.name)) text = await docxText(buf);
    else text = new TextDecoder().decode(buf);
    addScript(name, text);
  } catch (err) {
    alertBox("Non sono riuscito a leggere questo file. Prova a copiare il testo e usare «Incolla il testo».");
    return;
  }
  restoreModelBox();
};
function restoreModelBox() {
  if (model) { modelBox.className = "status ready"; modelBox.textContent = "Riconoscimento vocale pronto. Funziona anche senza internet."; }
  else if (modelErr) { modelBox.className = "status err"; modelBox.textContent = "Il riconoscimento vocale non è disponibile: puoi provare il copione con i pulsanti."; }
  else { modelBox.className = "status"; modelBox.textContent = "Riconoscimento vocale: caricamento…"; }
}
$("pasteBtn").onclick = () => { $("pasteBox").classList.remove("hidden"); $("pasteTitle").focus(); };
$("pasteCancel").onclick = () => $("pasteBox").classList.add("hidden");
$("pasteSave").onclick = () => {
  const t = $("pasteText").value;
  if (!t.trim()) return;
  addScript($("pasteTitle").value.trim() || "Copione senza titolo", t);
  $("pasteText").value = ""; $("pasteTitle").value = "";
  $("pasteBox").classList.add("hidden");
};
function addScript(title, text) {
  const items = C.parse(text);
  if (!items.some(x => x.type === "say")) {
    alertBox("Non ho trovato battute. Ogni battuta deve iniziare con il NOME DEL PERSONAGGIO in maiuscolo seguito da due punti (es. ARTIGIANO: …).");
    return;
  }
  const s = { id: Date.now().toString(36), title, text, mine: [], from: 0 };
  scripts.unshift(s); saveScripts(); renderList();
  openSetup(s);
}

// ---------- Elenco ----------
function renderList() {
  const box = $("scripts");
  if (!scripts.length) { box.innerHTML = `<p class="hint">Nessun copione ancora. Aprine uno o incollane il testo.</p>`; return; }
  box.innerHTML = scripts.map(s => `<div class="item"><b>${esc(s.title)}</b>
    <button class="main" data-open="${s.id}">Prova</button>
    <button data-del="${s.id}">Elimina</button></div>`).join("");
}
$("scripts").onclick = e => {
  const o = e.target.dataset.open, d = e.target.dataset.del;
  if (o) openSetup(scripts.find(s => s.id === o));
  if (d) {
    if (e.target.dataset.sure) { scripts = scripts.filter(s => s.id !== d); saveScripts(); renderList(); }
    else { e.target.dataset.sure = 1; e.target.textContent = "Sicuro? Tocca di nuovo"; }
  }
};

// ---------- Preparazione ----------
let items = [];
function openSetup(s) {
  current = s;
  items = C.parse(s.text);
  const chars = C.characters(items);
  $("chars").innerHTML = chars.map(([n, c]) => `<label><input type="checkbox" value="${esc(n)}" ${s.mine.includes(n) ? "checked" : ""}><span>${esc(n)}<small>${c} ${c === 1 ? "battuta" : "battute"}</small></span></label>`).join("");
  const opts = [`<option value="0">Dall'inizio</option>`];
  items.forEach((x, i) => { if (x.type === "scene") opts.push(`<option value="${i}">${esc(x.text)}</option>`); });
  $("from").innerHTML = opts.join("");
  $("from").value = String(s.from || 0);
  if ($("from").value === "") $("from").value = "0";
  $("rate").value = settings.rate; $("wait").value = settings.wait; $("prec").value = settings.prec;
  updLabels();
  show("setup");
  renderVoices();
}
function updLabels() {
  $("rateV").textContent = Number($("rate").value).toFixed(2).replace(".", ",") + "×";
  $("waitV").textContent = $("wait").value;
  $("precV").textContent = $("prec").value + "%";
}
for (const id of ["rate", "wait", "prec"]) $(id).oninput = () => { settings[id] = Number($(id).value); updLabels(); saveSettings(); };
$("chars").onchange = () => {
  current.mine = [...$("chars").querySelectorAll("input:checked")].map(i => i.value);
  saveScripts();
  renderVoices();
};
$("from").onchange = () => { current.from = Number($("from").value); saveScripts(); };

// ---------- Prova ----------
let pos = 0, mode = "idle", paused = false;
let exp = [], words = [], said = { final: "", partial: "" }, lastChange = 0, revealed = 0, result = null, timer = null, startedAt = 0, hints = 0;
const isMine = x => x.type === "say" && x.parts.some(p => current.mine.includes(p));
$("start").onclick = async () => {
  if (!current.mine.length) { alertBox("Scegli almeno un personaggio che fai tu."); window.scrollTo(0, 0); return; }
  restoreModelBox();
  if ("speechSynthesis" in window) { const u = new SpeechSynthesisUtterance(" "); speechSynthesis.speak(u); }
  const micOk = await startMic();
  await vocabReady;
  grammar = grammarFor(items);
  pos = Number($("from").value) || 0;
  paused = false; $("bPause").textContent = "Pausa";
  show("run");
  if (!micOk || !model) setState("", model ? "Microfono non disponibile: usa i pulsanti." : "Riconoscimento vocale non pronto: usa i pulsanti.");
  play();
};
function nextSay(from, dir = 1) {
  let i = from;
  while (i >= 0 && i < items.length && items[i].type !== "say") i += dir;
  return i >= 0 && i < items.length ? i : -1;
}
function setState(cls, t) { $("rState").className = "state " + cls; $("rStateT").textContent = t; }
function stopAll() {
  stopLine(); feeding = false; clearInterval(timer); timer = null; mode = "idle";
  if (rec) { try { rec.remove(); } catch {} rec = null; }
}
function renderWords(final) {
  $("rText").innerHTML = words.map((w, k) => {
    let cls = "w";
    const sk = result && result.skip[k];
    if (final) cls += sk ? "" : result.ok[k] ? " got" : " miss";
    else if (result && result.ok[k] && (!sk || k <= result.last)) cls += sk ? "" : " got";
    else if (k < revealed) cls += " hinted";
    else cls += " hide";
    return `<span class="${cls}">${esc(w.show || w.n)}</span>`;
  }).join("");
}
function play() {
  stopAll();
  $("rVerdict").textContent = ""; $("rVerdict").className = "verdict"; $("rHeard").textContent = "";
  const i = nextSay(pos);
  if (i < 0) { $("rWho").textContent = ""; $("rText").textContent = "Fine del copione. Bravo!"; $("rCue").textContent = ""; setState("", ""); return; }
  pos = i; current.lastPos = i; saveScripts();
  prefetch(i);
  const x = items[i];
  $("rScene").textContent = x.scene || "";
  const p = nextSay(i - 1, -1);
  $("rCue").innerHTML = p >= 0 ? `<b>${esc(items[p].who)}:</b> ${esc(C.speakable(items[p].text))}` : "Inizio";
  $("rWho").textContent = x.who + (isMine(x) ? " — tocca a te" : "");
  $("rNow").classList.toggle("mine", isMine(x));
  if (isMine(x)) startMine(x); else startOther(x);
}
// Prepara in anticipo le prossime battute degli altri (le voci naturali hanno bisogno di qualche secondo)
let prepared = "";
function prefetch(from) {
  // Prepara in ordine tutte le battute degli altri da qui alla fine (in sottofondo)
  const sig = current.id + "|" + settings.rate + "|" + JSON.stringify(current.voices);
  if (prepared === sig) return;
  prepared = sig;
  const list = [];
  for (let j = from; j < items.length; j++) { const y = items[j]; if (y.type === "say" && !isMine(y)) list.push(y); }
  for (let j = 0; j < from; j++) { const y = items[j]; if (y.type === "say" && !isMine(y)) list.push(y); }
  for (const y of list) {
    const vf = voiceFor(y.who);
    if (vf.piper) Voce.render(vf.piper.file, lineEdits(y).ps, settings.rate, true).catch(() => {});
  }
}
async function startOther(x) {
  mode = "other";
  const parenToHtml = t => esc(t).replace(/\([^)]*\)/g, m => `<span class="paren">${m}</span>`);
  $("rText").innerHTML = parenToHtml(x.text);
  if (paused) { setState("", "In pausa"); return; }
  setState("speaking", "Legge " + x.who.toLowerCase() + "…");
  const done = await playLine(x, { onPrepare: () => setState("speaking", "Preparo la voce di " + x.who.toLowerCase() + "…") });
  if (mode === "other") setState("", "");
  if (done && mode === "other" && !paused) { pos++; play(); }
}
function startMine(x) {
  mode = "mine";
  words = C.displayWords(x.text);
  exp = words.map(w => w.n);
  said = { final: "", partial: "" }; result = null; revealed = 0; hints = 0;
  renderWords(false);
  if (paused) { setState("", "In pausa"); return; }
  listen();
}
function listen() {
  if (!model || !audioCtx) { setState("", "Dilla ad alta voce, poi tocca «Mostra battuta»."); return; }
  const r = newRecognizer();
  r.on("result", m => { const t = m.result.text || ""; if (t) said.final += " " + t; said.partial = ""; onHeard(); });
  r.on("partialresult", m => { const t = m.result.partial || ""; if (t !== said.partial) { said.partial = t; onHeard(); } });
  feeding = true; startedAt = lastChange = Date.now();
  setState("listening", "Ti ascolto…");
  clearInterval(timer); timer = setInterval(tick, 250);
}
function heardWords() { return C.norm((said.final + " " + said.partial).replace(/\[unk\]/g, " ")); }
function onHeard() {
  lastChange = Date.now();
  const h = heardWords();
  result = C.align(exp, h, known);
  $("rHeard").textContent = h.length ? "Sento: " + h.join(" ") : "";
  renderWords(false);
}
function tick() {
  if (mode !== "mine" || !feeding) return;
  const quiet = (Date.now() - lastChange) / 1000;
  const h = heardWords();
  const r = result || C.align(exp, h, known);
  const complete = r.last >= exp.length - 1 || r.score >= 1;
  if (h.length && complete && quiet > 1.2) return evaluate();
  if (quiet >= settings.wait) {
    if (h.length && hints >= 3) return evaluate();
    hint(true);
  }
}
async function hint(auto) {
  if (mode !== "mine") return;
  const from = Math.max(revealed, (result ? result.last : -1) + 1);
  if (from >= words.length) { if (auto) evaluate(); return; }
  const n = Math.min(words.length, from + 3);
  revealed = n; hints++;
  renderWords(false);
  const wasFeeding = feeding; feeding = false;
  setState("speaking", "Suggerimento…");
  await speak(words.slice(from, n).map(w => w.show || w.n).join(" "), 0.95);
  if (mode === "mine" && wasFeeding && !paused) { feeding = true; lastChange = Date.now(); setState("listening", "Ti ascolto…"); }
}
function evaluate() {
  if (mode !== "mine") return;
  feeding = false; clearInterval(timer); timer = null;
  result = C.align(exp, heardWords(), known);
  mode = "done";
  renderWords(true);
  const pct = Math.round(result.score * 100);
  const good = pct >= settings.prec && hints === 0;
  const v = $("rVerdict");
  if (good) {
    v.className = "verdict good"; v.textContent = "Giusta! (" + pct + "%)"; setState("", "");
    setTimeout(() => { if (mode === "done" && !paused) { pos++; play(); } }, 1400);
  } else {
    v.className = "verdict bad";
    v.textContent = (pct >= settings.prec ? "Giusta, ma con suggerimento" : "Da rivedere (" + pct + "%)") + ": in rosso le parole mancanti o sbagliate.";
    setState("", "Tocca «Riprova» o «Avanti».");
  }
}
// ---------- Modifica della battuta: timeline ----------
let ed = null; // { x, ps, e, sel }
const PXS = 110; // pixel per secondo
function editTarget() {
  const x = items[pos];
  if (x && x.type === "say" && !isMine(x)) return x;
  const p = nextSay(pos - 1, -1);
  return p >= 0 && !isMine(items[p]) ? items[p] : null;
}
function pieceSecs(i) {
  const vf = voiceFor(ed.x.who);
  const k = vf.piper && Voce.known(vf.piper.file, settings.rate, ed.ps[i]);
  return k ? k.pcm.length / k.rate : Math.max(0.35, ed.ps[i].length * 0.068 / settings.rate);
}
function openEditor() {
  const x = editTarget();
  if (!x) { setState("", "Qui non c'è una battuta da modificare."); return; }
  stopAll(); paused = true; $("bPause").textContent = "Riprendi";
  const { ps, e } = lineEdits(x);
  ed = { x, ps, e: JSON.parse(JSON.stringify(e)), sel: 0 };
  $("tlWho").textContent = x.who;
  $("tl").classList.remove("hidden");
  renderTrack();
  $("tl").scrollIntoView({ block: "nearest" });
  setState("", "Modifica la battuta, poi premi «Fatto».");
}
function renderTrack() {
  const html = [];
  ed.ps.forEach((p, i) => {
    const st = ed.e.pitch[i] || 0;
    html.push(`<button class="blk${i === ed.sel ? " sel" : ""}" data-i="${i}" style="width:${Math.round(pieceSecs(i) * PXS)}px"><span class="bt">${esc(p)}</span><span class="bp">${st ? "Tono " + (st > 0 ? "+" : "") + st : "Tono normale"}</span></button>`);
    if (i < ed.ps.length - 1) html.push(`<div class="gap" data-g="${i}" style="width:${Math.max(30, Math.round(ed.e.gaps[i] * PXS))}px" title="Trascina per cambiare la pausa"><span>${ed.e.gaps[i].toFixed(2).replace(".", ",")} s</span></div>`);
  });
  $("tlTrack").innerHTML = html.join("");
  const st = ed.e.pitch[ed.sel] || 0;
  $("tlPiece").textContent = "«" + ed.ps[ed.sel] + "»";
  $("tlPitch").value = st;
  $("tlPitchV").textContent = st ? (st > 0 ? "+" : "") + st : "normale";
  const last = ed.sel >= ed.ps.length - 1;
  $("tlGapRow").classList.toggle("hidden", last);
  if (!last) $("tlGapV").textContent = ed.e.gaps[ed.sel].toFixed(2).replace(".", ",") + " s";
}
$("tlTrack").onclick = e => {
  const b = e.target.closest(".blk"); if (!b) return;
  ed.sel = Number(b.dataset.i); renderTrack();
};
$("tlTrack").onpointerdown = e => {
  const g = e.target.closest(".gap"); if (!g) return;
  e.preventDefault();
  const i = Number(g.dataset.g), x0 = e.clientX, g0 = ed.e.gaps[i];
  g.setPointerCapture(e.pointerId);
  const move = ev => {
    ed.e.gaps[i] = Math.max(0, Math.min(4, Math.round((g0 + (ev.clientX - x0) / PXS) * 20) / 20));
    g.style.width = Math.max(30, Math.round(ed.e.gaps[i] * PXS)) + "px";
    g.querySelector("span").textContent = ed.e.gaps[i].toFixed(2).replace(".", ",") + " s";
  };
  const up = () => { g.removeEventListener("pointermove", move); g.removeEventListener("pointerup", up); g.removeEventListener("pointercancel", up); renderTrack(); };
  g.addEventListener("pointermove", move); g.addEventListener("pointerup", up); g.addEventListener("pointercancel", up);
};
$("tlPitch").oninput = () => { ed.e.pitch[ed.sel] = Number($("tlPitch").value); renderTrack(); };
const nudge = d => { const g = ed.e.gaps, i = ed.sel; if (i < g.length - 1 || i < ed.ps.length - 1) { g[i] = Math.max(0, Math.min(4, Math.round((g[i] + d) * 20) / 20)); renderTrack(); } };
$("tlMinus").onclick = () => nudge(-0.05);
$("tlPlus").onclick = () => nudge(0.05);
$("tlPlay").onclick = async () => {
  setState("speaking", "Ascolto della battuta…");
  await playLine(ed.x, {
    edit: { ps: ed.ps, e: ed.e },
    onPrepare: () => setState("speaking", "Preparo la voce…"),
    onPiece: i => { for (const b of $("tlTrack").querySelectorAll(".blk")) b.classList.toggle("on", Number(b.dataset.i) === i); }
  });
  if (ed) { renderTrack(); setState("", "Modifica la battuta, poi premi «Fatto»."); }
};
$("tlReset").onclick = () => { ed.e.gaps = ed.ps.map(Voce.defaultGap); ed.e.pitch = ed.ps.map(() => 0); renderTrack(); };
$("tlDone").onclick = () => {
  stopLine();
  current.edits = current.edits || {};
  current.edits[ed.x.id] = ed.e; saveScripts();
  $("tl").classList.add("hidden");
  pos = ed.x.id; ed = null;
  paused = false; $("bPause").textContent = "Pausa";
  play();
};
$("tlCancel").onclick = () => { stopLine(); $("tl").classList.add("hidden"); ed = null; setState("", "In pausa: premi «Riprendi»."); };
$("bEdit").onclick = openEditor;
// Salta avanti fino alla tua prossima battuta: prima senti solo l'attacco (la battuta subito prima)
$("bSkip").onclick = () => {
  let m = -1;
  const startAt = items[pos] && isMine(items[pos]) ? pos + 1 : pos;
  for (let j = startAt; j < items.length; j++) if (items[j].type === "say" && isMine(items[j])) { m = j; break; }
  if (m < 0) { setState("", "Non ci sono altre tue battute in questo copione."); return; }
  const cue = nextSay(m - 1, -1);
  // se l'attacco è proprio la battuta che sta leggendo, vai direttamente alla tua
  pos = cue > pos && !isMine(items[cue]) ? cue : m;
  paused = false; $("bPause").textContent = "Pausa";
  play();
};
$("bHint").onclick = () => { if (mode === "mine") hint(false); };
$("bShow").onclick = () => {
  if (mode !== "mine") return;
  feeding = false; clearInterval(timer); mode = "done";
  if (!result) result = C.align(exp, heardWords(), known);
  revealed = words.length;
  $("rText").innerHTML = words.map((w, k) => `<span class="w ${result.ok[k] ? "got" : "hinted"}">${esc(w.show || w.n)}</span>`).join("");
  setState("", "Tocca «Riprova» o «Avanti».");
};
$("bDone").onclick = () => { if (mode === "mine") evaluate(); };
$("bRetry").onclick = () => { paused = false; $("bPause").textContent = "Pausa"; play(); };
$("bNext").onclick = () => { paused = false; $("bPause").textContent = "Pausa"; pos = nextSay(pos) + 1; play(); };
$("bPrev").onclick = () => { paused = false; $("bPause").textContent = "Pausa"; const p = nextSay(pos - 1, -1); if (p >= 0) pos = p; play(); };
$("bPause").onclick = () => {
  if (!paused) { paused = true; stopAll(); setState("", "In pausa"); $("bPause").textContent = "Riprendi"; }
  else { paused = false; $("bPause").textContent = "Pausa"; play(); }
};

renderList();
show("home");

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").then(() => {
    // La prima volta serve un ricaricamento perché le voci possano usare tutti i processori
    if (!window.crossOriginIsolated && navigator.serviceWorker.controller && !sessionStorage.getItem("pc_coi")) { sessionStorage.setItem("pc_coi", "1"); location.reload(); }
  }).catch(() => {});
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!window.crossOriginIsolated && !sessionStorage.getItem("pc_coi")) { sessionStorage.setItem("pc_coi", "1"); location.reload(); } });
}
}
