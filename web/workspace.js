"use strict";

const el = id => document.getElementById(id);
const read = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const write = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage may be disabled. */ }
};

let history = read("signbridge.history", []);
let preferences = {
  history: false,
  contrast: false,
  largeText: false,
  autoSpeak: false,
  landmarks: true,
  ...read("signbridge.preferences", {})
};

let stream = null;
let activeVideo = null;
let busy = false;
let lastLabel = "";
let page = "translate";
let generation = 0;
let vocabulary = [];
let activeCategory = "All";
let lastClip = null;
let alphabetCounts = {};
let facingMode = "user";
let uploadPreviewUrl = "";
let dictionaryUrl = "";
let toastTimer = null;

// Category keywords mapped strictly to real ISL vocabulary labels
const CATEGORIES = {
  "All": null,
  "Greetings": ["hello", "morning", "afternoon", "evening", "night", "thank", "how are you", "pleased", "alright", "nice", "good"],
  "People": ["i", "you", "he", "she", "it", "we", "they", "man", "woman", "boy", "girl", "child", "baby", "adult", "friend", "neighbour", "mother", "father", "parent", "son", "daughter", "brother", "sister", "family", "grandfather", "grandmother", "husband", "wife", "king", "queen", "president", "teacher", "student", "lawyer", "doctor", "patient", "waiter", "secretary", "priest", "police", "soldier", "artist", "author", "manager", "reporter", "actor", "crowd", "team", "male", "female", "deaf", "blind"],
  "Places": ["house", "home", "bedroom", "kitchen", "bathroom", "school", "university", "office", "hospital", "temple", "market", "bank", "park", "restaurant", "library", "court", "store", "shop", "city", "street", "road", "station", "location", "india", "ground"],
  "Transport": ["car", "bus", "truck", "bicycle", "boat", "plane", "train", "ticket", "transportation"],
  "Time": ["today", "tomorrow", "yesterday", "week", "month", "year", "hour", "minute", "second", "time", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "summer", "spring", "winter", "fall", "season", "monsoon"],
  "Colors": ["red", "green", "blue", "yellow", "brown", "pink", "orange", "black", "white", "grey", "colour"],
  "Objects": ["table", "chair", "bed", "window", "door", "pencil", "pen", "book", "page", "paper", "letter", "key", "lock", "soap", "hat", "dress", "suit", "skirt", "shirt", "t-shirt", "pant", "shoes", "bag", "box", "pocket", "clothing", "gift", "card", "ring", "bill", "tool", "clock", "lamp", "fan", "telephone", "cell phone", "computer", "laptop", "screen", "camera", "television", "mouse", "radio", "newspaper", "photograph", "money", "ball", "gun"],
  "Nature": ["dog", "cat", "bird", "cow", "horse", "fish", "animal", "energy", "peace", "war", "death", "alive", "dead"],
  "Qualities": ["loud", "quiet", "rich", "poor", "thick", "thin", "expensive", "cheap", "flat", "curved", "tight", "loose", "high", "low", "soft", "hard", "deep", "shallow", "clean", "dirty", "happy", "sad", "strong", "weak", "heavy", "light", "famous", "beautiful", "ugly", "long", "short", "tall", "wide", "narrow", "big", "small", "slow", "fast", "hot", "cold", "warm", "cool", "new", "old", "young", "bad", "wet", "dry", "sick", "healthy"]
};

function toast(message) {
  const node = el("toast");
  if (!node) return;
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 2600);
}

// Populate A–Z select & visual grid
const alphaSelect = el("alphabetLetter");
for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  const option = document.createElement("option");
  option.value = letter;
  option.textContent = letter;
  alphaSelect.append(option);
}

function renderAlphabetGrid() {
  const grid = el("alphabetGrid");
  if (!grid) return;
  const selected = alphaSelect.value;
  grid.replaceChildren();
  for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const count = alphabetCounts[letter] || 0;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "alpha-tile" + (count >= 3 ? " ready" : "") + (letter === selected ? " selected" : "");
    btn.setAttribute("aria-label", `Letter ${letter}, ${count} clips saved`);
    const strong = document.createElement("strong");
    strong.textContent = letter;
    const small = document.createElement("small");
    small.textContent = count >= 3 ? `${count} ✓` : `${count}/3`;
    btn.append(strong, small);
    btn.onclick = () => {
      alphaSelect.value = letter;
      renderAlphabetGrid();
    };
    grid.append(btn);
  }
}
alphaSelect.addEventListener("change", renderAlphabetGrid);

