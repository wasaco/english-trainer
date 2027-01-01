"use strict";
// 聞き取れなかった所の記録。単語帳とは別に、文や語の並びを残し、後で音だけを聞き直す。

// items: { ID: { id, episode, title, sentence, en, ja, from, to, text, s, e, start, end, at,
//               done, deleted, updated } }
// s・e は選んだ範囲、start・end は文全体の時刻。まず端末に保存し、後から Drive とそろえる
const missed = {
  items: {}, dirty: new Set(), syncing: false, error: "",
  learned: false,     // 一覧で「Learned」を見ているか
  shown: PAGE_SIZE,
  open: new Set(),    // 英文を見せている記録
  source: null,       // 一覧で音を流している教材 { id, url, sentences }
  token: 0,
};

// 教材の画面で選んでいる範囲。from が null なら文全体
const pick = { index: null, from: null, to: null };

// ---------- 保存 ----------

const activeMissed = () => Object.values(missed.items).filter((x) => !x.deleted);

function saveMissed() {
  writeLocal("missed", { items: missed.items, dirty: [...missed.dirty] });
}

function putMissed(item) {
  const previous = missed.items[item.id]?.updated || 0;
  missed.items[item.id] = { ...item, updated: Math.max(Date.now(), previous + 1) };
  missed.dirty.add(item.id);
  saveMissed();
}

/** 単語帳と同じく、更新時刻が新しい方を残してそろえる。 */
async function syncMissed() {
  if (missed.syncing || (!LOCAL && !savedConnection())) return;
  missed.syncing = true;
  const sent = [...missed.dirty].map((id) => missed.items[id]);
  try {
    const items = await store.syncMissed(sent);
    for (const item of sent) {
      if (missed.items[item.id].updated === item.updated) missed.dirty.delete(item.id);
    }
    for (const item of items) {
      const mine = missed.items[item.id];
      if (!mine || item.updated > mine.updated) {
        missed.items[item.id] = item;
        missed.dirty.delete(item.id);
      }
    }
    missed.error = "";
    saveMissed();
    markMissed();
  } catch (error) {
    missed.error = error.message;
  } finally {
    missed.syncing = false;
    if (!$("screen-listening").hidden) renderListening();
  }
}

// ---------- 教材からの記録 ----------

const missedId = (sentence, from, to) => `${state.loaded}:${sentence.id}:${from}-${to}`;

function isMissed(sentence, from, to) {
  const item = missed.items[missedId(sentence, from, to)];
  return Boolean(item && !item.deleted && !item.done && item.en === sentenceText(sentence));
}

function addMissed(sentence, from, to) {
  if (isMissed(sentence, from, to)) return;
  const words = sentence.words.slice(from, to + 1);
  putMissed({
    id: missedId(sentence, from, to),
    episode: state.loaded,
    title: state.episode.title,
    sentence: sentence.id,
    en: sentenceText(sentence),
    ja: sentence.ja || "",
    from,
    to,
    text: words.map((w) => w.w).join(" "),
    s: words[0].s,
    e: words[words.length - 1].e,
    start: sentence.s,
    end: sentence.e,
    at: Date.now(),
    done: false,
  });
}

/** 表示中の本文で、記録した範囲に印を付ける。 */
function markMissed() {
  if (!state.loaded) return;
  for (const el of document.querySelectorAll("#script .hard")) el.classList.remove("hard");
  for (const item of activeMissed()) {
    if (item.done || item.episode !== state.loaded) continue;
    const sentence = findSentence(state.sentences, item);
    sentence?.words.slice(item.from, item.to + 1).forEach((w) => w.el.classList.add("hard"));
  }
}

