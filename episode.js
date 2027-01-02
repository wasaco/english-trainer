"use strict";
// 共通の部品と、教材の形式。第1版(行ごと)の教材は、ここで第2版(文ごと)にそろえる。

const $ = (id) => document.getElementById(id);

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function english(tag, className, text) {
  const el = element(tag, className, text);
  el.lang = "en";
  return el;
}

function textButton(label, onClick, className) {
  const button = element("button", className, label);
  button.type = "button";
  button.addEventListener("click", onClick);
  return button;
}

const ICONS = {
  mic: "M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  keyboard: "M3 6h18v12H3zM7 10h.01M12 10h.01M17 10h.01M8 14h8",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  eyeOff: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM4 4l16 16",
  bookmark: "M6 3h12v18l-6-5-6 5z",
};

/** ボタンの中身を絵にする。名前は、読み上げとマウスを乗せたときに使う。 */
function setIcon(button, icon, label) {
  const image = svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" });
  image.append(svg("path", { d: ICONS[icon] }));
  button.replaceChildren(image);
  button.setAttribute("aria-label", label);
  button.title = label;
}

function iconButton(icon, label, className) {
  const button = element("button", className);
  button.type = "button";
  setIcon(button, icon, label);
  return button;
}

const clock = (sec) =>
  `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** 選ばれているボタンに印を付ける。 */
function press(container, attribute, value) {
  for (const button of container.querySelectorAll(`[data-${attribute}]`)) {
    button.setAttribute("aria-pressed", String(button.dataset[attribute] === String(value)));
  }
}

// ---------- 文の分割(trainer/models.py と同じ規則) ----------

const SENTENCE_END = /[.?!]["'”’)]*$/;
const ABBREVIATION = /^(mr|mrs|ms|dr|vs|etc|([a-z]\.)+[a-z])\.$/i;

/** 単語の並びを文ごとに分ける。 */
function groupSentences(words) {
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
  return groups;
}

/** 発言の訳を文ごとに分ける。英文と数が合わなければ null。 */
function splitJapanese(text, count) {
  if (count === 1) return [text.trim()];
  const parts = (text.match(/[^。！？!?]+[。！？!?]*[」』）)]*/g) || [])
    .map((part) => part.trim()).filter(Boolean);
  return parts.length === count ? parts : null;
}

// ---------- 形式の変換 ----------

const plainWords = (text) =>
  text.split(/\s+/).filter(Boolean).map((w) => ({ w, s: null, e: null }));

function upgradeLine(line) {
  if (line.sentences) {
    return {
      speaker: line.speaker,
      ja: line.ja || "",
      sentences: line.sentences
        .map((s) => ({ ...s, words: s.words || plainWords(s.en) }))
        .filter((s) => s.words.length),
    };
  }
  const groups = groupSentences(line.words || plainWords(line.text));
  const japanese = splitJapanese(line.ja, groups.length);
  return {
    speaker: line.speaker,
    ja: japanese ? "" : line.ja,
    sentences: groups.map((words, i) => ({ words, ja: japanese?.[i] || "" })),
  };
}

/** どちらの版の教材も、画面で使う形にする。 */
function toEpisode(raw) {
  const lines = raw.lines.map(upgradeLine);
  const sentences = lines.flatMap((line) =>
    line.sentences.map((s) => Object.assign(s, { lineJa: line.ja })));
  sentences.forEach((sentence, i) => {
    sentence.id ||= `s${i + 1}`;
    sentence.index = i;
    syncSentence(sentence);
  });
  return {
    title: raw.title,
    summary_ja: raw.summary_ja,
    duration: raw.duration,
    speakers: raw.speakers || [
      { id: "A", role: raw.role_a }, { id: "B", role: raw.role_b },
    ],
    sections: raw.sections || [],
    skips: raw.skips || [], // 続けて再生するときに飛ばす区間(広告など)
    lines,
    sentences,
    timed: sentences.some((s) => s.s !== null),
    glossary: raw.glossary.map((item) => ({ ...item, surface: item.surface || item.phrase })),
    speaking: raw.speaking || (raw.speaking_prompt ? [{
      type: "opinion", prompt: raw.speaking_prompt, prompt_ja: "", seconds: 120,
      target_phrases: raw.glossary.slice(0, 3).map((item) => item.phrase),
    }] : []),
  };
}

/** 文の開始・終了を、最初と最後の単語に合わせる。 */
function syncSentence(sentence) {
  sentence.s = sentence.words[0].s;
  sentence.e = sentence.words[sentence.words.length - 1].e;
}

const sentenceText = (sentence) => sentence.words.map((w) => w.w).join(" ");
const bareWord = (text) => text.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");

// ---------- 語句と本文の結びつけ ----------

const normalizeWord = (word) => word.toLowerCase().replace(/[^a-z0-9]/g, "");

/** 語句が出てくる単語に解説を結びつけ、最初に出てくる範囲を返す。 */
function linkPhrase(item, lines) {
  const target = (item.surface || item.phrase).split(/\s+/).map(normalizeWord).filter(Boolean);
  let first = null;
  if (!target.length) return first;
  for (const words of lines) {
    for (let i = 0; i + target.length <= words.length; i++) {
      if (!target.every((t, k) => normalizeWord(words[i + k].w) === t)) continue;
      const hit = words.slice(i, i + target.length);
      // 後から波形に合わせて時刻を直すので、値ではなく単語を覚えておく
      const range = {
        get s() { return hit[0].s; },
        get e() { return hit[hit.length - 1].e; },
      };
      hit.forEach((word) => { word.note = item; word.phraseRange = range; });
      first ??= range;
    }
  }
  return first;
}
