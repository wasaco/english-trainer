"use strict";
// 教材の画面。本文の表示、再生、単語の欄。
//
// 再生には2種類ある。
// - 1文だけ: 文をタップするか、文の ▶ を押したとき。その文の終わりで必ず止まる
// - 続けて: 下の大きな ▶ を押したとき。最後まで進む

const audio = new Audio();
audio.preload = "auto";

const state = {
  wanted: null,      // 開こうとしている教材のID
  loaded: null,      // 表示中の教材のID
  episode: null,
  duration: 0,
  sentences: [],     // {words: [{w, s, e, el, note}], s, e, ja, index, el}
  timed: false,      // 文と単語の時刻があるか
  current: -1,       // 今いる文
  single: false,     // 1文だけの再生か
  slow: false,       // 今の文を Slow で再生しているか
  rate: 1,
  mode: "en",
  repeat: "off",
  stopAt: null,      // この時刻で止めて onStop を呼ぶ
  onStop: null,
  gapTimer: null,    // くり返しの待ち時間
  selected: null,
  audioUrl: null,
  savedAt: 0,        // 最後に位置を記録した時刻
  goTo: null,        // 開いた後に移る文(聞き取りの記録)
  loop: null,        // 本文のない教材の A–B くり返し {a, b}。b が null なら終わりを選ぶ前
  parts: [],         // 畳める区切り {title, from, to, head, body}。from・to は文の番号
  heard: [],         // 文ごとに、終わりまで聞いたら "1"、まだなら "0"
};

// これより長い音声は、波形をすべて展開するとメモリを使いすぎるので読み取らない(秒)
const LONG_AUDIO = 480;

const PLAY_ICON = "▶";
const PAUSE_ICON = "❚❚";

// ---------- 本文の表示 ----------

function renderSentence(sentence, hasJa) {
  const row = element("div", "sentence");
  row.dataset.index = sentence.index;
  const play = textButton(PLAY_ICON, null, "row-play");
  play.disabled = !state.timed;
  play.setAttribute("aria-label", "Play this sentence");
  const slow = textButton("", null, "row-slow");
  slow.disabled = !state.timed;
  slow.title = "Play slowly. Hold to change the speed";
  const side = element("div", "sentence-side");
  side.append(play, slow);

  const body = element("div", "sentence-body");
  const text = english("p", "en");
  for (const word of sentence.words) {
    word.el = element("span", word.note ? "w phrase" : "w", word.w);
    text.append(word.el, " ");
  }
  body.append(text);
  if (hasJa) body.append(element("p", "ja", sentence.ja));
  const tools = element("div", "sentence-tools");
  const dictate = iconButton("keyboard", "Dictate", "dictate-open");
  dictate.disabled = !state.timed;
  dictate.setAttribute("aria-pressed", "false");
  tools.append(iconButton("mic", "Shadow", "shadow-open"), dictate,
    iconButton("eye", "Show text", "text-toggle"), iconButton("bookmark", "Save", "missed-open"));
  body.append(tools);

  const toggle = textButton("JA", null, "ja-toggle");
  toggle.setAttribute("aria-label", "Japanese translation");
  row.append(side, body, toggle);
  sentence.el = row;
  return row;
}

const isRevealed = (row) => row.classList.contains("revealed");

/** 「No text」のまま、この文の本文だけを見せる・隠す。まねる欄のボタンの表示もそろえる。 */
function revealText(row, show) {
  row.classList.toggle("revealed", show);
  const label = show ? "Hide text" : "Show text";
  setIcon(row.querySelector(".text-toggle"), show ? "eyeOff" : "eye", label);
  const inPanel = document.querySelector("#shadow-actions .text-toggle");
  if (inPanel && row === state.sentences[shadow.index]?.el) inPanel.textContent = label;
  if (pick.index === Number(row.dataset.index)) renderPick();
}

// ---------- Slow の速さ ----------

const SLOW_SPEEDS = [0.5, 0.6, 0.7, 0.8, 0.9];

const slowOf = (sentence) => slowRate(state.loaded, sentence.id);
const currentRate = () =>
  (state.slow && state.sentences[state.current] ? slowOf(state.sentences[state.current]) : state.rate);

/** 文の Slow ボタンに、その文の速さを出す。 */
function showSlowRate(sentence) {
  const button = sentence.el.querySelector(".row-slow");
  const rate = slowOf(sentence);
  button.textContent = `${rate}×`;
  button.setAttribute("aria-label", `Play slowly (${rate}×)`);
}

