"use strict";
// 単語帳。app.js より先に読み込み、app.js の最後で initVocab() を呼ぶ。

// ---------- 復習日の計算(FSRS-5、目標の記憶率は90%) ----------

const W = [0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621];
const MAX_INTERVAL = 365;
const GRADES = [
  { grade: 1, label: "忘れた" },
  { grade: 2, label: "あいまい" },
  { grade: 3, label: "言えた" },
  { grade: 4, label: "簡単" },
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
const dueCards = () => activeCards()
  .filter((c) => c.srs.due <= today())
  .sort((a, b) => a.srs.due.localeCompare(b.srs.due));
const isSaved = (phrase) => {
  const card = vocab.cards[cardId(phrase)];
  return Boolean(card && !card.deleted);
};

function saveVocab() {
  localStorage.setItem("vocab", JSON.stringify({
    cards: vocab.cards,
    dirty: [...vocab.dirty],
  }));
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
    id: cardId(item.phrase),
    phrase: item.phrase,
    meaning_ja: item.meaning_ja,
    usage_ja: item.usage_ja,
    example: item.example,
    sentence,
    target,
    episode: state.loaded,
    srs: { due: addDays(today(), 1) },
  });
  syncVocab();
}

async function syncVocab() {
  if (vocab.syncing) return;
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
    showVocabStatus();
  }
}

// ---------- 単語の欄からの登録 ----------

const sentenceText = (sentence) => sentence.words.map((w) => w.w).join(" ");
const bareWord = (text) => text.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");

function showWordNote() {
  if (!state.selected) return;
  const { note, phraseRange } = state.selected.word;
  $("word-note").textContent = note
    ? `${note.phrase}：${note.meaning_ja}｜${note.usage_ja}`
    : "";
  $("word-phrase").hidden = !phraseRange;
  $("word-explain").hidden = Boolean(note);
  const saved = note && isSaved(note.phrase);
  $("word-add").textContent = saved ? "登録済み" : "単語帳に追加";
  $("word-add").disabled = Boolean(saved);
}

