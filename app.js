"use strict";

const $ = (id) => document.getElementById(id);
const audio = new Audio();
audio.preload = "auto";

const state = {
  episodes: [],      // 教材の一覧(新しい順)
  loaded: null,      // 表示中の教材のID
  duration: 0,
  sentences: [],    // {s, e, words: [{w, s, e, el, note}], el}
  timed: false,      // 文と単語の時刻があるか
  current: -1,       // 今いる文
  rate: 1,
  repeat: "off",
  stopAt: null,      // この時刻で止めて onStop を呼ぶ
  onStop: null,
  gapTimer: null,    // 「まねる間」の待ち時間
  selected: null,
  audioUrl: null,
};

// ---------- 教材の組み立て ----------

const normalize = (word) => word.toLowerCase().replace(/[^a-z0-9]/g, "");
const ABBREVIATION = /^(mr|mrs|ms|dr|vs|etc|e\.g|i\.e)\.$/i;
const SENTENCE_END = /[.?!]["'”’)]*$/;

function splitSentences(line) {
  const words = line.words
    ? line.words.map((x) => ({ ...x }))
    : line.text.split(/\s+/).filter(Boolean).map((w) => ({ w, s: null, e: null }));
  const groups = [];
  let group = [];
  for (const word of words) {
    group.push(word);
    if (SENTENCE_END.test(word.w) && !ABBREVIATION.test(word.w)) {
      groups.push(group);
      group = [];
    }
  }
  if (group.length) groups.push(group);
  return groups.map((g) => ({ words: g, s: g[0].s, e: g[g.length - 1].e }));
}

/** 発言の訳を文ごとに分ける。英文と数が合わなければ null。 */
function splitJapanese(text, count) {
  const parts = (text.match(/[^。！？!?]+[。！？!?]*[」』）)]*/g) || [])
    .map((part) => part.trim()).filter(Boolean);
  return parts.length === count ? parts : null;
}

/** 語句が出てくる単語に解説を結びつけ、最初に出てくる範囲を返す。 */
function linkPhrase(item, lines) {
  const target = item.phrase.split(/\s+/).map(normalize).filter(Boolean);
  let first = null;
  if (!target.length) return first;
  for (const words of lines) {
    for (let i = 0; i + target.length <= words.length; i++) {
      if (!target.every((t, k) => normalize(words[i + k].w) === t)) continue;
      const hit = words.slice(i, i + target.length);
      const range = { s: hit[0].s, e: hit[hit.length - 1].e };
      hit.forEach((word) => { word.note = item; word.phraseRange = range; });
      first ??= range;
    }
  }
  return first;
}

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function playButton(label, onClick) {
  const button = element("button", "", "▶");
  button.type = "button";
  button.disabled = !state.timed;
  button.setAttribute("aria-label", label);
  button.addEventListener("click", onClick);
  return button;
}

/** ja はこの文の訳。shared は、文ごとに分けられなかったときの発言全体の訳の表示欄。 */
function renderSentence(sentence, index, ja, shared) {
  const row = element("div", "sentence");
  const body = element("div", "sentence-body");
  const text = element("p", "en");
  text.lang = "en";
  for (const word of sentence.words) {
    const span = element("span", word.note ? "w phrase" : "w", word.w);
    span.addEventListener("click", () => selectWord(word, index));
    word.el = span;
    text.append(span, " ");
  }
  // 字幕なしのときは、まずその文だけ表示する
  text.addEventListener("click", () => row.classList.add("revealed"));
  body.append(text);
  const translation = shared || element("p", "ja", ja);
  if (!shared) body.append(translation);
  const toggle = element("button", "ja-toggle", "訳");
  toggle.type = "button";
  toggle.setAttribute("aria-label", "この文の日本語訳");
  toggle.addEventListener("click", () => translation.classList.toggle("shown"));
  row.append(playButton("この文を聞く", () => playSentence(index)), body, toggle);
  sentence.el = row;
  return row;
}

