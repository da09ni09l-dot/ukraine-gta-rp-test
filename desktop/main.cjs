const { app, BrowserWindow, ipcMain, desktopCapturer, session, safeStorage } = require("electron");
const path = require("node:path");
const fs = require("node:fs/promises");
const starterKnowledge = require("./starter-knowledge.json");

let win;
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
    return { settings: { ollamaUrl: data.settings.ollamaUrl || "http://127.0.0.1:11434", ollamaModel: data.settings.ollamaModel || "qwen2.5:3b", whisperUrl: data.settings.whisperUrl || "http://127.0.0.1:8178/inference" }, knowledge: data.knowledge };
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
    const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || parsed.pathname).replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").trim();
    const text = html
      .replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<nav[\s\S]*?<\/nav>/gi, " ").replace(/<footer[\s\S]*?<\/footer>/gi, " ")
      .replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, " ").trim();
    if (text.length < 100) throw new Error("Не вдалося витягнути текст. Скопіюй текст теми вручну та додай його в базу.");
    const data = await readData();
    const item = { id: crypto.randomUUID(), title, category: "Матеріал форуму", faction: "Усі фракції", source: parsed.href, body: text.slice(0, 50000), keywords: "", createdAt: new Date().toISOString() };
    data.knowledge.unshift(item);
    await writeData(data);
    return item;
  });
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
    const terms = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(x => x.length > 2);
    const ranked = data.knowledge.map(doc => {
      const hay = [doc.title, doc.category, doc.faction, doc.keywords, doc.body].join(" ").toLowerCase();
      const score = terms.reduce((n, term) => n + (hay.includes(term) ? (String(doc.title).toLowerCase().includes(term) ? 4 : 1) : 0), 0);
      return { doc, score };
    }).filter(x => x.score > 0).sort((a,b) => b.score - a.score).slice(0, 7);
    const context = ranked.map((x,i) => "["+(i+1)+"] "+x.doc.title+" | "+x.doc.category+" | "+x.doc.faction+"\nДжерело: "+(x.doc.source || "Власний матеріал")+"\n"+x.doc.body.slice(0,7000)).join("\n\n");
    const prompt = "Ти — голосовий помічник для системного звуку з усіх програм Windows. Відповідай українською, розумій українську, російську та суржик. На запитання про правила Ukraine GTA MTA спирайся на надані матеріали; не вигадуй пункти чи покарання. Якщо правило не підтверджене матеріалами, скажи «У базі немає підтвердженої відповіді». На загальні запитання відповідай на основі власних знань моделі. Відповідай стисло для усного озвучення. Якщо це не запитання і не прохання пояснити інформацію, поверни рівно __NOT_A_QUESTION__.\n\nМАТЕРІАЛИ БАЗИ:\n"+(context || "База поки порожня.");
    const base = (data.settings.ollamaUrl || "http://127.0.0.1:11434").replace(/\/$/, "");
    let res;
    try {
      res = await fetch(base + "/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: data.settings.ollamaModel || "qwen2.5:3b", stream: false, messages: [{ role: "system", content: prompt }, { role: "user", content: "Запитання з голосу: "+q+"\nНадай коротку відповідь." }] }), signal: AbortSignal.timeout(180000) });
    } catch { throw new Error("Не вдалося під'єднатися до Ollama. Встанови Ollama, запусти її та завантаж модель qwen2.5:3b."); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || "Помилка локальної AI-моделі. Перевір, чи завантажена модель.");
    return { answer: json.message?.content || "Локальна модель не повернула відповідь.", sources: ranked.map(x => ({ title: x.doc.title, url: x.doc.source || "" })) };
  });
  ipcMain.handle("window:always-on-top", (_e, value) => { win?.setAlwaysOnTop(Boolean(value)); return true; });
  ipcMain.handle("app:version", () => app.getVersion());
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
