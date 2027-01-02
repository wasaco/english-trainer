"use strict";
// 画面の切り替え、設定、接続。ほかのファイルをすべて読み込んだ後に動く。

// ---------- お知らせ ----------

function showMessage(text) {
  $("message").textContent = text;
}

function showError(what, error) {
  showMessage(`${what}: ${error.message}`);
  if (error.reconnect) openConnect();
}

// ---------- 画面の切り替え ----------
// アドレスの # で切り替えるので、スマホの「戻る」がそのまま使える。

const MENU_SCREENS = ["home", "talk", "topics", "vocab", "listening", "progress", "settings"];
const screenNow = { name: null, homeScroll: 0 };

function route() {
  const [name = "home", id] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const screen = name === "practice" ? "review" : name;
  if (!$(`screen-${screen}`) || (screen === "play" && !id)) {
    location.replace("#/");
    return;
  }
  if (screenNow.name === "home") screenNow.homeScroll = window.scrollY;
  if (screenNow.name === "play" && screen !== "play") {
    state.wanted = null;
    leavePlay();
  }
  if (screenNow.name === "review") {
    speechSynthesis.cancel();
    syncVocab();
  }
  if (["listening", "drill"].includes(screenNow.name)) leaveListening();
  if (["talk", "progress"].includes(screenNow.name)) { // 録音と言い直しを止める
    cancelRecording();
    speechSynthesis.cancel();
    clip.audio.pause();
  }
  if (["talk", "topics"].includes(screenNow.name)) syncTopics();
  screenNow.name = screen;
  showMessage("");
  for (const el of document.querySelectorAll(".screen")) el.hidden = el.id !== `screen-${screen}`;
  $("menu").hidden = !MENU_SCREENS.includes(screen);
  const menu = { listening: "vocab", topics: "talk" }[screen] || screen; // 中の画面なので、元のメニューに印を付ける
  for (const link of document.querySelectorAll("#menu a")) {
    if (link.dataset.screen === menu) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("player").hidden = screen !== "play" || state.loaded !== decodeURIComponent(id)
    || $("tab-script").hidden;
  window.scrollTo(0, screen === "home" ? screenNow.homeScroll : 0);

  if (screen === "home") renderHome();
  if (screen === "play") openEpisode(decodeURIComponent(id));
  if (screen === "talk") openFreeTalk();
  if (screen === "topics") renderTopics();
  if (screen === "vocab") renderVocab();
  if (screen === "listening") renderListening();
  if (screen === "drill") startDrill(id === "more");
  if (screen === "review") startReview(name === "practice", id);
  if (screen === "vocab" || screen === "review") fillExamples();
  if (screen === "settings") loadSettings();
  if (screen === "progress") {
    renderProgress();
    syncActivity();
  }
}

window.addEventListener("hashchange", route);
for (const button of document.querySelectorAll("[data-go]")) {
  button.addEventListener("click", () => location.replace(button.dataset.go));
}

// 直接この画面を開いたときは戻る先がないので、行き先を決めておく
$("play-back").addEventListener("click", () => { location.hash = "#/"; });
$("topics-back").addEventListener("click", () => location.replace("#/talk"));
$("review-close").addEventListener("click", () => location.replace("#/vocab"));
$("drill-close").addEventListener("click", () => location.replace("#/listening"));

// ---------- 設定 ----------

let savedSettings = null;

function addTopicRow(name = "", weight = 20) {
  const row = element("div", "topic");
  const nameInput = element("input");
  nameInput.type = "text";
  nameInput.required = true;
  nameInput.value = name;
  nameInput.setAttribute("aria-label", "Topic");
  const weightInput = element("input");
  weightInput.type = "number";
  weightInput.min = 0;
  weightInput.step = "any";
  weightInput.required = true;
  weightInput.value = weight;
  weightInput.setAttribute("aria-label", "Weight");
  row.append(nameInput, weightInput, textButton("Remove", () => row.remove()));
  $("set-topics").append(row);
}

const textLines = (text) => text.split("\n").map((x) => x.trim()).filter(Boolean);

async function loadSettings() {
  $("reconnect").hidden = LOCAL;
  $("settings-form").hidden = true;
  $("settings-loading").textContent = "Loading…";
  try {
    savedSettings = await store.getSettings();
  } catch (error) {
    $("settings-loading").textContent = `Could not load settings:${error.message}`;
    return;
  }
  $("settings-loading").textContent = "";
  $("set-level").value = savedSettings.level;
  $("set-minutes").value = savedSettings.minutes;
  $("set-note").value = savedSettings.note;
  $("set-avoid").value = savedSettings.avoid.join("\n");
  $("set-topics").replaceChildren();
  savedSettings.topics.forEach((t) => addTopicRow(t.name, t.weight));
  $("settings-error").textContent = "";
  $("settings-form").hidden = false;
}

/** 練習の設定は、変えたその場で端末に保存する。 */
function showPrefs() {
  $("set-daily").value = prefs.daily;
  $("set-slow").value = prefs.slow;
  $("slow-text").textContent = `${prefs.slow.toFixed(2)}×`;
}
$("practice-form").addEventListener("submit", (event) => event.preventDefault());
$("set-daily").addEventListener("change", (event) => {
  setPref("daily", clamp(Math.round(Number(event.target.value)) || 10, 1, 50));
  showPrefs();
});
$("set-slow").addEventListener("input", (event) => {
  setPref("slow", Number(event.target.value));
  showPrefs();
  showSlowRates();
});
showPrefs();

$("add-topic").addEventListener("click", () => addTopicRow());
$("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const topics = [...document.querySelectorAll("#set-topics .topic")].map((row) => {
    const [name, weight] = row.querySelectorAll("input");
    return { name: name.value.trim(), weight: Number(weight.value) };
  });
  if (!topics.some((t) => t.name && t.weight > 0)) {
    $("settings-error").textContent = "Add at least one topic with a weight above 0.";
    return;
  }
  const body = {
    ...savedSettings,
    level: $("set-level").value,
    minutes: Number($("set-minutes").value),
    note: $("set-note").value.trim(),
    avoid: textLines($("set-avoid").value),
    topics,
  };
  try {
    $("settings-error").textContent = "";
    await store.putSettings(body);
    savedSettings = body;
    showMessage("Saved. This applies from the next lesson you create.");
  } catch (error) {
    $("settings-error").textContent = `Could not save:${error.message}`;
  }
});