function renderEpisode(episode) {
  state.timed = episode.lines.some((line) => line.words);
  state.sentences = [];
  state.current = -1;
  closeWordPanel();

  $("title").textContent = episode.title;
  $("summary").textContent = episode.summary_ja;
  $("message").textContent = state.timed
    ? ""
    : `文と単語の時刻がまだありません。「python -m trainer --date ${episode.date}」を実行すると、タップで聞けるようになります。`;

  const turns = episode.lines.map((line) => ({ line, sentences: splitSentences(line) }));
  const lineWords = turns.map((t) => t.sentences.flatMap((s) => s.words));
  const ranges = episode.glossary.map((item) => linkPhrase(item, lineWords));

  const script = $("script");
  script.replaceChildren();
  const names = { A: episode.role_a, B: episode.role_b };
  let previous = null;
  for (const { line, sentences } of turns) {
    const turn = element("div", "turn");
    if (line.speaker !== previous) {
      turn.append(element("div", "speaker", `${line.speaker}: ${names[line.speaker] || ""}`));
      previous = line.speaker;
    }
    const japanese = splitJapanese(line.ja, sentences.length);
    const shared = japanese ? null : element("p", "ja", line.ja);
    sentences.forEach((sentence, i) => {
      turn.append(renderSentence(sentence, state.sentences.length, japanese?.[i], shared));
      state.sentences.push(sentence);
    });
    if (shared) turn.append(shared);
    script.append(turn);
  }

  $("glossary").replaceChildren(...episode.glossary.map((item, i) => {
    const li = element("li");
    const head = element("div", "phrase-head");
    const range = ranges[i];
    if (range) {
      head.append(playButton(`${item.phrase} を聞く`, () => preview(range, state.rate)));
    }
    const phrase = element("strong", "", item.phrase);
    phrase.lang = "en";
    head.append(phrase, glossaryAddButton(item));
    const example = element("p", "muted", item.example);
    example.lang = "en";
    li.append(head, element("p", "", item.meaning_ja), element("p", "muted", item.usage_ja), example);
    return li;
  }));
  refreshAddButtons();
  $("glossary-section").hidden = !episode.glossary.length;
  $("speaking").textContent = episode.speaking_prompt;
  $("speaking-section").hidden = false;

  for (const id of ["prev", "next", "repeat"]) $(id).disabled = !state.timed;
}

// ---------- 再生 ----------

function clearPending() {
  clearTimeout(state.gapTimer);
  state.gapTimer = null;
  state.stopAt = null;
  state.onStop = null;
  $("status").textContent = "";
}

function reportPlayError(error) {
  if (error.name !== "AbortError") $("message").textContent = `再生できません: ${error.message}`;
}

function start() {
  clip.audio.pause();
  audio.playbackRate = state.rate;
  audio.play().catch(reportPlayError);
}

function sentenceAt(time) {
  let found = 0;
  state.sentences.forEach((sentence, i) => {
    if (sentence.s <= time + 0.02) found = i;
  });
  return found;
}

/** 文の終わり。次の文の頭が混ざらない範囲で少し余韻を残す。 */
function sentenceEnd(index) {
  const next = state.sentences[index + 1];
  const end = state.sentences[index].e + 0.15;
  return next ? Math.max(state.sentences[index].e, Math.min(end, next.s)) : end;
}

function armRepeat(index) {
  const sentence = state.sentences[index];
  state.stopAt = sentenceEnd(index);
  state.onStop = () => {
    audio.pause();
    const wait = state.repeat === "gap"
      ? ((sentence.e - sentence.s) / state.rate) * 1200 + 500
      : 400;
    if (state.repeat === "gap") $("status").textContent = "まねして言ってみよう";
    state.gapTimer = setTimeout(() => playSentence(index), wait);
    updatePlayer();
  };
}

/** 今の位置から再生する。くり返し中は今の文の終わりで折り返す。 */
function playFromHere() {
  clearPending();
  if (state.timed && state.repeat !== "off") {
    armRepeat(state.current >= 0 ? state.current : sentenceAt(audio.currentTime));
  }
  start();
}

