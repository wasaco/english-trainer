"use strict";
// Free talk。お題を用意して1問ずつ出す。録音とフィードバックは speak.js の仕組みを使う。
// 出したお題も作ったお題もすべて残し、一覧(#/topics)からいつでもやり直せる。

const TOPIC_MODES = { any: "Any topic", words: "Use my words" };
const TOPIC_STATES = { all: "All", open: "Not tried", done: "Done" };
const TALK_LENGTHS = [60, 120, 180];
const REFILL = { any: 10, words: 1 };   // 残りがこの数以下になったら、裏で足す
const WORD_LIST = 15;                   // 単語のお題を作るときに渡す語の数
const RECENT_TOPICS = 60;               // 似たお題を避けるために Gemini に渡す数

// 電波がないときや、Gemini が混んでいるときのお題
const SPARE_TOPICS = [
  ["daily", "What did you do last weekend, and what was the best part?", "先週末は何をしましたか。いちばん良かったことは?", ["where you went", "who you were with", "what you would do again"]],
  ["daily", "Describe a place near your home that you like.", "家の近くで好きな場所を説明してください。", ["what it looks like", "when you go there", "who would enjoy it"]],
  ["daily", "What do you usually eat when you are very busy?", "とても忙しいときは、ふだん何を食べますか。", ["your usual choice", "why it works", "what you wish you ate"]],
  ["work", "How do you start your workday, and why does it work for you?", "1日の仕事をどう始めますか。なぜそれが合っているのですか。", ["first task", "tools you open", "what slows you down"]],
  ["work", "Tell me about a small mistake at work that taught you something.", "仕事での小さな失敗で、学びになったことを話してください。", ["what happened", "how you fixed it", "what changed after"]],
  ["work", "What makes a meeting useful for you?", "どんな会議なら役に立つと感じますか。", ["before the meeting", "who speaks", "what happens after"]],
  ["opinion", "Should people work from home or in the office? Choose one.", "在宅勤務と出社、どちらがよいですか。1つ選んでください。", ["focus", "teamwork", "one exception"]],
  ["opinion", "Is it better to be fast or careful when you try a new idea?", "新しいアイデアを試すとき、速さと慎重さのどちらが大切ですか。", ["a time speed helped", "the risk", "how to balance them"]],
  ["opinion", "Do games help people learn? Say why.", "ゲームは学びに役立ちますか。理由も話してください。", ["one good example", "what games cannot teach", "your own experience"]],
  ["explain", "Explain your favorite game to someone who has never played games.", "ゲームをしたことがない人に、好きなゲームを説明してください。", ["the goal", "what your hands do", "why it is fun"]],
  ["explain", "Explain how you learn a new tool or skill.", "新しい道具や技能をどう身につけるか、説明してください。", ["the first step", "when you get stuck", "how you remember it"]],
  ["explain", "Explain a Japanese custom that often surprises visitors.", "旅行者がよく驚く日本の習慣を説明してください。", ["what people do", "where it comes from", "advice for visitors"]],
  ["whatif", "What if you had one extra hour every day? How would you use it?", "毎日あと1時間あったら、どう使いますか。", ["for yourself", "for other people", "what you would not do"]],
  ["whatif", "What if you could work in another country for a year?", "1年間、別の国で働けるとしたら?", ["which country", "what you would miss", "what you would bring back"]],
  ["whatif", "What if your team had no meetings for a month?", "もし1か月、チームの会議がなかったら?", ["what gets better", "what gets lost", "how you would share news"]],
].map(([type, prompt, prompt_ja, hints]) => ({ type, prompt, prompt_ja, hints }));

// items: { ID: { id, mode, type, prompt, prompt_ja, hints, words, at, seen, done, updated, deleted } }
// at: 作った時刻、seen: 最後に出した時刻(まだなら 0)、done: 話した回数
// now: 今出しているお題のID(この端末の中だけ)。お題は端末に保存し、後から Drive とそろえる
const topics = { items: {}, dirty: new Set(), now: {}, syncing: null, error: "" };
const free = { mode: readLocal("topic-mode", "any"), filling: {}, message: "" };
const topicList = { state: "all", query: "", shown: PAGE_SIZE };

const talkId = () => `free-${today().slice(0, 7)}`;

// ---------- お題の保存 ----------

