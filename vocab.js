"use strict";
// 単語帳。登録、復習日の計算、復習の画面。

// ---------- 復習日の計算(FSRS-5、目標の記憶率は90%) ----------

const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const MAX_INTERVAL = 365;
const GRADES = [
  { grade: 1, label: "Forgot" },
  { grade: 2, label: "Hard" },
  { grade: 3, label: "Good" },
  { grade: 4, label: "Easy" },
];

const DAY_MS = 86400000;
const clamp = (x, low, high) => Math.min(high, Math.max(low, x));
const addDays = (date, n) => new Date(Date.parse(date) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

function today() {
  const d = new Date();
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const initialDifficulty = (grade) => clamp(W[4] - Math.exp(W[5] * (grade - 1)) + 1, 1, 10);

function nextStability(s, d, elapsed, grade) {
  if (elapsed <= 0) return s * Math.exp(W[17] * (grade - 3 + W[18]));
  const recall = (1 + (19 / 81) * (elapsed / s)) ** -0.5;
  if (grade === 1) {
    const lapse = W[11] * d ** -W[12] * ((s + 1) ** W[13] - 1) * Math.exp(W[14] * (1 - recall));
    return Math.min(s, lapse);
  }
  const bonus = grade === 2 ? W[15] : grade === 4 ? W[16] : 1;
  return s * (1 + Math.exp(W[8]) * (11 - d) * s ** -W[9]
    * (Math.exp(W[10] * (1 - recall)) - 1) * bonus);
}

/** 評価を付けた後の復習データを返す。 */
function schedule(srs, grade, date = today()) {
  let stability;
  let difficulty;
  if (!srs.last) {
    stability = W[grade - 1];
    difficulty = initialDifficulty(grade);
  } else {
    stability = nextStability(srs.stability, srs.difficulty, daysBetween(srs.last, date), grade);
    const moved = srs.difficulty - W[6] * (grade - 3) * ((10 - srs.difficulty) / 9);
    difficulty = clamp(W[7] * initialDifficulty(4) + (1 - W[7]) * moved, 1, 10);
  }
  stability = clamp(stability, 0.01, 36500);
  const interval = grade === 1 ? 1 : clamp(Math.round(stability), 1, MAX_INTERVAL);
  return {
    stability,
    difficulty,
    last: date,
    due: addDays(date, interval),
    reps: (srs.reps || 0) + 1,
    lapses: (srs.lapses || 0) + (srs.last && grade === 1 ? 1 : 0),
  };
}

// ---------- 保存 ----------

// まず端末に保存し、後から Drive とそろえる。電波がなくても登録・復習できる。
const vocab = { cards: {}, dirty: new Set(), syncing: false, error: "" };

const cardId = (phrase) => phrase.toLowerCase().replace(/\s+/g, " ").trim();
const activeCards = () => Object.values(vocab.cards).filter((c) => !c.deleted);
// まだ一度も復習していない単語は、登録した日からすぐに出す
const isDue = (card) => !card.srs.last || card.srs.due <= today();
const dueCards = () => activeCards()
  .filter(isDue)
  .sort((a, b) => a.srs.due.localeCompare(b.srs.due));

// 種類。文だけは印を付けて保存し、ほかは語数で見分ける
const TYPE_NAMES = { all: "All", word: "Words", phrase: "Phrases", sentence: "Sentences" };
const cardType = (card) => card.type || (/\s/.test(card.phrase.trim()) ? "phrase" : "word");
const ofType = (cards, type) => (type === "all" ? cards : cards.filter((c) => cardType(c) === type));

const isSaved = (phrase) => {
  const card = vocab.cards[cardId(phrase)];
  return Boolean(card && !card.deleted);
};

function saveVocab() {
  writeLocal("vocab", { cards: vocab.cards, dirty: [...vocab.dirty] });
  updateDueCount();
}

function putCard(card) {
  // 時計のずれた端末があっても、手元の最新の変更が必ず勝つようにする
  const previous = vocab.cards[card.id]?.updated || 0;
  vocab.cards[card.id] = { ...card, updated: Math.max(Date.now(), previous + 1) };
  vocab.dirty.add(card.id);
  saveVocab();
}

function addCard(item, sentence, target) {
  putCard({
    ...(item.type && { type: item.type }),
    id: cardId(item.phrase),
    phrase: item.phrase,
    meaning_ja: item.meaning_ja,
    usage_ja: item.usage_ja,
    example: item.example,
    sentence,
    target,
    episode: state.loaded,
    srs: { due: today() },
  });
  syncVocab().then(fillExamples);
}

// ---------- 例文・類語・反対語 ----------

const EXAMPLE_BATCH = 5; // 1回の呼び出しで作る語数。まとめるほど指示文の分が安くなる
const filling = { busy: false, error: "", tried: new Set() };

/** 例文がまだない語句に、例文・類語・反対語を作る。1語につき1回だけで、結果はカードに残す。 */
async function fillExamples() {
  if (filling.busy || LOCAL || !savedConnection()) return;
  filling.busy = true;
  filling.error = "";
  let made = false;
  try {
    for (;;) {
      const batch = activeCards()
        .filter((c) => !c.examples && cardType(c) !== "sentence" && !filling.tried.has(c.id))
        .sort((a, b) => a.srs.due.localeCompare(b.srs.due)) // すぐ復習する語句から
        .slice(0, EXAMPLE_BATCH);
      if (!batch.length) break;
      const items = await store.examples(batch.map(({ phrase, meaning_ja, sentence }) =>
        ({ phrase, meaning_ja, sentence })));
      batch.forEach(({ id }, number) => {
        filling.tried.add(id); // 返ってこなかった語句を、何度も頼み続けない
        const item = items.find((x) => x.number === number);
        const card = vocab.cards[id]; // 待つ間に復習や削除をしているかもしれない
        if (!item?.examples.length || card.deleted) return;
        const { examples, synonyms, antonyms } = item;
        putCard({ ...card, examples, synonyms, antonyms });
        made = true;
      });
      refreshExamples();
    }
  } catch (error) {
    filling.error = error.message;
  } finally {
    filling.busy = false;
  }
  refreshExamples();
  if (made) syncVocab();
}

function refreshExamples() {
  if (!$("screen-vocab").hidden) renderCards();
  if (!$("screen-review").hidden && review.open) renderReview();
}

/** 例文・類語・反対語・元の文。単語帳の一覧と復習の答えで使う。 */
function cardDetails(card) {
  const box = element("div", "card-details");
  if (card.usage_ja) box.append(element("p", "muted", card.usage_ja));
  const examples = card.examples || (card.example ? [{ en: card.example, ja: "" }] : []);
  if (examples.length) {
    box.append(element("h3", "", "Examples"));
    for (const { en, ja } of examples) {
      const row = element("div", "example");
      const play = textButton("▶", () => speak(en), "row-play");
      play.setAttribute("aria-label", "Listen to this example");
      const text = element("div");
      text.append(english("p", "", en));
      if (ja) text.append(element("p", "muted", ja));
      row.append(play, text);
      box.append(row);
    }
  }
  if (!card.examples && cardType(card) !== "sentence") {
    if (filling.busy) box.append(element("p", "hint", "Creating more examples…"));
    else if (filling.error) {
      box.append(element("p", "hint", `Could not create more examples: ${filling.error}`));
    }
  }
  if (card.synonyms?.length) {
    box.append(element("h3", "", "Synonyms"), ...card.synonyms.map(({ phrase, nuance_ja }) => {
      const p = element("p");
      p.append(english("strong", "", phrase), element("span", "muted", `　${nuance_ja}`));
      return p;
    }));
  }
  if (card.antonyms?.length) {
    box.append(element("h3", "", "Antonyms"), english("p", "", card.antonyms.join(", ")));
  }
  if (card.sentence) {
    box.append(element("h3", "", "From the lesson"), english("p", "muted", card.sentence));
  }
  return box;
}

async function syncVocab() {
  if (vocab.syncing || (!LOCAL && !savedConnection())) return;
  vocab.syncing = true;
  const sent = [...vocab.dirty].map((id) => vocab.cards[id]);
  try {
    const cards = await store.syncVocab(sent);
    for (const card of sent) {
      // 送っている間に変わったカードは、次回もう一度送る
      if (vocab.cards[card.id].updated === card.updated) vocab.dirty.delete(card.id);
    }
    for (const card of cards) {
      const mine = vocab.cards[card.id];
      if (!mine || card.updated > mine.updated) {
        vocab.cards[card.id] = card;
        vocab.dirty.delete(card.id);
      }
    }
    vocab.error = "";
    saveVocab();
  } catch (error) {
    vocab.error = error.message;
  } finally {
    vocab.syncing = false;
    if (!$("screen-vocab").hidden) renderVocab();
    if (!$("screen-home").hidden) renderHomeTop();
  }
}

// ---------- 教材からの登録 ----------

function showWordNote() {
  if (!state.selected) return;
  const { note, phraseRange } = state.selected.word;
  $("word-note").textContent = note ? `${note.phrase}: ${note.meaning_ja}｜${note.usage_ja}` : "";
  $("word-phrase").hidden = !phraseRange;
  $("word-explain").hidden = Boolean(note);
  const saved = note && isSaved(note.phrase);
  $("word-add").textContent = saved ? "Saved" : "Add to words";
  $("word-add").disabled = Boolean(saved);
}

/** 解説がなければ Gemini に作ってもらう。 */
async function explainSelected() {
  const { word, sentenceIndex } = state.selected;
  if (word.note) return word.note;
  const sentence = state.sentences[sentenceIndex];
  $("word-explain").disabled = true;
  $("word-add").disabled = true;
  $("word-note").textContent = "Looking it up…";
  try {
    const item = await store.explain(bareWord(word.w), sentenceText(sentence));
    linkPhrase(item, [sentence.words]);
    word.note ??= item; // 語句の形が文と違って結びつかなかった場合
    if (state.selected?.word === word) showWordNote();
    return word.note;
  } catch (error) {
    if (state.selected?.word === word) {
      showWordNote();
      $("word-note").textContent = `Could not look it up: ${error.message}`;
    }
    return null;
  } finally {
    $("word-explain").disabled = false;
    if (state.selected && !state.selected.word.note) $("word-add").disabled = false;
  }
}

async function addSelected() {
  const { word, sentenceIndex } = state.selected;
  const sentence = sentenceText(state.sentences[sentenceIndex]);
  const note = await explainSelected();
  if (!note) return;
  if (!isSaved(note.phrase)) addCard(note, sentence, note.surface || bareWord(word.w));
  refreshAddButtons();
}

/** 語句の一覧やフィードバックに置く追加ボタン。 */
function addCardButton(item, sentence, target) {
  const button = textButton("", () => {
    addCard(item, sentence, target);
    refreshAddButtons();
  }, "add-card");
  button.dataset.phrase = item.phrase;
  markAddButton(button);
  return button;
}

function markAddButton(button) {
  const saved = isSaved(button.dataset.phrase);
  button.textContent = saved ? "Saved" : "+ Save";
  button.disabled = saved;
}

function refreshAddButtons() {
  document.querySelectorAll(".add-card").forEach(markAddButton);
  showWordNote();
}

// ---------- 単語帳の画面 ----------

function updateDueCount() {
  const count = dueCards().length;
  $("menu-vocab").textContent = count ? `Words ${count}` : "Words";
}

/** 端末の声で読み上げる。onEnd は最後まで読み終えたときに呼ぶ。 */
function speak(text, onEnd = null) {
  speechSynthesis.cancel();
  const voice = new SpeechSynthesisUtterance(text);
  if (onEnd) voice.addEventListener("end", onEnd);
  speak.voice = voice; // 読み終える前に片付けられて、end が届かなくなるのを防ぐ
  voice.lang = "en-US";
  voice.rate = state.rate;
  speechSynthesis.speak(voice);
}

const intervalLabel = (days) =>
  days <= 0 ? "today" : days === 1 ? "tomorrow"
    : days < 30 ? `in ${days} days` : `in ${Math.round(days / 30)} mo`;

function cardStatus(card) {
  const text = card.srs.last ? `Review ${intervalLabel(daysBetween(today(), card.srs.due))}` : "New";
  return card.spoken ? `${text} · Used in speaking: ${card.spoken}` : text;
}

/** 話すときに使えた語句を数える。復習日は変えない。 */
function countSpoken(phrases) {
  let changed = false;
  for (const id of new Set(phrases.map(cardId))) {
    const card = vocab.cards[id];
    if (!card || card.deleted) continue;
    putCard({ ...card, spoken: (card.spoken || 0) + 1 });
    changed = true;
  }
  if (changed) syncVocab();
}

const wordCount = (n) => `${n} ${n === 1 ? "word" : "words"}`;

const ADD_HINTS = {
  word: "In a lesson, press and hold a word, then choose \"Add to words\".",
  phrase: "In a lesson, tap the bookmark under a sentence, choose the first and last words, then \"+ Words\".",
  sentence: "In a lesson, tap the bookmark under a sentence, then \"+ Words\".",
};

const cardList = { type: "all" }; // 一覧と復習で選んでいる種類

function renderVocab() {
  const { type } = cardList;
  const total = ofType(activeCards(), type).length;
  const due = ofType(dueCards(), type).length;
  $("card-types").replaceChildren(...Object.entries(TYPE_NAMES).map(([key, label]) =>
    chip(`${label} ${ofType(activeCards(), key).length}`, key === type, () => {
      cardList.type = key;
      renderVocab();
    })));
  const top = [
    element("strong", "number", total && !due ? "All done for today" : `${due} to review`),
  ];
  if (!total) top.push(element("p", "muted", ADD_HINTS[type] || ADD_HINTS.word));
  const path = type === "all" ? "" : `/${type}`;
  if (due) top.push(textButton("Start review", () => { location.hash = `#/review${path}`; }, "primary wide"));
  if (total) {
    top.push(textButton("Free practice", () => { location.hash = `#/practice${path}`; }, "wide"),
      element("p", "hint", "Free practice covers everything in this group and does not change review dates."));
  }
  $("vocab-top").replaceChildren(...top);
  $("vocab-status").textContent = vocab.error
    ? `${vocab.dirty.size} changes not saved to Drive yet. Will retry next time (${vocab.error})`
    : "";
  $("card-search").hidden = activeCards().length < SEARCH_FROM;
  renderCards();
}

const openCards = new Set(); // 一覧で開いている語句。描き直しても開いたままにする

function renderCards() {
  const query = $("card-search").value.trim().toLowerCase();
  const cards = ofType(activeCards(), cardList.type)
    .filter((c) => `${c.phrase} ${c.meaning_ja}`.toLowerCase().includes(query))
    .sort((a, b) => a.srs.due.localeCompare(b.srs.due));
  $("cards").replaceChildren(...cards.map((card) => {
    const li = element("li");
    // 文は長いので、ボタンを下の行に置く
    const head = element("div", cardType(card) === "sentence" ? "phrase-head long" : "phrase-head");
    head.append(
      english("strong", "", card.phrase),
      textButton("Listen", () => speak(card.phrase)),
      textButton("Delete", () => {
        if (!confirm(`Delete "${card.phrase}" from your words?`)) return;
        putCard({ ...vocab.cards[card.id], deleted: true });
        renderVocab();
        refreshAddButtons();
      })
    );
    const details = element("details");
    details.open = openCards.has(card.id);
    details.append(element("summary", "muted", `${cardStatus(card)} · Details`));
    if (details.open) details.append(cardDetails(card));
    // 語句が増えても軽いよう、開いたときに初めて中身を作る
    details.addEventListener("toggle", () => {
      if (!details.open) openCards.delete(card.id);
      else {
        openCards.add(card.id);
        if (details.children.length === 1) details.append(cardDetails(vocab.cards[card.id]));
      }
    });
    li.append(head, element("p", "", card.meaning_ja), details);
    return li;
  }));
}

// ---------- 復習 ----------

// practice が true のときは自由練習で、復習日を変えない
const review = { queue: [], open: false, practice: false, total: 0, type: "all" };

/** 頭文字だけのヒント。例: get back on track → g__ b___ o_ t____ */
const hintOf = (phrase) => phrase.replace(/[A-Za-z0-9][A-Za-z0-9'’]*/g,
  (word) => word[0] + "_".repeat(word.length - 1));

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

function startReview(practice, type) {
  review.practice = practice;
  review.type = TYPE_NAMES[type] ? type : "all";
  review.queue = ofType(practice ? shuffle(activeCards()) : dueCards(), review.type).map((c) => c.id);
  review.total = review.queue.length;
  review.open = false;
  renderReview();
}

function renderReview() {
  const box = $("review");
  const card = vocab.cards[review.queue[0]];
  const name = (review.practice ? "Free practice" : "Review")
    + (review.type === "all" ? "" : ` · ${TYPE_NAMES[review.type]}`);
  if (!card) {
    $("review-title").textContent = name;
    const next = ofType(activeCards(), review.type).map((c) => c.srs.due).filter((d) => d > today()).sort()[0];
    const text = !review.total ? "Nothing to review right now."
      : review.practice ? "You practiced everything in this group."
        : `All done for today.${next ? ` Next review ${intervalLabel(daysBetween(today(), next))}.` : ""}`;
    box.replaceChildren(element("p", "empty", text),
      textButton("Back to words", () => location.replace("#/vocab"), "primary wide"));
    return;
  }
  $("review-title").textContent = `${name} · ${review.queue.length} left`;
  const parts = [
    element("p", "muted", "Say it in English"),
    element("p", "question", card.meaning_ja),
  ];
  if (!review.open) {
    const hint = textButton("Hint", () => hint.replaceWith(english("p", "hint-text", hintOf(card.phrase))));
    parts.push(hint, textButton("Show answer", () => {
      review.open = true;
      renderReview();
      speak(card.phrase);
    }, "primary wide"));
  } else {
    const head = element("div", "phrase-head");
    head.append(english("strong", "answer", card.phrase),
      textButton("Listen", () => speak(card.phrase)));
    // 例文が長くても、評価のボタンはすぐ押せる位置に置く
    parts.push(head, review.practice ? practiceButtons() : gradeButtons(card), cardDetails(card));
  }
  box.replaceChildren(...parts);
}

function gradeButtons(card) {
  const grades = element("div", "grades");
  for (const { grade, label } of GRADES) {
    const button = textButton(label, () => {
      putCard({ ...vocab.cards[card.id], srs: schedule(card.srs, grade) });
      nextCard(grade === 1); // 忘れた語は、今日のうちにもう一度
    });
    const { due } = schedule(card.srs, grade);
    button.append(element("small", "", intervalLabel(daysBetween(today(), due))));
    grades.append(button);
  }
  return grades;
}

function practiceButtons() {
  const buttons = element("div", "actions");
  buttons.append(textButton("Show again", () => nextCard(true)),
    textButton("Next", () => nextCard(false), "primary"));
  return buttons;
}

function nextCard(again) {
  const id = review.queue.shift();
  if (again) review.queue.push(id);
  speechSynthesis.cancel();
  addActivity("words", 1);
  review.open = false;
  renderReview();
}

// ---------- 準備 ----------

function initVocab() {
  const saved = readLocal("vocab", null);
  if (saved) {
    vocab.cards = saved.cards;
    vocab.dirty = new Set(saved.dirty);
  }
  updateDueCount();
  $("card-search").addEventListener("input", renderCards);
  $("word-explain").addEventListener("click", explainSelected);
  $("word-add").addEventListener("click", addSelected);
  window.addEventListener("online", syncVocab);
  // 開いたまま日付が変わった場合や、別の端末で復習した場合に追いつく
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    updateDueCount();
    syncVocab();
  });
}
