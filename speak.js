"use strict";
// 話す機能。文をまねる練習と、質問に答えてフィードバックをもらう練習。

const PREPARE_SECONDS = 30;
const SHADOW_LIMIT = 30;     // まねる録音の上限(秒)
const FEEDBACK_RATE = 16000; // Gemini に送る WAV のサンプリング周波数

// ---------- 録音 ----------

const recorder = { media: null, limit: null, token: 0 };

/** 録音を始める。止めるか上限に達すると、onDone に録音を渡す。 */
async function startRecording(limit, onDone) {
  cancelRecording();
  const token = recorder.token;
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    throw new Error("This browser cannot record audio");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((error) => {
    throw new Error(error.name === "NotAllowedError"
      ? "Microphone access is off. Allow it in your browser settings"
      : "The microphone is not available");
  });
  const release = () => stream.getTracks().forEach((track) => track.stop());
  if (token !== recorder.token) { // 許可を待つ間に取り消された
    release();
    return false;
  }
  const media = new MediaRecorder(stream);
  const chunks = [];
  media.addEventListener("dataavailable", (event) => chunks.push(event.data));
  media.addEventListener("stop", () => {
    release();
    if (token === recorder.token) onDone(new Blob(chunks, { type: media.mimeType }));
  });
  media.start();
  recorder.media = media;
  recorder.limit = setTimeout(stopRecording, limit * 1000);
  return true;
}

function stopRecording() {
  clearTimeout(recorder.limit);
  if (recorder.media?.state === "recording") recorder.media.stop();
  recorder.media = null;
}

/** 録音を捨てて止める。画面を離れるときにも呼ぶ。 */
function cancelRecording() {
  recorder.token += 1;
  stopRecording();
  clearInterval(talk.timer);
  if (["starting", "prepare", "record"].includes(talk.phase)) setPhase("idle");
}

// ---------- 文をまねる ----------

const shadow = { index: 0, blob: null };

function openShadow(index) {
  pausePlayback();
  closePanel();
  setCurrent(index);
  Object.assign(shadow, { index, blob: null });
  showPanel("shadow");
  renderShadow("Listen to the model, then record yourself and compare.");
}

function renderShadow(message, recording = false) {
  $("shadow-status").textContent = message;
  const buttons = recording
    ? [textButton("Stop", stopRecording, "recording wide")]
    : [
      textButton("Model", playModel),
      textButton(shadow.blob ? "Record again" : "Record", recordShadow, "primary"),
    ];
  if (!recording && shadow.blob) {
    buttons.push(
      textButton("My voice", () => playBlob(shadow.blob).catch(reportPlayError)),
      textButton("Compare", compareShadow),
      textButton("Save to Drive", saveShadow)
    );
  }
  if (state.mode === "hide") {
    const { el: row } = state.sentences[shadow.index];
    buttons.push(textButton(isRevealed(row) ? "Hide text" : "Show text",
      () => revealText(row, !isRevealed(row)), "text-toggle"));
  }
  $("shadow-actions").replaceChildren(...buttons);
}

const playModel = () => preview(state.sentences[shadow.index], state.rate);

async function recordShadow() {
  pausePlayback();
  clip.audio.pause();
  try {
    const started = await startRecording(SHADOW_LIMIT, (blob) => {
      shadow.blob = blob;
      renderShadow("Recorded.");
      compareShadow();
    });
    if (started) renderShadow("Recording… say the sentence", true);
  } catch (error) {
    renderShadow(error.message);
  }
}

/** お手本に続けて、自分の声を流す。 */
async function compareShadow() {
  const { blob } = shadow;
  try {
    await playClip(state.sentences[shadow.index], state.rate);
    clip.audio.addEventListener("ended", () => {
      if (shadow.blob === blob && !$("panel-shadow").hidden) playBlob(blob).catch(reportPlayError);
    }, { once: true });
  } catch (error) {
    reportPlayError(error);
  }
}