function openPick(index) {
  if (pick.index === index) {
    closePanel();
    return;
  }
  pausePlayback();
  closePanel();
  setCurrent(index);
  Object.assign(pick, { index, from: null, to: null });
  showPanel("missed");
  renderPick();
  state.sentences[index].el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function endPick() {
  if (pick.index === null) return;
  Object.assign(pick, { index: null, from: null, to: null });
  for (const el of document.querySelectorAll("#script .picked")) el.classList.remove("picked");
}

/** 1語目で始まり、2語目で終わりを決める。同じ語をもう一度押すと文全体に戻る。 */
function pickWord(word) {
  const { from, to } = pick;
  if (from === null || from !== to) Object.assign(pick, { from: word, to: word });
  else if (word === from) Object.assign(pick, { from: null, to: null });
  else Object.assign(pick, { from: Math.min(from, word), to: Math.max(from, word) });
  renderPick();
}

function renderPick() {
  const sentence = state.sentences[pick.index];
  const whole = pick.from === null;
  const from = whole ? 0 : pick.from;
  const to = whole ? sentence.words.length - 1 : pick.to;
  const words = sentence.words.slice(from, to + 1);
  sentence.words.forEach((w, i) => w.el.classList.toggle("picked", !whole && i >= from && i <= to));
  $("missed-status").textContent = whole
    ? "Save the whole sentence, or tap the first and last words you missed."
    : words.map((w) => w.w).join(" ");

  const range = { s: words[0].s, e: words[words.length - 1].e };
  const play = textButton("Play", () => preview(range, state.rate));
  const slow = textButton("Slow", () => preview(range, 0.6));
  play.disabled = !state.timed;
  slow.disabled = !state.timed;
  const saved = isMissed(sentence, from, to);
  const save = textButton(saved ? "Saved" : whole ? "Save sentence" : `Save ${wordCount(words.length)}`, () => {
    addMissed(sentence, from, to);
    markMissed();
    closePanel();
    $("status").textContent = "Saved to Listening";
    syncMissed();
  }, "primary");
  save.disabled = saved;
  $("missed-actions").replaceChildren(play, slow, save);
}

/** 答え合わせで抜けた語を、続いているものは1つにまとめて記録するボタン。 */
function saveMissedButton(sentence, words) {
  const ranges = [];
  for (const word of [...words].sort((a, b) => a - b)) {
    const last = ranges[ranges.length - 1];
    if (last && word === last.to + 1) last.to = word;
    else ranges.push({ from: word, to: word });
  }
  const done = () => ranges.every(({ from, to }) => isMissed(sentence, from, to));
  const button = textButton(done() ? "Saved to Listening" : "Save missed parts", () => {
    ranges.forEach(({ from, to }) => addMissed(sentence, from, to));
    button.textContent = "Saved to Listening";
    button.disabled = true;
    markMissed();
    syncMissed();
  });
  button.disabled = done();
  return button;
}

// ---------- 一覧での再生 ----------

/** 記録した文を探す。教材を直して番号がずれていても、同じ英文なら見つける。 */
function findSentence(sentences, { sentence: id, en }) {
  const same = sentences.filter((s) => sentenceText(s) === en);
  return same.find((s) => s.id === id) || same[0] || null;
}

/** 記録の音声を用意する。開いている教材ならそれを使い、違えば前の音声を手放して読み込む。 */
async function missedSentences(item, token) {
  if (state.loaded === item.episode) return state.sentences;
  if (missed.source?.id === item.episode && clip.source === missed.source.url) {
    return missed.source.sentences;
  }
  showMessage("Loading the audio…");
  const find = () => home.episodes.find((e) => e.id === item.episode);
  if (!find()) await loadList();
  if (!find()) throw new Error("This lesson is no longer in the list");
  const { episode, blob } = await store.episode(find());
  if (token !== missed.token) return null; // 待つ間に別の記録を押したか、画面を離れた
  unloadEpisode();
  const url = URL.createObjectURL(blob);
  state.audioUrl = url; // 次の教材を開くときに、unloadEpisode が手放す
  clip.source = url;
  missed.source = { id: item.episode, url, sentences: toEpisode(episode).sentences };
  return missed.source.sentences;
}

async function playMissed(item, whole, rate) {
  const token = ++missed.token;
  clip.audio.pause();
  try {
    const sentences = await missedSentences(item, token);
    if (!sentences) return;
    showMessage("");
    const sentence = findSentence(sentences, item);
    const words = sentence?.words.slice(item.from, item.to + 1);
    const saved = whole ? { s: item.start, e: item.end } : { s: item.s, e: item.e };
    const now = !sentence ? saved
      : whole ? sentence : { s: words[0].s, e: words[words.length - 1].e };
    await playClip(now.s === null ? saved : now, rate);
  } catch (error) {
    if (token !== missed.token || error.name === "AbortError") return;
    // 読み込みに時間がかかると、スマホは自動での再生を許さない
    if (error.name === "NotAllowedError") showMessage("The audio is ready. Tap ▶ again.");
    else showError("Could not play", error);
  }
}

function leaveListening() {
  missed.token += 1;
  clip.audio.pause();
  syncMissed();
}

// ---------- 一覧 ----------

function missedText(item) {
  const box = element("div", "missed-text");
  const words = item.en.split(" ");
  const line = english("p");
  line.append(`${words.slice(0, item.from).join(" ")} `,
    element("mark", "", words.slice(item.from, item.to + 1).join(" ")),
    ` ${words.slice(item.to + 1).join(" ")}`);
  box.append(line);
  if (item.ja) box.append(element("p", "muted", item.ja));
  return box;
}

function missedRow(item) {
  const change = (changes) => {
    putMissed({ ...missed.items[item.id], ...changes });
    markMissed();
    renderListening();
    syncMissed();
  };
  const li = element("li");
  const open = missed.open.has(item.id);
  const whole = item.from === 0 && item.to === item.en.split(" ").length - 1;
  const play = textButton(PLAY_ICON, () => playMissed(item, false, state.rate), "row-play");
  play.setAttribute("aria-label", "Listen to the part you missed");
  const slow = textButton("Slow", () => playMissed(item, false, 0.6));
  const sentence = textButton("Sentence", () => playMissed(item, true, state.rate));
  for (const button of [play, slow, sentence]) button.disabled = item.s === null;

  const head = element("div", "missed-head");
  const info = element("div");
  const size = whole ? "Whole sentence" : wordCount(item.to - item.from + 1);
  info.append(element("strong", "", item.s === null ? size : `${size} · ${clock(item.s)}`),
    element("p", "muted", item.title));
  head.append(play, info);

  const actions = element("div", "actions");
  actions.append(slow, ...(whole ? [] : [sentence]),
    textButton(open ? "Hide text" : "Show text", () => {
      if (open) missed.open.delete(item.id);
      else missed.open.add(item.id);
      li.replaceWith(missedRow(item));
    }),
    textButton(item.done ? "Practice again" : "Got it", () => change({ done: !item.done }), "primary"));
  li.append(head, ...(open ? [missedText(item)] : []), actions);
  if (open) {
    const more = element("div", "actions");
    more.append(
      textButton("Open lesson", () => {
        state.goTo = item;
        location.hash = `#/play/${item.episode}`;
      }),
      textButton("Delete", () => {
        if (confirm("Delete this from your listening list?")) change({ deleted: true });
      })
    );
    li.append(more);
  }
  return li;
}

function renderListening() {
  const all = activeMissed();
  const done = all.filter((x) => x.done);
  const items = (missed.learned ? done : all.filter((x) => !x.done)).sort((a, b) => b.at - a.at);
  const show = (learned) => () => {
    Object.assign(missed, { learned, shown: PAGE_SIZE });
    renderListening();
  };
  $("listening-filter").hidden = !all.length;
  $("listening-filter").replaceChildren(
    chip(`To practice ${all.length - done.length}`, !missed.learned, show(false)),
    chip(`Learned ${done.length}`, missed.learned, show(true))
  );
  $("listening-status").textContent = missed.error
    ? `${missed.dirty.size} changes not saved to Drive yet. Will retry next time (${missed.error})`
    : "";
  $("listening").replaceChildren(...items.slice(0, missed.shown).map(missedRow));
  if (!items.length) {
    $("listening").append(element("li", "empty", missed.learned ? "Nothing here yet."
      : all.length ? "You have caught everything on your list."
        : "When you cannot catch something in a lesson, tap \"Missed\" under the sentence. It will appear here, sound first."));
  }
  $("listening-more").hidden = items.length <= missed.shown;
}

// ---------- 準備 ----------

function initMissed() {
  const saved = readLocal("missed", null);
  if (saved) {
    missed.items = saved.items;
    missed.dirty = new Set(saved.dirty);
  }
  $("listening-more").addEventListener("click", () => {
    missed.shown += PAGE_SIZE;
    renderListening();
  });
  window.addEventListener("online", syncMissed);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncMissed();
  });
}
