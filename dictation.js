"use strict";
// ディクテーション。「No text」で「Dictate」を押すと、今いる文の下に入力欄を出し、答え合わせをする。

const KEEP_ATTEMPTS = 5;  // 1文につき残す回答の数(gas/Code.gs とそろえる)
const SEND_EVERY = 5;     // 回答がこの数たまるごとに保存先へ送る

// records: { 文のID: [{ text, en, correct, total, at }] } 古い順
// unsent: まだ保存先に届いていない回答。端末に控えておく
const dictation = {
  episodeId: null, records: {}, open: false, box: null, drafts: new Map(), error: "",
  unsent: readLocal("dictation-unsent", []),
};

// ---------- 答え合わせ ----------

const CONTRACTIONS = {
  "can't": ["can", "not"], cannot: ["can", "not"], "won't": ["will", "not"],
  "shan't": ["shall", "not"], "let's": ["let", "us"],
};
const ENDINGS = { "n't": "not", "'m": "am", "'re": "are", "'ve": "have", "'ll": "will" };
// 's は is / has、'd は would / had のどれにもなる
const LOOSE = { "'s": ["is", "has"], "'d": ["would", "had"] };

/** 1語を、比べるための単位に分ける。大文字・句読点・短縮形・英米のつづりの違いをそろえる。 */
function wordUnits(text) {
  const clean = text.toLowerCase().replace(/[‘’]/g, "'").replace(/%/g, " percent ");
  return clean.split(/[\s\-–—/]+/).flatMap((part) => {
    const word = part.replace(/[^\p{L}\p{N}'.]/gu, "").replace(/^['.]+|['.]+$/g, "");
    if (!word) return [];
    if (CONTRACTIONS[word]) return CONTRACTIONS[word];
    const ending = Object.keys({ ...ENDINGS, ...LOOSE })
      .find((x) => word.endsWith(x) && word.length > x.length);
    const stem = (ending ? word.slice(0, -ending.length) : word)
      .replace(/[^\p{L}\p{N}.]/gu, "")
      .replace(/(\p{L})\.(?=\p{L}|$)/gu, "$1")
      .replace(/(.{3})is(e|ed|es|ing|ation|ations)$/, "$1iz$2");
    return ending ? [stem, ENDINGS[ending] || ending] : [stem];
  });
}

const sameUnit = (a, b) => a === b || LOOSE[a]?.includes(b) || LOOSE[b]?.includes(a) || false;

/**
 * 本文と回答を比べる。parts は表示用で、kind は ok(正しい)・miss(抜け)・extra(余分か間違い)。
 * 単語は、分けた単位がすべて合ったときだけ正しいとみなす。
 */
function gradeDictation(words, typed) {
  const split = (list) => list.flatMap((text, word) => wordUnits(text).map((unit) => ({ unit, word })));
  const typedWords = typed.split(/\s+/).filter(Boolean);
  const a = split(words);
  const b = split(typedWords);
  // 最長共通部分列
  const length = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      length[i][j] = sameUnit(a[i].unit, b[j].unit)
        ? length[i + 1][j + 1] + 1 : Math.max(length[i + 1][j], length[i][j + 1]);
    }
  }
  const missed = new Set();        // 合わなかった本文の単語
  const extras = new Map();        // 本文の単語の番号 → その前に打った余分な単語
  const used = new Set();
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && sameUnit(a[i].unit, b[j].unit)) {
      used.add(b[j].word);
      i += 1;
      j += 1;
    } else if (j < b.length && (i === a.length || length[i][j + 1] >= length[i + 1][j])) {
      const at = i < a.length ? a[i].word : words.length;
      extras.set(at, (extras.get(at) || new Set()).add(b[j].word));
      j += 1;
    } else {
      missed.add(a[i].word);
      i += 1;
    }
  }
  const parts = [];
  for (let w = 0; w <= words.length; w++) {
    for (const k of extras.get(w) || []) {
      if (!used.has(k)) parts.push({ kind: "extra", text: typedWords[k] });
    }
    if (w < words.length) parts.push({ kind: missed.has(w) ? "miss" : "ok", text: words[w] });
  }
  return { parts, missed: [...missed], correct: words.length - missed.size, total: words.length };
}

const percent = ({ correct, total }) => (total ? Math.round((correct / total) * 100) : 0);

// ---------- 保存 ----------

