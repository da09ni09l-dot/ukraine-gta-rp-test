const { app, BrowserWindow, ipcMain, desktopCapturer, session, safeStorage } = require("electron");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { Readable } = require("node:stream");
const { createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const fs = require("node:fs/promises");
const AdmZip = require("adm-zip");
const starterKnowledge = require("./starter-knowledge.json");

let win;
let whisperProcess = null;
let whisperSetupPromise = null;
const WHISPER_BUILD_URL = "https://github.com/ggml-org/whisper.cpp/releases/download/b5454/whisper-bin-x64.zip";
const WHISPER_BUILD_SHA256 = "6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb";
const WHISPER_MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin";
const whisperDir = () => path.join(dataDir(), "whisper");
function whisperStatus(message) { win?.webContents.send("whisper:status", message); }
async function downloadFile(url, destination, label) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15 * 60 * 1000), headers: { "User-Agent": "UkraineGTA-RP-Assistant" } });
  if (!response.ok || !response.body) throw new Error(`${label}: сервер завантаження повернув HTTP ${response.status}.`);
  const total = Number(response.headers.get("content-length")) || 0;
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
    received += value.length;
    if (total) whisperStatus(`${label}: ${Math.round(received / total * 100)}%`);
    else whisperStatus(`${label}: завантажено ${(received / 1048576).toFixed(0)} МБ`);
  }
  await fs.writeFile(destination, Buffer.concat(chunks));
}
async function findFileRecursive(dir, filename) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) return full;
    if (entry.isDirectory()) { const found = await findFileRecursive(full, filename); if (found) return found; }
  }
  return null;
}
async function waitForWhisper(proc) {
  const started = Date.now();
  while (Date.now() - started < 30000) {
    if (proc.exitCode !== null) throw new Error("Whisper завершився під час запуску. Перевір антивірус або права Windows.");
    try { const r = await fetch("http://127.0.0.1:8178/", { signal: AbortSignal.timeout(1000) }); if (r) return true; } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error("Whisper не запустився за 30 секунд. Перевір, чи порт 8178 не зайнятий.");
}
async function ensureWhisper() {
  if (whisperSetupPromise) return whisperSetupPromise;
  whisperSetupPromise = (async () => {
    const root = whisperDir();
    const modelDir = path.join(root, "models");
    const modelPath = path.join(modelDir, "ggml-tiny.bin");
    await fs.mkdir(modelDir, { recursive: true });
    whisperStatus("Перевіряю локальний Whisper…");
    if (whisperProcess && whisperProcess.exitCode === null) return { ok: true, running: true };
    try { const r = await fetch("http://127.0.0.1:8178/", { signal: AbortSignal.timeout(1000) }); if (r) { whisperStatus("Whisper уже працює на 127.0.0.1:8178"); return { ok: true, running: true, external: true }; } } catch {}
    let serverPath = await findFileRecursive(root, "whisper-server.exe");
    if (!serverPath) {
      const zipPath = path.join(root, "whisper-bin-x64.zip");
      whisperStatus("Завантажую компонент розпізнавання голосу…");
      await downloadFile(WHISPER_BUILD_URL, zipPath, "Whisper");
      const archive = await fs.readFile(zipPath);
      const hash = crypto.createHash("sha256").update(archive).digest("hex");
      if (hash !== WHISPER_BUILD_SHA256) { await fs.rm(zipPath, { force: true }); throw new Error("Контрольна сума Whisper не збігається. Завантаження скасовано з міркувань безпеки."); }
      whisperStatus("Розпаковую Whisper…");
      new AdmZip(zipPath).extractAllTo(root, true);
      await fs.rm(zipPath, { force: true });
      serverPath = await findFileRecursive(root, "whisper-server.exe");
      if (!serverPath) throw new Error("У пакеті Whisper не знайдено whisper-server.exe.");
    }
    let modelStat;
    try { modelStat = await fs.stat(modelPath); } catch {}
    if (!modelStat || modelStat.size < 30 * 1024 * 1024) {
      whisperStatus("Завантажую швидку модель Whisper Tiny (приблизно 75 МБ)…");
      await downloadFile(WHISPER_MODEL_URL, modelPath, "Модель голосу");
      modelStat = await fs.stat(modelPath);
      if (modelStat.size < 30 * 1024 * 1024) throw new Error("Файл моделі Whisper Tiny завантажився неповністю. Спробуй ще раз.");
    }
    whisperStatus("Запускаю локальний Whisper…");
    whisperProcess = spawn(serverPath, ["--host", "127.0.0.1", "--port", "8178", "-m", modelPath, "-t", String(Math.max(2, Math.min(4, os.cpus().length - 1)))], { cwd: path.dirname(serverPath), windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    whisperProcess.on("error", error => whisperStatus("Не вдалося запустити Whisper: " + error.message));
    whisperProcess.on("exit", code => { if (code !== null && app.isReady()) whisperStatus(`Whisper зупинився (код ${code}). Натисни «Налаштувати Whisper» для повторного запуску.`); whisperProcess = null; });
    await waitForWhisper(whisperProcess);
    whisperStatus("Whisper готовий. Голосове розпізнавання працює локально.");
    return { ok: true, running: true };
  })().catch(error => { whisperStatus("Whisper: " + error.message); throw error; }).finally(() => { whisperSetupPromise = null; });
  return whisperSetupPromise;
}
const dataDir = () => app.getPath("userData");
const dataFile = () => path.join(dataDir(), "rp-assistant-data.json");
async function readData() {
  try {
    const data = JSON.parse(await fs.readFile(dataFile(), "utf8"));
    data.settings ||= {};
    if (data.settings.apiKeyEncrypted && safeStorage.isEncryptionAvailable()) {
      data.settings.apiKey = safeStorage.decryptString(Buffer.from(data.settings.apiKeyEncrypted, "base64"));
    }
    if (!Array.isArray(data.knowledge) || data.knowledge.length === 0) data.knowledge = starterKnowledge;
    return data;
  } catch { return { settings: { apiKey: "", ollamaUrl: "http://127.0.0.1:11434", ollamaModel: "qwen2.5:3b", whisperUrl: "http://127.0.0.1:8178/inference" }, knowledge: starterKnowledge }; }
}
async function writeData(data) {
  await fs.mkdir(dataDir(), { recursive: true });
  const stored = JSON.parse(JSON.stringify(data));
  const apiKey = stored.settings?.apiKey || "";
  if (apiKey && safeStorage.isEncryptionAvailable()) {
    stored.settings.apiKeyEncrypted = safeStorage.encryptString(apiKey).toString("base64");
    delete stored.settings.apiKey;
  }
  await fs.writeFile(dataFile(), JSON.stringify(stored, null, 2), "utf8");
}
function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 900, minHeight: 640,
    title: "Ukraine GTA RP Assistant",
    backgroundColor: "#0b1220",
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.loadFile(path.join(__dirname, "src", "index.html"));
}
app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"] });
      if (!sources.length) return callback({});
      callback({ video: sources[0], audio: "loopback" });
    } catch { callback({}); }
  });
  ipcMain.handle("data:get", async () => {
    const data = await readData();
    return { settings: { aiProvider: data.settings.aiProvider || "ollama", geminiModel: data.settings.geminiModel || "gemini-3.1-flash-lite", hasApiKey: Boolean(data.settings.apiKey), ollamaUrl: data.settings.ollamaUrl || "http://127.0.0.1:11434", ollamaModel: data.settings.ollamaModel || "qwen2.5:3b", whisperUrl: data.settings.whisperUrl || "http://127.0.0.1:8178/inference" }, knowledge: data.knowledge };
  });
  ipcMain.handle("settings:save", async (_e, settings) => {
    const data = await readData();
    const incoming = { ...settings };
    if (!incoming.apiKey) delete incoming.apiKey;
    data.settings = { ...data.settings, ...incoming };
    await writeData(data);
    return { ok: true };
  });
  ipcMain.handle("knowledge:add", async (_e, entry) => {
    const data = await readData();
    const item = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), ...entry };
    data.knowledge.unshift(item);
    await writeData(data);
    return item;
  });
  ipcMain.handle("knowledge:delete", async (_e, id) => {
    const data = await readData();
    data.knowledge = data.knowledge.filter(x => x.id !== id);
    await writeData(data);
    return { ok: true };
  });
  ipcMain.handle("knowledge:import-url", async (_e, url) => {
    const parsed = new URL(url);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Дозволені лише HTTP/HTTPS-посилання.");
    const response = await fetch(parsed.href, { headers: { "User-Agent": "Mozilla/5.0 (compatible; UkraineGTA-RP-Assistant/0.1)" }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Форум повернув HTTP " + response.status + ". Можливо, потрібен вхід або сторінка захищена.");
    const html = await response.text();
    const decodeEntities = value => String(value)
      .replace(/&nbsp;|&#160;|&#xA0;/gi, " ").replace(/&amp;/gi, "&")
      .replace(/&quot;|&#34;/gi, '"').replace(/&apos;|&#39;/gi, "'")
      .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
    const title = decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || parsed.pathname).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    // Prefer actual post/article bodies over menus and page chrome.
    const patterns = [
      /<article\b[^>]*>([\s\S]*?)<\/article>/gi,
      /<(?:div|section)\b[^>]*(?:class|id)=["'][^"']*(?:postbody|post-content|message-content|bbWrapper|entry-content|ipsType_richText|cPost_content|topic-body|post_body|content-inner)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|section)>/gi
    ];
    const candidates = [];
    for (const pattern of patterns) for (const match of html.matchAll(pattern)) if (match[1]?.length > 250) candidates.push(match[1]);
    const sourceHtml = candidates.length ? candidates.sort((x,y) => y.length-x.length).slice(0, 12).join(" ") : html;
    const text = decodeEntities(sourceHtml
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|svg|noscript|iframe|nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(br|\/p|\/div|\/li|\/article|\/h[1-6])\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (text.length < 100) throw new Error("Не вдалося витягнути текст теми. Можливо, форум вимагає авторизацію або блокує завантаження. Спробуй публічне посилання або встав текст теми вручну.");
    const data = await readData();
    const item = { id: crypto.randomUUID(), title, category: "Матеріал форуму", faction: "Усі фракції", source: parsed.href, body: text.slice(0, 50000), keywords: "", createdAt: new Date().toISOString() };
    data.knowledge.unshift(item);
    await writeData(data);
    return item;
  });
  ipcMain.handle("whisper:setup", async () => ensureWhisper());
  ipcMain.handle("ollama:check", async (_e, settings = {}) => {
    const base = String(settings.ollamaUrl || "http://127.0.0.1:11434").replace(/\/$/, "");
    const model = String(settings.ollamaModel || "qwen2.5:3b").trim();
    let tagsResponse;
    try {
      tagsResponse = await fetch(base + "/api/tags", { signal: AbortSignal.timeout(8000) });
    } catch {
      throw new Error("Ollama недоступна. Переконайся, що програма Ollama запущена та адреса правильна.");
    }
    const tags = await tagsResponse.json().catch(() => ({}));
    if (!tagsResponse.ok) throw new Error("Ollama повернула HTTP " + tagsResponse.status + ".");
    const found = (tags.models || []).some(item => item.name === model || item.model === model);
    if (!found) throw new Error("Модель " + model + " не знайдена. Завантаж її командою: ollama pull " + model);
    const response = await fetch(base + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, stream: false, messages: [{ role: "user", content: "Відповідай одним словом: готово" }] }),
      signal: AbortSignal.timeout(90000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Помилка тестового запиту до Ollama.");
    return { ok: true, model, answer: result.message?.content || "Модель відповіла." };
  });
  ipcMain.handle("gemini:check", async (_e, settings = {}) => {
    const data = await readData();
    const apiKey = String(settings.apiKey || data.settings.apiKey || "").trim();
    const model = String(settings.geminiModel || data.settings.geminiModel || "gemini-3.1-flash-lite").trim();
    if (!apiKey) throw new Error("Встав API-ключ Google AI Studio та збережи налаштування.");
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Відповідай одним словом: готово" }] }], generationConfig: { temperature: 0.1, maxOutputTokens: 24 } }),
      signal: AbortSignal.timeout(30000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error?.message || "Google Gemini повернула HTTP " + response.status + ".");
    return { ok: true, model, answer: result.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "Модель відповіла." };
  });
  ipcMain.handle("ai:transcribe", async (_e, payload) => {
    const data = await readData();
    const endpoint = data.settings.whisperUrl || "http://127.0.0.1:8178/inference";
    const bytes = Buffer.from(payload.base64, "base64");
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: payload.mimeType || "audio/webm" }), "system-audio.webm");
    form.append("response_format", "json");
    let res;
    try { res = await fetch(endpoint, { method: "POST", body: form, signal: AbortSignal.timeout(120000) }); }
    catch { throw new Error("Не знайдено локальний Whisper. Запусти whisper-server на 127.0.0.1:8178 та перевір адресу в налаштуваннях."); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error?.message || json.error || "Локальний Whisper не зміг розпізнати аудіо.");
    return { text: json.text || json.transcription || "" };
  });
  ipcMain.handle("ai:answer", async (_e, question) => {
    const data = await readData();
    const q = String(question || "").trim();
    if (!q) throw new Error("Порожнє запитання.");
    const stopWords = new Set(["what","whats","what’s","this","that","the","and","for","with","про","що","це","як","яка","який","яке","та","чи","для","при","від","до","на","в","у","з"]); 
    const terms = [...new Set(q.toLocaleLowerCase("uk").normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter(x => x.length >= 2 && !stopWords.has(x)))];
    const ranked = data.knowledge.map(doc => {
      const title = String(doc.title || "").toLocaleLowerCase("uk");
      const meta = [doc.category, doc.faction, doc.keywords].join(" ").toLocaleLowerCase("uk");
      const body = String(doc.body || "").toLocaleLowerCase("uk");
      let score = 0;
      for (const term of terms) {
        if (title.includes(term)) score += 8;
        if (meta.includes(term)) score += 4;
        score += Math.min(body.split(term).length - 1, 8);
      }
      const all = title + " " + meta + " " + body;
      const covered = terms.filter(term => all.includes(term)).length;
      score += covered * covered * 2;
      return { doc, score };
    }).filter(x => x.score > 0).sort((a,b) => b.score - a.score).slice(0, 5);
    const excerptFor = doc => {
      const body = String(doc.body || "");
      if (body.length <= 3600) return body;
      const lower = body.toLocaleLowerCase("uk");
      const hits = terms.map(term => lower.indexOf(term)).filter(i => i >= 0);
      if (!hits.length) return body.slice(0, 3600);
      const start = Math.max(0, Math.min(...hits) - 900);
      return (start ? "… " : "") + body.slice(start, start + 3600) + (start + 3600 < body.length ? " …" : "");
    };
    const context = ranked.map((x,i) => "["+(i+1)+"] "+x.doc.title+" | "+x.doc.category+" | "+x.doc.faction+"\nДжерело: "+(x.doc.source || "Власний матеріал")+"\n"+excerptFor(x.doc)).join("\n\n");
    const prompt = "Ти — точний помічник з правил Ukraine GTA MTA. Відповідай українською, розумій українську, російську та суржик. СПОЧАТКУ шукай відповідь у наданих матеріалах форуму. Уважно зіставляй запитання з формулюваннями правил, включно з близькими словами та скороченнями. Якщо матеріали містять відповідь — дай конкретне правило, умови та покарання лише в тому обсязі, який прямо підтверджений текстом. Не домислюй і не змішуй різні правила. Якщо уривки не дають однозначної відповіді, скажи «У базі немає підтвердженої відповіді». Не відповідай загальними знаннями замість форуму. Відповідь коротка, але змістовна. Якщо це не запитання і не прохання пояснити інформацію, поверни рівно __NOT_A_QUESTION__.\n\nРЕЛЕВАНТНІ МАТЕРІАЛИ ФОРУМУ:\n"+(context || "У базі поки немає відповідних матеріалів.");
    const provider = data.settings.aiProvider || "ollama";
    let answer = "";
    if (provider === "gemini") {
      const apiKey = String(data.settings.apiKey || "").trim();
      if (!apiKey) throw new Error("Обрано Gemini, але API-ключ не збережений. Відкрий Налаштування та додай ключ Google AI Studio.");
      const model = data.settings.geminiModel || "gemini-3.1-flash-lite";
      let response;
      try {
        response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: prompt }] }, contents: [{ role: "user", parts: [{ text: "Запитання з голосу: " + q + "\\nНадай коротку відповідь." }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 350 } }),
          signal: AbortSignal.timeout(45000)
        });
      } catch { throw new Error("Не вдалося з’єднатися з Google Gemini. Перевір інтернет-з’єднання."); }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error?.message || "Google Gemini повернула HTTP " + response.status + ". Перевір ключ, модель і ліміти API.");
      answer = result.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "Gemini не повернула текст відповіді.";
    } else {
      const base = (data.settings.ollamaUrl || "http://127.0.0.1:11434").replace(/\/$/, "");
      let res;
      try {
        res = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: data.settings.ollamaModel || "qwen2.5:3b", stream: false, messages: [{ role: "system", content: prompt }, { role: "user", content: "Запитання з голосу: "+q+"\\nНадай коротку відповідь." }] }), signal: AbortSignal.timeout(180000) });
      } catch { throw new Error("Не вдалося під’єднатися до Ollama. Встанови Ollama, запусти її та завантаж модель qwen2.5:3b."); }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Помилка локальної AI-моделі. Перевір, чи завантажена модель.");
      answer = json.message?.content || "Локальна модель не повернула відповідь.";
    }
    return { answer, sources: ranked.map(x => ({ title: x.doc.title, url: x.doc.source || "" })) };
  });
  ipcMain.handle("window:always-on-top", (_e, value) => { win?.setAlwaysOnTop(Boolean(value)); return true; });
  ipcMain.handle("app:version", () => app.getVersion());
  createWindow();
  setTimeout(() => ensureWhisper().catch(() => {}), 1200);
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("before-quit", () => { if (whisperProcess && whisperProcess.exitCode === null) whisperProcess.kill(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