/** 同じ文でも、使う語句が違えば別のお題とする。 */
const topicId = (prompt, words) => cardId([prompt, ...(words || [])].join(" | "));
const savedTopics = () => Object.values(topics.items).filter((t) => !t.deleted);

function savedTopic(id) {
  const topic = topics.items[id];
  return topic && !topic.deleted ? topic : null;
}

const currentTopic = (mode) => savedTopic(topics.now[mode]);

/** まだ出していないお題。作った後に削除した語のお題は、自動では出さない。 */
const unseenTopics = (mode) => savedTopics()
  .filter((t) => t.mode === mode && !t.seen && (mode === "any" || t.words.every(isSaved)))
  .sort((a, b) => a.at - b.at);

const newTopic = (topic, mode) => ({
  id: topicId(topic.prompt, topic.words),
  mode,
  type: topic.type || "",
  prompt: topic.prompt,
  prompt_ja: topic.prompt_ja || "",
  hints: Array.isArray(topic.hints) ? topic.hints.slice(0, 3) : [],
  words: topic.words || [],
  at: Date.now(), seen: 0, done: 0,
});

function saveTopics() {
  writeLocal("topics", { items: topics.items, dirty: [...topics.dirty], now: topics.now });
}

function putTopics(list) {
  for (const topic of list) {
    const previous = topics.items[topic.id]?.updated || 0;
    topics.items[topic.id] = { ...topic, updated: Math.max(Date.now(), previous + 1) };
    topics.dirty.add(topic.id);
  }
  saveTopics();
}

/** 聞き取りの記録と同じく、更新時刻が新しい方を残して Drive とそろえる。 */
function syncTopics() {
  if (!LOCAL && !savedConnection()) return Promise.resolve();
  topics.syncing ||= exchangeTopics().finally(() => {
    topics.syncing = null;
    if (!$("screen-topics").hidden) renderTopics();
  });
  return topics.syncing;
}

async function exchangeTopics() {
  const sent = [...topics.dirty].map((id) => topics.items[id]);
  try {
    const items = await store.syncTopics(sent);
    for (const topic of sent) {
      if (topics.items[topic.id].updated === topic.updated) topics.dirty.delete(topic.id);
    }
    for (const topic of items) {
      const mine = topics.items[topic.id];
      if (!mine || topic.updated > mine.updated) {
        topics.items[topic.id] = topic;
        topics.dirty.delete(topic.id);
      }
    }
    topics.error = "";
    saveTopics();
  } catch (error) {
    topics.error = error.message;
  }
}

/** 話し終えたお題の回数を増やす。 */
function countTopic(task) {
  const id = topicId(task.prompt, task.target_phrases);
  const topic = savedTopic(id) || newTopic({ ...task, words: task.target_phrases }, free.mode);
  putTopics([{ ...topic, seen: Date.now(), done: topic.done + 1 }]);
  syncTopics();
}

/** フィードバックの質問も、お題として残す。 */
function keepFollowUp(task) {
  const topic = savedTopic(topicId(task.prompt)) || newTopic(task, "any");
  putTopics([{ ...topic, seen: Date.now() }]);
}

/** 話した記録にあるのに一覧にないお題を足す。先に Drive とそろえ、中身のあるお題を上書きしない。 */
async function restoreTopics(attempts) {
  await syncTopics();
  if (topics.error) return;
  const found = new Map();
  for (const { kind, prompt, targets, at } of attempts) {
    if (kind !== "answer" || !prompt) continue;
    const id = topicId(prompt, targets);
    const entry = found.get(id) || { prompt, words: targets || [], count: 0 };
    found.set(id, Object.assign(entry, { count: entry.count + 1, last: at }));
  }
  const changed = [];
  for (const [id, { prompt, words, count, last }] of found) {
    if (topics.items[id]?.deleted || topics.items[id]?.done) continue;
    const topic = topics.items[id]
      || { ...newTopic({ prompt, words, type: words.length ? "words" : "" }, words.length ? "words" : "any"), at: last };
    changed.push({ ...topic, seen: Math.max(topic.seen, last), done: count });
  }
  if (!changed.length) return;
  putTopics(changed);
  syncTopics();
}

