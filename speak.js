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
    throw new Error("このブラウザでは録音できません");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((error) => {
    throw new Error(error.name === "NotAllowedError"
      ? "マイクの使用が許可されていません。ブラウザの設定で許可してください"
      : "マイクを使えません");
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
  renderShadow("お手本を聞いてから、録音して聞き比べます。");
}

function renderShadow(message, recording = false) {
  $("shadow-status").textContent = message;
  const buttons = recording
    ? [textButton("録音を止める", stopRecording, "recording wide")]
    : [
      textButton("お手本", playModel),
      textButton(shadow.blob ? "録り直す" : "録音する", recordShadow, "primary"),
    ];
  if (!recording && shadow.blob) {
    buttons.push(
      textButton("自分の声", () => playBlob(shadow.blob).catch(reportPlayError)),
      textButton("聞き比べる", compareShadow),
      textButton("Driveに保存", saveShadow)
    );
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
      renderShadow("録音できました。");
      compareShadow();
    });
    if (started) renderShadow("録音中… まねして言ってみよう", true);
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
  button.textContent = "保存中…";
  try {
    const attempt = await store.saveRecording(shadow.blob, {
      episodeId: state.loaded,
      kind: "shadow",
      prompt: sentenceText(state.sentences[shadow.index]),
      seconds: 0,
    });
    talk.attempts.push(attempt);
    button.textContent = "保存済み";
  } catch (error) {
    button.disabled = false;
    button.textContent = "Driveに保存";
    $("shadow-status").textContent = `保存できません: ${error.message}`;
  }
}

// ---------- 質問に答える ----------

// phase: idle → (prepare) → record → review → sending → result
const talk = {
  episodeId: null, tasks: [], index: 0, phase: "idle", left: 0, timer: null,
  blob: null, url: null, seconds: 0, saved: null, feedback: null, error: "", attempts: [],
};
const TASK_NAMES = { opinion: "意見を言う", summary: "要約する", roleplay: "役になって話す" };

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
    if (talk.episodeId === episodeId) renderAttempts(`記録を読み込めません: ${error.message}`);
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

/** 録音を先に保存し、その後でフィードバックをもらう。途中で失敗しても録音は残る。 */
async function sendAnswer(withFeedback) {
  const { blob, episodeId } = talk;
  const task = talk.tasks[talk.index];
  const current = () => talk.blob === blob; // 送信中に録り直しや移動をしていないか
  const previous = talk.attempts.findLast((a) => a.prompt === task.prompt && a.feedback);
  talk.error = "";
  setPhase("sending");
  try {
    if (!talk.saved) {
      const attempt = await store.saveRecording(blob, {
        episodeId, kind: "answer", prompt: task.prompt, seconds: talk.seconds,
      });
      if (!current()) return;
      talk.saved = attempt;
      talk.attempts.push(attempt);
      renderAttempts();
    }
    if (withFeedback) {
      const wav = encodeWav(await decodeAudio(blob, FEEDBACK_RATE), FEEDBACK_RATE);
      const feedback = await store.feedback(wav, {
        recording: talk.saved.recording,
        prompt: task.prompt,
        targets: task.target_phrases,
        previous: previous?.feedback.fixes || null,
      });
      if (!current()) return;
      talk.saved.feedback = feedback;
      talk.feedback = feedback;
      renderAttempts();
    }
    setPhase("result");
  } catch (error) {
    if (!current()) return;
    talk.error = talk.saved
      ? `録音は保存しましたが、フィードバックを作れませんでした: ${error.message}`
      : `保存できません: ${error.message}`;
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
    add(textButton(`${PREPARE_SECONDS}秒考えてから話す`, prepare, "primary"),
      textButton("すぐ話す", recordAnswer));
  } else if (talk.phase === "starting") {
    add(element("p", "muted", "マイクを準備しています…"));
  } else if (talk.phase === "prepare") {
    add(element("p", "timer", clock(talk.left)),
      element("p", "muted", "言いたいことを1つ決め、理由を2つ考えよう"),
      textButton("話し始める", recordAnswer, "primary"));
  } else if (talk.phase === "record") {
    add(element("p", "timer live", clock(talk.left)), textButton("話し終わった", stopRecording, "recording"));
  } else if (talk.phase === "review") {
    add(player(talk.url),
      textButton(talk.saved ? "もう一度フィードバックを頼む" : "保存してフィードバックをもらう",
        () => sendAnswer(true), "primary"));
    if (!talk.saved) add(textButton("保存だけする", () => sendAnswer(false)));
    add(textButton("録り直す", recordAnswer),
      element("p", "hint",
        "録音はGoogle Driveの「EnglishTrainer_録音」に保存され、フィードバックのときはGemini APIに送られます。仕事の未公開情報や、ほかの人の声は録音しないでください。"));
  } else if (talk.phase === "sending") {
    add(element("p", "muted", "送っています。フィードバックは30秒ほどかかることがあります…"));
  } else if (talk.phase === "result") {
    add(player(talk.url));
    if (talk.feedback) add(feedbackView(talk.feedback, talk.tasks[talk.index].target_phrases));
    else add(element("p", "muted", "録音を保存しました。"));
    add(textButton("もう一度話す", recordAnswer, "primary"));
  }
  return actions;
}

