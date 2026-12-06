const $ = id => document.getElementById(id);
let db = { settings: {}, knowledge: [] };
let mediaStream = null, recorder = null, isCapturing = false, processingQueue = false, audioQueue = [], lastAnswer = "";
const historyItems = [];
async function init() {
  window.rp.onWhisperStatus(message => { const el = $("whisperStatus"); if (el) el.textContent = message; });
  db = await window.rp.getData();
  db.settings ||= {}; db.knowledge ||= [];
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
$("saveSettings").onclick = async () => {
  const settings = { ollamaUrl: $("ollamaUrl").value.trim() || "http://127.0.0.1:11434", ollamaModel: $("ollamaModel").value.trim() || "qwen2.5:3b", whisperUrl: $("whisperUrl").value.trim() || "http://127.0.0.1:8178/inference" };
  await window.rp.saveSettings(settings); db.settings = { ...db.settings, ...settings };
  $("settingsStatus").textContent = "Збережено. Локальний режим без OpenAI API та оплати за запити.";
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
  try { const item = await window.rp.importForumUrl(url); db.knowledge.unshift(item); $("forumUrl").value = ""; renderDocs(); alert("Матеріал імпортовано: " + item.title); }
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
  setTimeout(() => { if (recorder && recorder.state === "recording") recorder.stop(); }, 8000);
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
    const base64 = await blobToBase64(blob);
    const result = await window.rp.transcribe({ base64, mimeType: blob.type || "audio/webm" });
    const text = (result.text || "").trim();
    if (text.length < 8 || !/[\p{L}]{3}/u.test(text)) return;
    $("transcript").classList.remove("empty"); $("transcript").textContent = text;
    setCaptureStatus("Почув запитання — шукаю відповідь…");
    const response = await window.rp.answer(text);
    if ((response.answer || "").trim() === "__NOT_A_QUESTION__") { setCaptureStatus("Слухаю далі — запитання не визначено"); return; }
    lastAnswer = response.answer; $("answer").classList.remove("empty"); $("answer").textContent = response.answer;
    $("confidence").textContent = response.sources?.length ? "Є матеріали-джерела" : "Немає підтверджених джерел";
    $("sources").innerHTML = (response.sources || []).map(s => s.url ? `<a href="${escapeHtml(s.url)}" target="_blank">${escapeHtml(s.title)} — відкрити джерело</a>` : `<span>${escapeHtml(s.title)}</span>`).join("");
    $("copyAnswer").disabled = false; addHistory(text, response.answer); setCaptureStatus("Готовий до наступного запитання");
  } catch (e) { setCaptureStatus("Помилка: " + e.message); }
}
function blobToBase64(blob) { return new Promise((resolve,reject) => { const reader = new FileReader(); reader.onloadend = () => resolve(String(reader.result).split(",")[1]); reader.onerror = reject; reader.readAsDataURL(blob); }); }
$("copyAnswer").onclick = async () => { if (lastAnswer) await navigator.clipboard.writeText(lastAnswer); };
function addHistory(question, answer) { historyItems.unshift({question,answer,time:new Date().toLocaleTimeString("uk-UA")}); historyItems.splice(20); renderHistory(); }
function renderHistory() { $("history").innerHTML = historyItems.length ? historyItems.map(x => `<div class="history-item"><small>${x.time}</small><b>${escapeHtml(x.question)}</b><p>${escapeHtml(x.answer)}</p></div>`).join("") : "Історія поки порожня."; }
$("clearHistory").onclick = () => { historyItems.length = 0; renderHistory(); };
$("exportData").onclick = () => { const blob = new Blob([JSON.stringify({knowledge:db.knowledge},null,2)],{type:"application/json"}); const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download="ukraine-gta-rp-knowledge.json";a.click();URL.revokeObjectURL(a.href); };
$("importData").onchange = async e => { try { const parsed=JSON.parse(await e.target.files[0].text()); for(const item of (parsed.knowledge||[])) { await window.rp.addKnowledge(item); } db=await window.rp.getData();renderDocs();alert("Імпорт завершено."); } catch { alert("Не вдалося прочитати JSON."); } e.target.value=""; };
init();