function rememberClip(clip, result) {
  lastClip = result.source?.startsWith("ISL ") ? clip : null;
  el("markBackground").disabled = !lastClip;
  el("backgroundMessage").textContent = lastClip
    ? "Flag this clip if it was not a valid sign."
    : "Flag an unwanted movement so similar clips are filtered out.";
}

// Categories bar
function renderCategoryBar() {
  const bar = el("categoryBar");
  if (!bar) return;
  bar.replaceChildren();
  for (const name of Object.keys(CATEGORIES)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-btn" + (name === activeCategory ? " active" : "");
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(name === activeCategory));
    btn.textContent = name;
    btn.onclick = () => {
      activeCategory = name;
      renderCategoryBar();
      renderVocabulary();
    };
    bar.append(btn);
  }
}

function matchesCategory(label, category) {
  const keywords = CATEGORIES[category];
  if (!keywords) return true;
  const low = label.toLowerCase();
  return keywords.some(k => low === k || (k.length > 2 && low.includes(k)));
}

function renderVocabulary() {
  const query = el("vocabularySearch").value.trim().toLowerCase();
  const matches = vocabulary.filter(label =>
    matchesCategory(label, activeCategory) && (!query || label.toLowerCase().includes(query))
  );
  const countEl = el("vocabCount");
  if (countEl) countEl.textContent = `(${matches.length} / ${vocabulary.length})`;
  const list = el("vocabularyList");
  list.replaceChildren();
  if (!matches.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = "No matching signs found.";
    list.append(p);
    return;
  }
  for (const label of matches) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "vocabulary-chip";
    item.textContent = label;
    item.title = "Click to copy label";
    item.onclick = () => {
      el("dictionaryLabel").value = label;
      navigator.clipboard?.writeText(label).then(() => toast(`Copied "${label}"`)).catch(() => {});
    };
    list.append(item);
  }
}
el("vocabularySearch").oninput = renderVocabulary;

async function api(path, options) {
  const response = await fetch(path, options);
  let body;
  try { body = await response.json(); } catch { body = {}; }
  if (!response.ok) throw new Error(typeof body.detail === "string" ? body.detail : "Request failed.");
  return body;
}

function renderBenchmarks(metrics) {
  const container = el("benchmarkBars");
  if (!container) return;
  const rows = [];
  if (metrics.fusion?.test_fusion != null) {
    rows.push({ label: "ISL CNN + GRU Fusion (Test)", value: metrics.fusion.test_fusion * 100 });
    el("statFusionAcc").textContent = (metrics.fusion.test_fusion * 100).toFixed(1) + "%";
    el("chipAccuracy").textContent = (metrics.fusion.test_fusion * 100).toFixed(1) + "%";
  }
  if (metrics.cnn?.test_top3 != null) {
    rows.push({ label: "Top-3 Accuracy (Test)", value: metrics.cnn.test_top3 * 100 });
    el("statTop3").textContent = (metrics.cnn.test_top3 * 100).toFixed(1) + "%";
  }
  if (metrics.cnn?.test_threshold_accuracy != null) {
    rows.push({ label: "Threshold-Filtered Accuracy", value: metrics.cnn.test_threshold_accuracy * 100 });
  }
  if (metrics.cnn?.validation_accuracy != null) {
    rows.push({ label: "Temporal CNN (Validation)", value: metrics.cnn.validation_accuracy * 100 });
  }
  if (metrics.fusion?.test_cnn != null) {
    rows.push({ label: "Temporal CNN alone (Test)", value: metrics.fusion.test_cnn * 100 });
  }
  if (metrics.fusion?.test_gru != null) {
    rows.push({ label: "Spatial GRU alone (Test)", value: metrics.fusion.test_gru * 100 });
  }
  if (metrics.cnn?.test_clips != null) {
    el("statTestClips").textContent = `${metrics.cnn.test_clips} held-out test clips`;
  }
  if (!rows.length) {
    container.innerHTML = '<p class="hint">Metrics not available yet.</p>';
    return;
  }
  container.replaceChildren();
  for (const r of rows) {
    const item = document.createElement("div");
    item.className = "bench-item";
    const head = document.createElement("div");
    head.className = "bench-head";
    const span = document.createElement("span");
    span.textContent = r.label;
    const strong = document.createElement("strong");
    strong.className = "mono";
    strong.textContent = r.value.toFixed(1) + "%";
    head.append(span, strong);
    const track = document.createElement("div");
    track.className = "bench-track";
    const fill = document.createElement("div");
    fill.className = "bench-fill";
    fill.style.width = `${Math.min(100, Math.max(0, r.value))}%`;
    track.append(fill);
    item.append(head, track);
    container.append(item);
  }
}