/** すべての文の数字を出し直す。再生中の文は ❚❚ のままにする。 */
function showSlowRates() {
  state.sentences.forEach(showSlowRate);
  shown.active = null;
  if (state.loaded) updatePlayer();
}

/** 選べる速さ。設定が途中の値なら、いちばん近い数字と入れ替える。 */
function slowChoices() {
  if (SLOW_SPEEDS.includes(prefs.slow)) return SLOW_SPEEDS;
  const gap = (rate) => Math.abs(rate - prefs.slow);
  const near = SLOW_SPEEDS.reduce((a, b) => (gap(b) < gap(a) ? b : a));
  return SLOW_SPEEDS.map((rate) => (rate === near ? prefs.slow : rate));
}

function closeSpeeds() {
  const open = document.querySelector(".speed-tools");
  open?.closest(".sentence").classList.remove("choosing");
  open?.remove();
  return Boolean(open);
}

/** 文の下のアイコンの列を、速さの列に入れ替える。開いていれば閉じる。 */
function toggleSpeeds(sentence) {
  if (closeSpeeds()) return;
  const list = element("div", "speed-tools");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Slow speed for this sentence");
  for (const rate of slowChoices()) {
    const button = textButton(String(rate), () => {
      setSlowRate(state.loaded, sentence.id, rate);
      closeSpeeds();
      showSlowRates();
      playSentence(sentence.index, true, true);
    });
    button.setAttribute("aria-pressed", String(rate === slowOf(sentence)));
    list.append(button);
  }
  sentence.el.classList.add("choosing");
  sentence.el.querySelector(".sentence-tools").after(list);
}

function renderScript(episode) {
  const roles = Object.fromEntries(
    episode.speakers.map((s) => [s.id, [s.name, s.role].filter(Boolean).join(" · ")])
  );
  state.parts = splitParts(episode);
  const starts = new Map(state.parts.map((part) => [part.from, part]));
  const blocks = state.parts.map(renderPart);
  let box = null; // 今の区切りの入れ物。区切りがなければ本文に直接置く
  let previous = null;
  for (const line of episode.lines) {
    let turn = null;
    for (const sentence of line.sentences) {
      const part = starts.get(sentence.index);
      if (part) {
        box = part.body;
        previous = null; // 開いた区切りだけを見ても、話し手が分かるようにする
      }
      if (!turn || part) {
        turn = element("div", "turn");
        if (line.speaker !== previous && episode.speakers.length > 1) {
          turn.append(element("div", "speaker", `${line.speaker}: ${roles[line.speaker] || ""}`));
        }
        previous = line.speaker;
        if (box) box.append(turn);
        else blocks.push(turn);
      }
      turn.append(renderSentence(sentence, !line.ja));
      // 文ごとに分けられなかった訳は、発言の終わりに置く
      if (line.ja) {
        turn.querySelector(":scope > .ja")?.remove();
        turn.append(element("p", "ja", line.ja));
      }
    }
  }
  $("script").replaceChildren(...blocks);
}

// ---------- 区切り ----------

/** 区切りが2つ以上ある教材を、畳める部分に分ける。 */
function splitParts(episode) {
  const starts = episode.sections
    .map((s) => ({ title: s.title || s.title_ja, from: episode.sentences.findIndex((x) => x.id === s.sentence) }))
    .filter((s) => s.from >= 0)
    .sort((a, b) => a.from - b.from);
  if (starts.length < 2) return [];
  if (starts[0].from > 0) starts.unshift({ title: "Start", from: 0 });
  starts.forEach((part, i) => {
    part.to = (starts[i + 1]?.from ?? episode.sentences.length) - 1;
    for (let k = part.from; k <= part.to; k++) episode.sentences[k].part = part;
  });
  return starts;
}

function renderPart(part) {
  const box = element("section", "part");
  part.head = textButton("", () => openPart(part, part.body.hidden), "part-head");
  part.body = element("div", "part-body");
  openPart(part, false);
  box.append(part.head, part.body);
  return box;
}

function openPart(part, open = true) {
  if (!part) return;
  part.body.hidden = !open;
  part.head.setAttribute("aria-expanded", String(open));
}

/** 見出しに、始まりの時刻と、聞いた文の数を出す。 */
function updatePart(part) {
  const line = element("span", "part-line");
  line.append(english("strong", "", part.title));
  if (!state.timed) {
    part.head.replaceChildren(line);
    return;
  }
  const total = part.to - part.from + 1;
  const heard = state.heard.slice(part.from, part.to + 1).filter((x) => x === "1").length;
  const done = heard === total;
  line.append(element("span", "muted", clock(state.sentences[part.from].s)),
    element("span", `badge ${heard ? "started" : ""}`, done ? "✓ Done" : heard ? `${heard} / ${total}` : "New"));
  part.head.replaceChildren(line);
  if (heard && !done) {
    const bar = element("progress");
    bar.max = total;
    bar.value = heard;
    bar.setAttribute("aria-label", "Heard");
    part.head.append(bar);
  }
}