async function saveShadow(event) {
  const button = event.target;
  button.disabled = true;
  button.textContent = "Saving…";
  try {
    const attempt = await store.saveRecording(shadow.blob, {
      episodeId: state.loaded,
      kind: "shadow",
      prompt: sentenceText(state.sentences[shadow.index]),
      seconds: 0,
    });
    addActivity("speak", 1);
    talk.attempts.push(attempt);
    renderAttempts();
    button.textContent = "Saved";
  } catch (error) {
    button.disabled = false;
    button.textContent = "Save to Drive";
    $("shadow-status").textContent = `Could not save: ${error.message}`;
  }
}

// ---------- 質問に答える ----------

// phase: idle → (prepare) → record → review → sending → result
const talk = {
  episodeId: null, tasks: [], index: 0, phase: "idle", left: 0, timer: null,
  blob: null, url: null, seconds: 0, saved: null, feedback: null, error: "", attempts: [],
};
const TASK_NAMES = { opinion: "Opinion", summary: "Summary", roleplay: "Role-play" };

async function openTalk(episodeId, episode) {
  Object.assign(talk, {
    episodeId, tasks: episode.speaking, index: 0, attempts: [],
  });
  resetAnswer();
  try {
    const attempts = await store.getSpeaking(episodeId);
    if (talk.episodeId !== episodeId) return;
    talk.attempts = attempts;
    renderAttempts();
  } catch (error) {
    if (talk.episodeId === episodeId) renderAttempts(`Could not load your history: ${error.message}`);
  }
}

function resetAnswer() {
  if (talk.url) URL.revokeObjectURL(talk.url);
  Object.assign(talk, { phase: "idle", blob: null, url: null, saved: null, feedback: null, error: "" });
}

function setPhase(phase) {
  talk.phase = phase;
  renderTalk();
}

/** 1秒ごとに数え下ろす。0 になったら onEnd を呼ぶ。 */
function countDown(seconds, onEnd) {
  clearInterval(talk.timer);
  const end = Date.now() + seconds * 1000;
  talk.left = seconds;
  talk.timer = setInterval(() => {
    talk.left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    const timer = document.querySelector("#talk .timer");
    if (timer) timer.textContent = clock(talk.left);
    if (talk.left === 0) {
      clearInterval(talk.timer);
      onEnd?.();
    }
  }, 250);
}

function prepare() {
  resetAnswer();
  countDown(PREPARE_SECONDS, recordAnswer);
  setPhase("prepare");
}

async function recordAnswer() {
  clearInterval(talk.timer);
  clip.audio.pause();
  const limit = talk.tasks[talk.index].seconds;
  resetAnswer();
  setPhase("starting");
  let startedAt = 0;
  try {
    const started = await startRecording(limit, (blob) => {
      clearInterval(talk.timer);
      Object.assign(talk, {
        blob, url: URL.createObjectURL(blob), seconds: Math.round((Date.now() - startedAt) / 1000),
      });
      setPhase("review");
    });
    if (!started) return;
    startedAt = Date.now();
    countDown(limit);
    setPhase("record");
  } catch (error) {
    talk.error = error.message;
    setPhase("idle");
  }
}

/** 保存済みの録音にフィードバックをもらい、記録に書き加える。 */
async function requestFeedback(blob, attempt) {
  const task = talk.tasks.find((t) => t.prompt === attempt.prompt);
  const previous = talk.attempts.findLast(
    (a) => a.prompt === attempt.prompt && a.feedback && a.at < attempt.at
  );
  // WAV にできない端末では、録音したままの形式で送る
  const audio = await decodeAudio(blob, FEEDBACK_RATE)
    .then((samples) => encodeWav(samples, FEEDBACK_RATE), () => blob);
  attempt.feedback = await store.feedback(audio, {
    recording: attempt.recording,
    prompt: attempt.prompt,
    targets: task?.target_phrases || [],
    previous: previous?.feedback.fixes || null,
  });
}

