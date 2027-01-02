"use strict";
// 保存先とのやり取り。
// PC で python -m trainer.app を動かしているときは PC の中のファイルを、
// それ以外では Google Drive(GAS 経由)を使う。?remote は PC での動作確認用。

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname)
  && !new URLSearchParams(location.search).has("remote");
const KEEP_OFFLINE = 14; // 端末に控えておく教材の数。最近開いたものを残す

const readLocal = (key, fallback) => JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
const writeLocal = (key, value) => localStorage.setItem(key, JSON.stringify(value));

// 練習の設定(この端末の中だけ)。slow: 「Slow」の速さ、daily: 1日の聞き取りの件数、ja: 日本語を見せるか、
// talk: Free talk の長さ(秒)
const prefs = { slow: 0.6, daily: 10, ja: true, talk: 120,...readLocal("prefs", {}) };

function setPref(name, value) {
  prefs[name] = value;
  writeLocal("prefs", prefs);
}

// 文ごとに選んだ「Slow」の速さ {教材ID: {文のID: 速さ}}。ない文は設定の速さを使う
const slowRates = readLocal("slow-rates", {});

const slowRate = (episodeId, sentenceId) => slowRates[episodeId]?.[sentenceId] ?? prefs.slow;

function setSlowRate(episodeId, sentenceId, rate) {
  const rates = { ...slowRates[episodeId], [sentenceId]: rate };
  if (rate === prefs.slow) delete rates[sentenceId]; // 設定と同じなら、設定に従う状態に戻す
  if (Object.keys(rates).length) slowRates[episodeId] = rates;
  else delete slowRates[episodeId];
  writeLocal("slow-rates", slowRates);
}

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(new Error("The recording could not be read"));
    reader.readAsDataURL(blob);
  });
}

const fromBase64 = (base64, type) =>
  new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type });

async function needDrive() {
  throw new Error("This works only on the page connected to Google Drive");
}

const localStore = {
  cachedList: () => [],
  list: () => getJson("data/index.json"),
  async episode({ id }) {
    const [episode, response] = await Promise.all([
      getJson(`data/${id}/episode.json`),
      fetch(`data/${id}/audio.mp3`),
    ]);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { episode, blob: await response.blob() };
  },
  getSettings: () => getJson("data/settings.json"),
  async putSettings(settings) {
    const response = await fetch("data/settings.json", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    });
    if (!response.ok) throw new Error((await response.json()).error);
  },
  // PC だけのモードでは、単語帳はこのブラウザの中だけに保存する
  syncVocab: async (cards) => cards,
  syncMissed: async (items) => items,
  syncTopics: async (items) => items,
  syncProgress: async (items) => items,
  explain: needDrive,
  examples: needDrive,
  getSpeaking: async () => [],
  getScores: async () => ({ scores: [], weekly: null }),
  talkTopics: needDrive,
  sayAgain: needDrive,
  markSaid: needDrive,
  weeklyReview: needDrive,
  syncActivity: async () => ({}),
  async syncDictation(episodeId, attempts) {
    const key = `dictation-${episodeId}`;
    const records = readLocal(key, {});
    for (const attempt of attempts) addAttempt(records, attempt);
    if (attempts.length) writeLocal(key, records);
    return records;
  },
  saveRecording: needDrive,
  getRecording: needDrive,
  deleteRecording: needDrive,
  feedback: needDrive,
};

// ---------- Google Drive ----------

const OLD_GAS = "The GAS code is out of date. Deploy the latest Code.gs as a new version";

function parseConnection(text) {
  const url = text.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)?.[0];
  const token = text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/)?.[0];
  return url && token ? { url, token } : null;
}

const savedConnection = () => readLocal("connection", null);

