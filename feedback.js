"use strict";
// 話した後のフィードバックの表示と、直した文の言い直し(Say it)。
// 教材の Speak・Free talk・Progress の週のまとめで共用する。

// 直しの種類。gas/Code.gs の MISTAKES とそろえる
const MISTAKES = {
  article: "Articles (a / the)", tense: "Tenses", preposition: "Prepositions",
  number: "Singular / plural", word_choice: "Word choice", word_order: "Word order",
  linking: "Linking ideas", other: "Other",
};

// ---------- 話し方の数字 ----------

const PAUSE = 1;       // これ以上の間を数える(秒)
const FRAME = 0.02;    // 音の大きさを測る幅(秒)
const BLIP = 0.08;     // 間の途中のこれより短い音は、物音とみなす(秒)

/** 波形から、話している途中の長い間を数える。声と雑音を区別できなければ null。 */
function measurePauses(samples, rate) {
  const size = Math.round(FRAME * rate);
  const levels = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let sum = 0;
    for (let k = i; k < i + size; k++) sum += samples[k] * samples[k];
    levels.push(Math.sqrt(sum / size));
  }
  if (levels.length * FRAME < 3) return null;
  const sorted = [...levels].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.1)];
  const voice = sorted[Math.floor(sorted.length * 0.9)];
  if (voice < 0.004 || voice < noise * 1.5) return null;
  // 間のない話し方では、小さい方も声なので、声の3割より上には置かない
  const limit = Math.max(Math.min(noise * 2, voice * 0.3), voice * 0.08, 0.002);

  // 声のある区間を並べ、短い物音は捨てる
  const runs = [];
  levels.forEach((level, i) => {
    if (level < limit) return;
    const last = runs.at(-1);
    if (last && last.to === i - 1) last.to = i;
    else runs.push({ from: i, to: i });
  });
  // 声の中の小さな途切れをつないでから、残った短い音を外す
  const joined = [];
  for (const run of runs) {
    const last = joined.at(-1);
    if (last && (run.from - last.to) * FRAME < 0.15) last.to = run.to;
    else joined.push({ ...run });
  }
  const speech = joined.filter((r) => (r.to - r.from + 1) * FRAME >= BLIP);
  const gaps = speech.slice(1)
    .map((r, i) => (r.from - speech[i].to - 1) * FRAME)
    .filter((gap) => gap >= PAUSE);
  const tenth = (x) => Math.round(x * 10) / 10;
  return {
    pauses: gaps.length,
    longest: tenth(Math.max(0, ...gaps)),
    silence: tenth(gaps.reduce((a, b) => a + b, 0)),
  };
}

const FILLER = /\b(u+m+|u+h+|e+r+m*|h+m+|m{2,}|a+h+)\b/gi;
// くり返しを数えない、ありふれた語
const COMMON = new Set(("the and for that this with have has had are was were you your our they their "
  + "them there then than but not can could will would should about from what when where which who how "
  + "because just also very really like think know want need make more some any all out into get got its "
  + "it's i'm don't yes yeah well been being did does doing one two").split(" "));