/** 録音を先に保存し、その後でフィードバックをもらう。途中で失敗しても録音は残る。 */
async function sendAnswer(withFeedback) {
  const { blob, episodeId } = talk;
  const task = talk.tasks[talk.index];
  const current = () => talk.blob === blob; // 送信中に録り直しや移動をしていないか
  talk.error = "";
  setPhase("sending");
  try {
    if (!talk.saved) {
      const attempt = await store.saveRecording(blob, {
        episodeId, kind: "answer", prompt: task.prompt, seconds: talk.seconds,
      });
      if (!current()) return;
      addActivity("speak", 1);
      talk.saved = attempt;
      talk.attempts.push(attempt);
      renderAttempts();
    }
    if (withFeedback) {
      const { saved } = talk;
      await requestFeedback(blob, saved);
      if (!current()) return;
      talk.feedback = saved.feedback;
      renderAttempts();
    }
    setPhase("result");
  } catch (error) {
    if (!current()) return;
    talk.error = talk.saved
      ? `Your recording is saved, but feedback failed: ${error.message}`
      : `Could not save: ${error.message}`;
    setPhase("review");
  }
}

// ---------- 質問の表示 ----------

function player(url) {
  const el = element("audio");
  el.controls = true;
  el.src = url;
  return el;
}

function talkActions() {
  const actions = element("div", "stack");
  const add = (...parts) => actions.append(...parts);
  if (talk.phase === "idle") {
    add(textButton(`Prepare for ${PREPARE_SECONDS} sec`, prepare, "primary"),
      textButton("Speak now", recordAnswer));
  } else if (talk.phase === "starting") {
    add(element("p", "muted", "Getting the microphone ready…"));
  } else if (talk.phase === "prepare") {
    add(element("p", "timer", clock(talk.left)),
      element("p", "muted", "Pick one main point and two reasons."),
      textButton("Start speaking", recordAnswer, "primary"));
  } else if (talk.phase === "record") {
    add(element("p", "timer live", clock(talk.left)), textButton("Finish", stopRecording, "recording"));
  } else if (talk.phase === "review") {
    add(player(talk.url),
      textButton(talk.saved ? "Try feedback again" : "Save and get feedback",
        () => sendAnswer(true), "primary"));
    if (!talk.saved) add(textButton("Save only", () => sendAnswer(false)));
    add(textButton("Record again", recordAnswer),
      element("p", "hint",
        "Recordings are saved in your Drive folder \"EnglishTrainer_録音\" and sent to the Gemini API for feedback. Do not record confidential work or other people's voices."));
  } else if (talk.phase === "sending") {
    add(element("p", "muted", "Sending… feedback can take a minute or two when Gemini is busy."));
  } else if (talk.phase === "result") {
    add(player(talk.url));
    if (talk.feedback) add(feedbackView(talk.feedback, talk.tasks[talk.index].target_phrases));
    else add(element("p", "muted", "Recording saved."));
    add(textButton("Speak again", recordAnswer, "primary"));
  }
  return actions;
}

function renderTalk() {
  const task = talk.tasks[talk.index];
  if (!task) {
    $("talk").replaceChildren(element("p", "empty", "This lesson has no speaking task."));
    return;
  }
  const parts = [];
  const busy = !["idle", "review", "result"].includes(talk.phase);
  if (talk.tasks.length > 1) {
    const tabs = element("div", "chips");
    talk.tasks.forEach((t, i) => {
      const button = chip(TASK_NAMES[t.type] || t.type, i === talk.index, () => {
        resetAnswer();
        talk.index = i;
        renderTalk();
      });
      button.disabled = busy;
      tabs.append(button);
    });
    parts.push(tabs);
  }
  const card = element("div", "card");
  card.append(english("p", "question", task.prompt));
  if (task.prompt_ja) card.append(element("p", "muted", task.prompt_ja));
  card.append(element("p", "muted", `Up to ${task.seconds} sec`));
  if (task.target_phrases.length) {
    const phrases = element("div", "tags");
    phrases.append(element("span", "muted", "Try using"),
      ...task.target_phrases.map((p) => english("span", "tag", p)));
    card.append(phrases);
  }
  parts.push(card);
  if (talk.error) parts.push(element("p", "error", talk.error));
  parts.push(talkActions());
  $("talk").replaceChildren(...parts);
}

// ---------- フィードバックと記録 ----------

