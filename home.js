"use strict";
// ホーム。教材の一覧と、どこまで聞いたかの記録。

const PAGE_SIZE = 30;     // 一度に表示する行数
const SEARCH_FROM = 10;   // 教材がこの数以上になったら検索欄を出す
const SOURCE_NAMES = { gemini: "AI lessons", script: "My scripts", audio: "Other audio" };
const STATE_NAMES = { all: "All", new: "New", started: "In progress", done: "Done" };

const home = { episodes: [], collection: "all", state: "all", query: "", shown: PAGE_SIZE };

// ---------- 聞いた記録(この端末の中だけ) ----------

// { 教材のID: { t: 止めた位置, done: 最後まで聞いたか, at: 最後に聞いた時刻, heard } }
// heard: 文ごとに、終わりまで聞いたら 1、まだなら 0 を並べた文字列
const progress = readLocal("progress", {});

function recordProgress(id, t, finished, heard) {
  progress[id] = { t, done: finished || Boolean(progress[id]?.done), at: Date.now(), heard };
  writeLocal("progress", progress);
}

const listenState = ({ id }) =>
  !progress[id] ? "new" : progress[id].done ? "done" : "started";

// ---------- 種類 ----------

/** 種類の見分け。既存音声は番組ごとに分ける。新しい番組は自動で増える。 */
const collectionOf = (e) => (e.source === "audio" && e.program ? `audio-${e.program}` : e.source);
const collectionName = (e) =>
  (e.source === "audio" && (e.name || e.program)) || SOURCE_NAMES[e.source] || e.source;

function collections() {
  const found = new Map();
  for (const e of home.episodes) {
    const key = collectionOf(e);
    const entry = found.get(key) || { key, name: collectionName(e), count: 0 };
    entry.count += 1;
    found.set(key, entry);
  }
  return [...found.values()].sort((a, b) => b.count - a.count);
}

// ---------- 表示 ----------

function chip(label, pressed, onClick) {
  const button = textButton(label, onClick);
  button.setAttribute("aria-pressed", String(pressed));
  return button;
}

function minutes(seconds) {
  return seconds < 60 ? `${Math.round(seconds)} sec` : `${Math.round(seconds / 60)} min`;
}

/** 題名の下に出す説明。自作の台本のテーマは「自作」で、種類と重なるので省く。 */
const episodeInfo = (e, ...more) =>
  [collectionName(e), e.topic === "自作" ? "" : e.topic, e.level, ...more].filter(Boolean).join(" · ");

function progressBar(entry) {
  const bar = element("progress");
  bar.max = entry.duration || 1;
  bar.value = progress[entry.id].t;
  bar.setAttribute("aria-label", "Progress");
  return bar;
}

function renderHomeTop() {
  const parts = [];
  const last = home.episodes
    .filter((e) => listenState(e) === "started")
    .sort((a, b) => progress[b.id].at - progress[a.id].at)[0];
  if (last) {
    const card = element("a", "card resume");
    card.href = `#/play/${last.id}`;
    card.append(element("span", "muted", "Continue listening"), english("strong", "", last.title));
    if (last.duration) {
      const left = Math.max(0, last.duration - progress[last.id].t);
      card.append(element("span", "muted", `${collectionName(last)} · ${clock(left)} left`),
        progressBar(last));
    }
    parts.push(card);
  }
  const todo = (href, text) => {
    const card = element("a", "card review-link");
    card.href = href;
    card.append(element("strong", "", text), element("span", "muted", "Start"));
    parts.push(card);
  };
  const due = dueCards().length;
  if (due) todo("#/review", `Words: ${due} to review`);
  const clips = todayClips().length;
  if (clips) todo("#/drill", `Listening: ${clips} for today`);
  todo("#/talk", "Free talk: get a topic");
  const { current, doneToday } = streaks(totalDays());
  if (current) {
    const link = element("a", "streak");
    link.href = "#/progress";
    link.append(element("strong", "", `${current}-day streak`),
      element("span", "muted", doneToday ? "Done for today" : "Practice today to keep it"));
    parts.push(link);
  }
  $("home-top").replaceChildren(...parts);
}

function matches(e) {
  const text = `${e.title} ${e.topic} ${collectionName(e)} ${e.level || ""}`.toLowerCase();
  return (home.collection === "all" || collectionOf(e) === home.collection)
    && (home.state === "all" || listenState(e) === home.state)
    && home.query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

function episodeRow(e) {
  const state = listenState(e);
  const li = element("li");
  const link = element("a", "episode");
  link.href = `#/play/${e.id}`;
  const details = episodeInfo(e, e.duration ? minutes(e.duration) : "");
  const body = element("span", "episode-body");
  body.append(english("strong", "", e.title), element("span", "muted", details));
  if (state === "started" && e.duration) body.append(progressBar(e));
  link.append(body, element("span", `badge ${state}`, STATE_NAMES[state]));
  li.append(link);
  return li;
}

function renderList() {
  const found = home.episodes.filter(matches);
  $("episodes").replaceChildren(...found.slice(0, home.shown).map(episodeRow));
  if (!found.length) {
    $("episodes").append(element("li", "empty", home.episodes.length
      ? "No lessons match."
      : "No lessons yet. Create one on your PC and it will appear here."));
  }
  $("more").hidden = found.length <= home.shown;
}

function setFilter(changes) {
  Object.assign(home, changes, { shown: PAGE_SIZE });
  renderHome();
}

function renderHome() {
  renderHomeTop();
  const kinds = collections();
  if (home.collection !== "all" && !kinds.some((c) => c.key === home.collection)) {
    home.collection = "all";
  }
  $("collections").hidden = kinds.length < 2;
  $("collections").replaceChildren(
    chip("All", home.collection === "all", () => setFilter({ collection: "all" })),
    ...kinds.map((c) => chip(`${c.name} ${c.count}`, home.collection === c.key,
      () => setFilter({ collection: c.key })))
  );
  $("states").replaceChildren(...Object.entries(STATE_NAMES).map(([key, label]) =>
    chip(label, home.state === key, () => setFilter({ state: key }))));
  $("search").hidden = home.episodes.length < SEARCH_FROM;
  renderList();
}

$("search").addEventListener("input", (event) => {
  home.query = event.target.value.trim();
  home.shown = PAGE_SIZE;
  renderList();
});
$("more").addEventListener("click", () => {
  home.shown += PAGE_SIZE;
  renderList();
});

// ---------- 読み込み ----------

function setEpisodes(episodes) {
  const key = (e) => `${e.created || e.date || ""} ${e.id}`;
  home.episodes = [...episodes].sort((a, b) => (key(a) < key(b) ? 1 : -1));
  if (!$("screen-home").hidden) renderHome();
}

/** 前回の一覧をすぐ出し、裏で新しい一覧に入れ替える。 */
async function loadList(refresh = false) {
  const cached = store.cachedList();
  if (!home.episodes.length) {
    if (cached.length) setEpisodes(cached);
    else showMessage("Loading lessons…");
  }
  try {
    setEpisodes(await store.list(refresh));
    showMessage("");
  } catch (error) {
    // 電波がないときは前回の一覧のまま使う
    if (!cached.length || error.reconnect || refresh) showError("Could not load lessons", error);
  }
}