/** 書き起こしと録音の長さから、話し方の数字を出す。 */
function speechStats({ seconds, prompt, feedback }) {
  const text = feedback.transcript.replace(/’/g, "'");
  const words = (text.match(/[A-Za-z0-9][A-Za-z0-9']*/g) || []).map((w) => w.toLowerCase());
  const fillers = text.match(FILLER) || [];
  const spoken = words.filter((w) => !new RegExp(`^(?:${FILLER.source})$`, "i").test(w));
  const restarts = spoken.filter((w, i) => i && w === spoken[i - 1] && !["that", "had", "very"].includes(w)).length;
  const asked = new Set((prompt.match(/[A-Za-z']+/g) || []).map((w) => w.toLowerCase()));
  const counts = new Map();
  for (const word of spoken) {
    if (word.length > 2 && !COMMON.has(word) && !asked.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
  }
  const often = [...counts].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return {
    wpm: words.length >= 20 && seconds >= 5 ? Math.round((words.length / seconds) * 60) : null,
    fillers: fillers.length, restarts, often, ...feedback.speech,
  };
}

function deliveryView(attempt, previous) {
  const now = speechStats(attempt);
  const before = previous ? speechStats(previous) : {};
  const box = element("dl", "delivery");
  const add = (label, value, last = "") => {
    const data = element("dd", "", value);
    if (last !== "") data.append(element("span", "muted", ` · last time ${last}`));
    box.append(element("dt", "muted", label), data);
  };
  if (now.wpm) add("Pace", `${now.wpm} words/min`, before.wpm ?? "");
  if (now.pauses !== undefined) {
    add("Pauses", now.pauses ? `${now.pauses} over ${PAUSE} sec, longest ${now.longest} sec` : `None over ${PAUSE} sec`,
      before.pauses ?? "");
  }
  add("Um, uh", String(now.fillers), before.fillers ?? "");
  add("Repeated words", String(now.restarts), before.restarts ?? "");
  if (now.often.length) add("Used often", now.often.map(([word, n]) => `${word} ×${n}`).join(", "));
  return box;
}

// ---------- 言い直し(Say it) ----------

const SAY_LIMIT = 20;   // 言い直しの録音の上限(秒)
const SAY_PASS = 90;    // 合格とする、合った語の割合(%)

/** 本文と答えの違いを1行で出す。抜けた語と余分な語に印を付ける。 */
function diffLine(parts) {
  const line = english("p", "dictation-diff");
  for (const { kind, text } of parts) {
    line.append(element(kind === "ok" ? "span" : kind === "miss" ? "mark" : "s", kind, text), " ");
  }
  return line;
}

/** お手本に続けて、録音した声を流す。box が画面から消えていたら流さない。 */
function playAfterModel(text, blob, box) {
  speak(text, () => {
    if (box.offsetParent && !recorder.media) playBlob(blob).catch(() => {}); // 鳴らせない端末では「My voice」を押す
  });
}

/**
 * お手本を聞き、言い直して確かめるボタンの組。
 * said は前に合格した時刻。onPass は合格を記録に残す処理。more は後ろに並べるボタン。
 */
function sayIt(text, { said = null, onPass = () => {}, more = [] } = {}) {
  const box = element("div", "say");
  const actions = element("div", "actions");
  const result = element("div", "say-result");
  result.setAttribute("role", "status");
  box.append(actions, result);
  const show = {
    idle(blob = null) {
      actions.replaceChildren(
        textButton("Listen", () => speak(text)),
        textButton(said ? "✓ Said it" : blob ? "Say it again" : "Say it", record),
        ...(blob ? [textButton("My voice", () => {
          speechSynthesis.cancel();
          playBlob(blob).catch(reportPlayError);
        })] : []),
        ...more);
    },
    recording() {
      actions.replaceChildren(textButton("Stop", stopRecording, "recording"));
      result.replaceChildren(element("p", "hint", "Recording… say the sentence."));
    },
  };
  const note = (message, kind = "hint") => result.replaceChildren(element("p", kind, message));

  async function record() {
    if (["starting", "prepare", "record"].includes(talk.phase)) {
      note("Finish your answer first.");
      return;
    }
    latest = null;
    speechSynthesis.cancel();
    clip.audio.pause();
    result.replaceChildren();
    try {
      const started = await startRecording(SAY_LIMIT, check, () => {
        show.idle();
        result.replaceChildren();
      });
      if (started) show.recording();
    } catch (error) {
      show.idle();
      note(error.message, "error");
    }
  }

  let latest = null; // 確かめている録音。待つ間に録り直したら、前の結果は出さない

  async function check(blob) {
    latest = blob;
    show.idle(blob);
    note("Checking…");
    playAfterModel(text, blob, box);
    try {
      const audio = await decodeAudio(blob, FEEDBACK_RATE)
        .then((samples) => encodeWav(samples, FEEDBACK_RATE), () => blob);
      const heard = (await store.sayAgain(audio)).trim();
      if (latest !== blob) return;
      if (!heard) {
        note("No speech was detected. Try again closer to the microphone.");
        return;
      }
      const graded = gradeDictation(text.split(/\s+/).filter(Boolean), heard);
      const passed = percent(graded) >= SAY_PASS;
      result.replaceChildren(
        element("p", passed ? "passed" : "", passed ? "✓ Clear. You said it." : `${graded.correct} of ${graded.total} words were clear.`),
        diffLine(graded.parts), english("p", "muted", `Heard: ${heard}`));
      if (passed && !said) {
        said = Date.now();
        show.idle(blob);
        await Promise.resolve(onPass(said)).catch(() => {}); // 印だけなので、残せなくても練習は続ける
      }
    } catch (error) {
      if (latest === blob) note(`Could not check: ${error.message}`, "error");
    }
  }

  show.idle();
  return box;
}

/** フィードバックの中の1件に、合格の印を付ける。 */
const sayItem = (attempt, part, index, text, more = []) => {
  const item = attempt.feedback[part][index];
  return sayIt(text, {
    said: item.said,
    more,
    onPass(at) {
      item.said = at;
      return store.markSaid({ recording: attempt.recording, part, index });
    },
  });
};

// ---------- フィードバック ----------

/** 前の版のフィードバックも、ある項目だけで表示する。 */
function feedbackView(attempt, { previous = null, onAnswer = null } = {}) {
  const { feedback } = attempt;
  const targets = attempt.targets || [];
  const box = element("div", "feedback");
  if (!feedback.transcript.trim()) {
    box.append(element("p", "", "No speech was detected. Try again in a quiet place."));
    return box;
  }
  const add = (title, ...parts) => box.append(element("h3", "", title), ...parts);
  const fold = (title, ...parts) => {
    const details = element("details", "fold");
    details.append(element("summary", "", title), ...parts);
    box.append(details);
  };

  if (feedback.scores) add("Score", scoreView(feedback.scores));
  else if (feedback.scores === null) {
    box.append(element("p", "hint", "Too short to score. Say at least 20 words next time."));
  }
  if (feedback.reply) add("Reply", replyView(feedback.reply, onAnswer));
  add("What worked", element("p", "", feedback.good_ja));
  if (feedback.progress_ja) add("Since last time", element("p", "", feedback.progress_ja));
  if (feedback.fixes.length) add("Improve", ...feedback.fixes.map((fix, i) => fixView(attempt, fix, i)));
  if (feedback.reply) add("Delivery", deliveryView(attempt, previous));
  if (feedback.sounds?.length) {
    add("Clearer sounds", ...feedback.sounds.map((sound, i) => {
      const item = element("div", "fix");
      const head = english("p", "after", sound.word);
      if (sound.heard) head.append(element("span", "muted", ` sounded like “${sound.heard}”`));
      item.append(head, element("p", "muted", sound.tip_ja), english("p", "", sound.phrase),
        sayItem(attempt, "sounds", i, sound.phrase));
      return item;
    }));
  }
  if (targets.length) {
    const used = new Set(feedback.used_phrases.map(cardId));
    add("Target phrases", ...targets.map((p) =>
      element("p", "", `${used.has(cardId(p)) ? "✓ Used" : "Next time"}: ${p}`)));
  }
  fold("Natural version", english("p", "", feedback.natural),
    textButton("Listen", () => speak(feedback.natural)));
  fold("What you said", english("p", "muted", feedback.transcript));
  if (feedback.unclear_words?.length) {
    box.append(element("p", "muted", `Hard to hear: ${feedback.unclear_words.join(", ")}`));
  }
  return box;
}

/** 聞き手としての返事。質問には、そのまま答えられる。 */
function replyView(reply, onAnswer) {
  const box = element("div", "reply");
  const text = [reply.en, reply.question].filter(Boolean).join(" ");
  const actions = element("div", "actions");
  actions.append(textButton("Listen", () => speak(text)));
  if (onAnswer && reply.question) actions.append(textButton("Answer this", () => onAnswer(reply.question)));
  const comment = (label, ja) => {
    const p = element("p", "");
    p.append(element("strong", "", `${label} `), ja);
    return p;
  };
  box.append(english("p", "bubble", text), actions);
  if (reply.landed_ja) box.append(comment("Came across:", reply.landed_ja));
  if (reply.missing_ja) box.append(comment("Add next time:", reply.missing_ja));
  return box;
}

/** 自分の文 → 自然な文 → 一段上の言い方。 */
function fixView(attempt, fix, index) {
  const item = element("div", "fix");
  const save = addCardButton({
    phrase: fix.phrase, meaning_ja: fix.meaning_ja, usage_ja: fix.reason_ja, example: fix.better,
  }, fix.better, fix.phrase);
  if (fix.type) item.append(element("span", "tag", MISTAKES[fix.type] || MISTAKES.other));
  item.append(english("p", "before", fix.original), english("p", "after", fix.better),
    element("p", "muted", fix.reason_ja), sayItem(attempt, "fixes", index, fix.better, [save]));
  if (fix.advanced) {
    const up = element("div", "advanced");
    up.append(element("span", "muted", "One level up"), english("p", "", fix.advanced),
      element("p", "muted", fix.advanced_ja), textButton("Listen", () => speak(fix.advanced)));
    item.append(up);
  }
  return item;
}

/** 総合点と4項目。横棒は長さだけで読めるよう、1色にする。 */
function scoreView(scores) {
  const box = element("div", "scores");
  const total = element("p", "score-total", String(scores.overall));
  total.append(element("small", "muted", ` / 100 · around ${levelOf(scores.overall)}`));
  box.append(total);
  for (const [skill, label] of Object.entries(SKILLS)) {
    if (skill === "overall") continue;
    const row = element("div", "score-row");
    const bar = element("progress");
    bar.max = 100;
    bar.value = scores[skill];
    bar.setAttribute("aria-label", label);
    row.append(element("span", "", label), bar, element("span", "score-value", String(scores[skill])));
    box.append(row);
  }
  return box;
}