async function refresh() {
  try {
    const status = await api("/api/status");
    const conn = el("connection");
    el("connectionText").textContent = "Service online";
    conn.classList.add("ready");
    conn.classList.remove("offline");

    el("sampleCount").textContent = status.custom_samples ?? 0;
    if (el("bgSampleCount")) el("bgSampleCount").textContent = status.background_samples ?? 0;
    if (el("chipClasses") && status.isl_classes) el("chipClasses").textContent = status.isl_classes;

    alphabetCounts = status.alphabet_counts || {};
    renderAlphabetGrid();

    const alphabetOption = el("recognitionMode").querySelector('[value="alphabet"]');
    if (alphabetOption) alphabetOption.disabled = !status.alphabet_available;
    const readyPill = el("alphabetReadyPill");
    if (readyPill) {
      readyPill.textContent = status.alphabet_available ? "Model trained" : "Not trained";
      readyPill.classList.toggle("live", Boolean(status.alphabet_available));
    }
    const tallyText = Object.entries(alphabetCounts).sort().map(([l, n]) => `${l}: ${n}`).join(" · ");
    el("alphabetMessage").textContent = tallyText || "No letter clips saved yet.";

    el("modelState").textContent = status.isl_available ? `${status.isl_classes} signs` : status.pretrained_available ? "INCLUDE50" : "Examples";
    el("modelSub").textContent = status.isl_available
      ? (status.isl_fusion_active ? "CNN + GRU fusion active" : "Temporal CNN active")
      : "Fallback mode";
    if (!status.isl_available && el("recognitionMode").value === "isl") el("recognitionMode").value = "greetings";

    if (status.read_only) {
      el("markBackground").hidden = true;
      el("builderMessage").textContent = "Read-only hosted demo: personal training is disabled.";
    }

    const [vocab, labels, metrics] = await Promise.all([
      api("/api/vocabulary"),
      api("/api/samples"),
      api("/api/metrics").catch(() => null)
    ]);

    vocabulary = vocab.labels || [];
    renderCategoryBar();
    renderVocabulary();

    if (metrics) renderBenchmarks(metrics);

    const sampleList = el("sampleList");
    sampleList.replaceChildren();
    if (!Object.keys(labels).length) {
      const p = document.createElement("p");
      p.className = "hint";
      p.textContent = "No custom examples saved yet.";
      sampleList.append(p);
    } else {
      for (const [label, count] of Object.entries(labels).sort()) {
        const row = document.createElement("div");
        row.className = "entry";
        const main = document.createElement("div");
        main.className = "entry-main";
        const name = document.createElement("strong");
        name.textContent = label;
        const num = document.createElement("small");
        num.textContent = `${count} example${count === 1 ? "" : "s"}`;
        main.append(name, num);
        row.append(main);
        sampleList.append(row);
      }
    }
  } catch {
    const conn = el("connection");
    el("connectionText").textContent = "Service offline";
    conn.classList.remove("ready");
    conn.classList.add("offline");
    el("modelState").textContent = "Offline";
    el("modelSub").textContent = "Start Python backend to connect";
  }
  controls();
  renderHistory();
}

function renderHistory() {
  el("resultCount").textContent = history.length;
  const list = el("historyList");
  const filter = (el("historySearch")?.value || "").trim().toLowerCase();
  const filtered = filter ? history.filter(item => item.label.toLowerCase().includes(filter)) : history;
  list.replaceChildren();
  if (!filtered.length) {
    const p = document.createElement("p");
    p.className = "hint";
    p.textContent = history.length
      ? "No matching history entries."
      : "No saved results yet. Enable history saving in Settings to keep predictions.";
    list.append(p);
    return;
  }
  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "entry";
    const main = document.createElement("div");
    main.className = "entry-main";
    const label = document.createElement("strong");
    label.textContent = item.label;
    const meta = document.createElement("small");
    const parts = [new Date(item.time).toLocaleString()];
    if (item.source) parts.push(item.source);
    if (item.score != null) parts.push(`${Math.round(item.score * 100)}%`);
    meta.textContent = parts.join(" · ");
    main.append(label, meta);

    const actions = document.createElement("div");
    actions.className = "entry-actions";
    const speakBtn = document.createElement("button");
    speakBtn.type = "button";
    speakBtn.className = "ghost-btn";
    speakBtn.textContent = "Speak";
    speakBtn.onclick = () => speakText(item.label);
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "ghost-btn";
    copyBtn.textContent = "Copy";
    copyBtn.onclick = () => navigator.clipboard?.writeText(item.label).then(() => toast(`Copied "${item.label}"`));
    actions.append(speakBtn, copyBtn);

    row.append(main, actions);
    list.append(row);
  }
}
el("historySearch").oninput = renderHistory;

