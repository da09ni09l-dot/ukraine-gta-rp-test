const $ = id => document.getElementById(id);
let db = { settings: {}, knowledge: [] };
let mediaStream = null, recorder = null, isCapturing = false, processingQueue = false, audioQueue = [], lastAnswer = "";
const historyItems = [];
async function init() {
  window.rp.onWhisperStatus(message => { const el = $("whisperStatus"); if (el) el.textContent = message; });
  db = await window.rp.getData();
  db.settings ||= {}; db.knowledge ||= [];
  $("aiProvider").value = db.settings.aiProvider || "ollama";
  $("geminiModel").value = db.settings.geminiModel || "gemini-3.1-flash-lite";
  $("apiKey").placeholder = db.settings.hasApiKey ? "Ключ уже збережено захищено у Windows — залиш порожнім, щоб не змінювати" : "Встав ключ Google AI Studio";
  $("ollamaUrl").value = db.settings.ollamaUrl || "http://127.0.0.1:11434";
  $("ollamaModel").value = db.settings.ollamaModel || "qwen2.5:3b";
  $("whisperUrl").value = db.settings.whisperUrl || "http://127.0.0.1:8178/inference";
  renderDocs(); renderHistory();
  window.rp.setupWhisper().catch(() => {});
}
document.querySelectorAll("[data-tab]").forEach(btn => btn.addEventListener("click", () => {
  document.querySelectorAll("[data-tab]").forEach(x => x.classList.toggle("active", x === btn));
  document.querySelectorAll(".tab").forEach(x => x.classList.add("hidden"));
  $("tab-" + btn.dataset.tab).classList.remove("hidden");
  if (btn.dataset.tab === "knowledge") renderDocs();
}));
$("topBtn").onclick = async () => { const enabled = $("topBtn").dataset.enabled !== "1"; await window.rp.alwaysOnTop(enabled); $("topBtn").dataset.enabled = enabled ? "1" : "0"; $("topBtn").textContent = "Поверх вікон: " + (enabled ? "так" : "ні"); };
$("setupWhisper").onclick = async () => {
  $("setupWhisper").disabled = true; $("setupWhisper").textContent = "Підготовка…";
  try { await window.rp.setupWhisper(); }
  catch (error) { $("whisperStatus").textContent = "Помилка Whisper: " + error.message; }
  finally { $("setupWhisper").disabled = false; $("setupWhisper").textContent = "Налаштувати Whisper"; }
};
$("checkOllama").onclick = async () => {
  const settings = {
    ollamaUrl: $("ollamaUrl").value.trim() || "http://127.0.0.1:11434",
    ollamaModel: $("ollamaModel").value.trim() || "qwen2.5:3b"
  };
  $("checkOllama").disabled = true;
  $("checkOllama").textContent = "Перевірка…";
  $("settingsStatus").textContent = "Перевіряю локальний сервер і тестую відповідь моделі…";
  try {
    const result = await window.rp.checkOllama(settings);
    $("settingsStatus").textContent = "Підключено! Модель " + result.model + " відповідає: " + result.answer;
  } catch (error) {
    $("settingsStatus").textContent = "Помилка підключення: " + error.message;
  } finally {
    $("checkOllama").disabled = false;
    $("checkOllama").textContent = "Перевірити Ollama";
  }
};
$("checkGemini").onclick = async () => {
  const settings = { apiKey: $("apiKey").value.trim(), geminiModel: $("geminiModel").value.trim() || "gemini-3.1-flash-lite" };
  $("checkGemini").disabled = true; $("checkGemini").textContent = "Перевірка…";
  $("settingsStatus").textContent = "Надсилаю короткий тестовий запит до Google Gemini…";
  try {
    const result = await window.rp.checkGemini(settings);
    $("settingsStatus").textContent = "Gemini підключено! " + result.model + " відповідає: " + result.answer;
  } catch (error) { $("settingsStatus").textContent = "Помилка Gemini: " + error.message; }
  finally { $("checkGemini").disabled = false; $("checkGemini").textContent = "Перевірити Gemini"; }
};
$("saveSettings").onclick = async () => {
  const settings = { aiProvider: $("aiProvider").value, geminiModel: $("geminiModel").value.trim() || "gemini-3.1-flash-lite", ollamaUrl: $("ollamaUrl").value.trim() || "http://127.0.0.1:11434", ollamaModel: $("ollamaModel").value.trim() || "qwen2.5:3b", whisperUrl: $("whisperUrl").value.trim() || "http://127.0.0.1:8178/inference" };
  const newKey = $("apiKey").value.trim(); if (newKey) settings.apiKey = newKey;
  await window.rp.saveSettings(settings); db.settings = { ...db.settings, ...settings, hasApiKey: Boolean(newKey) || db.settings.hasApiKey };
  $("apiKey").value = ""; $("apiKey").placeholder = db.settings.hasApiKey ? "Ключ уже збережено захищено у Windows — залиш порожнім, щоб не змінювати" : "Встав ключ Google AI Studio";
  $("settingsStatus").textContent = "Налаштування збережено. Ключ (якщо доданий) зашифровано у Windows.";
};
$("saveDoc").onclick = async () => {
  const entry = { title: $("docTitle").value.trim(), category: $("docCategory").value, faction: $("docFaction").value, source: $("docSource").value.trim(), keywords: $("docKeywords").value.trim(), body: $("docBody").value.trim() };
  if (!entry.title || !entry.body) return alert("Заповни назву та текст матеріалу.");
  await window.rp.addKnowledge(entry); db.knowledge.unshift(entry);
  ["docTitle","docSource","docKeywords","docBody"].forEach(id => $(id).value = "");
  renderDocs(); alert("Матеріал збережено.");
};
$("importUrl").onclick = async () => {
  const url = $("forumUrl").value.trim(); if (!url) return;
  $("importUrl").disabled = true; $("importUrl").textContent = "Завантаження…";
  try { const item = await window.rp.importForumUrl(url); db.knowledge.unshift(item); $("forumUrl").value = ""; renderDocs(); alert("Імпортовано: " + item.title + "\nСторінок / тем завантажено: " + (item.pagesImported || 1) + "\nТепер можна ставити запитання за цим матеріалом."); }
  catch (e) { alert(e.message); }
  finally { $("importUrl").disabled = false; $("importUrl").textContent = "Завантажити"; }
};
function renderDocs() {
  const q = ($("docSearch").value || "").toLowerCase();
  const items = db.knowledge.filter(d => [d.title,d.body,d.category,d.faction,d.keywords].join(" ").toLowerCase().includes(q));
  $("docList").innerHTML = items.length ? items.map(d => `<div class="doc-item"><b>${escapeHtml(d.title)}</b><p>${escapeHtml(d.category)} · ${escapeHtml(d.faction)}</p><p>${escapeHtml((d.body||"").slice(0,240))}${(d.body||"").length>240?"…":""}</p><div class="inline"><a href="${escapeHtml(d.source||"#")}" target="_blank">${d.source?"Відкрити джерело":""}</a><button data-delete="${d.id}" class="ghost small">Видалити</button></div></div>`).join("") : '<div class="empty">Матеріалів не знайдено. Додай текст або імпортуй тему форуму.</div>';
  document.querySelectorAll("[data-delete]").forEach(b => b.onclick = async () => { await window.rp.deleteKnowledge(b.dataset.delete); db.knowledge = db.knowledge.filter(x => x.id !== b.dataset.delete); renderDocs(); });
}
$("docSearch").oninput = renderDocs;
function escapeHtml(s="") { return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
$("startBtn").onclick = startCapture;
$("stopBtn").onclick = stopCapture;
async function startCapture() {
  try {
    mediaStream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    mediaStream.getVideoTracks().forEach(t => t.stop());
    if (!mediaStream.getAudioTracks().length) throw new Error("Windows не передав системний аудіопотік. Перевір підтримку loopback та пристрій виводу.");
    isCapturing = true;
    $("startBtn").disabled = true; $("stopBtn").disabled = false; $("audioBadge").textContent = "● Системне аудіо активне"; $("audioBadge").classList.remove("muted"); setCaptureStatus("Слухаю системний звук з усіх програм…");
    recordNextSegment();
  } catch (e) { stopCapture(); alert(e.message || "Не вдалося запустити захоплення аудіо."); }
}
function stopCapture() {
  isCapturing = false;
  audioQueue = [];
  if (recorder && recorder.state !== "inactive") recorder.stop();
  if (mediaStream) mediaStream.getTracks().forEach(t => t.stop());
  recorder = null; mediaStream = null;
  $("startBtn").disabled = false; $("stopBtn").disabled = true; $("audioBadge").textContent = "Аудіо вимкнено"; $("audioBadge").classList.add("muted"); setCaptureStatus("Прослуховування зупинено");
}
function setCaptureStatus(s) { $("captureStatus").textContent = s; }
function recordNextSegment() {
  if (!isCapturing || !mediaStream) return;
  const chunks = [];
  const type = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
  recorder = new MediaRecorder(mediaStream, { mimeType: type });
  recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
  recorder.onerror = () => setCaptureStatus("Помилка запису аудіо");
  recorder.onstop = () => {
    const blob = new Blob(chunks, { type });
    if (blob.size > 12000 && isCapturing) { audioQueue.push(blob); drainAudioQueue(); }
    if (isCapturing) setTimeout(recordNextSegment, 120);
  };
  recorder.start();
  setTimeout(() => { if (recorder && recorder.state === "recording") recorder.stop(); }, 4500);
}
async function drainAudioQueue() {
  if (processingQueue) return;
  processingQueue = true;
  try { while (audioQueue.length && isCapturing) await processAudioChunk(audioQueue.shift()); }
  finally { processingQueue = false; }
}
async function processAudioChunk(blob) {
  if (!isCapturing) return;
  try {
    const wav = await convertToWav(blob);
    const base64 = await blobToBase64(wav);
    const result = await window.rp.transcribe({ base64, mimeType: "audio/wav" });
    const text = (result.text || "").replace(/\s+/g, " ").trim();
    const normalized = text.toLocaleLowerCase("en").replace(/[\[\]<>]/g, "").trim();
    if (!text || /^(?:blank[_ ]audio|silence|\(silence\)|inaudible|music|noise|no speech detected)$/i.test(normalized)) return;
    if (text.length < 2 || !/[\p{L}]{2}/u.test(text)) return;
    $("transcript").classList.remove("empty"); $("transcript").textContent = text;
    setCaptureStatus("Почув запитання — шукаю відповідь…");
    const response = await window.rp.answer(text);
    if ((response.answer || "").trim() === "__NOT_A_QUESTION__") { setCaptureStatus("Слухаю далі — запитання не визначено"); return; }
    lastAnswer = response.answer; $("answer").classList.remove("empty"); $("answer").textContent = response.answer;
    $("confidence").textContent = response.sources?.length ? "Відповідь підтверджена правилами" : "Потрібна перевірка бази знань";
    $("sources").innerHTML = (response.sources || []).map(s => s.url ? `<a href="${escapeHtml(s.url)}" target="_blank">${escapeHtml(s.title)} — відкрити джерело</a>` : `<span>${escapeHtml(s.title)}</span>`).join("");
    $("copyAnswer").disabled = false; addHistory(text, response.answer); setCaptureStatus("Готовий до наступного запитання");
  } catch (e) { setCaptureStatus("Помилка: " + e.message); }
}
async function convertToWav(blob) {
  const audioContext = new AudioContext();
  try {
    const decoded = await audioContext.decodeAudioData(await blob.arrayBuffer());
    const targetRate = 16000;
    const frameCount = Math.ceil(decoded.duration * targetRate);
    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const source = offline.createBufferSource(); source.buffer = decoded;
    const mono = offline.createGain(); mono.gain.value = 1 / Math.max(1, decoded.numberOfChannels);
    if (decoded.numberOfChannels > 1) {
      const merger = offline.createChannelMerger(1);
      const splitter = offline.createChannelSplitter(decoded.numberOfChannels);
      source.connect(splitter);
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const gain = offline.createGain(); gain.gain.value = 1 / decoded.numberOfChannels;
        splitter.connect(gain, channel); gain.connect(merger, 0, 0);
      }
      merger.connect(offline.destination);
    } else { source.connect(offline.destination); }
    source.start(0);
    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
    write(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); write(8, "WAVE");
    write(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    write(36, "data"); view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) { const value = Math.max(-1, Math.min(1, samples[i])); view.setInt16(44 + i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true); }
    return new Blob([buffer], { type: "audio/wav" });
  } finally { await audioContext.close(); }
}
function blobToBase64(blob) { return new Promise((resolve,reject) => { const reader = new FileReader(); reader.onloadend = () => resolve(String(reader.result).split(",")[1]); reader.onerror = reject; reader.readAsDataURL(blob); }); }
$("copyAnswer").onclick = async () => { if (lastAnswer) await navigator.clipboard.writeText(lastAnswer); };
function addHistory(question, answer) { historyItems.unshift({question,answer,time:new Date().toLocaleTimeString("uk-UA")}); historyItems.splice(20); renderHistory(); }
function renderHistory() { $("history").innerHTML = historyItems.length ? historyItems.map(x => `<div class="history-item"><small>${x.time}</small><b>${escapeHtml(x.question)}</b><p>${escapeHtml(x.answer)}</p></div>`).join("") : "Історія поки порожня."; }
$("clearHistory").onclick = () => { historyItems.length = 0; renderHistory(); };
$("exportData").onclick = () => { const blob = new Blob([JSON.stringify({knowledge:db.knowledge},null,2)],{type:"application/json"}); const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="ukraine-gta-rp-knowledge.json";a.click();URL.revokeObjectURL(a.href); };
$("importData").onchange = async e => { try { const parsed=JSON.parse(await e.target.files[0].text()); for(const item of (parsed.knowledge||[])) { await window.rp.addKnowledge(item); } db=await window.rp.getData();renderDocs();alert("Імпорт завершено."); } catch { alert("Не вдалося прочитати JSON."); } e.target.value=""; };
init();
