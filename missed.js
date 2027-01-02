"use strict";
// 文や語の並びの保存と、聞き取りの練習。
// 保存先は目的で選ぶ。Listening は音だけを聞き直す所(ここ)、Words は覚える所(vocab.js)。

// items: { ID: { id, episode, title, sentence, en, ja, from, to, text, s, e, start, end, at,
//               step, due, last, done, deleted, updated } }
// s・e は選んだ範囲、start・end は文全体の時刻。まず端末に保存し、後から Drive とそろえる
// step: 続けて聞き取れた回数、due: 次に出す日、last: 最後に練習した日(なければ、まだ練習していない)
const missed = {
  items: {}, dirty: new Set(), syncing: false, error: "",
  learned: false,     // 一覧で「Learned」を見ているか
  lesson: "",         // 一覧で選んでいる教材。空ならすべて
  shown: PAGE_SIZE,
  open: new Set(),    // 一覧で開いている記録
  text: new Set(),    // 英文を見せている記録
  source: null,       // 音を流している教材 { id, url, sentences }
  token: 0,
};

// 教材の画面で選んでいる範囲。from が null なら文全体
const pick = { index: null, from: null, to: null, busy: false, message: "" };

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
    if (!$("screen-home").hidden) renderHomeTop();
  }
}

// ---------- 教材からの保存 ----------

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
  Object.assign(pick, { index, from: null, to: null, busy: false, message: "" });
  showPanel("missed");
  renderPick();
  state.sentences[index].el.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function endPick() {
  if (pick.index === null) return;
  Object.assign(pick, { index: null, from: null, to: null, busy: false, message: "" });
  for (const el of document.querySelectorAll("#script .picked")) el.classList.remove("picked");
}

/** 1語目で始まり、2語目で終わりを決める。同じ語をもう一度押すと文全体に戻る。 */
function pickWord(word) {
  if (pick.busy) return;
  const { from, to } = pick;
  pick.message = "";
  if (from === null || from !== to) Object.assign(pick, { from: word, to: word });
  else if (word === from) Object.assign(pick, { from: null, to: null });
  else Object.assign(pick, { from: Math.min(from, word), to: Math.max(from, word) });
  renderPick();
}

function renderPick() {
  const sentence = state.sentences[pick.index];
  const last = sentence.words.length - 1;
  const from = pick.from ?? 0;
  const to = pick.from === null ? last : pick.to;
  const whole = from === 0 && to === last;
  const words = sentence.words.slice(from, to + 1);
  const hidden = isBlurred(sentence.el); // 隠している英文は、ここにも出さない
  sentence.words.forEach((w, i) =>
    w.el.classList.toggle("picked", pick.from !== null && i >= from && i <= to));
  $("missed-status").textContent = pick.message
    || (pick.busy ? "Looking up the meaning…"
      : pick.from !== null && !hidden ? words.map((w) => w.w).join(" ")
        : hidden ? "This saves the whole sentence. To choose a part, hold the sentence to show its text first."
          : "This saves the whole sentence. To save a part, tap its first and last words.");

  const range = { s: words[0].s, e: words[words.length - 1].e };
  const play = textButton("Play", () => preview(range, state.rate));
  const slow = textButton("Slow", () => preview(range, prefs.slow));
  play.disabled = !state.timed;
  slow.disabled = !state.timed;

  const heard = isMissed(sentence, from, to);
  const listening = textButton(heard ? "✓ Listening" : "+ Listening", () => {
    addMissed(sentence, from, to);
    markMissed();
    syncMissed();
    renderPick();
  }, "primary");
  listening.title = "Practice catching it by ear";
  listening.disabled = heard;

  const known = isSaved(pickedPhrase(sentence, from, to, whole).phrase);
  const memorize = textButton(known ? "✓ Words" : "+ Words", () => savePhrase(sentence, from, to, whole), "primary");
  memorize.title = "Memorize it";
  memorize.disabled = known || pick.busy;
  $("missed-actions").replaceChildren(play, slow, listening, memorize);
}