/** 聞いた文の記録を読む。記録がない教材は、前回止めた位置より前を聞いたことにする。 */
function loadHeard(id) {
  const saved = progress[id];
  state.heard = saved?.heard?.length === state.sentences.length ? [...saved.heard]
    : state.sentences.map((s) =>
      (saved && (saved.done || (s.e !== null && s.e <= saved.t)) ? "1" : "0"));
  for (const s of state.sentences) s.el.classList.toggle("heard", state.heard[s.index] === "1");
  state.parts.forEach(updatePart);
}

/** from から to までの文を、聞いたことにする。 */
function markHeard(from, to = from) {
  const parts = new Set();
  for (let i = Math.max(0, from); i <= to; i++) {
    if (state.heard[i] !== "0") continue;
    state.heard[i] = "1";
    state.sentences[i].el.classList.add("heard");
    if (state.sentences[i].part) parts.add(state.sentences[i].part);
  }
  parts.forEach(updatePart);
}

function renderGlossary(episode, ranges) {
  $("tab-glossary").replaceChildren(...episode.glossary.map((item, i) => {
    const li = element("li");
    const head = element("div", "phrase-head");
    if (ranges[i]) {
      const play = textButton(PLAY_ICON, () => preview(ranges[i], state.rate), "row-play");
      play.setAttribute("aria-label", `Listen to ${item.surface}`);
      head.append(play);
    }
    const sentence = episode.sentences.find((s) => s.words.some((w) => w.note === item));
    head.append(english("strong", "", item.phrase),
      addCardButton(item, sentence ? sentenceText(sentence) : "", item.surface));
    li.append(head, element("p", "", item.meaning_ja), element("p", "muted", item.usage_ja),
      english("p", "muted", item.example));
    return li;
  }));
  if (!episode.glossary.length) {
    $("tab-glossary").append(element("li", "empty", "This lesson has no phrase list."));
  }
}

function renderEpisode(episode) {
  state.episode = episode;
  state.timed = episode.timed;
  state.sentences = episode.sentences;
  state.current = -1;
  state.single = false;
  state.slow = false;
  state.selected = null;
  const ranges = episode.glossary.map((item) =>
    linkPhrase(item, episode.lines.map((line) => line.sentences.flatMap((s) => s.words))));
  $("title").textContent = episode.title;
  $("summary").textContent = episode.summary_ja;
  renderScript(episode);
  renderGlossary(episode, ranges);
  for (const id of ["prev", "next"]) $(id).disabled = !state.timed;
  // 本文のない教材では、本文用のボタンを隠し、15秒の移動と A–B くり返しを出す
  const plain = !episode.sentences.length;
  for (const el of document.querySelectorAll(".needs-text")) el.hidden = plain;
  for (const el of document.querySelectorAll(".no-text")) el.hidden = !plain;
  $("option-panel").hidden = true;
  press($("options"), "open", null);
  setLoop(null);
  if (plain) $("script").append(element("p", "empty", "No transcript yet. You can still listen and repeat any part."));
  showPanel("controls");
}

// ---------- 読み込み ----------

async function openEpisode(id) {
  state.wanted = id;
  if (state.loaded === id) {
    if (talk.episodeId !== id) openTalk(id, state.episode.speaking); // Free talk から戻ったとき
    goToSentence();
    return;
  }
  unloadEpisode();
  showMessage("Loading lesson…");
  try {
    if (!home.episodes.some((e) => e.id === id)) await loadList();
    const entry = home.episodes.find((e) => e.id === id);
    if (!entry) throw new Error("Not in the list. Tap \"Refresh lesson list\" in Settings");
    // 音声は丸ごと読み込む。位置の移動が確実で、通信も1回で済む
    const { episode: raw, blob } = await store.episode(entry);
    if (state.wanted !== id) return; // 読み込み中に別の画面へ移った
    const episode = toEpisode(raw);
    state.audioUrl = URL.createObjectURL(blob);
    audio.src = state.audioUrl;
    clip.source = state.audioUrl;
    showDuration(episode.duration);
    renderEpisode(episode);
    $("source").textContent = episodeInfo(entry);
    state.loaded = id;
    loadHeard(id);
    showSlowRates();
    resumePosition(id);
    openTalk(id, episode.speaking);
    openDictation(id);
    markMissed();
    showPlayTab("script");
    goToSentence();
    updatePlayer();
    showMessage(episode.timed || !episode.sentences.length ? "" : "This lesson has no timing data, so sentences cannot be played one by one.");
    clip.samples = prepareSamples(episode, blob);
  } catch (error) {
    if (state.wanted === id) showError("Could not load this lesson", error);
  }
}