function renderTalk() {
  const task = talk.tasks[talk.index];
  if (!task) {
    $("talk").replaceChildren(element("p", "empty", "この教材には話す課題がありません。"));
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
  card.append(element("p", "muted", `長さの目安: ${task.seconds}秒まで`));
  if (task.target_phrases.length) {
    const phrases = element("div", "tags");
    phrases.append(element("span", "muted", "使ってみよう"),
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
    box.append(element("p", "", "声を聞き取れませんでした。静かな所で、もう一度試してください。"));
    return box;
  }
  const add = (title, ...parts) => box.append(element("h3", "", title), ...parts);
  add("よかった点", element("p", "", feedback.good_ja));
  if (feedback.progress_ja) add("前回からの変化", element("p", "", feedback.progress_ja));
  if (feedback.fixes.length) {
    add("直すともっと伝わる", ...feedback.fixes.map((fix) => {
      const item = element("div", "fix");
      item.append(english("p", "before", fix.original), english("p", "after", fix.better),
        element("p", "muted", fix.reason_ja),
        addCardButton({
          phrase: fix.phrase, meaning_ja: fix.meaning_ja, usage_ja: fix.reason_ja, example: fix.better,
        }, fix.better, fix.phrase));
      return item;
    }));
  }
  add("自然な言い方", english("p", "", feedback.natural),
    textButton("読み上げを聞く", () => speak(feedback.natural)));
  if (targets?.length) {
    const used = new Set(feedback.used_phrases.map(cardId));
    add("使ってみたい語句", ...targets.map((p) =>
      element("p", "", `${used.has(cardId(p)) ? "✓ 使えた" : "次に挑戦"}: ${p}`)));
  }
  add("話した内容", english("p", "muted", feedback.transcript));
  if (feedback.unclear_words.length) {
    box.append(element("p", "muted", `聞き取りにくかった語: ${feedback.unclear_words.join(", ")}`));
  }
  return box;
}

function renderAttempts(message = "") {
  const items = [...talk.attempts].reverse().map((attempt) => {
    const li = element("li");
    const details = element("details");
    const date = new Date(attempt.at).toLocaleString("ja-JP", {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
    details.append(element("summary", "",
      `${date}　${attempt.kind === "shadow" ? "まねる" : "話す"}${attempt.feedback ? "・フィードバックあり" : ""}`));
    // 開いたときに初めて中身を作る。録音も、押されるまで取り寄せない
    details.addEventListener("toggle", () => {
      if (details.open && details.children.length === 1) details.append(attemptBody(attempt));
    });
    li.append(details);
    return li;
  });
  if (!items.length) items.push(element("li", "empty", message || "まだ記録がありません。"));
  $("attempts").replaceChildren(...items);
}

function attemptBody(attempt) {
  const body = element("div", "stack");
  const load = textButton("録音を聞く", async () => {
    load.disabled = true;
    load.textContent = "読み込んでいます…";
    try {
      load.replaceWith(player(URL.createObjectURL(await store.getRecording(attempt.recording))));
    } catch (error) {
      load.disabled = false;
      load.textContent = `聞けません: ${error.message}`;
    }
  });
  const remove = textButton("この記録を削除", async () => {
    if (!confirm("録音とフィードバックを削除しますか？録音はDriveのゴミ箱に移ります。")) return;
    remove.disabled = true;
    try {
      await store.deleteRecording(attempt.recording);
      talk.attempts = talk.attempts.filter((a) => a !== attempt);
      renderAttempts();
    } catch (error) {
      remove.disabled = false;
      showMessage(`削除できません: ${error.message}`);
    }
  });
  body.append(english("p", "muted", attempt.prompt), load);
  if (attempt.feedback) body.append(feedbackView(attempt.feedback));
  body.append(remove);
  return body;
}