/** 選んだ範囲を単語帳に入れるときの語句。教材に解説があれば、それを使う。 */
function pickedPhrase(sentence, from, to, whole) {
  const words = sentence.words.slice(from, to + 1);
  const text = words.map((w) => w.w).join(" ");
  if (whole) return { phrase: text, type: "sentence" };
  const { note } = words[0];
  const size = note ? sentence.words.filter((w) => w.note === note).length : 0;
  const same = note && words.every((w) => w.note === note) && size === words.length;
  return same || (note && words.length === 1) ? note : { phrase: bareWord(text) };
}

/** 覚えるために単語帳へ入れる。文全体は教材の訳を使い、範囲の意味は Gemini に作ってもらう。 */
async function savePhrase(sentence, from, to, whole) {
  const text = sentenceText(sentence);
  const chosen = { from: pick.from, to: pick.to };
  const here = () => state.sentences[pick.index] === sentence
    && pick.from === chosen.from && pick.to === chosen.to;
  let item = pickedPhrase(sentence, from, to, whole);
  const { phrase } = item;
  if (whole) item = { ...item, meaning_ja: sentence.ja || sentence.lineJa || "", usage_ja: "", example: "" };
  if (!item.meaning_ja) {
    Object.assign(pick, { busy: true, message: "" });
    renderPick();
    try {
      const made = await store.explain(phrase, text);
      if (from === to && !whole) {
        linkPhrase(made, [sentence.words]);
        sentence.words[from].note ??= made;
        item = made;
      } else {
        item = { ...made, ...item, meaning_ja: made.meaning_ja }; // 語句は選んだとおりに残す
      }
    } catch (error) {
      if (here()) {
        Object.assign(pick, { busy: false, message: `Could not look it up: ${error.message}` });
        renderPick();
      }
      return;
    }
  }
  if (!isSaved(item.phrase)) addCard(item, whole ? "" : text, item.surface || phrase);
  refreshAddButtons();
  if (here()) {
    Object.assign(pick, { busy: false, message: `Saved to Words: ${item.meaning_ja}` });
    renderPick();
  }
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

// ---------- 記録の再生 ----------

/** 記録した文を探す。教材を直して番号がずれていても、同じ英文なら見つける。 */
function findSentence(sentences, { sentence: id, en }) {
  const same = sentences.find((s) => s.id === id);
  if (same && sentenceText(same) === en) return same;
  return sentences.find((s) => sentenceText(s) === en) || null;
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
    if (error.name === "NotAllowedError") showMessage("The audio is ready. Tap Play again.");
    else showError("Could not play", error);
  }
}

/** 一覧や練習の画面を離れるとき。 */
function leaveListening() {
  missed.token += 1;
  clip.audio.pause();
  syncMissed();
}

// ---------- 今日の練習 ----------

// たくさんたまっても負担にならないよう、1日に出す数を決めておき、残りは後の日に回す
const GAPS = [3, 14];       // 聞き取れた後、次に出すまでの日数。最後まで聞き取れたら Learned へ
const REVIEW_SHARE = 0.7;   // 前に練習したものが占める割合の上限。新しい記録も必ず混ぜる

const sentenceKey = (item) => `${item.episode}:${item.sentence}`;

/** 次に練習する記録を選ぶ。同じ文は1日に1件だけで、教材ごとにまとめて並べる。 */
function chooseClips(count) {
  const all = activeMissed();
  const date = today();
  const used = new Set(all.filter((x) => x.last === date).map(sentenceKey));
  const waiting = all.filter((x) => !x.done && x.s !== null && x.last !== date);
  const due = waiting.filter((x) => x.last && x.due <= date).sort((a, b) => a.due.localeCompare(b.due));
  const fresh = waiting.filter((x) => !x.last).sort((a, b) => b.at - a.at);
  const chosen = [];
  const take = (list, limit) => {
    for (const item of list) {
      if (chosen.length >= limit) return;
      if (used.has(sentenceKey(item))) continue;
      used.add(sentenceKey(item));
      chosen.push(item);
    }
  };
  take(due, Math.ceil(count * REVIEW_SHARE));
  take(fresh, count);
  take(due, count);
  const lessons = [...new Set(chosen.map((x) => x.episode))];
  return lessons.flatMap((id) => chosen.filter((x) => x.episode === id));
}

const practicedToday = () => activeMissed().filter((x) => x.last === today()).length;
const todayClips = () => chooseClips(Math.max(0, prefs.daily - practicedToday()));

const drill = { queue: [], open: false, failed: new Set() };