/** 端末の記録を読み込む。版10の形(まだのお題の配列と、出したお題の文)は、1件ずつの記録に直す。 */
function initTopics() {
  const saved = readLocal("topics", null);
  if (saved?.items) {
    Object.assign(topics, { items: saved.items, dirty: new Set(saved.dirty), now: saved.now });
  } else if (saved) {
    const start = Date.now() - 1000;
    // updated を小さくして、別の端末が先に保存した記録には負けるようにする
    const add = (topic, mode, seen, i) => {
      const item = { ...newTopic(topic, mode), at: start + i, seen, updated: 1 };
      topics.items[item.id] = item;
      topics.dirty.add(item.id);
      return item.id;
    };
    (saved.seen || []).forEach((prompt, i) => {
      // 単語のお題の予備は、使う語句が残っていないので移せない
      if (prompt === SPARE_WORD_TOPIC.prompt) return;
      add(SPARE_TOPICS.find((t) => t.prompt === prompt) || { prompt }, "any", start + i, i);
    });
    for (const mode of Object.keys(TOPIC_MODES)) {
      const now = saved.now?.[mode];
      if (validTopic(now)) {
        delete topics.items[topicId(now.prompt)]; // 文だけの記録と入れ替える
        topics.dirty.delete(topicId(now.prompt));
        topics.now[mode] = add(now, mode, start + 100, 100);
      }
      (saved[mode] || []).filter(validTopic).forEach((t, i) => add(t, mode, 0, i));
    }
    saveTopics();
  }
  window.addEventListener("online", syncTopics);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") syncTopics();
  });
}

// ---------- お題の用意 ----------

/** お題に使う語句。復習日が来た語と、最近さわった語を混ぜる。文は長いので使わない。 */
function topicWords() {
  const usable = (cards) => cards.filter((c) => cardType(c) !== "sentence");
  const recent = [...activeCards()].sort((a, b) => b.updated - a.updated);
  const due = usable(dueCards()).slice(0, 10);
  const more = usable(recent).filter((c) => !due.includes(c));
  return [...due, ...more].slice(0, WORD_LIST);
}

const validTopic = (t) => t && typeof t.prompt === "string" && t.prompt.trim();

/** お題を裏で作って足す。失敗したら、次にお題を出すときにもう一度試す。 */
function fillTopics(mode) {
  if (LOCAL || !savedConnection()) return Promise.resolve();
  free.filling[mode] ||= makeTopics(mode).finally(() => { free.filling[mode] = null; });
  return free.filling[mode];
}

async function makeTopics(mode) {
  const words = mode === "words"
    ? topicWords().map(({ phrase, meaning_ja }) => ({ phrase, meaning_ja })) : [];
  if (mode === "words" && words.length < 2) return;
  const recent = Object.values(topics.items)
    .filter((t) => t.prompt)
    .sort((a, b) => Math.max(b.seen, b.at) - Math.max(a.seen, a.at))
    .slice(0, RECENT_TOPICS)
    .map((t) => t.prompt.slice(0, 300));
  try {
    const made = (await store.talkTopics(words, recent)).filter(validTopic)
      .map((t, i) => ({ ...newTopic(t, mode), at: Date.now() + i })) // 混ぜた順のまま出す
      .filter((t) => !topics.items[t.id]);
    putTopics(made);
    syncTopics();
  } catch (error) {
    console.warn(error); // 手元のお題で続けられる
  }
}

/** アプリに入れてあるお題から、しばらく出していないものを選ぶ。 */
function spareTopic() {
  const kept = SPARE_TOPICS.filter((t) => !topics.items[topicId(t.prompt)]?.deleted);
  const seen = (t) => topics.items[topicId(t.prompt)]?.seen || 0;
  return shuffle(kept.length ? kept : [...SPARE_TOPICS]).sort((a, b) => seen(a) - seen(b))[0];
}

/** Gemini なしで作る、単語のお題。 */
const SPARE_WORD_TOPIC = {
  type: "words",
  prompt: "Tell a short story from your work or life. Use all of these expressions.",
  prompt_ja: "仕事や生活での短い話をしてください。下の表現をすべて使いましょう。",
  hints: ["when and where", "what went wrong", "how it ended"],
};
const spareWordTopic = () =>
  ({ ...SPARE_WORD_TOPIC, words: shuffle(topicWords()).slice(0, 3).map((c) => c.phrase) });