/** 波形を読み取り、文と単語の境目を直す。時間がかかるので、表示の後に裏で行う。 */
async function prepareSamples(episode, blob) {
  if (!episode.timed || episode.duration > LONG_AUDIO) return null;
  try {
    const samples = await decodeAudio(blob);
    refineTimes(episode.sentences.flatMap((s) => s.words), samples);
    episode.sentences.forEach(syncSentence);
    return samples;
  } catch {
    return null;
  }
}

/** 前の教材の音声と波形を手放し、メモリを空ける。 */
function unloadEpisode() {
  leavePlay();
  if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
  audio.removeAttribute("src");
  clip.audio.removeAttribute("src");
  clip.source = null;
  clip.stopAt = null;
  state.audioUrl = null;
  state.loaded = null;
  clip.samples = Promise.resolve(null);
  $("player").hidden = true;
  $("title").textContent = "";
  $("source").textContent = "";
  $("summary").textContent = "";
  for (const id of ["script", "tab-glossary", "talk", "attempts"]) {
    $(id).replaceChildren();
  }
}

/** 教材の画面を離れるとき。再生と録音を止める。 */
function leavePlay() {
  cancelTap();
  pausePlayback();
  clip.audio.pause();
  cancelRecording();
  syncProgress();
  syncDictation();
  syncActivity();
}

function resumePosition(id) {
  const saved = progress[id];
  if (!saved || !saved.t || saved.t > state.duration - 3) return;
  audio.currentTime = saved.t;
  if (!state.timed) return;
  setCurrent(sentenceAt(saved.t), false);
  requestAnimationFrame(() =>
    state.sentences[state.current].el.scrollIntoView({ block: "center" }));
}

/** 聞き取りの一覧から「Open lesson」で来たとき、その文まで移る。 */
function goToSentence() {
  const target = state.goTo;
  state.goTo = null;
  if (!target || target.episode !== state.loaded) return;
  const sentence = findSentence(state.sentences, target);
  if (!sentence) return;
  showPlayTab("script");
  closePanel();
  if (state.timed) audio.currentTime = sentence.s;
  setCurrent(sentence.index, false);
  openPart(sentence.part);
  state.single = true;
  updatePlayer();
  requestAnimationFrame(() => sentence.el.scrollIntoView({ block: "center" }));
}

// ---------- 再生 ----------

function clearPending() {
  clearTimeout(state.gapTimer);
  state.gapTimer = null;
  state.stopAt = null;
  state.onStop = null;
  $("status").textContent = "";
}

function reportPlayError(error) {
  if (error.name !== "AbortError") showMessage(`Could not play:${error.message}`);
}

const isActive = () => !audio.paused || state.gapTimer !== null;

function pausePlayback() {
  clearPending();
  audio.pause();
  savePosition();
  updatePlayer();
}

function sentenceAt(time) {
  let found = 0;
  for (const sentence of state.sentences) {
    if (sentence.s > time + 0.02) break;
    found = sentence.index;
  }
  return found;
}

/** 文の終わり。次の文の頭が混ざらない範囲で少し余韻を残す。 */
function sentenceEnd(index) {
  const { e } = state.sentences[index];
  const next = state.sentences[index + 1];
  return next ? Math.max(e, Math.min(e + 0.15, next.s)) : e + 0.15;
}

/** 今の文の終わりで止める。くり返し中は、間を置いて同じ文に戻る。 */
function stopAtEnd(index) {
  state.stopAt = sentenceEnd(index);
  state.onStop = () => {
    audio.pause();
    if (state.repeat !== "off") {
      const { s, e } = state.sentences[index];
      const gap = state.repeat === "gap";
      if (gap) $("status").textContent = "Your turn";
      state.gapTimer = setTimeout(() => playSentence(index, state.single, state.slow),
        gap ? ((e - s) / currentRate()) * 1200 + 500 : 400);
    }
    savePosition();
    updatePlayer();
  };
}

/** 今の位置から再生する。 */
function playFromHere() {
  clearPending();
  clip.audio.pause();
  if (state.timed && (state.single || state.repeat !== "off")) {
    stopAtEnd(Math.max(0, state.current));
  }
  audio.playbackRate = currentRate();
  audio.play().catch(reportPlayError);
  updatePlayer();
}