function seekTo(time) {
  const active = isActive();
  clearPending();
  audio.currentTime = Math.max(0, Math.min(time, state.duration));
  if (state.timed) setCurrent(sentenceAt(audio.currentTime));
  if (active) playFromHere();
  updatePlayer();
}

function playSentence(index) {
  clearPending();
  audio.currentTime = state.sentences[index].s;
  setCurrent(index, true);
  playFromHere();
}

function stepSentence(step) {
  const index = Math.max(0, state.current);
  const sentence = state.sentences[index];
  // 文の途中で「前の文」を押したら、まずその文の頭に戻る
  const restart = step < 0 && audio.currentTime > sentence.s + 1;
  playSentence(Math.max(0, Math.min(state.sentences.length - 1, restart ? index : index + step)));
}

/** 単語や語句だけを聞く。本編は今の位置で止めておく。 */
function preview(range, rate) {
  clearPending();
  audio.pause();
  updatePlayer();
  playClip(range, rate).catch(reportPlayError);
}

const isActive = () => !audio.paused || state.gapTimer !== null;

function togglePlay() {
  if (isActive()) {
    clearPending();
    audio.pause();
  } else {
    if (audio.ended) seekTo(0);
    playFromHere();
  }
  updatePlayer();
}

function finishRange() {
  const callback = state.onStop;
  state.stopAt = null;
  state.onStop = null;
  if (callback) callback();
}

// ---------- 表示の更新 ----------

const clock = (sec) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