/** 解説がなければ Gemini に作ってもらう。 */
async function explainSelected() {
  const { word, sentenceIndex } = state.selected;
  if (word.note) return word.note;
  const sentence = state.sentences[sentenceIndex];
  $("word-explain").disabled = true;
  $("word-add").disabled = true;
  $("word-note").textContent = "解説を作っています…";
  try {
    const item = await store.explain(bareWord(word.w), sentenceText(sentence));
    linkPhrase(item, [sentence.words]);
    word.note ??= item; // 語句の形が文と違って結びつかなかった場合
    if (state.selected?.word === word) showWordNote();
    return word.note;
  } catch (error) {
    if (state.selected?.word === word) {
      showWordNote();
      $("word-note").textContent = `解説を作れません: ${error.message}`;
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
  if (!isSaved(note.phrase)) addCard(note, sentence, bareWord(word.w));
  refreshAddButtons();
}

/** 語句の一覧に置く追加ボタン。 */
function glossaryAddButton(item) {
  const button = element("button", "add-card");
  button.type = "button";
  button.dataset.phrase = item.phrase;
  button.addEventListener("click", () => {
    const sentence = state.sentences.find((s) => s.words.some((w) => w.note === item));
    addCard(item, sentence ? sentenceText(sentence) : "", item.phrase);
    refreshAddButtons();
  });
  return button;
}

function refreshAddButtons() {
  for (const button of document.querySelectorAll(".add-card")) {
    const saved = isSaved(button.dataset.phrase);
    button.textContent = saved ? "登録済み" : "＋ 単語帳";
    button.disabled = saved;
  }
  showWordNote();
}

// ---------- 単語帳の画面 ----------

const review = { queue: [], open: false };

function updateDueCount() {
  const count = dueCards().length;
  $("open-vocab").textContent = count ? `単語帳 ${count}` : "単語帳";
  $("open-vocab").setAttribute("aria-label", `単語帳、今日の復習 ${count}件`);
}

function showVocabStatus() {
  const waiting = vocab.dirty.size;
  $("vocab-status").textContent = vocab.error
    ? `Driveに未保存の変更が${waiting}件あります。次に開いたときに送り直します（${vocab.error}）`
    : "";
}

function speak(text) {
  speechSynthesis.cancel();
  const voice = new SpeechSynthesisUtterance(text);
  voice.lang = "en-US";
  voice.rate = state.rate;
  speechSynthesis.speak(voice);
}

function textButton(label, onClick, className) {
  const button = element("button", className, label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

function english(tag, className, text) {
  const el = element(tag, className, text);
  el.lang = "en";
  return el;
}

/** 元の文の答えの部分を空欄にする。見つからなければ null。 */
function blankSentence(card) {
  for (const answer of [card.phrase, card.target]) {
    if (!answer) continue;
    const pattern = answer.trim().split(/\s+/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^A-Za-z0-9]+");
    const found = new RegExp(`(?<![A-Za-z0-9])${pattern}(?![A-Za-z0-9])`, "i");
    if (found.test(card.sentence)) return card.sentence.replace(found, "＿＿＿＿");
  }
  return null;
}

const intervalLabel = (days) =>
  days === 1 ? "明日" : days < 30 ? `${days}日後` : `約${Math.round(days / 30)}か月後`;

function renderReview() {
  const box = $("review");
  const card = vocab.cards[review.queue[0]];
  if (!card) {
    const next = activeCards().map((c) => c.srs.due).filter((d) => d > today()).sort()[0];
    box.replaceChildren(element("p", "empty", !activeCards().length
      ? "まだ登録がありません。聞きながら気になった単語をタップし、「単語帳に追加」を押してください。"
      : `今日の復習は終わりです。次は${intervalLabel(daysBetween(today(), next))}です。`));
    return;
  }
  const parts = [
    element("p", "muted", `残り ${review.queue.length}件　英語で言ってみよう`),
    element("p", "question", card.meaning_ja),
  ];
  const blank = blankSentence(card);
  if (!review.open) {
    if (blank) parts.push(english("p", "", blank));
    parts.push(textButton("答えを見る", () => {
      review.open = true;
      renderReview();
    }, "primary wide"));
  } else {
    const head = element("div", "phrase-head");
    head.append(english("strong", "answer", card.phrase),
      textButton("発音を聞く", () => speak(card.phrase)));
    parts.push(head);
    if (card.sentence) parts.push(english("p", "", card.sentence));
    parts.push(element("p", "muted", card.usage_ja), english("p", "muted", card.example));
    const grades = element("div", "grades");
    for (const { grade, label } of GRADES) {
      const after = schedule(card.srs, grade);
      const button = textButton(label, () => gradeCard(grade));
      button.append(element("small", "", intervalLabel(daysBetween(today(), after.due))));
      grades.append(button);
    }
    parts.push(grades);
  }
  box.replaceChildren(...parts);
}

function gradeCard(grade) {
  const id = review.queue.shift();
  const card = vocab.cards[id];
  putCard({ ...card, srs: schedule(card.srs, grade) });
  if (grade === 1) review.queue.push(id); // 忘れた語は、今日のうちにもう一度
  review.open = false;
  renderReview();
}

function renderCards() {
  const cards = activeCards().sort((a, b) => a.srs.due.localeCompare(b.srs.due));
  $("cards").replaceChildren(...cards.map((card) => {
    const li = element("li");
    const head = element("div", "phrase-head");
    const days = daysBetween(today(), card.srs.due);
    head.append(
      english("strong", "", card.phrase),
      textButton("発音", () => speak(card.phrase)),
      textButton("削除", () => {
        if (!confirm(`「${card.phrase}」を単語帳から削除しますか？`)) return;
        putCard({ ...vocab.cards[card.id], deleted: true });
        review.queue = review.queue.filter((id) => id !== card.id);
        renderCards();
        refreshAddButtons();
      })
    );
    li.append(head, element("p", "", card.meaning_ja),
      element("p", "muted", days <= 0 ? "今日復習" : `次の復習: ${intervalLabel(days)}`));
    return li;
  }));
  if (!cards.length) $("cards").append(element("li", "muted", "まだ登録がありません。"));
}

function showVocabTab(tab) {
  for (const button of document.querySelectorAll("#vocab-tabs button")) {
    button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
  }
  $("review").hidden = tab !== "review";
  $("cards").hidden = tab !== "cards";
  if (tab === "review") renderReview();
  else renderCards();
}

function openVocab() {
  if (isActive()) togglePlay();
  review.queue = dueCards().map((c) => c.id);
  review.open = false;
  showVocabStatus();
  showVocabTab("review");
  $("vocab").showModal();
}

function initVocab() {
  const saved = JSON.parse(localStorage.getItem("vocab") || "null");
  if (saved) {
    vocab.cards = saved.cards;
    vocab.dirty = new Set(saved.dirty);
  }
  updateDueCount();
  $("open-vocab").addEventListener("click", openVocab);
  $("vocab-close").addEventListener("click", () => $("vocab").close());
  $("vocab").addEventListener("close", () => {
    speechSynthesis.cancel();
    syncVocab();
  });
  $("vocab-tabs").addEventListener("click", (event) => {
    if (event.target.dataset.tab) showVocabTab(event.target.dataset.tab);
  });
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