function playSentence(index, single = true, slow = false) {
  state.single = single;
  audio.currentTime = state.sentences[index].s;
  setCurrent(index);
  state.slow = slow; // setCurrent は、文が変わると普通の速さに戻すので、その後に決める
  playFromHere();
}

/** 文の途中で止まっているか。 */
function midSentence() {
  const sentence = state.sentences[state.current];
  return Boolean(sentence)
    && audio.currentTime > sentence.s + 0.1 && audio.currentTime < sentence.e - 0.1;
}

/**
 * 文を再生・停止する。再生中なら止め、途中なら続き、それ以外は頭から。
 * ▶ と Slow のボタンは slow を渡し、今と違う速さなら頭から聞き直す。
 * 文そのもののタップは slow を渡さず、どちらの速さでも止める。再開は普通の速さ。
 */
function toggleSentence(index, slow = null) {
  const here = index === state.current && (slow === null || slow === state.slow);
  if (here && isActive()) pausePlayback();
  else if (here && state.single && midSentence()) {
    state.slow = Boolean(slow);
    playFromHere();
  } else playSentence(index, true, Boolean(slow));
}

/** 下の大きな ▶。1文の途中で止めていたときは、その文の続きだけを再生する。 */
function togglePlay() {
  if (isActive()) {
    pausePlayback();
    return;
  }
  state.slow = false;
  if (!(state.single && midSentence())) state.single = false;
  if (audio.ended || audio.currentTime >= state.duration - 0.1) {
    audio.currentTime = 0;
    if (state.timed) setCurrent(0);
  }
  playFromHere();
}

function seekTo(time) {
  const active = isActive();
  clearPending();
  audio.currentTime = clamp(time, 0, state.duration);
  if (state.timed) setCurrent(sentenceAt(audio.currentTime));
  if (active) playFromHere();
  updatePlayer();
}

/**
 * 3秒の移動。1文だけの再生中とくり返し中は、その文の中だけを動く。
 * 文が終わって止まった後に戻ると、終わりの部分をもう一度再生する。
 */
function skipBy(seconds) {
  const sentence = state.timed && state.sentences[state.current];
  if (!sentence || !(state.single || state.repeat !== "off")) {
    seekTo(audio.currentTime + seconds);
    return;
  }
  const end = sentenceEnd(state.current);
  const finished = audio.paused && audio.currentTime >= sentence.e - 0.1;
  if (finished && seconds > 0) return;
  const active = isActive();
  clearPending();
  audio.currentTime = clamp(Math.min(audio.currentTime, end) + seconds, sentence.s, end);
  if (active || finished) playFromHere();
  updatePlayer();
}

function stepSentence(step) {
  const index = Math.max(0, state.current);
  // 文の途中で「前の文」を押したら、まずその文の頭に戻る
  const restart = step < 0 && audio.currentTime > state.sentences[index].s + 1;
  const target = clamp(restart ? index : index + step, 0, state.sentences.length - 1);
  playSentence(target, state.single);
}

/** 単語や語句だけを聞く。本編は今の位置で止めておく。 */
function preview(range, rate) {
  pausePlayback();
  playClip(range, rate).catch(reportPlayError);
}

// ---------- A–B くり返し(本文のない教材) ----------

function setLoop(loop) {
  state.loop = loop;
  $("loop").textContent = !loop ? "A–B: set start"
    : loop.b === null ? `A ${clock(loop.a)} – set end`
      : `A–B ${clock(loop.a)}–${clock(loop.b)} ✕`;
  $("loop").setAttribute("aria-pressed", String(Boolean(loop)));
}

/** 押すたびに、始まり → 終わり → 解除 と進む。 */
function stepLoop() {
  const now = audio.currentTime;
  if (!state.loop) setLoop({ a: now, b: null });
  else if (state.loop.b === null && now > state.loop.a + 0.5) {
    setLoop({ ...state.loop, b: now });
    seekTo(state.loop.a);
  } else setLoop(null);
}

function finishRange() {
  const callback = state.onStop;
  state.stopAt = null;
  state.onStop = null;
  if (callback) callback();
}

function savePosition(finished = false) {
  if (!state.loaded || !audio.currentTime) return;
  state.savedAt = Date.now();
  const t = finished ? 0 : audio.currentTime;
  // 終わりの音楽を聞かずに閉じても、文をすべて聞いていれば「Done」にする
  const allHeard = state.heard.length > 0 && !state.heard.includes("0");
  recordProgress(state.loaded, t, finished || allHeard || audio.currentTime > state.duration * 0.97,
    state.heard.join(""));
}