function setCurrent(index, scroll = isActive()) {
  if (index === state.current) return;
  state.sentences[state.current]?.el.classList.remove("current");
  state.current = index;
  const row = state.sentences[index].el;
  row.classList.add("current");
  if (scroll) row.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function highlightWord() {
  document.querySelector(".w.now")?.classList.remove("now");
  if (!state.timed || audio.paused || state.current < 0) return;
  const now = audio.currentTime;
  const word = state.sentences[state.current].words.findLast((w) => w.s <= now);
  word?.el.classList.add("now");
}

function updatePlayer() {
  $("seek").value = audio.currentTime;
  $("now").textContent = clock(audio.currentTime);
  $("play").textContent = isActive() ? "❚❚" : "▶";
  $("play").setAttribute("aria-label", isActive() ? "一時停止" : "再生");
  highlightWord();
}

// timeupdate は間隔が粗く文の終わりで止められないため、自分で見張る
setInterval(() => {
  if (audio.paused) return;
  if (state.stopAt !== null && audio.currentTime >= state.stopAt) {
    finishRange();
    return;
  }
  // くり返し中は、次の文の頭に触れても今の文にとどまる
  if (state.timed && state.stopAt === null) {
    setCurrent(sentenceAt(audio.currentTime));
  }
  updatePlayer();
}, 30);

audio.addEventListener("ended", () => {
  if (state.stopAt !== null) finishRange();
  updatePlayer();
});

// iPhone は再生を始めるまで音声の長さを教えないので、教材側の値を先に使う
function showDuration(seconds) {
  state.duration = seconds;
  $("seek").max = seconds;
  $("total").textContent = clock(seconds);
}
audio.addEventListener("loadedmetadata", () => showDuration(audio.duration));

// ---------- 単語 ----------

function selectWord(word, sentenceIndex) {
  state.selected?.word.el.classList.remove("selected");
  state.selected = { word, sentenceIndex };
  word.el.classList.add("selected");
  $("word-text").textContent = bareWord(word.w);
  showWordNote();
  for (const id of ["word-play", "word-slow", "word-phrase", "word-sentence", "word-from"]) {
    $(id).disabled = !state.timed;
  }
  $("word-panel").hidden = false;
  state.sentences[sentenceIndex].el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (state.timed) preview(word, state.rate);
}

function closeWordPanel() {
  state.selected?.word.el.classList.remove("selected");
  state.selected = null;
  $("word-panel").hidden = true;
}

$("word-play").addEventListener("click", () => preview(state.selected.word, state.rate));
$("word-slow").addEventListener("click", () => preview(state.selected.word, 0.6));
$("word-phrase").addEventListener("click", () => preview(state.selected.word.phraseRange, state.rate));
$("word-sentence").addEventListener("click", () => playSentence(state.selected.sentenceIndex));
$("word-from").addEventListener("click", () => {
  const { word, sentenceIndex } = state.selected;
  clearPending();
  audio.currentTime = word.s;
  setCurrent(sentenceIndex);
  playFromHere();
});
$("word-close").addEventListener("click", closeWordPanel);

// ---------- 操作 ----------

function setMode(mode) {
  document.body.dataset.mode = mode;
  localStorage.setItem("mode", mode);
  for (const name of ["revealed", "shown"]) {
    document.querySelectorAll(`.${name}`).forEach((el) => el.classList.remove(name));
  }
  for (const button of document.querySelectorAll("#modes button")) {
    button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  }
}

function setRate(rate) {
  state.rate = Math.min(1.5, Math.max(0.5, Math.round(rate * 20) / 20));
  $("rate").value = state.rate;
  $("rate-text").textContent = state.rate.toFixed(2);
  localStorage.setItem("rate", state.rate);
  audio.playbackRate = state.rate;
}

$("modes").addEventListener("click", (event) => {
  if (event.target.dataset.mode) setMode(event.target.dataset.mode);
});
$("play").addEventListener("click", togglePlay);
$("prev").addEventListener("click", () => stepSentence(-1));
$("next").addEventListener("click", () => stepSentence(1));
$("back").addEventListener("click", () => seekTo(audio.currentTime - 3));
$("forward").addEventListener("click", () => seekTo(audio.currentTime + 3));
$("seek").addEventListener("input", (event) => seekTo(Number(event.target.value)));
$("rate").addEventListener("input", (event) => setRate(Number(event.target.value)));
$("repeat").addEventListener("change", (event) => {
  const active = isActive();
  state.repeat = event.target.value;
  clearPending();
  if (active) playFromHere();
});

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || document.querySelector("dialog[open]")) return;
  if ($("player").hidden) return;
  // スライダーを触った直後でも、スペースキーの再生・停止は効かせる
  const slider = event.target.matches("input[type=range]") && event.key === " ";
  if (event.target.matches("input, select, textarea") && !slider) return;
  const actions = {
    " ": togglePlay,
    ArrowLeft: () => state.timed && stepSentence(-1),
    ArrowRight: () => state.timed && stepSentence(1),
    ArrowUp: () => setRate(state.rate + 0.05),
    ArrowDown: () => setRate(state.rate - 0.05),
    Escape: closeWordPanel,
  };
  if (!actions[event.key]) return;
  event.preventDefault();
  actions[event.key]();
});

// ---------- 設定 ----------

let savedSettings = null;

function addTopicRow(name = "", weight = 20) {
  const row = element("div", "topic");
  const nameInput = element("input");
  nameInput.type = "text";
  nameInput.required = true;
  nameInput.value = name;
  nameInput.setAttribute("aria-label", "テーマ");
  const weightInput = element("input");
  weightInput.type = "number";
  weightInput.min = 0;
  weightInput.step = "any";
  weightInput.required = true;
  weightInput.value = weight;
  weightInput.setAttribute("aria-label", "比率");
  const remove = element("button", "", "削除");
  remove.type = "button";
  remove.addEventListener("click", () => row.remove());
  row.append(nameInput, weightInput, remove);
  $("set-topics").append(row);
}

const textLines = (text) => text.split("\n").map((x) => x.trim()).filter(Boolean);

