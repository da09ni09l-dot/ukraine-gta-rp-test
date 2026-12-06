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
  ipcMain.handle("knowledge:import-url", async (_e, inputUrl) => {
    const parsed = new URL(String(inputUrl || ""));
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.hostname !== "forum.ukraine-gta.com.ua") {
      throw new Error("Для автоматичного імпорту використовуй публічне посилання з forum.ukraine-gta.com.ua.");
    }
    const headers = { "User-Agent": "Mozilla/5.0 (compatible; UkraineGTA-RP-Assistant/0.3.3)", "Accept-Language": "uk-UA,uk;q=0.9,en;q=0.8" };
    const decodeEntities = value => String(value)
      .replace(/&nbsp;|&#160;|&#xA0;/gi, " ").replace(/&amp;/gi, "&")
      .replace(/&quot;|&#34;/gi, '"').replace(/&apos;|&#39;/gi, "'")
      .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
      .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
    const cleanText = html => decodeEntities(String(html)
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|svg|noscript|iframe|nav|header|footer|aside|form|button|select|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<(br|\/p|\/div|\/li|\/article|\/h[1-6]|\/blockquote)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")).replace(/[\t\r ]+/g, " ").replace(/\n\s+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    const pageInfo = html => {
      const title = cleanText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "Тема форуму");
      const blocks = [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map(m => m[1]);
      let text = blocks.map(cleanText).filter(x => x.length > 100).join("\n\n");
      if (text.length < 100) {
        const candidates = [];
        const patterns = [
          /<(?:div|section)\b[^>]*(?:class|id)=["'][^"']*(?:message-body|message-content|bbWrapper|postbody|post-content|entry-content|ipsType_richText|cPost_content|topic-body|post_body)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|section)>/gi
        ];
        for (const pattern of patterns) for (const m of html.matchAll(pattern)) if (m[1]?.length > 200) candidates.push(cleanText(m[1]));
        text = candidates.sort((a,b)=>b.length-a.length).slice(0,20).join("\n\n");
      }
      return { title, text: text.slice(0, 45000) };
    };
    const getLinks = (html, base) => {
      const found = [];
      for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>/gi)) {
        try {
          const u = new URL(decodeEntities(m[1]), base);
          if (u.hostname === parsed.hostname && u.pathname.includes("/threads/")) found.push(u.href);
        } catch {}
      }
      return [...new Set(found)];
    };
    const fetchPage = async url => {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(20000), redirect: "follow" });
      if (!response.ok) throw new Error("Форум повернув HTTP " + response.status + " для " + url);
      return response.text();
    };
    const initialHtml = await fetchPage(parsed.href);
    const isThread = parsed.pathname.includes("/threads/");
    const initialLinks = getLinks(initialHtml, parsed.href);
    let urls;
    if (isThread) {
      const basePath = parsed.pathname.replace(/\/page-\d+\/?$/i, "").replace(/\/$/, "");
      const sameThread = initialLinks.filter(link => {
        try { return new URL(link).pathname.replace(/\/page-\d+\/?$/i, "").replace(/\/$/, "") === basePath; } catch { return false; }
      });
      urls = [parsed.href, ...sameThread].slice(0, 12);
    } else {
      urls = initialLinks.filter(link => !/\/page-\d+\/?$/i.test(new URL(link).pathname)).slice(0, 8);
      if (!urls.length) throw new Error("На цій сторінці не знайдено посилань на теми. Встав пряме посилання на тему форуму.");
    }
    const pages = [];
    const failures = [];
    for (const url of urls) {
      try {
        const html = url === parsed.href ? initialHtml : await fetchPage(url);
        const info = pageInfo(html);
        if (info.text.length > 100) pages.push({ url, title: info.title, text: info.text });
      } catch (error) { failures.push(error.message); }
    }
    if (!pages.length) {
      if (/\/threads\//.test(parsed.pathname)) throw new Error("Не вдалося прочитати дописи теми. Можливо, потрібен вхід на форум або сайт тимчасово блокує завантаження.");
      throw new Error("Не вдалося завантажити вміст тем. Скопіюй текст теми вручну.");
    }
    const title = pages[0].title.replace(/\s*[|·-]\s*UKRAINE GTA.*$/i, "").trim() || "Матеріали форуму";
    const body = pages.map((p,i) => "ТЕМА: " + p.title + "\nДЖЕРЕЛО: " + p.url + "\n" + p.text).join("\n\n--- НАСТУПНА СТОРІНКА / ТЕМА ---\n\n").slice(0, 180000);
    const data = await readData();
    const item = {
      id: crypto.randomUUID(), title, category: "Матеріали форуму", faction: "Усі фракції",
      source: parsed.href, body, keywords: "форум правила статут " + pages.map(p=>p.title).join(" "),
      pagesImported: pages.length, createdAt: new Date().toISOString()
    };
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
    const normalize = value => String(value || "").toLocaleLowerCase("uk").normalize("NFKC").replace(/['’’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const stemOf = term => term.length >= 6 ? term.slice(0, 5) : term;
    const rankDocs = docs => docs.map(doc => {
      const title = normalize(doc.title);
      const meta = normalize([doc.category, doc.faction, doc.keywords].join(" "));
      const body = String(doc.body || "");
      const normalizedBody = normalize(body);
      const sentences = body.split(/(?<=[.!?])\s+|\n+/).map(x => x.trim()).filter(Boolean);
      const chunks = [];
      let chunk = "";
      for (const sentence of sentences) {
        if (chunk.length + sentence.length > 1300 && chunk) { chunks.push(chunk); chunk = ""; }
        chunk += (chunk ? " " : "") + sentence;
      }
      if (chunk) chunks.push(chunk);
      if (!chunks.length && body.trim()) chunks.push(body.slice(0, 1300));
      const scoreText = text => {
        const normalized = normalize(text);
        let score = 0, covered = 0;
        for (const term of terms) {
          const stem = stemOf(term);
          const exact = normalized.includes(term);
          const prefix = stem !== term && normalized.includes(stem);
          if (exact || prefix) { covered++; score += exact ? 5 : 3; }
          const hits = Math.min((normalized.match(new RegExp(stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) || []).length, 5);
          score += hits;
        }
        return score + covered * covered * 3;
      };
      const scoredChunks = chunks.map(text => ({ text, score: scoreText(text) })).filter(x => x.score > 0).sort((a,b) => b.score-a.score).slice(0, 4);
      const score = scoreText(title) * 2 + scoreText(meta) + scoreText(normalizedBody) * 0.2 + (scoredChunks[0]?.score || 0) * 2;
      return { doc, score, excerpts: scoredChunks.map(x => x.text) };
    }).filter(x => x.score > 0).sort((a,b) => b.score - a.score).slice(0, 6);
    let knowledge = data.knowledge || [];
    let ranked = rankDocs(knowledge);
    const topDocText = ranked[0] ? [ranked[0].doc.title, ranked[0].doc.category, ranked[0].doc.faction, ranked[0].doc.keywords, ranked[0].doc.body].join(" ").toLocaleLowerCase("uk") : "";
    const queryCoverage = terms.length ? terms.filter(term => topDocText.includes(term) || (term.length >= 6 && topDocText.includes(term.slice(0, 5)))).length / terms.length : 0;

    // Search the live forum not only on zero matches: weak/partial lexical matches often point to unrelated rules.
    // Short queries and abbreviations need the live search too, because one common token is not reliable evidence.
    if ((!ranked.length || ranked[0].score < 15 || queryCoverage < 0.6 || terms.length <= 2) && terms.length) {
      const liveDocs = [];
      const searchUrls = [
        "https://forum.ukraine-gta.com.ua/search/?q=" + encodeURIComponent(q),
        "https://forum.ukraine-gta.com.ua/search/search?keywords=" + encodeURIComponent(q)
      ];
      for (const searchUrl of searchUrls) {
        try {
          const searchResponse = await fetch(searchUrl, {
            headers: { "User-Agent": "Mozilla/5.0 (compatible; UkraineGTA-RP-Assistant/0.3.3)", "Accept-Language": "uk-UA,uk;q=0.9,en;q=0.8" },
            signal: AbortSignal.timeout(5000)
          });
          if (!searchResponse.ok) continue;
          const searchHtml = await searchResponse.text();
          const links = [];
          for (const match of searchHtml.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>/gi)) {
            try {
              const u = new URL(match[1].replace(/&amp;/g, "&"), "https://forum.ukraine-gta.com.ua");
              if (u.hostname === "forum.ukraine-gta.com.ua" && u.pathname.includes("/threads/")) links.push(u.href);
            } catch {}
          }
          const threadUrls = [...new Set(links)].filter(url => !/\/page-\d+\/?$/i.test(new URL(url).pathname)).slice(0, 3);
          if (!threadUrls.length) continue;
          for (const url of threadUrls) {
            try {
              const threadResponse = await fetch(url, {
                headers: { "User-Agent": "Mozilla/5.0 (compatible; UkraineGTA-RP-Assistant/0.3.3)", "Accept-Language": "uk-UA,uk;q=0.9,en;q=0.8" },
                signal: AbortSignal.timeout(6500)
              });
              if (!threadResponse.ok) continue;
              const html = await threadResponse.text();
              const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "Тема форуму").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
              const articles = [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map(m => m[1]);
              const raw = articles.length ? articles.join("\n") : html;
              const body = raw
                .replace(/<!--[\s\S]*?-->/g, " ")
                .replace(/<(script|style|svg|noscript|iframe|nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
                .replace(/<(br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, "\n")
                .replace(/<[^>]+>/g, " ")
                .replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
                .replace(/\s+/g, " ").trim();
              if (body.length > 180) liveDocs.push({
                id: crypto.randomUUID(), title, category: "Знайдено на форумі",
                faction: "Усі фракції", source: url, body: body.slice(0, 45000),
                keywords: terms.join(" "), createdAt: new Date().toISOString()
              });
            } catch {}
          }
          if (liveDocs.length) break;
        } catch {}
      }
      if (liveDocs.length) {
        const knownSources = new Set(knowledge.map(doc => String(doc.source || "").replace(/\/$/, "")));
        const freshDocs = liveDocs.filter(doc => !knownSources.has(String(doc.source).replace(/\/$/, "")));
        if (freshDocs.length) {
          knowledge = [...freshDocs, ...knowledge];
          data.knowledge = knowledge;
          await writeData(data);
        }
        ranked = rankDocs(knowledge);
      }
    }
    // With no lexical match, let the model inspect a small fallback set instead of receiving an empty context.
    if (!ranked.length && knowledge.length) ranked = knowledge.slice(0, 5).map(doc => ({ doc, score: 0 }));
    const excerptFor = item => {
      if (item.excerpts?.length) return item.excerpts.join("\\n[… інший фрагмент …]\\n").slice(0, 5200);
      return String(item.doc.body || "").slice(0, 1800);
    };
    const context = ranked.map((x,i) => "["+(i+1)+"] "+x.doc.title+" | "+x.doc.category+" | "+x.doc.faction+"\nДжерело: "+(x.doc.source || "Власний матеріал")+"\n"+excerptFor(x.doc)).join("\n\n");
    const prompt = "Ти — екзаменаційний помічник з правил UKRAINE GTA. ТВОЄ ГОЛОВНЕ ЗАВДАННЯ — ВІДПОВІСТИ НА ПОСТАВЛЕНЕ ЗАПИТАННЯ, а не переказувати назви документів чи перелік джерел. Завжди відповідай українською, навіть якщо запитання розпізнане англійською або російською. Спочатку визнач, яке саме правило або ситуацію питають. Потім знайди у фрагментах конкретний пункт і сформулюй пряму відповідь. Починай з відповіді по суті, наприклад: «Так, це порушення…», «Ні, за цим пунктом…», «Гравець повинен…». Якщо в матеріалах є номер пункту, термін покарання, сума штрафу або умова — обов’язково вкажи їх точно. Не вигадуй відсутніх деталей. Не пиши опис документа на кшталт «Це витяг із загальних правил…», не пиши «Є матеріали-джерела», «Знайдено джерела» або просто список посилань замість відповіді. Посилання на джерела показуються інтерфейсом окремо. Якщо контекст містить лише назву документа і не містить потрібного правила, чесно скажи: «У завантажених матеріалах не знайшов конкретного пункту для цієї ситуації». Якщо матеріал містить часткову відповідь — дай цю частину та чітко зазнач, чого саме бракує. Не відповідай загальними знаннями замість правил форуму. Відповідь 1–5 коротких речень, за потреби додай маркований список. Якщо повідомлення не є запитанням і не просить пояснення, поверни рівно __NOT_A_QUESTION__.\\n\\nЗАПИТАННЯ ГРАВЦЯ:\\n"+q+"\\n\\nФРАГМЕНТИ ПРАВИЛ ІЗ БАЗИ ЗНАНЬ (використовуй їх як докази, не переказуй їх замість відповіді):\\n"+(context || "У базі поки немає відповідних матеріалів.");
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
          body: JSON.stringify({ systemInstruction: { parts: [{ text: prompt }] }, contents: [{ role: "user", parts: [{ text: "Запитання з голосу: " + q + "\\nНадай коротку відповідь." }] }], generationConfig: { temperature: 0.2, maxOutputTokens: 650 } }),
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