el("exportHistory").onclick = () => {
  if (!history.length) { toast("No history to export."); return; }
  const blob = new Blob([JSON.stringify(history, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `signbridge-history-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast("Exported history as JSON");
};

function speakText(text) {
  if (!text || !("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

function setResultBadge(kind, text) {
  const badge = el("resultBadge");
  if (!badge) return;
  badge.className = `status-badge ${kind}`;
  badge.textContent = text;
}

function showResult(result) {
  lastLabel = result.label || "";
  const isAccepted = Boolean(lastLabel);
  const score = typeof result.score === "number" ? result.score : null;

  el("prediction").textContent = lastLabel || "Uncertain";
  if (isAccepted) {
    setResultBadge("confident", "Confident");
  } else if (result.rejection_reason === "non_sign_or_out_of_distribution") {
    setResultBadge("rejected", "Non-sign rejected");
  } else {
    setResultBadge("uncertain", "Uncertain");
  }

  // Confidence bar
  const confWrap = el("confidenceWrap");
  if (score != null) {
    const pct = Math.round(score * 100);
    confWrap.hidden = false;
    el("confidencePercent").textContent = `${pct}%`;
    const isSimilarity = result.source === "Greeting references" || result.source === "personal examples";
    el("confidenceLabel").textContent = isSimilarity ? "Similarity" : "Confidence";
    const fill = el("confidenceFill");
    fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    fill.className = "confidence-fill " + (isAccepted && pct >= 60 ? "high" : isAccepted ? "mid" : "low");
  } else {
    confWrap.hidden = true;
  }

  // Meta grid
  el("metaGrid").hidden = false;
  el("metaSource").textContent = result.source || "—";
  el("metaEngine").textContent = result.engine || "CPU";
  el("metaLatency").textContent = result.latency_ms != null ? `${result.latency_ms} ms` : "—";

  // Detail line
  if (!isAccepted && result.rejection_reason === "non_sign_or_out_of_distribution") {
    el("score").textContent = "Movement rejected as non-sign or too far from training examples. Sign clearly with hands and shoulders in view.";
  } else if (!isAccepted && result.rejection_reason === "low_confidence") {
    el("score").textContent = `Below confidence threshold (${result.threshold ?? "0.35"}) or ambiguous between signs.`;
  } else if (isAccepted) {
    el("score").textContent = `Recognized via ${result.source}.`;
  } else {
    el("score").textContent = "Add examples in Sign builder or try again with clearer lighting.";
  }

  // Top candidates
  const sugBox = el("suggestionsBox");
  const sugList = el("suggestionsList");
  if (result.suggestions?.length) {
    sugBox.hidden = false;
    sugList.replaceChildren();
    for (const s of result.suggestions.slice(0, 3)) {
      const pct = Math.round((s.score || 0) * 100);
      const row = document.createElement("div");
      row.className = "suggestion-row";
      const top = document.createElement("div");
      top.className = "suggestion-top";
      const name = document.createElement("span");
      name.textContent = s.label;
      const val = document.createElement("span");
      val.className = "mono";
      val.textContent = `${pct}%`;
      top.append(name, val);
      const bar = document.createElement("div");
      bar.className = "suggestion-bar";
      const fill = document.createElement("div");
      fill.style.width = `${Math.min(100, Math.max(0, pct))}%`;
      bar.append(fill);
      row.append(top, bar);
      sugList.append(row);
    }
  } else {
    sugBox.hidden = true;
  }

  el("speakButton").disabled = !isAccepted;
  el("copyButton").disabled = !isAccepted;

  if (isAccepted && preferences.autoSpeak) speakText(lastLabel);
  if (isAccepted && preferences.history) {
    history.unshift({
      label: lastLabel,
      time: new Date().toISOString(),
      source: result.source,
      score: result.score
    });
    history = history.slice(0, 200);
    write("signbridge.history", history);
    renderHistory();
  }
}

function controls() {
  const onTranslator = activeVideo === el("video");
  const onBuilder = activeVideo === el("builderVideo");
  el("cameraButton").textContent = onTranslator ? "Stop camera" : "Start camera";
  el("builderCamera").textContent = onBuilder ? "Stop camera" : "Start camera";
  el("recognizeButton").disabled = !stream || !onTranslator || busy;
  el("flipCameraButton").disabled = !stream || !onTranslator || busy;
  el("builderFlipButton").disabled = !stream || !onBuilder || busy;
  el("autoRecognize").disabled = !stream || !onTranslator;
  el("saveSample").disabled = !stream || !onBuilder || busy;
  el("saveAlphabet").disabled = !stream || !onBuilder || busy;
  el("trainAlphabet").disabled = busy || Object.values(alphabetCounts).filter(n => n >= 3).length < 2;

  const camState = el("cameraState");
  camState.textContent = onTranslator ? (busy ? "Processing" : "Live") : "Standby";
  camState.classList.toggle("live", onTranslator && !busy);
  camState.classList.toggle("processing", onTranslator && busy);

  const bldState = el("builderState");
  bldState.textContent = onBuilder ? (busy ? "Processing" : "Live") : "Standby";
  bldState.classList.toggle("live", onBuilder && !busy);
  bldState.classList.toggle("processing", onBuilder && busy);
}

function stopCamera() {
  generation++;
  window.SignBridgeLandmarks?.stop();
  if (stream) stream.getTracks().forEach(track => track.stop());
  if (activeVideo) activeVideo.srcObject = null;
  stream = null;
  activeVideo = null;
  el("cameraEmpty").hidden = false;
  el("builderEmpty").hidden = false;
  el("frameGuide").hidden = true;
  if (el("builderFrameGuide")) el("builderFrameGuide").hidden = true;
  el("captureOverlay").hidden = true;
  el("captureProgress").hidden = true;
  el("autoRecognize").checked = false;
  controls();
}

async function toggleCamera(videoId, emptyId, forceRestart = false) {
  if (busy) return;
  if (!forceRestart && activeVideo === el(videoId)) {
    stopCamera();
    return;
  }
  stopCamera();
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Camera access requires HTTPS or localhost.");
    }
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode },
      audio: false
    });
    activeVideo = el(videoId);
    activeVideo.srcObject = stream;
    await activeVideo.play();
    el(emptyId).hidden = true;

    const stage = activeVideo.closest(".camera-stage");
    if (stage) stage.classList.toggle("rear-camera", facingMode === "environment");

    const canvas = el(videoId === "video" ? "landmarkCanvas" : "builderLandmarkCanvas");
    if (canvas && preferences.landmarks) {
      window.SignBridgeLandmarks?.start(activeVideo, canvas);
    }

    if (videoId === "video") {
      el("frameGuide").hidden = false;
      el("score").textContent = "Ready. Press Recognize sign and hold one ISL sign clearly.";
    } else {
      if (el("builderFrameGuide")) el("builderFrameGuide").hidden = false;
      el("builderMessage").textContent = "Ready. Enter a sign label and record an example.";
    }
  } catch (error) {
    stopCamera();
    const msg = error.name === "NotAllowedError"
      ? "Camera permission denied. Click 'Camera permission guide' to enable it."
      : `Camera unavailable. ${error.message}`;
    el(videoId === "video" ? "score" : "builderMessage").textContent = msg;
    setResultBadge("error", "Camera error");
  }
  controls();
}

async function flipCamera() {
  if (busy || !activeVideo) return;
  const targetId = activeVideo.id;
  const emptyId = targetId === "video" ? "cameraEmpty" : "builderEmpty";
  facingMode = facingMode === "user" ? "environment" : "user";
  await toggleCamera(targetId, emptyId, true);
  toast(facingMode === "user" ? "Switched to front camera" : "Switched to rear camera");
}

async function countdown(display) {
  const overlay = el("captureOverlay");
  const phase = el("capturePhase");
  const count = el("captureCount");
  if (overlay && activeVideo === el("video")) {
    overlay.hidden = false;
    phase.textContent = "Get ready";
  }
  for (let n = 3; n > 0; n--) {
    if (count) count.textContent = String(n);
    display(`Get ready… ${n}`);
    await new Promise(resolve => setTimeout(resolve, 900));
  }
  if (overlay) overlay.hidden = true;
}

function record(video, display = () => {}) {
  return new Promise((resolve, reject) => {
    if (!window.MediaRecorder) {
      reject(new Error("This browser does not support video recording."));
      return;
    }
    const mimeType = ["video/webm;codecs=vp8", "video/webm", "video/mp4"].find(t => MediaRecorder.isTypeSupported(t));
    if (!mimeType) {
      reject(new Error("Use Chrome, Edge, or Safari with video recording support."));
      return;
    }
    const recorder = new MediaRecorder(video.srcObject, { mimeType });
    const chunks = [];
    const duration = 3000;
    const startTime = performance.now();
    const progWrap = el("captureProgress");
    const progBar = el("captureProgressBar");
    const showProg = video === el("video") && progWrap && progBar;
    if (showProg) { progWrap.hidden = false; progBar.style.width = "0%"; }

    let remaining = 3;
    display(`Sign now · ${remaining}s`);
    const tick = setInterval(() => {
      const elapsed = performance.now() - startTime;
      const pct = Math.min(100, (elapsed / duration) * 100);
      if (showProg) progBar.style.width = `${pct}%`;
      const left = Math.ceil((duration - elapsed) / 1000);
      if (left !== remaining && left > 0) {
        remaining = left;
        display(`Sign now · ${remaining}s`);
      }
    }, 100);

    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onerror = () => {
      clearInterval(tick);
      if (showProg) progWrap.hidden = true;
      reject(new Error("Video recording failed."));
    };
    recorder.onstop = () => {
      clearInterval(tick);
      if (showProg) progWrap.hidden = true;
      resolve(new Blob(chunks, { type: mimeType }));
    };
    recorder.start();
    setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); }, duration);
  });
}

async function recognize() {
  if (busy || activeVideo !== el("video")) return;
  lastClip = null;
  el("markBackground").disabled = true;
  busy = true;
  controls();
  setResultBadge("processing", "Capturing…");
  const current = generation;
  try {
    const display = message => { if (current === generation) el("score").textContent = message; };
    await countdown(display);
    if (current !== generation || !stream) return;
    const clip = await record(el("video"), display);
    if (current !== generation) return;
    setResultBadge("processing", "Analyzing…");
    el("score").textContent = "Extracting MediaPipe landmarks & running ISL model…";
    const mode = el("recognitionMode").value;
    const result = await api("/api/predict?mode=" + encodeURIComponent(mode), { method: "POST", body: clip });
    if (current !== generation) return;
    rememberClip(clip, result);
    showResult(result);
    window.dispatchEvent(new CustomEvent("signbridge:prediction", { detail: result }));
  } catch (error) {
    el("score").textContent = error.message;
    el("prediction").textContent = "Unavailable";
    setResultBadge("error", "Error");
    el("confidenceWrap").hidden = true;
    el("suggestionsBox").hidden = true;
    lastLabel = "";
    el("speakButton").disabled = true;
    el("copyButton").disabled = true;
    el("autoRecognize").checked = false;
  } finally {
    busy = false;
    controls();
    if (current === generation && el("autoRecognize").checked && stream) setTimeout(recognize, 250);
  }
}

// Drag & Drop Video Upload
const uploadInput = el("videoUpload");
const uploadDrop = el("uploadDrop");
const uploadPreview = el("uploadPreview");

function setUploadFile(file) {
  if (uploadPreviewUrl) { URL.revokeObjectURL(uploadPreviewUrl); uploadPreviewUrl = ""; }
  if (!file) {
    uploadInput.value = "";
    el("uploadFileName").textContent = "Drop a video file here or click to browse";
    el("testUpload").disabled = true;
    el("clearUpload").hidden = true;
    uploadPreview.hidden = true;
    uploadPreview.removeAttribute("src");
    return;
  }
  el("uploadFileName").textContent = `${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`;
  el("testUpload").disabled = false;
  el("clearUpload").hidden = false;
  uploadPreviewUrl = URL.createObjectURL(file);
  uploadPreview.src = uploadPreviewUrl;
  uploadPreview.hidden = false;
}

uploadInput.onchange = () => setUploadFile(uploadInput.files[0] || null);
el("clearUpload").onclick = () => setUploadFile(null);
uploadDrop.addEventListener("dragover", e => { e.preventDefault(); uploadDrop.classList.add("dragover"); });
uploadDrop.addEventListener("dragleave", () => uploadDrop.classList.remove("dragover"));
uploadDrop.addEventListener("drop", e => {
  e.preventDefault();
  uploadDrop.classList.remove("dragover");
  const file = e.dataTransfer.files?.[0];
  if (file) {
    const dt = new DataTransfer();
    dt.items.add(file);
    uploadInput.files = dt.files;
    setUploadFile(file);
  }
});

el("testUpload").onclick = async () => {
  const file = uploadInput.files[0];
  if (!file || busy) return;
  if (file.size > 16 * 1024 * 1024) {
    el("score").textContent = "Video exceeds 16 MB limit.";
    setResultBadge("error", "Too large");
    return;
  }
  lastClip = null;
  el("markBackground").disabled = true;
  busy = true;
  el("testUpload").disabled = true;
  controls();
  setResultBadge("processing", "Analyzing video…");
  el("score").textContent = "Processing uploaded video landmarks…";
  try {
    const mode = el("recognitionMode").value;
    const result = await api("/api/predict?mode=" + encodeURIComponent(mode), { method: "POST", body: file });
    rememberClip(file, result);
    showResult(result);
    window.dispatchEvent(new CustomEvent("signbridge:prediction", { detail: result }));
  } catch (error) {
    lastLabel = "";
    el("prediction").textContent = "Unavailable";
    el("score").textContent = error.message;
    setResultBadge("error", "Error");
    el("confidenceWrap").hidden = true;
    el("suggestionsBox").hidden = true;
    el("speakButton").disabled = true;
    el("copyButton").disabled = true;
  } finally {
    busy = false;
    el("testUpload").disabled = !uploadInput.files.length;
    controls();
  }
};

// Buttons
el("cameraButton").onclick = () => toggleCamera("video", "cameraEmpty");
el("builderCamera").onclick = () => toggleCamera("builderVideo", "builderEmpty");
el("flipCameraButton").onclick = flipCamera;
el("builderFlipButton").onclick = flipCamera;
el("recognizeButton").onclick = recognize;
el("autoRecognize").onchange = () => { if (el("autoRecognize").checked && !busy) recognize(); };

el("markBackground").onclick = async () => {
  if (!lastClip || busy) return;
  el("autoRecognize").checked = false;
  busy = true;
  el("markBackground").disabled = true;
  controls();
  el("backgroundMessage").textContent = "Saving non-sign movement landmarks…";
  try {
    const result = await api("/api/background", { method: "POST", body: lastClip });
    lastClip = null;
    el("backgroundMessage").textContent = `Saved. ${result.background_samples} non-sign examples active.`;
    toast("Non-sign example saved");
    refresh();
  } catch (error) {
    el("backgroundMessage").textContent = error.message;
    el("markBackground").disabled = false;
  } finally {
    busy = false;
    controls();
  }
};

el("speakButton").onclick = () => speakText(lastLabel);
el("copyButton").onclick = () => {
  if (!lastLabel) return;
  navigator.clipboard?.writeText(lastLabel).then(() => toast(`Copied "${lastLabel}"`)).catch(() => toast("Copy failed"));
};
el("clearButton").onclick = () => {
  lastClip = null;
  lastLabel = "";
  el("markBackground").disabled = true;
  el("prediction").textContent = "Waiting";
  el("score").textContent = "Ready for the next sign.";
  el("confidenceWrap").hidden = true;
  el("suggestionsBox").hidden = true;
  el("metaGrid").hidden = true;
  el("speakButton").disabled = true;
  el("copyButton").disabled = true;
  setResultBadge("idle", "Waiting");
};

// Sign Builder
el("saveSample").onclick = async () => {
  const label = el("sampleLabel").value.trim();
  if (!label) { el("builderMessage").textContent = "Enter a sign label first."; return; }
  if (busy || !activeVideo) return;
  busy = true;
  controls();
  const current = generation;
  el("builderMessage").textContent = "Recording 3 seconds…";
  try {
    const clip = await record(el("builderVideo"));
    if (current !== generation) return;
    el("builderMessage").textContent = "Extracting & saving landmarks…";
    await api(`/api/samples?label=${encodeURIComponent(label)}&keep_video=${el("keepVideo").checked}`, { method: "POST", body: clip });
    el("builderMessage").textContent = `Saved example for "${label}". Record more variations for better matching.`;
    toast(`Saved "${label}"`);
    await refresh();
  } catch (error) {
    el("builderMessage").textContent = error.message;
  } finally {
    busy = false;
    controls();
  }
};

el("saveAlphabet").onclick = async () => {
  if (busy || activeVideo !== el("builderVideo")) return;
  const letter = el("alphabetLetter").value;
  busy = true;
  controls();
  el("alphabetMessage").textContent = `Recording clip for "${letter}"…`;
  try {
    const clip = await record(el("builderVideo"));
    await api(`/api/alphabet/samples?letter=${letter}`, { method: "POST", body: clip });
    toast(`Saved clip for letter ${letter}`);
    await refresh();
  } catch (error) {
    el("alphabetMessage").textContent = error.message;
  } finally {
    busy = false;
    controls();
  }
};

el("trainAlphabet").onclick = async () => {
  if (busy) return;
  busy = true;
  controls();
  el("alphabetMessage").textContent = "Training personal alphabet Spatial GRU… This may take a minute.";
  try {
    const result = await api("/api/alphabet/train", { method: "POST" });
    await refresh();
    el("alphabetMessage").textContent = `Trained ${result.letters.length} letters (${result.letters.join(", ")}). Validation accuracy: ${(result.validation_accuracy * 100).toFixed(1)}%.`;
    toast("Alphabet model trained!");
  } catch (error) {
    el("alphabetMessage").textContent = error.message;
  } finally {
    busy = false;
    controls();
  }
};

// Dictionary replay
el("dictionaryForm").onsubmit = async event => {
  event.preventDefault();
  const label = el("dictionaryLabel").value.trim();
  if (!label) return;
  const player = el("dictionaryVideo");
  player.pause();
  player.hidden = true;
  if (dictionaryUrl) { URL.revokeObjectURL(dictionaryUrl); dictionaryUrl = ""; }
  try {
    const response = await fetch("/api/sign-video?label=" + encodeURIComponent(label));
    if (!response.ok) throw new Error("No saved video for that label. Enable video saving in Sign builder first.");
    dictionaryUrl = URL.createObjectURL(await response.blob());
    player.src = dictionaryUrl;
    player.hidden = false;
    el("dictionaryMessage").textContent = `Recording found for "${label}". Press play to view.`;
  } catch (error) {
    el("dictionaryMessage").textContent = error.message;
  }
};

el("clearHistory").onclick = () => {
  if (history.length && !confirm("Clear saved browser history?")) return;
  history = [];
  write("signbridge.history", history);
  renderHistory();
  toast("History cleared");
};

// Camera help modal
const modal = el("cameraHelpModal");
el("openCameraHelp").onclick = () => { modal.hidden = false; };
el("closeCameraHelp").onclick = () => { modal.hidden = true; };
modal.addEventListener("click", e => { if (e.target === modal) modal.hidden = true; });
window.addEventListener("keydown", e => { if (e.key === "Escape" && !modal.hidden) modal.hidden = true; });

// Mobile nav toggle
const navToggle = el("navToggle");
const mainNav = el("mainNav");
navToggle.onclick = () => {
  const open = mainNav.classList.toggle("open");
  navToggle.setAttribute("aria-expanded", String(open));
};

// Preferences
function applyPreferences() {
  document.body.classList.toggle("high-contrast", Boolean(preferences.contrast));
  document.body.classList.toggle("large-text", Boolean(preferences.largeText));
  el("saveHistory").checked = Boolean(preferences.history);
  el("contrast").checked = Boolean(preferences.contrast);
  el("largeText").checked = Boolean(preferences.largeText);
  el("autoSpeak").checked = Boolean(preferences.autoSpeak);
  el("toggleLandmarks").checked = Boolean(preferences.landmarks);
  el("settingsLandmarks").checked = Boolean(preferences.landmarks);
  window.SignBridgeLandmarks?.setEnabled(Boolean(preferences.landmarks));
}

function savePrefs() {
  write("signbridge.preferences", preferences);
  applyPreferences();
}

el("saveHistory").onchange = () => { preferences.history = el("saveHistory").checked; savePrefs(); };
el("contrast").onchange = () => { preferences.contrast = el("contrast").checked; savePrefs(); };
el("largeText").onchange = () => { preferences.largeText = el("largeText").checked; savePrefs(); };
el("autoSpeak").onchange = () => { preferences.autoSpeak = el("autoSpeak").checked; savePrefs(); };
el("toggleLandmarks").onchange = () => { preferences.landmarks = el("toggleLandmarks").checked; savePrefs(); };
el("settingsLandmarks").onchange = () => { preferences.landmarks = el("settingsLandmarks").checked; savePrefs(); };

// SPA Hash Routing
function navigate() {
  const target = location.hash.slice(1) || "translate";
  const next = ["translate", "dashboard", "history", "builder", "dictionary", "settings"].includes(target) ? target : "translate";
  if (next !== page) stopCamera();
  if (next !== "dictionary") el("dictionaryVideo").pause();
  page = next;
  mainNav.classList.remove("open");
  navToggle.setAttribute("aria-expanded", "false");
  document.querySelectorAll(".page").forEach(section => { section.hidden = section.id !== page; });
  document.querySelectorAll("[data-page]").forEach(link => {
    const active = link.dataset.page === page;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}

window.addEventListener("hashchange", navigate);
window.addEventListener("pagehide", stopCamera);

applyPreferences();
navigate();
renderAlphabetGrid();
renderCategoryBar();
controls();
refresh();
