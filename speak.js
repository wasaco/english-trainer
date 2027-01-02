"use strict";
// 話す機能。文をまねる練習と、質問に答えてフィードバックをもらう練習。

const PREPARE_SECONDS = 30;
const SHADOW_LIMIT = 30;     // まねる録音の上限(秒)
const FEEDBACK_RATE = 16000; // Gemini に送る WAV のサンプリング周波数

// ---------- 録音 ----------

const recorder = { media: null, limit: null, token: 0, onCancel: null };

/** 録音を始める。止めるか上限に達すると onDone に録音を渡し、捨てられたら onCancel を呼ぶ。 */
async function startRecording(limit, onDone, onCancel = null) {
  cancelRecording();
  const token = recorder.token;
  recorder.onCancel = onCancel;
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
    if (token !== recorder.token) return;
    recorder.onCancel = null;
    onDone(new Blob(chunks, { type: media.mimeType }));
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
  const { onCancel } = recorder;
  recorder.onCancel = null;
  onCancel?.();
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

// 教材の Speak と Free talk で共用する。free は今どちらを表示しているか。
// phase: idle → (prepare) → record → review → sending → result
const talk = {
  free: false, episodeId: null, tasks: [], index: 0, phase: "idle", left: 0, timer: null,
  blob: null, url: null, seconds: 0, saved: null, feedback: null, error: "", attempts: [],
};
const TASK_NAMES = {
  opinion: "Opinion", summary: "Summary", roleplay: "Role-play", followup: "Follow-up",
  daily: "Everyday", work: "Work", explain: "Explain", whatif: "What if", words: "Your words",
};

const talkBox = () => $(talk.free ? "free-talk" : "talk");
const attemptsBox = () => $(talk.free ? "free-attempts" : "attempts");

/** 話す画面を開き、これまでの記録を取り寄せる。free は Free talk のとき true。 */
async function openTalk(episodeId, tasks, free = false) {
  Object.assign(talk, { free, episodeId, tasks, index: 0, attempts: [] });
  resetAnswer();
  renderTalk();
  renderAttempts("Loading…");
  try {
    const attempts = await store.getSpeaking(episodeId);
    if (talk.episodeId !== episodeId) return;
    // 取り寄せている間に録音した分は残す
    talk.attempts = [...attempts, ...talk.attempts.filter((a) => !attempts.some((b) => b.recording === a.recording))];
    renderAttempts();
    if (free) restoreTopics(attempts);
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
    const timer = talkBox().querySelector(".timer");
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

/** 比べる相手にする、前の回答。同じ質問への回答を優先し、Free talk ではなければ直前の回答。 */
function previousAnswer(attempt) {
  const earlier = talk.attempts.filter((a) => a.feedback?.transcript && a.at < attempt.at);
  return earlier.findLast((a) => a.prompt === attempt.prompt) || (talk.free ? earlier.at(-1) : undefined);
}

/** 保存済みの録音にフィードバックをもらい、記録に書き加える。 */
async function requestFeedback(blob, attempt) {
  const task = talk.tasks.find((t) => t.prompt === attempt.prompt);
  attempt.targets ||= task?.target_phrases || [];
  const previous = previousAnswer(attempt);
  let audio = blob; // WAV にできない端末では、録音したままの形式で送る
  let speech = null;
  try {
    const samples = await decodeAudio(blob, FEEDBACK_RATE);
    speech = measurePauses(samples, FEEDBACK_RATE);
    audio = encodeWav(samples, FEEDBACK_RATE);
  } catch {
    // 間の数字は出せないが、フィードバックはもらえる
  }
  attempt.feedback = await store.feedback(audio, {
    recording: attempt.recording,
    prompt: attempt.prompt,
    targets: attempt.targets,
    previous: previous?.feedback.fixes.map(({ original, better }) => ({ original, better })) || null,
    speech,
  });
  countSpoken(attempt.feedback.used_phrases);
}

/** フィードバックの質問に答える。今の質問の代わりに、続きの質問を置く。 */
function answerFollowUp(question) {
  if (["starting", "prepare", "record", "sending"].includes(talk.phase)) return;
  speechSynthesis.cancel();
  const task = {
    type: "followup", prompt: question, prompt_ja: "", target_phrases: [],
    seconds: talk.free ? prefs.talk : 60,
  };
  talk.tasks = talk.free ? [task] : [...talk.tasks.filter((t) => t.type !== "followup"), task];
  talk.index = talk.tasks.length - 1;
  if (talk.free) keepFollowUp(task);
  resetAnswer();
  renderTalk();
  window.scrollTo(0, 0);
}

/** 録音を先に保存し、その後でフィードバックをもらう。途中で失敗しても録音は残る。 */
async function sendAnswer(withFeedback) {
  const { blob, episodeId, free } = talk;
  const task = talk.tasks[talk.index];
  const current = () => talk.blob === blob; // 送信中に録り直しや移動をしていないか
  talk.error = "";
  setPhase("sending");
  try {
    if (!talk.saved) {
      const attempt = await store.saveRecording(blob, {
        episodeId, kind: "answer", prompt: task.prompt, seconds: talk.seconds,
        targets: task.target_phrases,
      });
      addActivity("speak", 1);
      if (free) countTopic(task);
      if (!current()) return;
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
      element("p", "muted", "Decide your main point and one example."),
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
    if (talk.feedback) add(attemptFeedback(talk.saved));
    else add(element("p", "muted", "Recording saved."));
    if (talk.free) add(textButton("Next topic", () => showTopic(true), "primary"));
    add(textButton("Speak again", recordAnswer, talk.free ? "" : "primary"));
  }
  return actions;
}

function renderTalk() {
  const task = talk.tasks[talk.index];
  const busy = !["idle", "review", "result"].includes(talk.phase);
  const parts = talk.free ? freeModes(busy) : [];
  if (!task) {
    parts.push(element("p", "empty", talk.free ? free.message : "This lesson has no speaking task."));
    talkBox().replaceChildren(...parts);
    return;
  }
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
  if (talk.free) card.append(element("span", "muted", TASK_NAMES[task.type] || "Topic"));
  card.append(english("p", "question", task.prompt));
  if (task.prompt_ja) card.append(element("p", "muted", task.prompt_ja));
  if (!talk.free) card.append(element("p", "muted", `Up to ${task.seconds} sec`));
  if (task.target_phrases.length) {
    const phrases = element("div", "tags");
    phrases.append(element("span", "muted", "Try using"),
      ...task.target_phrases.map((p) => english("span", "tag", p)));
    card.append(phrases);
  }
  if (task.hints?.length) card.append(hintView(task));
  parts.push(card);
  if (talk.error) parts.push(element("p", "error", talk.error));
  if (talk.free && talk.phase === "idle") parts.push(lengthPicker(task));
  parts.push(talkActions());
  if (talk.free && ["idle", "review"].includes(talk.phase)) {
    parts.push(textButton(talk.phase === "idle" ? "Skip" : "Discard and skip", () => showTopic(true), "wide skip-topic"));
  }
  talkBox().replaceChildren(...parts);
}

// ---------- 記録 ----------

const attemptFeedback = (attempt) =>
  feedbackView(attempt, { previous: previousAnswer(attempt), onAnswer: answerFollowUp });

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
  attemptsBox().replaceChildren(...items);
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
      button.replaceWith(attemptFeedback(attempt));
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
  if (attempt.feedback) body.append(attemptFeedback(attempt));
  else if (attempt.kind !== "shadow") body.append(...feedbackButton(attempt));
  if (talk.free) body.append(retryButton(attempt));
  body.append(remove);
  return body;
}