/** more は、今日の分が終わった後の追加。 */
function startDrill(more) {
  Object.assign(drill, {
    queue: (more ? chooseClips(prefs.daily) : todayClips()).map((x) => x.id),
    open: false,
    failed: new Set(),
  });
  renderDrill();
  playDrill();
}

const drillItem = () => missed.items[drill.queue[0]];

function playDrill(whole = false, rate = state.rate) {
  if (drillItem()) playMissed(drillItem(), whole, rate);
}

function renderDrill() {
  const box = $("drill");
  const item = drillItem();
  if (!item) {
    const more = chooseClips(prefs.daily).length;
    $("drill-title").textContent = "Listening";
    box.replaceChildren(
      element("p", "empty", practicedToday() ? "Done for today." : "Nothing to practice right now."),
      ...(more ? [textButton(`${more} more`, () => startDrill(true), "wide")] : []),
      textButton("Back to Listening", () => location.replace("#/listening"), "primary wide"));
    return;
  }
  $("drill-title").textContent = `Listening · ${drill.queue.length} left`;
  const whole = isWhole(item);
  const ja = prefs.ja && item.ja;
  const top = element("div", "drill-top");
  top.append(element("span", "muted", whole ? "Catch the whole sentence" : `Catch ${missedSize(item)}`),
    jaChip(renderDrill));
  const play = element("div", "actions");
  play.append(textButton("Play", () => playDrill()),
    textButton("Slow", () => playDrill(false, prefs.slow)),
    ...(whole ? [] : [textButton("Sentence", () => playDrill(true))]),
    textButton(drill.open ? "Hide text" : "Show text", () => {
      drill.open = !drill.open;
      renderDrill();
    }));
  const grades = element("div", "grades two");
  const next = item.step >= GAPS.length ? "learned" : intervalLabel(GAPS[item.step || 0]);
  for (const [got, label, when] of [[false, "Not yet", "tomorrow"], [true, "Got it", next]]) {
    const button = textButton(label, () => gradeDrill(got));
    button.append(element("small", "", drill.failed.has(item.id) ? "tomorrow" : when));
    grades.append(button);
  }
  box.replaceChildren(top,
    ...(ja ? [element("p", "question", item.ja)] : []),
    element("p", "muted", `${item.title} · ${clock(item.s)}`),
    play, ...(drill.open ? [missedText(item, !ja)] : []), grades);
}

/** 聞き取れなかったものは、最後にもう一度だけ出し、翌日にも出す。 */
function gradeDrill(got) {
  const item = drillItem();
  drill.queue.shift();
  if (!drill.failed.has(item.id)) {
    const step = got ? (item.step || 0) + 1 : 0;
    const done = step > GAPS.length;
    putMissed({
      ...item, step, done, last: today(), due: addDays(today(), got ? GAPS[step - 1] || 0 : 1),
    });
    addActivity("clips", 1);
    if (!got) {
      drill.failed.add(item.id);
      drill.queue.push(item.id);
    }
  }
  drill.open = false;
  clip.audio.pause();
  missed.token += 1;
  renderDrill();
  playDrill();
}

// ---------- 一覧 ----------

const isWhole = (item) => item.from === 0 && item.to === item.en.split(" ").length - 1;
const missedSize = (item) => (isWhole(item) ? "Whole sentence" : wordCount(item.to - item.from + 1));

function jaChip(render) {
  return chip(prefs.ja ? "Japanese on" : "Japanese off", prefs.ja, () => {
    setPref("ja", !prefs.ja);
    render();
  });
}