$("open-settings").addEventListener("click", async () => {
  $("open-settings").disabled = true;
  try {
    savedSettings = await store.getSettings();
  } catch (error) {
    showError("設定を読み込めません", error);
    return;
  } finally {
    $("open-settings").disabled = false;
  }
  $("reconnect").hidden = LOCAL;
  $("set-level").value = savedSettings.level;
  $("set-minutes").value = savedSettings.minutes;
  $("set-note").value = savedSettings.note;
  $("set-avoid").value = savedSettings.avoid.join("\n");
  $("set-topics").replaceChildren();
  savedSettings.topics.forEach((t) => addTopicRow(t.name, t.weight));
  $("settings-error").textContent = "";
  $("settings").showModal();
});
$("add-topic").addEventListener("click", () => addTopicRow());
$("settings-cancel").addEventListener("click", () => $("settings").close());
$("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const topics = [...document.querySelectorAll("#set-topics .topic")].map((row) => {
    const [name, weight] = row.querySelectorAll("input");
    return { name: name.value.trim(), weight: Number(weight.value) };
  });
  if (!topics.some((t) => t.name && t.weight > 0)) {
    $("settings-error").textContent = "比率が0より大きいテーマを、少なくとも1つ入れてください。";
    return;
  }
  const body = {
    ...savedSettings,
    level: $("set-level").value,
    minutes: Number($("set-minutes").value),
    note: $("set-note").value.trim(),
    avoid: textLines($("set-avoid").value),
    topics,
  };
  try {
    $("settings-error").textContent = "";
    await store.putSettings(body);
    $("settings").close();
    $("message").textContent = "設定を保存しました。次に作る教材から反映されます。";
  } catch (error) {
    $("settings-error").textContent = `保存できません: ${error.message}`;
  }
});

// ---------- 保存先 ----------

// PC で python -m trainer.app を動かしているときは PC の中のファイルを、
// それ以外では Google Drive(GAS 経由)を使う。?remote は PC での動作確認用。
const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname)
  && !new URLSearchParams(location.search).has("remote");
const KEEP_OFFLINE = 14; // 端末に控えておく教材の数

async function getJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const localStore = {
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
  async explain() {
    throw new Error("新しい解説は、Driveにつないだスマホ用のページで使えます");
  },
};

function parseConnection(text) {
  const url = text.match(/https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/)?.[0];
  const token = text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/)?.[0];
  return url && token ? { url, token } : null;
}

const savedConnection = () => JSON.parse(localStorage.getItem("connection") || "null");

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
  if (result.error) throw new Error(result.error);
  return result;
}

const driveStore = {
  async list() {
    try {
      const { episodes } = await callDrive("list");
      if (episodes.some((e) => !e.id)) {
        throw Object.assign(
          new Error("接続先のGASが古い版です。GASを「新しいバージョン」でデプロイし直すか、新しいURLで接続してください"),
          { reconnect: true }
        );
      }
      localStorage.setItem("episode-list", JSON.stringify(episodes));
      return episodes;
    } catch (error) {
      const saved = localStorage.getItem("episode-list");
      if (error.reconnect || !saved) throw error;
      return JSON.parse(saved); // 電波がないときは前回の一覧を使う
    }
  },
  async episode({ id, updated }) {
    const cache = await caches.open("episodes");
    const key = `/offline-episodes/${id}/${updated}`;
    let response = await cache.match(key);
    if (!response) {
      response = new Response(JSON.stringify(await callDrive("episode", { id })));
      // 容量不足などで控えられなくても、今回の再生は続ける
      await cache.put(key, response.clone()).catch(() => {});
      await this.prune(cache);
    }
    const { episode, audio: base64 } = await response.json();
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return { episode, blob: new Blob([bytes], { type: "audio/mpeg" }) };
  },
  async prune(cache) {
    const keep = new Set(
      state.episodes.slice(0, KEEP_OFFLINE).map((e) => `/offline-episodes/${e.id}/${e.updated}`)
    );
    for (const request of await cache.keys()) {
      if (!keep.has(new URL(request.url).pathname)) await cache.delete(request);
    }
  },
  async getSettings() {
    const { settings } = await callDrive("getSettings");
    if (!settings) throw new Error("Driveにまだ設定がありません。PCから一度教材を送ってください");
    return settings;
  },
  putSettings: (settings) => callDrive("putSettings", { settings }),
  syncVocab: async (cards) => (await callDrive("syncVocab", { cards })).cards,
  explain: async (word, sentence) => (await callDrive("explain", { word, sentence })).item,
};

