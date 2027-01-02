"use strict";
// Free talk。お題を用意して1問ずつ出す。録音とフィードバックは speak.js の仕組みを使う。

const TOPIC_MODES = { any: "Any topic", words: "Use my words" };
const TALK_LENGTHS = [60, 120, 180];
const REFILL = { any: 10, words: 1 };   // 残りがこの数以下になったら、裏で足す
const WORD_LIST = 15;                   // 単語のお題を作るときに渡す語の数
const KEEP_SEEN = 60;                   // 同じお題を避けるために覚えておく数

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

// any・words: まだ出していないお題。now: 今出しているお題。seen: 最近出したお題の文
const topics = { any: [], words: [], now: {}, seen: [], ...readLocal("topics", {}) };
const free = { mode: readLocal("topic-mode", "any"), filling: {}, message: "", error: "" };

const saveTopics = () => writeLocal("topics", topics);
const talkId = () => `free-${today().slice(0, 7)}`;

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
async function fillTopics(mode) {
  if (free.filling[mode] || LOCAL || !savedConnection()) return;
  const words = mode === "words"
    ? topicWords().map(({ phrase, meaning_ja }) => ({ phrase, meaning_ja })) : [];
  if (mode === "words" && words.length < 2) return;
  free.filling[mode] = true;
  try {
    const made = await store.talkTopics(words, topics.seen);
    const known = new Set([...topics.seen, ...topics[mode].map((t) => t.prompt)]);
    topics[mode].push(...made.filter((t) => validTopic(t) && !known.has(t.prompt)));
    free.error = "";
    saveTopics();
  } catch (error) {
    free.error = error.message;
  } finally {
    free.filling[mode] = false;
  }
}

/** アプリに入れてあるお題から、しばらく出していないものを選ぶ。 */
function spareTopic() {
  const fresh = SPARE_TOPICS.filter((t) => !topics.seen.includes(t.prompt));
  if (fresh.length) return fresh[Math.floor(Math.random() * fresh.length)];
  return [...SPARE_TOPICS].sort((a, b) => topics.seen.lastIndexOf(a.prompt) - topics.seen.lastIndexOf(b.prompt))[0];
}

/** Gemini なしで作る、単語のお題。 */
function spareWordTopic() {
  const cards = shuffle(topicWords()).slice(0, 3);
  return {
    type: "words",
    prompt: "Tell a short story from your work or life. Use all of these expressions.",
    prompt_ja: "仕事や生活での短い話をしてください。下の表現をすべて使いましょう。",
    hints: ["when and where", "what went wrong", "how it ended"],
    words: cards.map((c) => c.phrase),
  };
}

/** 次のお題を取り出す。用意が間に合わなければ、手元のお題で続ける。 */
function takeTopic(mode) {
  // 作った後に削除した語のお題は捨てる
  if (mode === "words") topics.words = topics.words.filter((t) => t.words?.length && t.words.every(isSaved));
  const topic = topics[mode].shift() || (mode === "words" ? spareWordTopic() : spareTopic());
  topics.now[mode] = topic;
  topics.seen = [...topics.seen.filter((p) => p !== topic.prompt), topic.prompt].slice(-KEEP_SEEN);
  saveTopics();
  if (topics[mode].length <= REFILL[mode]) fillTopics(mode);
  return topic;
}

// ---------- 画面 ----------

const toTask = (topic) => ({
  type: TASK_NAMES[topic.type] ? topic.type : "daily",
  prompt: topic.prompt,
  prompt_ja: topic.prompt_ja || "",
  hints: Array.isArray(topic.hints) ? topic.hints.slice(0, 3) : [],
  target_phrases: topic.words || [],
  seconds: prefs.talk,
});

/** お題を出す。next が true なら次のお題に進む。 */
async function showTopic(next = false) {
  const { mode } = free;
  speechSynthesis.cancel();
  clip.audio.pause();
  talk.index = 0;
  resetAnswer();
  if (mode === "words" && topicWords().length < 2) {
    talk.tasks = [];
    free.message = "Save at least two words or phrases first. Then you can practice using them here.";
    renderTalk();
    return;
  }
  const stale = mode === "words" && !topics.now.words?.words?.every(isSaved);
  if (next || stale || !topics.now[mode]) {
    // 最初の1回だけは、できるのを待つ。作れなければ手元のお題を出す
    if (!topics[mode].length && !topics.now[mode] && !LOCAL && savedConnection()) {
      talk.tasks = [];
      free.message = "Preparing topics…";
      renderTalk();
      await fillTopics(mode);
      if (!talk.free || free.mode !== mode || talk.tasks.length) return; // 待つ間に別の画面へ移った
    }
    takeTopic(mode);
  }
  talk.tasks = [toTask(topics.now[mode])];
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

/** 上に置く、お題の種類の切り替え。 */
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
  return [box];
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
    button.textContent = attempts.length ? "Show earlier month" : `Nothing in ${previous}. Look further back`;
  } catch (error) {
    button.textContent = `Could not load: ${error.message}`;
  } finally {
    button.disabled = false;
  }
});