// timeupdate は間隔が粗く文の終わりで止められないため、自分で見張る
setInterval(() => {
  if (audio.paused) return;
  const sentence = state.timed && state.sentences[state.current];
  if (sentence && audio.currentTime >= sentence.e - 0.2) markHeard(state.current);
  if (state.stopAt !== null && audio.currentTime >= state.stopAt) {
    finishRange();
    return;
  }
  if (state.stopAt === null) {
    const now = audio.currentTime;
    const skip = state.episode.skips.find((x) => now >= x.start && now < x.end - 0.1);
    if (skip) audio.currentTime = Math.min(skip.end, state.duration);
    else if (state.loop?.b && now >= state.loop.b) audio.currentTime = state.loop.a;
  }
  // 1文だけの再生中は、次の文の頭に触れても今の文にとどまる
  if (state.timed && state.stopAt === null) {
    const next = sentenceAt(audio.currentTime);
    // 画面を閉じている間はこの見張りが間引かれるので、間の文もまとめて数える
    if (state.current >= 0 && next > state.current) markHeard(state.current, next - 1);
    setCurrent(next);
  }
  if (Date.now() - state.savedAt > 5000) savePosition();
  updatePlayer();
}, 30);

audio.addEventListener("ended", () => {
  const single = state.stopAt !== null;
  if (single) finishRange();
  else if (state.timed) markHeard(state.current, state.sentences.length - 1);
  savePosition(!single);
  syncProgress();
  updatePlayer();
});

// iPhone は再生を始めるまで音声の長さを教えないので、教材側の値を先に使う
function showDuration(seconds) {
  state.duration = seconds;
  $("seek").max = seconds;
  $("total").textContent = clock(seconds);
}
audio.addEventListener("loadedmetadata", () => showDuration(audio.duration));

// ---------- 表示の更新 ----------

const shown = { row: null, word: null, active: null, slow: false };