const store = LOCAL ? localStore : driveStore;

function showError(what, error) {
  $("message").textContent = `${what}: ${error.message}`;
  if (error.reconnect) openConnect();
}

function openConnect() {
  $("connect-text").value = "";
  $("connect-error").textContent = "";
  if (!$("connect").open) $("connect").showModal();
}

$("reconnect").addEventListener("click", () => {
  $("settings").close();
  openConnect();
});
$("connect-cancel").addEventListener("click", () => $("connect").close());
$("connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const connection = parseConnection($("connect-text").value);
  if (!connection) {
    $("connect-error").textContent = "GASのURL（/exec で終わるもの）と合言葉の両方が必要です。";
    return;
  }
  $("connect-save").disabled = true;
  $("connect-error").textContent = "確認しています…";
  try {
    await callDrive("list", {}, connection);
  } catch (error) {
    $("connect-error").textContent = `つながりません: ${error.message}`;
    return;
  } finally {
    $("connect-save").disabled = false;
  }
  localStorage.setItem("connection", JSON.stringify(connection));
  $("connect-text").value = "";
  $("connect").close();
  await loadList();
  await syncVocab();
});

// ---------- 読み込み ----------

const SOURCES = { gemini: "AI生成", script: "自作台本", audio: "既存音声" };

async function loadEpisode(id) {
  clearPending();
  audio.pause();
  clip.audio.pause();
  $("message").textContent = "教材を読み込んでいます…";
  try {
    const entry = state.episodes.find((e) => e.id === id);
    // 音声は丸ごと読み込む。位置の移動が確実で、通信も1回で済む
    const { episode, blob } = await store.episode(entry);
    const samples = await decodeAudio(blob);
    if ($("episodes").value !== id) return; // 読み込み中に別の教材が選ばれた
    clip.samples = samples;
    refineTimes(episode.lines, samples);
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = URL.createObjectURL(blob);
    audio.src = state.audioUrl;
    showDuration(episode.duration);
    renderEpisode(episode);
    $("source").textContent = [SOURCES[entry.source], episode.source_name, id]
      .filter(Boolean).join("・");
    state.loaded = id;
    $("player").hidden = false;
    updatePlayer();
    window.scrollTo(0, 0);
  } catch (error) {
    if (state.loaded) $("episodes").value = state.loaded; // 表示中の教材に戻す
    showError("教材を読み込めません", error);
  }
}

async function loadList() {
  $("message").textContent = "教材の一覧を読み込んでいます…";
  try {
    state.episodes = await store.list();
  } catch (error) {
    showError("教材の一覧を読み込めません", error);
    return;
  }
  if (!state.episodes.length) {
    $("message").textContent = "教材がまだありません。PCで教材を作ってください。";
    return;
  }
  // 種類ごとにまとめて並べ、最初は全体で最も新しい教材を開く
  $("episodes").replaceChildren(...Object.entries(SOURCES).flatMap(([source, label]) => {
    const mine = state.episodes.filter((e) => e.source === source);
    if (!mine.length) return [];
    const group = element("optgroup");
    group.label = label;
    for (const e of mine) {
      const option = element("option", "", `${e.date}　${e.title}`);
      option.value = e.id;
      group.append(option);
    }
    return [group];
  }));
  $("episodes").value = state.episodes[0].id;
  await loadEpisode(state.episodes[0].id);
}

$("episodes").addEventListener("change", (event) => loadEpisode(event.target.value));
setMode(localStorage.getItem("mode") || "en");
setRate(Number(localStorage.getItem("rate")) || 1);
if (!LOCAL && "serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js");
}
initVocab();
loadList().then(() => {
  if (LOCAL || savedConnection()) syncVocab();
});