$("refresh-list").addEventListener("click", async () => {
  $("refresh-list").disabled = true;
  showMessage("Checking your Drive folder…");
  const before = $("message").textContent;
  await loadList(true);
  $("refresh-list").disabled = false;
  if (["", before].includes($("message").textContent)) {
    showMessage(`Lesson list updated. Total: ${home.episodes.length}`);
  }
});

// ---------- 接続 ----------

function openConnect() {
  $("connect-text").value = "";
  $("connect-error").textContent = "";
  if (!$("connect").open) $("connect").showModal();
}

$("reconnect").addEventListener("click", openConnect);
$("connect-cancel").addEventListener("click", () => $("connect").close());
$("connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const connection = parseConnection($("connect-text").value);
  if (!connection) {
    $("connect-error").textContent = "Both the GAS URL (ending in /exec) and the passphrase are needed.";
    return;
  }
  $("connect-save").disabled = true;
  $("connect-error").textContent = "Checking…";
  try {
    await callDrive("list", {}, connection);
  } catch (error) {
    $("connect-error").textContent = `Could not connect:${error.message}`;
    return;
  } finally {
    $("connect-save").disabled = false;
  }
  writeLocal("connection", connection);
  $("connect-text").value = "";
  $("connect").close();
  await loadList();
  await syncVocab();
  syncMissed();
  syncTopics();
  syncProgress();
  syncActivity();
  route();
});

// ---------- 開始 ----------

setMode(localStorage.getItem("mode") || "en");
setRate(Number(localStorage.getItem("rate")) || 1);
setRepeat("off");
setTextSize(localStorage.getItem("size") || "1");
initVocab();
initMissed();
initTopics();
if (!LOCAL && "serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch((error) => console.warn(error));
}
route();
if (screenNow.name !== "play") loadList();
syncVocab();
syncMissed();
syncTopics();
syncProgress();
syncActivity();