async function callDrive(action, data = {}, connection = savedConnection()) {
  if (!connection) throw Object.assign(new Error("Not connected yet"), { reconnect: true });
  // 本文を文字列で送ると、GAS が応答できない事前確認(プリフライト)が起きない
  const response = await fetch(connection.url, {
    method: "POST",
    body: JSON.stringify({ ...data, action, token: connection.token }),
  }).catch(() => {
    throw new Error("No connection. Check your signal or the GAS access settings");
  });
  const result = await response.json().catch(() => {
    throw new Error("Unexpected reply from GAS. Check that its access is set to \"Anyone\"");
  });
  if (result.error === "unauthorized") {
    throw Object.assign(new Error("The passphrase does not match"), { reconnect: true });
  }
  // 日本語の方は、前の版の GAS が返す文
  if (["unknown action", "不明な操作です"].includes(result.error)) throw new Error(OLD_GAS);
  // 前の版の GAS は、Free talk の記録のIDを知らない
  if (result.error === "Invalid lesson ID" && data.episodeId?.startsWith("free-")) throw new Error(OLD_GAS);
  if (result.error) throw new Error(result.error);
  return result;
}

// Gemini は m4a を audio/m4a と呼ぶ
const geminiMime = (blob) => blob.type.split(";")[0].replace("audio/mp4", "audio/m4a");

const episodeKey =({ id, updated }) => `/offline-episodes/${id}/${updated}`;

const driveStore = {
  cachedList: () => readLocal("episode-list", []).filter((e) => e.id),
  async list(refresh = false) {
    const { episodes } = await callDrive("list", { refresh });
    if (episodes.some((e) => !e.id)) throw new Error(OLD_GAS);
    writeLocal("episode-list", episodes);
    return episodes;
  },
  async episode(entry) {
    const cache = await caches.open("episodes");
    const key = episodeKey(entry);
    let response = await cache.match(key);
    if (!response) response = new Response(JSON.stringify(await callDrive("episode", { id: entry.id })));
    // 開いた順に並べ直す。容量不足などで控えられなくても、今回の再生は続ける
    const copy = response.clone();
    await cache.delete(key);
    await cache.put(key, copy).catch(() => {});
    for (const request of (await cache.keys()).slice(0, -KEEP_OFFLINE)) await cache.delete(request);

    const { episode, audio } = await response.json();
    return { episode, blob: fromBase64(audio, "audio/mpeg") };
  },
  async getSettings() {
    const { settings } = await callDrive("getSettings");
    if (!settings) throw new Error("No settings in Drive yet. Send a lesson from your PC first");
    return settings;
  },
  putSettings: (settings) => callDrive("putSettings", { settings }),
  syncVocab: async (cards) => (await callDrive("syncVocab", { cards })).cards,
  syncMissed: async (items) => (await callDrive("syncMissed", { items })).items,
  syncTopics: async (items) => (await callDrive("syncTopics", { items })).items,
  syncProgress: async (items) => (await callDrive("syncProgress", { items })).items,
  explain: async (word, sentence) => (await callDrive("explain", { word, sentence })).item,
  examples: async (cards) => (await callDrive("examples", { cards })).items,
  getSpeaking: async (episodeId) => (await callDrive("getSpeaking", { episodeId })).attempts,
  getScores: () => callDrive("getScores"),
  weeklyReview: async () => (await callDrive("weeklyReview")).weekly,
  talkTopics: async (words, recent) => (await callDrive("talkTopics", { words, recent })).topics,
  async sayAgain(blob) {
    return (await callDrive("sayAgain", { mime: geminiMime(blob), audio: await toBase64(blob) })).heard;
  },
  markSaid: (item) => callDrive("markSaid", item),
  syncActivity: async (device, days) => (await callDrive("syncActivity", { device, days })).devices,
  syncDictation: async (episodeId, attempts) =>
    (await callDrive("syncDictation", { episodeId, attempts })).records,
  async saveRecording(blob, details) {
    const mime = blob.type.split(";")[0];
    const audio = await toBase64(blob);
    return (await callDrive("saveRecording", { ...details, mime, audio })).attempt;
  },
  async getRecording(recording) {
    const { mime, audio } = await callDrive("getRecording", { recording });
    return fromBase64(audio, mime);
  },
  deleteRecording: (recording) => callDrive("deleteRecording", { recording }),
  async feedback(blob, details) {
    const audio = await toBase64(blob);
    return (await callDrive("feedback", { ...details, mime: geminiMime(blob), audio })).feedback;
  },
};

const store = LOCAL ? localStore : driveStore;
