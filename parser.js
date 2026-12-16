// Lettura del copione: trasforma il testo in una lista di battute e didascalie.
(function (root) {
  const UP = "A-ZÀ-ÖØ-Þ";
  const NAME_COLON = new RegExp("^\\s*([" + UP + "][" + UP + "0-9 ’'.&]{0,34}?)\\s*(\\([^)]*\\))?\\s*:\\s*(.*)$");
  const NAME_ALONE = new RegExp("^\\s*([" + UP + "][" + UP + "0-9 ’'.&]{1,30}?)\\s*(\\([^)]*\\))?\\s*$");
  const NOT_NAMES = /^(SCENA|ATTO|QUADRO|MIC|REGIA|SCENEGGIATURA|GO|PERSONAGGI|INTERPRETI|NOTE|NOTA|SCHEMA|TITOLO|FINE|BUIO|SIPARIO|AUTORE|TESTO)\b/;
  const SCENE = new RegExp("^\\s*(SCENA|ATTO|QUADRO)\\b\\s*([^:]*?)\\s*[:.\\-–—]?\\s*(.*)$");
  const hasLower = s => /[a-zà-ÿ]/.test(s);
  const letters = s => (s.match(/\p{L}/gu) || []).length;
  const startsLikeText = s => /^[\p{L}"«“'’….¿¡]/u.test(s);

  function cleanName(n) { return n.replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim(); }
  function splitWho(who) { return who.split(/\s+E\s+|\s*,\s*|\s*\/\s*|\s+&\s+/).map(cleanName).filter(Boolean); }

  function parse(raw) {
    const lines = raw.replace(/\r/g, "").replace(/​/g, "").split("\n");
    let colonCount = 0;
    for (const l of lines) { const m = l.match(NAME_COLON); if (m && !NOT_NAMES.test(m[1]) && letters(m[1]) >= 2) colonCount++; }
    const aloneMode = colonCount < 3;
    const items = [];
    let cur = null, scene = "", sceneCount = 0, lastSay = null, pending = [];
    const push = it => { items.push(it); return it; };
    const end = () => { cur = null; };
    const cut = () => { cur = null; lastSay = null; pending = []; };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) { end(); continue; }
      const sm = line.match(SCENE);
      if (sm && !hasLower(sm[1] + sm[2])) {
        scene = line.replace(/\s+/g, " ");
        sceneCount++;
        push({ type: "scene", text: scene });
        cut(); continue;
      }
      let m = line.match(NAME_COLON);
      if (m && !NOT_NAMES.test(m[1]) && letters(m[1]) >= 2) {
        const who = cleanName(m[1]);
        cur = lastSay = push({ type: "say", who, parts: splitWho(who), note: m[2] || "", text: m[3].trim(), scene });
        pending = [];
        continue;
      }
      if (aloneMode) {
        m = line.match(NAME_ALONE);
        const next = (lines[i + 1] || "").trim();
        if (m && !NOT_NAMES.test(m[1]) && letters(m[1]) >= 2 && hasLower(next)) {
          const who = cleanName(m[1]);
          cur = lastSay = push({ type: "say", who, parts: splitWho(who), note: m[2] || "", text: "", scene });
          pending = [];
          continue;
        }
      }
      if (line.startsWith("(")) {
        cur = push({ type: "note", text: line, scene });
        if (lastSay) pending.push(cur);
        continue;
      }
      // Testo dopo una didascalia tra parentesi: la battuta continua
      if (lastSay && (!cur || cur.type === "note") && hasLower(line) && startsLikeText(line) && !/^GO\s*\d/.test(line) && (pending.length || !cur)) {
        for (const n of pending) { lastSay.text += " " + n.text; items.splice(items.indexOf(n), 1); }
        pending = [];
        lastSay.text += (lastSay.text ? " " : "") + line;
        cur = lastSay;
        continue;
      }
      if (cur && cur.type === "say" && hasLower(line) && startsLikeText(line) && !/^GO\s*\d/.test(line)) {
        cur.text += (cur.text ? " " : "") + line;
        continue;
      }
      if (cur && cur.type === "note" && hasLower(line) && startsLikeText(line)) {
        cur.text += " " + line; continue;
      }
      if (!(hasLower(line) && startsLikeText(line))) { cut(); continue; }
      cur = push({ type: "note", text: line, scene });
      lastSay = null; pending = [];
    }
    // Elenco dei personaggi prima della prima scena: non sono battute.
    let list = items;
    const firstScene = items.findIndex(x => x.type === "scene");
    if (firstScene > 0 && items.slice(firstScene).some(x => x.type === "say")) list = items.slice(firstScene);
    // Battute rimaste vuote (es. solo nome) e testo pulito
    list = list.filter(x => x.type !== "say" || speakable(x.text));
    list.forEach((x, i) => (x.id = i));
    return list;
  }

  // Testo da dire: senza le parti tra parentesi
  function speakable(t) { return t.replace(/\([^)]*\)/g, " ").replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim(); }

  function characters(items) {
    const c = new Map();
    for (const x of items) if (x.type === "say") for (const p of x.parts) c.set(p, (c.get(p) || 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]);
  }

  // Parole normalizzate per il confronto
  function norm(t) {
    return speakable(t).toLowerCase().replace(/[’'`´]/g, " ")
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  }
  // Parole così come le scrive il copione (per mostrarle), allineate a norm()
  function displayWords(t) {
    const out = [];
    for (const tok of speakable(t).split(/\s+/)) {
      const parts = tok.split(/(?<=[’'`´])/);
      for (const p of parts) { if (norm(p).length) { const n = norm(p); n.forEach((w, k) => out.push({ show: k === 0 ? p : "", n: w })); } else if (out.length) out[out.length - 1].show += p; }
    }
    return out;
  }

  function lev(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
    return prev[n];
  }
  function same(a, b) {
    if (a === b) return true;
    const L = Math.max(a.length, b.length);
    if (L <= 3) return false;
    return lev(a, b) <= (L >= 8 ? 2 : 1);
  }

  // Confronto tra battuta attesa e parole dette
  function align(expected, said, known) {
    const E = expected, S = said, m = E.length, n = S.length;
    const dp = Array.from({ length: m + 1 }, () => new Int16Array(n + 1));
    for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
      dp[i][j] = same(E[i], S[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const ok = new Array(m).fill(false); let i = 0, j = 0;
    while (i < m && j < n) {
      if (same(E[i], S[j]) && dp[i][j] === dp[i + 1][j + 1] + 1) { ok[i] = true; i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
    }
    // Parole che il riconoscimento non conosce: non si possono controllare, contano come giuste
    const skip = E.map(w => known ? !known(w) : false);
    skip.forEach((v, k) => { if (v) ok[k] = true; });
    let last = -1; ok.forEach((v, k) => { if (v && !skip[k]) last = k; });
    if (n && last >= 0 && skip.slice(last + 1).every(Boolean)) last = m - 1;
    const counted = E.map((w, k) => !skip[k] && (w.length > 1 || m < 4) ? k : -1).filter(k => k >= 0);
    const good = counted.filter(k => ok[k]).length;
    const score = counted.length ? good / counted.length : 1;
    const extra = Math.max(0, n - dp[0][0]);
    return { ok, last, score, extra, skip };
  }

  const api = { parse, characters, speakable, norm, displayWords, align, splitWho };
  if (typeof module !== "undefined") module.exports = api; else root.Copione = api;
})(this);
