"use strict";
// 保存先とのやり取り。
// PC で python -m trainer.app を動かしているときは PC の中のファイルを、
// それ以外では Google Drive(GAS 経由)を使う。?remote は PC での動作確認用。

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname)
  && !new URLSearchParams(location.search).has("remote");
const KEEP_OFFLINE = 14; // 端末に控えておく教材の数。最近開いたものを残す

const readLocal = (key, fallback) => JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
const writeLocal = (key, value) => localStorage.setItem(key, JSON.stringify(value));

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(new Error("録音を読み取れません"));
    reader.readAsDataURL(blob);
  });
}

const fromBase64 = (base64, type) =>
  new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type });

async function needDrive() {
  throw new Error("この機能は、Driveにつないだスマホ用のページで使えます");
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
  explain: needDrive,
  getSpeaking: async () => [],
  saveRecording: needDrive,
  getRecording: needDrive,
  deleteRecording: needDrive,
  feedback: needDrive,
};

// ---------- Google Drive ----------

function parseConnection(text) {
  const url = text.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)?.[0];
  const token = text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/)?.[0];
  return url && token ? { url, token } : null;
}

const savedConnection = () => readLocal("connection", null);

async function callDrive(action, data = {}, connection = savedConnection()) {
  if (!connection) throw Object.assign(new Error("まだつながっていません"), { reconnect: true });
  // 本文を文字列で送ると、GAS が応答できない事前確認(プリフライト)が起きない
  const response = await fetch(connection.url, {
    method: "POST",
    body: JSON.stringify({ ...data, action, token: connection.token }),
  }).catch(() => {
    throw new Error("通信できません。電波のよい所でもう一度試すか、GASの公開設定を確認してください");
  });
  const result = await response.json().catch(() => {
    throw new Error("GASから正しい応答がありません。公開設定が「全員」か確認してください");
  });
  if (result.error === "unauthorized") {
    throw Object.assign(new Error("合言葉が一致しません"), { reconnect: true });
  }
  if (result.error === "不明な操作です") {
    throw new Error("GASが古い版です。新しいCode.gsを「新バージョン」でデプロイしてください");
  }
  if (result.error) throw new Error(result.error);
  return result;
}

const episodeKey = ({ id, updated }) => `/offline-episodes/${id}/${updated}`;

const driveStore = {
  cachedList: () => readLocal("episode-list", []).filter((e) => e.id),
  async list(refresh = false) {
    const { episodes } = await callDrive("list", { refresh });
    if (episodes.some((e) => !e.id)) {
      throw new Error("GASが古い版です。新しいCode.gsを「新バージョン」でデプロイしてください");
    }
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
    if (!settings) throw new Error("Driveにまだ設定がありません。PCから一度教材を送ってください");
    return settings;
  },
  putSettings: (settings) => callDrive("putSettings", { settings }),
  syncVocab: async (cards) => (await callDrive("syncVocab", { cards })).cards,
  explain: async (word, sentence) => (await callDrive("explain", { word, sentence })).item,
  getSpeaking: async (episodeId) => (await callDrive("getSpeaking", { episodeId })).attempts,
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
  async feedback(wav, details) {
    return (await callDrive("feedback", { ...details, audio: await toBase64(wav) })).feedback;
  },
};

const store = LOCAL ? localStore : driveStore;
