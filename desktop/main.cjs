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
  } catch { return { settings: { apiKey: "", chatModel: "gpt-4o-mini", transcriptionModel: "whisper-1" }, knowledge: starterKnowledge }; }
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
    return { settings: { hasApiKey: Boolean(data.settings.apiKey), chatModel: data.settings.chatModel || "gpt-4o-mini", transcriptionModel: data.settings.transcriptionModel || "whisper-1" }, knowledge: data.knowledge };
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
  ipcMain.handle("ai:transcribe", async (_e, payload) => {
    const data = await readData();
    if (!data.settings.apiKey) throw new Error("Спочатку додай OpenAI API key у налаштуваннях.");
    const bytes = Buffer.from(payload.base64, "base64");
    const form = new FormData();
    form.append("model", data.settings.transcriptionModel || "whisper-1");
    form.append("file", new Blob([bytes], { type: payload.mimeType || "audio/webm" }), "system-audio.webm");
    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + data.settings.apiKey }, body: form });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error?.message || "Помилка розпізнавання аудіо.");
    return { text: json.text || "" };
  });
  ipcMain.handle("ai:answer", async (_e, question) => {
    const data = await readData();
    if (!data.settings.apiKey) throw new Error("Додай OpenAI API key у налаштуваннях.");
    const q = String(question || "").trim();
    if (!q) throw new Error("Порожнє запитання.");
    const terms = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(x => x.length > 2);
    const ranked = data.knowledge.map(doc => {
      const hay = [doc.title, doc.category, doc.faction, doc.keywords, doc.body].join(" ").toLowerCase();
      const score = terms.reduce((n, term) => n + (hay.includes(term) ? (String(doc.title).toLowerCase().includes(term) ? 4 : 1) : 0), 0);
      return { doc, score };
    }).filter(x => x.score > 0).sort((a,b) => b.score - a.score).slice(0, 7);
    const context = ranked.map((x,i) => "["+(i+1)+"] "+x.doc.title+" | "+x.doc.category+" | "+x.doc.faction+"\nДжерело: "+(x.doc.source || "Власний матеріал")+"\n"+x.doc.body.slice(0,7000)).join("\n\n");
    const prompt = "Ти — голосовий помічник, який слухає системний звук з усіх програм Windows, а не лише Discord. Відповідай українською, розумій українську, російську та суржик. Визначай запитання незалежно від того, у якій програмі його поставили. На запитання про правила Ukraine GTA MTA насамперед спирайся на надані матеріали; не вигадуй пункти, номери правил або покарання, а якщо підтвердження немає — прямо скажи «У базі немає підтвердженої відповіді». На інші загальні запитання відповідай корисно на основі загальних знань і позначай, якщо відповідь може потребувати перевірки. Відповідай стисло, придатно для усного озвучення. Якщо фрагмент не є запитанням або проханням пояснити інформацію, поверни рівно __NOT_A_QUESTION__. Додавай джерела з URL, якщо вони є. Відокремлюй точну норму від пояснення.\n\nМАТЕРІАЛИ:\n"+(context || "Поки немає матеріалів у базі.");
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + data.settings.apiKey },
      body: JSON.stringify({ model: data.settings.chatModel || "gpt-4o-mini", temperature: 0.1, messages: [{ role: "system", content: prompt }, { role: "user", content: "Запитання з голосу: "+q+"\n\nНадай коротку відповідь і джерела." }] })
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error?.message || "Помилка AI-відповіді.");
    return { answer: json.choices?.[0]?.message?.content || "Не вдалося сформувати відповідь.", sources: ranked.map(x => ({ title: x.doc.title, url: x.doc.source || "" })) };
  });
  ipcMain.handle("window:always-on-top", (_e, value) => { win?.setAlwaysOnTop(Boolean(value)); return true; });
  ipcMain.handle("app:version", () => app.getVersion());
  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