const attemptsOf = (sentence) =>
  // 本文を直した後は、古い本文への回答を数えない
  (dictation.records[sentence.id] || []).filter((a) => a.en === sentenceText(sentence));

function addAttempt(records, { sentence, ...attempt }) {
  const list = (records[sentence] || []).filter((a) => a.at !== attempt.at);
  records[sentence] = [...list, attempt].sort((a, b) => a.at - b.at).slice(-KEEP_ATTEMPTS);
}

const unsentOf = (episodeId) => dictation.unsent.filter((a) => a.episodeId === episodeId);

async function openDictation(episodeId) {
  Object.assign(dictation, { episodeId, records: {}, open: false, error: "" });
  dictation.drafts.clear();
  dictation.box?.el.remove();
  dictation.box = null;
  for (const { episodeId: _, ...attempt } of unsentOf(episodeId)) addAttempt(dictation.records, attempt);
  placeDictation();
  await syncDictation(true);
}

/** 未送信の回答を送り、保存済みの回答を受け取る。always は、送るものがなくても読みに行く。 */
async function syncDictation(always = false) {
  const { episodeId } = dictation;
  const sent = unsentOf(episodeId);
  if (!episodeId || dictation.busy === episodeId || (!always && !sent.length)) return;
  if (!LOCAL && !savedConnection()) return;
  dictation.busy = episodeId;
  let error = "";
  try {
    const attempts = sent.map(({ episodeId: _, ...attempt }) => attempt);
    const records = await store.syncDictation(episodeId, attempts);
    dictation.unsent = dictation.unsent.filter((a) => !sent.includes(a));
    writeLocal("dictation-unsent", dictation.unsent);
    if (dictation.episodeId === episodeId) {
      dictation.records = records;
      for (const { episodeId: _, ...attempt } of unsentOf(episodeId)) addAttempt(records, attempt);
    }
  } catch (problem) {
    error = problem.message;
  }
  dictation.busy = null;
  if (dictation.episodeId !== episodeId) return;
  dictation.error = error;
  renderDictationSummary();
  if (dictation.box && !dictation.box.typed()) renderLastAttempt();
}

// ---------- 表示 ----------

const canDictate = () => state.mode === "hide" && state.timed && state.sentences.length > 0;
const dictationOn = () => dictation.open && canDictate();

/** 「Dictate」を押したとき。開いた後は、文を移っても開いたままにする。 */
function toggleDictation(index) {
  dictation.open = !dictation.open;
  if (!dictation.open) {
    placeDictation();
    return;
  }
  closePanel();
  playSentence(index);
  placeDictation(); // 同じ文のままだと、playSentence の中では呼ばれない
  dictation.box?.input.focus({ preventScroll: true });
}

function renderDictationSummary() {
  const el = $("dictation-summary");
  el.hidden = !canDictate();
  if (el.hidden) return;
  const latest = state.sentences.map((s) => attemptsOf(s).at(-1)).filter(Boolean);
  el.hidden = !dictation.open && !latest.length;
  const sum = latest.reduce((t, a) => ({ correct: t.correct + a.correct, total: t.total + a.total }),
    { correct: 0, total: 0 });
  const text = latest.length
    ? `Dictation: ${latest.length} of ${state.sentences.length} sentences · ${percent(sum)}%`
    : "Dictation: play a sentence and type what you hear.";
  el.replaceChildren(element("strong", "", text));
  if (dictation.error) {
    el.append(element("span", "hint", ` Not saved to Drive yet (${dictation.error})`));
  }
}