/** 次のお題を選ぶ。用意が間に合わなければ、手元のお題で続ける。 */
function takeTopic(mode) {
  let [topic] = unseenTopics(mode);
  if (!topic) {
    const spare = newTopic(mode === "words" ? spareWordTopic() : spareTopic(), mode);
    topic = savedTopic(spare.id) || spare;
  }
  setTopic(topic, mode);
  if (unseenTopics(mode).length <= REFILL[mode]) fillTopics(mode);
}

/** 今のお題にする。 */
function setTopic(topic, mode) {
  topics.now[mode] = topic.id;
  putTopics([{ ...topic, seen: Date.now() }]);
}

// ---------- 画面 ----------

const toTask = (topic) => ({
  type: topic.type,
  prompt: topic.prompt,
  prompt_ja: topic.prompt_ja,
  hints: topic.hints,
  target_phrases: topic.words,
  seconds: prefs.talk,
});

/** お題を出す。next が true なら次のお題に進む。 */
async function showTopic(next = false) {
  const { mode } = free;
  const showNote = (text) => {
    talk.tasks = [];
    free.message = text;
    renderTalk();
  };
  speechSynthesis.cancel();
  clip.audio.pause();
  talk.index = 0;
  resetAnswer();
  if (next || !currentTopic(mode)) {
    if (mode === "words" && topicWords().length < 2) {
      showNote("Save at least two words or phrases first. Then you can practice using them here.");
      return;
    }
    // 最初の1回だけは、できるのを待つ。別の端末で作ったお題があれば、それを使う
    if (!currentTopic(mode) && !unseenTopics(mode).length && !LOCAL && savedConnection()) {
      showNote("Preparing topics…");
      await syncTopics();
      if (!unseenTopics(mode).length) await fillTopics(mode);
      if (!talk.free || free.mode !== mode || talk.tasks.length) return; // 待つ間に別の画面へ移った
    }
    takeTopic(mode);
  }
  talk.tasks = [toTask(currentTopic(mode))];
  renderTalk();
  if (next) window.scrollTo(0, 0);
}

function openFreeTalk() {
  if (talk.free && talk.episodeId === talkId()) {
    renderTalk(); // 送信中や結果の表示中に離れて、戻ってきたとき
    return;
  }
  talk.oldest = null; // 表示しているいちばん古い月。null なら今月だけ
  $("free-earlier").textContent = "Show earlier month";
  openTalk(talkId(), [], true);
  showTopic();
}

/** 選んだお題をもう一度出す。一覧と、話した記録から使う。 */
function retryTopic(topic) {
  if (talk.free && ["starting", "prepare", "record", "sending"].includes(talk.phase)) {
    showMessage("Your current answer is not finished yet. Try again in a moment.");
    return;
  }
  const unsaved = talk.free && talk.phase === "review" && !talk.saved;
  if (unsaved && !confirm("Discard your unsaved recording?")) return;
  showMessage("");
  free.mode = topic.mode;
  writeLocal("topic-mode", topic.mode);
  setTopic(topic, topic.mode);
  if (talk.free && talk.episodeId === talkId()) showTopic();
  if (screenNow.name === "talk") window.scrollTo(0, 0);
  else location.hash = "#/talk";
}

/** 話した記録に置く「もう一度」のボタン。 */
const retryButton = ({ prompt, targets }) => textButton("Try this topic again", () => {
  const words = targets || [];
  retryTopic(savedTopic(topicId(prompt, words))
    || newTopic({ prompt, words, type: words.length ? "words" : "" }, words.length ? "words" : "any"));
});

/** 上に置く、お題の種類の切り替えと、一覧への入り口。 */
function freeModes(busy) {
  const box = element("div", "segmented switch");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Topics");
  for (const [mode, label] of Object.entries(TOPIC_MODES)) {
    const button = textButton(label, () => {
      if (mode === free.mode) return;
      free.mode = mode;
      writeLocal("topic-mode", mode);
      showTopic();
    });
    button.setAttribute("aria-pressed", String(mode === free.mode));
    button.disabled = busy;
    box.append(button);
  }
  const count = savedTopics().length;
  if (busy || !count) return [box];
  const link = element("a", "topics-link", `All topics (${count})`);
  link.href = "#/topics";
  return [box, link];
}