function missedText(item, withJa) {
  const box = element("div", "missed-text");
  const words = item.en.split(" ");
  const line = english("p");
  line.append(`${words.slice(0, item.from).join(" ")} `,
    element("mark", "", words.slice(item.from, item.to + 1).join(" ")),
    ` ${words.slice(item.to + 1).join(" ")}`);
  box.append(line);
  if (withJa && item.ja) box.append(element("p", "muted", item.ja));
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
  const flip = (set) => () => {
    if (!set.delete(item.id)) set.add(item.id);
    li.replaceWith(missedRow(item));
  };
  const open = missed.open.has(item.id);
  const ja = prefs.ja && item.ja;
  const play = textButton(PLAY_ICON, () => playMissed(item, false, state.rate), "row-play");
  play.setAttribute("aria-label", "Listen to the part you saved");
  const title = textButton("", flip(missed.open), "missed-title");
  title.setAttribute("aria-expanded", String(open));
  const time = item.s === null ? "" : clock(item.s);
  title.append(element("span", "", ja || [missedSize(item), time].filter(Boolean).join(" · ")),
    element("span", "muted", [...(ja ? [missedSize(item), time] : []), item.title].filter(Boolean).join(" · ")));
  const head = element("div", "missed-head");
  head.append(play, title);
  li.append(head);
  if (!open) {
    play.disabled = item.s === null;
    return li;
  }

  const text = missed.text.has(item.id);
  const slow = textButton("Slow", () => playMissed(item, false, prefs.slow));
  const sentence = textButton("Sentence", () => playMissed(item, true, state.rate));
  for (const button of [play, slow, sentence]) button.disabled = item.s === null;
  const actions = element("div", "actions");
  actions.append(slow, ...(isWhole(item) ? [] : [sentence]),
    textButton(text ? "Hide text" : "Show text", flip(missed.text)),
    textButton(item.done ? "Practice again" : "Got it", () => change(item.done
      ? { done: false, step: 0, due: null, last: null } : { done: true })),
    textButton("Open lesson", () => {
      state.goTo = item;
      location.hash = `#/play/${item.episode}`;
    }),
    textButton("Delete", () => {
      if (confirm("Delete this from your listening list?")) change({ deleted: true });
    }));
  li.append(...(text ? [missedText(item, !ja)] : []), actions);
  return li;
}

/** 上に置く、今日の練習の案内。 */
function renderListeningTop() {
  const box = $("listening-top");
  const count = todayClips().length;
  const more = count ? 0 : chooseClips(prefs.daily).length;
  const practiced = practicedToday();
  box.hidden = !count && !more && !practiced;
  if (count) {
    box.replaceChildren(textButton(`Start · ${count} today`, () => { location.hash = "#/drill"; }, "primary wide"),
      element("p", "hint", "Only a few a day. The rest will wait, so you can save as many as you like."));
  } else {
    box.replaceChildren(element("strong", "number", practiced ? "Done for today" : "Ready when you are"),
      ...(more ? [textButton(`${more} more`, () => { location.hash = "#/drill/more"; }, "wide")] : []));
  }
}

function renderListening() {
  renderListeningTop();
  const all = activeMissed();
  const lessons = new Map(all.map((x) => [x.episode, x.title]));
  if (!lessons.has(missed.lesson)) missed.lesson = "";
  const items = all
    .filter((x) => Boolean(x.done) === missed.learned && (!missed.lesson || x.episode === missed.lesson))
    .sort((a, b) => b.at - a.at);
  const show = (learned) => () => {
    Object.assign(missed, { learned, shown: PAGE_SIZE });
    renderListening();
  };
  $("listening-filter").hidden = !all.length;
  $("listening-filter").replaceChildren(
    chip("To practice", !missed.learned, show(false)),
    chip(`Learned ${all.filter((x) => x.done).length}`, missed.learned, show(true)),
    jaChip(renderListening)
  );
  $("listening-lesson").hidden = lessons.size < 2;
  $("listening-lesson").replaceChildren(...[["", "All lessons"], ...lessons].map(([id, title]) => {
    const choice = element("option", "", title);
    choice.value = id;
    return choice;
  }));
  $("listening-lesson").value = missed.lesson;
  $("listening-status").textContent = missed.error
    ? `${missed.dirty.size} changes not saved to Drive yet. Will retry next time (${missed.error})`
    : "";
  $("listening").replaceChildren(...items.slice(0, missed.shown).map(missedRow));
  if (!items.length) {
    $("listening").append(element("li", "empty", missed.learned ? "Nothing here yet."
      : all.length ? "Nothing left to practice here."
        : "When you cannot catch something in a lesson, tap the bookmark under the sentence and choose \"+ Listening\"."));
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
  $("listening-lesson").addEventListener("change", (event) => {
    Object.assign(missed, { lesson: event.target.value, shown: PAGE_SIZE });
    renderListening();
  });
  window.addEventListener("online", syncMissed);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncMissed();
  });
}