/** 入力欄を今いる文の下に置く。開いていないときは片付ける。 */
function placeDictation() {
  renderDictationSummary();
  const sentence = state.sentences[state.current];
  sentence?.el.querySelector(".dictate-open").setAttribute("aria-pressed", String(dictationOn()));
  if (dictation.box && (dictation.box.sentence !== sentence || !dictationOn())) {
    dictation.box.el.remove();
    dictation.box = null;
  }
  if (!dictationOn() || dictation.box || !sentence) return;
  const el = element("div", "dictation");
  const input = element("textarea");
  input.rows = 2;
  input.lang = "en";
  input.placeholder = "Type what you hear";
  input.setAttribute("aria-label", "Dictation answer");
  input.value = dictation.drafts.get(sentence.id) || "";
  const actions = element("div", "actions");
  const result = element("div", "dictation-result");
  result.setAttribute("role", "status");
  el.append(input, actions, result);
  dictation.box = { el, input, actions, result, sentence, typed: () => input.value.trim() };

  // ボタンを押しても入力欄から離れず、スマホのキーボードが閉じないようにする
  actions.addEventListener("mousedown", (event) => event.preventDefault());
  input.addEventListener("input", () => dictation.drafts.set(sentence.id, input.value));
  // 打っている途中で次の文へ進まないよう、この文の終わりで止める
  input.addEventListener("focus", () => {
    state.single = true;
    if (!audio.paused && state.stopAt === null) stopAtEnd(state.current);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      checkDictation();
    } else if (event.key === " " && event.ctrlKey) {
      event.preventDefault();
      toggleSentence(state.current);
    }
  });
  revealText(sentence.el, false); // 戻ってきた文は、もう一度隠す
  sentence.el.querySelector(".sentence-body").append(el);
  showDictationInput();
}

function showDictationInput() {
  const { input, actions, sentence } = dictation.box;
  input.hidden = false;
  actions.replaceChildren(
    textButton("Replay", () => playSentence(sentence.index)),
    textButton("−3 s", () => skipBy(-3)),
    textButton("Check", checkDictation, "primary")
  );
  renderLastAttempt();
}

function renderLastAttempt() {
  const { result, sentence, input } = dictation.box;
  if (input.hidden) return; // 答え合わせを表示中
  const last = attemptsOf(sentence).at(-1);
  result.replaceChildren(...(last
    ? [element("p", "hint", `Last time: ${percent(last)}%`)] : []));
}

function checkDictation() {
  const { input, actions, result, sentence, typed } = dictation.box;
  if (!typed()) {
    result.replaceChildren(element("p", "hint", "Type at least one word, or hold the sentence to see the text."));
    return;
  }
  const words = sentence.words.map((w) => w.w);
  const text = typed().slice(0, 1000);
  const graded = gradeDictation(words, text);
  const { correct, total } = graded;
  const attempt = { sentence: sentence.id, text, en: sentenceText(sentence), correct, total, at: Date.now() };
  const previous = attemptsOf(sentence).at(-1);
  addAttempt(dictation.records, attempt);
  dictation.unsent.push({ episodeId: dictation.episodeId, ...attempt });
  writeLocal("dictation-unsent", dictation.unsent);
  addActivity("dictation", 1, { correct, total });
  dictation.drafts.delete(sentence.id);
  if (unsentOf(dictation.episodeId).length >= SEND_EVERY) syncDictation();

  input.blur();
  input.hidden = true;
  revealText(sentence.el, true);
  const last = sentence.index === state.sentences.length - 1;
  actions.replaceChildren(
    textButton("Replay", () => playSentence(sentence.index)),
    textButton("Try again", () => {
      input.value = "";
      revealText(sentence.el, false);
      showDictationInput();
      input.focus();
      playSentence(sentence.index);
    }),
    ...(last ? [] : [textButton("Next", () => {
      playSentence(sentence.index + 1);
      dictation.box?.input.focus({ preventScroll: true });
    }, "primary")])
  );
  result.replaceChildren(...dictationResult(graded, text, previous));
  if (graded.missed.length) {
    result.querySelector(".dictation-diff").after(saveMissedButton(sentence, graded.missed));
  }
  result.scrollIntoView({ block: "nearest", behavior: "smooth" });
  renderDictationSummary();
}

function dictationResult(graded, text, previous) {
  const score = element("p", "dictation-score", `${percent(graded)}%`);
  score.append(element("small", "muted", ` ${graded.correct} of ${graded.total} words`
    + (previous ? ` · last time ${percent(previous)}%` : "")));
  const line = english("p", "dictation-diff");
  for (const { kind, text: word } of graded.parts) {
    const el = element(kind === "ok" ? "span" : kind === "miss" ? "mark" : "s", kind, word);
    line.append(el, " ");
  }
  const parts = [score, line];
  if (graded.parts.some((p) => p.kind !== "ok")) {
    const key = element("p", "hint");
    key.append(element("mark", "miss", "missed"), " ", element("s", "extra", "not in the sentence"));
    parts.push(key);
  }
  parts.push(english("p", "muted", `You wrote: ${text}`));
  return parts;
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") syncDictation();
});