/** 話す切り口。押すまで出さない。開いたかどうかは、お題ごとに覚える。 */
function hintView(task) {
  const list = () => {
    const ul = element("ul", "plain-list hints");
    ul.append(...task.hints.map((hint) => english("li", "", hint)));
    return ul;
  };
  if (task.hinted) return list();
  const button = textButton("Hint", () => {
    task.hinted = true;
    button.replaceWith(list());
  });
  return button;
}

function lengthPicker(task) {
  const box = element("div", "segmented lengths");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Length");
  for (const seconds of TALK_LENGTHS) {
    const button = textButton(`${seconds / 60} min`, () => {
      setPref("talk", seconds);
      task.seconds = seconds;
      renderTalk();
    });
    button.setAttribute("aria-pressed", String(seconds === task.seconds));
    box.append(button);
  }
  return box;
}

/** 前の月の記録を足して表示する。 */
$("free-earlier").addEventListener("click", async () => {
  const button = $("free-earlier");
  const [year, month] = (talk.oldest || talkId().slice(5)).split("-").map(Number);
  const previous = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
  button.disabled = true;
  try {
    const attempts = await store.getSpeaking(`free-${previous}`);
    if (!talk.free) return;
    talk.oldest = previous;
    talk.attempts = [...attempts, ...talk.attempts];
    renderAttempts();
    restoreTopics(attempts);
    button.textContent = attempts.length ? "Show earlier month" : `Nothing in ${previous}. Look further back`;
  } catch (error) {
    button.textContent = `Could not load: ${error.message}`;
  } finally {
    button.disabled = false;
  }
});

// ---------- お題の一覧 ----------

function topicMatches(topic) {
  const text = [topic.prompt, topic.prompt_ja, TASK_NAMES[topic.type], ...topic.words].join(" ").toLowerCase();
  return (topicList.state === "all" || (topicList.state === "done") === topic.done > 0)
    && topicList.query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

function topicRow(topic) {
  const li = element("li", "topic-row");
  const open = textButton("", () => retryTopic(topic), "topic-open");
  const date = topic.seen
    && new Date(topic.seen).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const info = [
    TASK_NAMES[topic.type], topic.done ? `Done ${topic.done}×` : "Not tried", date,
  ].filter(Boolean).join(" · ");
  open.append(english("strong", "", topic.prompt));
  if (topic.prompt_ja) open.append(element("span", "muted", topic.prompt_ja));
  if (topic.words.length) open.append(english("span", "topic-words", topic.words.join(", ")));
  open.append(element("span", "badge", info));
  const remove = textButton("×", () => {
    if (!confirm("Delete this topic from the list? Your recordings stay.")) return;
    // 消したことだけを残し、別の端末から戻ってこないようにする
    putTopics([{ id: topic.id, deleted: true }]);
    renderTopics();
  }, "icon topic-delete");
  remove.setAttribute("aria-label", "Delete topic");
  li.append(open, remove);
  return li;
}

/** 最近出したお題から順に並べる。まだ出していないお題は後ろに置く。 */
function renderTopics() {
  const all = savedTopics().sort((a, b) => b.seen - a.seen || a.at - b.at);
  const found = all.filter(topicMatches);
  $("topic-status").textContent = topics.error
    ? `Kept on this device only for now. Could not sync with Drive: ${topics.error}` : "";
  $("topic-search").hidden = all.length < SEARCH_FROM && !topicList.query;
  $("topic-states").replaceChildren(...Object.entries(TOPIC_STATES).map(([key, label]) =>
    chip(label, topicList.state === key, () => {
      Object.assign(topicList, { state: key, shown: PAGE_SIZE });
      renderTopics();
    })));
  $("topic-list").replaceChildren(...found.slice(0, topicList.shown).map(topicRow));
  if (!found.length) {
    $("topic-list").append(element("li", "empty", all.length
      ? "No topics match." : "No topics yet. Open Talk to get your first one."));
  }
  $("topic-more").hidden = found.length <= topicList.shown;
}

$("topic-search").addEventListener("input", (event) => {
  Object.assign(topicList, { query: event.target.value.trim(), shown: PAGE_SIZE });
  renderTopics();
});
$("topic-more").addEventListener("click", () => {
  topicList.shown += PAGE_SIZE;
  renderTopics();
});
