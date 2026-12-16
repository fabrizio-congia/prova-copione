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
const modelBox = $("model");
async function loadModel() {
  modelBox.className = "status";
  modelBox.textContent = "Riconoscimento vocale: caricamento… La prima volta scarica la voce italiana (circa 50 MB): può volerci qualche minuto. Dopo funziona anche senza internet.";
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
  voices = (speechSynthesis.getVoices() || []).filter(v => /^it/i.test(v.lang));
  // Prima le voci che funzionano senza internet
  voices.sort((a, b) => (b.localService === true) - (a.localService === true));
  if (current && !$("setup").classList.contains("hidden")) renderVoices();
}
if ("speechSynthesis" in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
// Voce e tono di ogni personaggio: assegnati in automatico, modificabili
function castVoices() {
  if (!current) return {};
  current.voices = current.voices || {};
  const others = C.characters(items).map(c => c[0]).filter(n => !current.mine.includes(n));
  // In automatico solo voci che funzionano senza internet (se ce ne sono)
  const pool = voices.some(v => v.localService !== false) ? voices.filter(v => v.localService !== false) : voices;
  const n = Math.max(1, pool.length);
  // Se il dispositivo ora ha più voci di prima, rifaccio le scelte automatiche
  const redo = current.voicePool !== pool.length;
  current.voicePool = pool.length;
  let k = 0;
  for (const name of others) {
    const cv = current.voices[name];
    const keep = cv && cv.auto === false && (!cv.voice || voices.some(v => v.voiceURI === cv.voice));
    if (!keep && (redo || !cv || !voices.some(v => v.voiceURI === cv.voice)))
      current.voices[name] = { voice: pool.length ? pool[k % n].voiceURI : "", pitch: TONES[Math.floor(k / n) % TONES.length][0], auto: true };
    k++;
  }
  return current.voices;
}
function voiceFor(who) {
  const vs = current && current.voices || {};
  const part = who && (vs[who] ? who : C.splitWho(who).find(p => vs[p]));
  const cv = part ? vs[part] : null;
  return { v: (cv && voices.find(v => v.voiceURI === cv.voice)) || voices[0], pitch: cv ? Number(cv.pitch) : 1 };
}
function renderVoices() {
  castVoices(); saveScripts();
  const others = C.characters(items).map(c => c[0]).filter(n => !current.mine.includes(n));
  $("voicesHint").textContent = voices.length
    ? `Su questo dispositivo ci sono ${voices.length} ${voices.length === 1 ? "voce italiana" : "voci italiane"}. Ogni personaggio ha voce e tono suoi: puoi cambiarli e sentirli con «Senti».`
    : "Su questo dispositivo non ho trovato voci italiane.";
  const vOpts = voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)}${v.localService === false ? " (solo con internet)" : ""}</option>`).join("");
  const tOpts = TONES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  $("voices").innerHTML = others.map(n => `<div class="vrow" data-who="${esc(n)}"><b>${esc(n)}</b>
    <select data-k="voice" aria-label="Voce di ${esc(n)}">${vOpts}</select>
    <select data-k="pitch" aria-label="Tono di ${esc(n)}">${tOpts}</select>
    <button data-try="1">Senti</button></div>`).join("");
  for (const row of $("voices").children) {
    const cv = current.voices[row.dataset.who];
    row.querySelector("[data-k=voice]").value = cv.voice;
    row.querySelector("[data-k=pitch]").value = cv.pitch;
  }
}
$("voices").onchange = e => {
  const row = e.target.closest(".vrow"); if (!row) return;
  current.voices[row.dataset.who][e.target.dataset.k] = e.target.value;
  current.voices[row.dataset.who].auto = false;
  saveScripts();
};
$("voices").onclick = e => {
  const row = e.target.closest(".vrow");
  if (row && e.target.dataset.try) { const n = row.dataset.who; speak("Sono " + n.toLowerCase() + ", e questa è la mia voce.", 1, n); }
};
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
    const list = chunks(text);
    let i = 0;
    const next = () => {
      if (my !== speakToken) return res(false);
      if (i >= list.length) return res(true);
      const u = new SpeechSynthesisUtterance(list[i++]);
      if (v) u.voice = v;
      u.lang = v ? v.lang : "it-IT";
      u.rate = settings.rate * rateMul;
      u.pitch = pitch;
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
  stopSpeak(); feeding = false; clearInterval(timer); timer = null; mode = "idle";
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
  const x = items[i];
  $("rScene").textContent = x.scene || "";
  const p = nextSay(i - 1, -1);
  $("rCue").innerHTML = p >= 0 ? `<b>${esc(items[p].who)}:</b> ${esc(C.speakable(items[p].text))}` : "Inizio";
  $("rWho").textContent = x.who + (isMine(x) ? " — tocca a te" : "");
  $("rNow").classList.toggle("mine", isMine(x));
  if (isMine(x)) startMine(x); else startOther(x);
}
async function startOther(x) {
  mode = "other";
  const parenToHtml = t => esc(t).replace(/\([^)]*\)/g, m => `<span class="paren">${m}</span>`);
  $("rText").innerHTML = parenToHtml(x.text);
  if (paused) { setState("", "In pausa"); return; }
  setState("speaking", "Legge " + x.who.toLowerCase() + "…");
  const done = await speak(C.speakable(x.text), 1, x.who);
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

if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
}