function setCurrent(index, scroll = true) {
  if (index === state.current) return;
  state.sentences[state.current]?.el.classList.remove("current");
  if (pick.index !== null && pick.index !== index) closePanel();
  // 別の区切りに入ったときだけ開く。自分で畳んだ区切りは、聞いている間も畳んだままにする
  const { part } = state.sentences[index];
  const before = state.sentences[state.current]?.part;
  if (part !== before) {
    before?.head.classList.remove("here");
    part.head.classList.add("here");
    openPart(part);
  }
  state.current = index;
  state.slow = false;
  closeSpeeds();
  const row =state.sentences[index].el;
  row.classList.add("current");
  placeDictation();
  if (scroll) row.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function highlightWord() {
  let word = null;
  if (state.timed && !audio.paused && state.current >= 0) {
    const now = audio.currentTime;
    word = state.sentences[state.current].words.findLast((w) => w.s <= now)?.el || null;
  }
  if (word === shown.word) return;
  shown.word?.classList.remove("now");
  word?.classList.add("now");
  shown.word = word;
}

function updatePlayer() {
  $("seek").value = audio.currentTime;
  $("now").textContent = clock(audio.currentTime);
  highlightWord();
  const active = isActive();
  const row = active ? state.sentences[state.current]?.el || null : null;
  const { slow } = state;
  if (row === shown.row && active === shown.active && slow === shown.slow) return;
  if (shown.row) {
    shown.row.querySelector(".row-play").textContent = PLAY_ICON;
    const before = state.sentences[Number(shown.row.dataset.index)];
    if (before?.el === shown.row) showSlowRate(before); // 前の教材の行なら、もう画面にない
  }
  if (row) row.querySelector(slow ? ".row-slow" : ".row-play").textContent = PAUSE_ICON;
  $("play").textContent = active ? PAUSE_ICON : PLAY_ICON;
  $("play").setAttribute("aria-label", active ? "Pause" : "Play from here");
  Object.assign(shown, { row, active, slow });
}

/** 下の欄は、操作・単語・まねる・聞き取れなかった所 のどれか1つだけを出す。 */
function showPanel(name) {
  if (name !== "missed") endPick();
  for (const panel of ["controls", "word", "shadow", "missed"]) {
    $(`panel-${panel}`).hidden = panel !== name;
  }
}

function closePanel() {
  state.selected?.word.el.classList.remove("selected");
  state.selected = null;
  cancelRecording();
  showPanel("controls");
}

function showPlayTab(tab) {
  if (tab !== "script") pausePlayback();
  if (tab !== "speak") cancelRecording();
  for (const name of ["script", "glossary", "speak"]) $(`tab-${name}`).hidden = name !== tab;
  press($("play-tabs"), "tab", tab);
  $("player").hidden = tab !== "script";
  if (tab === "speak") renderTalk();
}

// ---------- 単語 ----------

function selectWord(word, sentenceIndex, sound = true) {
  pausePlayback();
  state.selected?.word.el.classList.remove("selected");
  state.selected = { word, sentenceIndex };
  word.el.classList.add("selected");
  $("word-text").textContent = bareWord(word.w);
  showWordNote();
  for (const id of ["word-play", "word-slow", "word-phrase", "word-sentence"]) {
    $(id).disabled = !state.timed;
  }
  showPanel("word");
  state.sentences[sentenceIndex].el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  if (sound && state.timed) preview(word, state.rate);
}

$("word-play").addEventListener("click", () => preview(state.selected.word, state.rate));
$("word-slow").addEventListener("click", () => preview(state.selected.word, prefs.slow));
$("word-phrase").addEventListener("click", () => preview(state.selected.word.phraseRange, state.rate));
$("word-sentence").addEventListener("click", () => toggleSentence(state.selected.sentenceIndex));
for (const button of document.querySelectorAll(".panel-close")) {
  button.addEventListener("click", closePanel);
}

// ---------- 本文のタップ ----------
// タップは文の再生。長押しは「No text」なら英文の表示・非表示、ほかは単語。
// Slow のボタンの長押しは速さの選択。文や単語ごとではなく、まとめて1か所で受ける

const LONG_PRESS = 450;  // 長押しとみなす時間(ミリ秒)
const PRESS_MOVE = 10;   // 指がこれより動いたら、スクロールとみなす(px)

// press: 長押しの待ち時間。done: 長押しが済んだか。held: 長押しで選んだ単語
const tap = { press: null, done: false, held: null, x: 0, y: 0, touch: false };

function cancelTap() {
  clearTimeout(tap.press);
  tap.press = null;
}

function wordAt(target, index) {
  const span = target.closest(".w");
  return (span && state.sentences[index].words.find((w) => w.el === span)) || null;
}

const isBlurred = (row) => state.mode === "hide" && !isRevealed(row);

function tapText(row, index, event) {
  cancelTap();
  if (pick.index === index && !isBlurred(row)) {
    const word = wordAt(event.target, index);
    if (word) pickWord(state.sentences[index].words.indexOf(word));
  } else if (state.timed) {
    toggleSentence(index);
  } else {
    setCurrent(index, false); // 再生できない教材でも、文のボタンは使えるようにする
  }
}

/** 押した場所で、長押ししたときにすること。なければ null。 */
function holdAction(target) {
  const row = target.closest(".sentence");
  if (!row) return null;
  const index = Number(row.dataset.index);
  const slow = target.closest(".row-slow");
  if (slow) return slow.disabled ? null : () => toggleSpeeds(state.sentences[index]);
  if (!target.closest(".en")) return null;
  if (state.mode === "hide") return () => revealText(row, !isRevealed(row));
  const word = wordAt(target, index);
  if (!word || pick.index === index) return null;
  return () => {
    tap.held = word;
    selectWord(word, index, false);
  };
}

$("script").addEventListener("pointerdown", (event) => {
  clearTimeout(tap.press);
  Object.assign(tap, {
    press: null, done: false, held: null,
    x: event.clientX, y: event.clientY, touch: event.pointerType !== "mouse",
  });
  const action = event.isPrimary && event.button === 0 ? holdAction(event.target) : null;
  if (!action) return;
  tap.press = setTimeout(() => {
    cancelTap();
    tap.done = true;
    getSelection().removeAllRanges(); // PC で指している間に付いた文字の選択を消す
    action();
  }, LONG_PRESS);
});
window.addEventListener("pointermove", (event) => {
  if (tap.press && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > PRESS_MOVE) {
    clearTimeout(tap.press);
    tap.press = null;
  }
});
for (const type of ["pointerup", "pointercancel"]) {
  window.addEventListener(type, () => {
    clearTimeout(tap.press);
    tap.press = null;
    // iPhone は指を離す前の再生を許さないことがあるので、離したときに鳴らす
    if (tap.held && state.timed && state.selected?.word === tap.held) preview(tap.held, state.rate);
  });
}
$("script").addEventListener("contextmenu", (event) => {
  if (tap.touch && event.target.closest(".en, .row-slow")) event.preventDefault();
});

$("script").addEventListener("click", (event) => {
  if (tap.done) { // 長押しの後に届くタップ
    tap.done = false;
    return;
  }
  const row = event.target.closest(".sentence");
  if (!row) return;
  const index = Number(row.dataset.index);
  if (event.target.closest(".en")) {
    tapText(row, index, event);
    return;
  }
  cancelTap();
  if (event.target.closest(".row-play")) {
    toggleSentence(index, false);
  } else if (event.target.closest(".row-slow")) {
    if (!closeSpeeds()) toggleSentence(index, true);
  } else if (event.target.closest(".ja-toggle")) {
    const ja = row.querySelector(".ja") || row.parentElement.querySelector(":scope > .ja");
    ja.classList.toggle("shown");
  } else if (event.target.closest(".shadow-open")) {
    openShadow(index);
  } else if (event.target.closest(".dictate-open")) {
    toggleDictation(index);
  } else if (event.target.closest(".missed-open")) {
    openPick(index);
  } else if (event.target.closest(".text-toggle")) {
    revealText(row, !isRevealed(row));
  }
});

// ---------- 表示と再生の設定(この端末の中だけに保存) ----------

const MODE_NAMES = { hide: "No text", en: "English", ja: "EN + JA" };
const REPEAT_NAMES = { off: "Repeat off", one: "Repeat on", gap: "Repeat + pause" };
const option = (name) => document.querySelector(`#option-panel [data-option="${name}"]`);
const optionButton = (name) => document.querySelector(`#options [data-open="${name}"]`);

function setMode(mode) {
  state.mode = mode;
  document.body.dataset.mode = mode;
  localStorage.setItem("mode", mode);
  document.querySelectorAll(".revealed").forEach((row) => revealText(row, false));
  document.querySelectorAll(".shown").forEach((el) => el.classList.remove("shown"));
  press(option("mode"), "value", mode);
  optionButton("mode").textContent = MODE_NAMES[mode];
  dictation.open = false;
  placeDictation();
}

function setRate(rate) {
  state.rate = clamp(Math.round(rate * 20) / 20, 0.5, 1.5);
  $("rate").value = state.rate;
  $("rate-text").textContent = `${state.rate.toFixed(2)}×`;
  optionButton("rate").textContent = `${state.rate.toFixed(2)}×`;
  localStorage.setItem("rate", state.rate);
  audio.playbackRate = currentRate();
}

function setRepeat(repeat) {
  const active = isActive();
  state.repeat = repeat;
  press(option("repeat"), "value", repeat);
  optionButton("repeat").textContent = REPEAT_NAMES[repeat];
  if (active) playFromHere();
}

function setTextSize(size) {
  document.body.dataset.size = size;
  localStorage.setItem("size", size);
  press(option("size"), "value", size);
}

function toggleOption(name) {
  const open = !$("option-panel").hidden && !option(name).hidden;
  for (const group of $("option-panel").children) group.hidden = group.dataset.option !== name;
  $("option-panel").hidden = open;
  press($("options"), "open", open ? null : name);
}

$("options").addEventListener("click", (event) => {
  if (event.target.dataset.open) toggleOption(event.target.dataset.open);
});
for (const [name, apply] of [["mode", setMode], ["repeat", setRepeat], ["size", setTextSize]]) {
  option(name).addEventListener("click", (event) => {
    if (event.target.dataset.value) apply(event.target.dataset.value);
  });
}

$("play-tabs").addEventListener("click", (event) => {
  if (event.target.dataset.tab && state.loaded) showPlayTab(event.target.dataset.tab);
});
$("play").addEventListener("click", togglePlay);
$("prev").addEventListener("click", () => stepSentence(-1));
$("next").addEventListener("click", () => stepSentence(1));
$("back").addEventListener("click", () => skipBy(-3));
$("forward").addEventListener("click", () => skipBy(3));
$("back15").addEventListener("click", () => seekTo(audio.currentTime - 15));
$("forward15").addEventListener("click", () => seekTo(audio.currentTime + 15));
$("loop").addEventListener("click", stepLoop);
$("seek").addEventListener("input", (event) => seekTo(Number(event.target.value)));
$("rate").addEventListener("input", (event) => setRate(Number(event.target.value)));

document.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || $("player").hidden) return;
  if (document.querySelector("dialog[open]")) return;
  // スライダーを触った直後でも、スペースキーの再生・停止は効かせる
  const slider = event.target.matches("input[type=range]") && event.key === " ";
  if (event.target.matches("input, select, textarea") && !slider) return;
  const actions = {
    " ": togglePlay,
    ArrowLeft: () => skipBy(-3),
    ArrowRight: () => skipBy(3),
    ArrowUp: () => setRate(state.rate + 0.05),
    ArrowDown: () => setRate(state.rate - 0.05),
    Escape: closePanel,
  };
  if (!actions[event.key]) return;
  event.preventDefault();
  actions[event.key]();
});