function feedbackView(feedback, targets) {
  const box = element("div", "feedback");
  if (!feedback.transcript.trim()) {
    box.append(element("p", "", "No speech was detected. Try again in a quiet place."));
    return box;
  }
  const add = (title, ...parts) => box.append(element("h3", "", title), ...parts);
  if (feedback.scores) add("Score", scoreView(feedback.scores));
  else if (feedback.scores === null) {
    box.append(element("p", "hint", "Too short to score. Say at least 20 words next time."));
  }
  add("What worked", element("p", "", feedback.good_ja));
  if (feedback.progress_ja) add("Since last time", element("p", "", feedback.progress_ja));
  if (feedback.fixes.length) {
    add("Improve", ...feedback.fixes.map((fix) => {
      const item = element("div", "fix");
      item.append(english("p", "before", fix.original), english("p", "after", fix.better),
        element("p", "muted", fix.reason_ja),
        addCardButton({
          phrase: fix.phrase, meaning_ja: fix.meaning_ja, usage_ja: fix.reason_ja, example: fix.better,
        }, fix.better, fix.phrase));
      return item;
    }));
  }
  add("Natural version", english("p", "", feedback.natural),
    textButton("Listen", () => speak(feedback.natural)));
  if (targets?.length) {
    const used = new Set(feedback.used_phrases.map(cardId));
    add("Target phrases", ...targets.map((p) =>
      element("p", "", `${used.has(cardId(p)) ? "✓ Used" : "Next time"}: ${p}`)));
  }
  add("What you said", english("p", "muted", feedback.transcript));
  if (feedback.unclear_words.length) {
    box.append(element("p", "muted", `Hard to hear: ${feedback.unclear_words.join(", ")}`));
  }
  return box;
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

function attemptLabel(attempt) {
  const date = new Date(attempt.at).toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const kind = attempt.kind === "shadow" ? "Shadowing" : "Speaking";
  const score = attempt.feedback?.scores && `Score ${attempt.feedback.scores.overall}`;
  return [date, kind, score || (attempt.feedback && "Feedback")].filter(Boolean).join(" · ");
}

function renderAttempts(message = "") {
  const items = [...talk.attempts].reverse().map((attempt) => {
    const li = element("li");
    const details = element("details");
    details.append(element("summary", "", attemptLabel(attempt)));
    // 開いたときに初めて中身を作る。録音も、押されるまで取り寄せない
    details.addEventListener("toggle", () => {
      if (details.open && details.children.length === 1) details.append(attemptBody(attempt));
    });
    li.append(details);
    return li;
  });
  if (!items.length) items.push(element("li", "empty", message || "No recordings yet."));
  $("attempts").replaceChildren(...items);
}

/** フィードバックのない記録に置くボタン。失敗した録音でも、録り直さずに頼める。 */
function feedbackButton(attempt) {
  const error = element("p", "error", "");
  const button = textButton("Get feedback", async () => {
    button.disabled = true;
    button.textContent = "Creating feedback…";
    error.textContent = "";
    try {
      await requestFeedback(await store.getRecording(attempt.recording), attempt);
      const summary = button.closest("details").querySelector("summary");
      summary.textContent = attemptLabel(attempt);
      button.replaceWith(feedbackView(attempt.feedback));
    } catch (problem) {
      button.disabled = false;
      button.textContent = "Get feedback";
      error.textContent = `Feedback failed: ${problem.message}`;
    }
  });
  return [button, error];
}

function attemptBody(attempt) {
  const body = element("div", "stack");
  const load = textButton("Play recording", async () => {
    load.disabled = true;
    load.textContent = "Loading…";
    try {
      load.replaceWith(player(URL.createObjectURL(await store.getRecording(attempt.recording))));
    } catch (error) {
      load.disabled = false;
      load.textContent = `Could not play: ${error.message}`;
    }
  });
  const remove = textButton("Delete", async () => {
    if (!confirm("Delete this recording and its feedback? The recording moves to the Drive trash.")) return;
    remove.disabled = true;
    try {
      await store.deleteRecording(attempt.recording);
      talk.attempts = talk.attempts.filter((a) => a !== attempt);
      renderAttempts();
    } catch (error) {
      remove.disabled = false;
      showMessage(`Could not delete: ${error.message}`);
    }
  });
  body.append(english("p", "muted", attempt.prompt), load);
  if (attempt.feedback) body.append(feedbackView(attempt.feedback));
  else if (attempt.kind !== "shadow") body.append(...feedbackButton(attempt));
  body.append(remove);
  return body;
}
