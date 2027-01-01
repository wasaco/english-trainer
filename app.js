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

const MENU_SCREENS = ["home", "vocab", "settings"];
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
  screenNow.name = screen;
  showMessage("");
  for (const el of document.querySelectorAll(".screen")) el.hidden = el.id !== `screen-${screen}`;
  $("menu").hidden = !MENU_SCREENS.includes(screen);
  for (const link of document.querySelectorAll("#menu a")) {
    if (link.dataset.screen === screen) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("player").hidden = screen !== "play" || state.loaded !== decodeURIComponent(id)
    || $("tab-script").hidden;
  window.scrollTo(0, screen === "home" ? screenNow.homeScroll : 0);

  if (screen === "home") renderHome();
  if (screen === "play") openEpisode(decodeURIComponent(id));
  if (screen === "vocab") renderVocab();
  if (screen === "review") startReview(name === "practice");
  if (screen === "settings") loadSettings();
}

window.addEventListener("hashchange", route);

// 直接この画面を開いたときは戻る先がないので、行き先を決めておく
$("play-back").addEventListener("click", () => { location.hash = "#/"; });
$("review-close").addEventListener("click", () => location.replace("#/vocab"));

// ---------- 設定 ----------

let savedSettings = null;

function addTopicRow(name = "", weight = 20) {
  const row = element("div", "topic");
  const nameInput = element("input");
  nameInput.type = "text";
  nameInput.required = true;
  nameInput.value = name;
  nameInput.setAttribute("aria-label", "テーマ");
  const weightInput = element("input");
  weightInput.type = "number";
  weightInput.min = 0;
  weightInput.step = "any";
  weightInput.required = true;
  weightInput.value = weight;
  weightInput.setAttribute("aria-label", "比率");
  row.append(nameInput, weightInput, textButton("削除", () => row.remove()));
  $("set-topics").append(row);
}

const textLines = (text) => text.split("\n").map((x) => x.trim()).filter(Boolean);

async function loadSettings() {
  $("reconnect").hidden = LOCAL;
  $("settings-form").hidden = true;
  $("settings-loading").textContent = "読み込んでいます…";
  try {
    savedSettings = await store.getSettings();
  } catch (error) {
    $("settings-loading").textContent = `設定を読み込めません: ${error.message}`;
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

$("add-topic").addEventListener("click", () => addTopicRow());
$("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const topics = [...document.querySelectorAll("#set-topics .topic")].map((row) => {
    const [name, weight] = row.querySelectorAll("input");
    return { name: name.value.trim(), weight: Number(weight.value) };
  });
  if (!topics.some((t) => t.name && t.weight > 0)) {
    $("settings-error").textContent = "比率が0より大きいテーマを、少なくとも1つ入れてください。";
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
    showMessage("設定を保存しました。次に作る教材から反映されます。");
  } catch (error) {
    $("settings-error").textContent = `保存できません: ${error.message}`;
  }
});

$("refresh-list").addEventListener("click", async () => {
  $("refresh-list").disabled = true;
  showMessage("Driveの教材を調べています…");
  const before = $("message").textContent;
  await loadList(true);
  $("refresh-list").disabled = false;
  if (["", before].includes($("message").textContent)) {
    showMessage(`一覧を更新しました。教材は${home.episodes.length}本です。`);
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
    $("connect-error").textContent = "GASのURL（/exec で終わるもの）と合言葉の両方が必要です。";
    return;
  }
  $("connect-save").disabled = true;
  $("connect-error").textContent = "確認しています…";
  try {
    await callDrive("list", {}, connection);
  } catch (error) {
    $("connect-error").textContent = `つながりません: ${error.message}`;
    return;
  } finally {
    $("connect-save").disabled = false;
  }
  writeLocal("connection", connection);
  $("connect-text").value = "";
  $("connect").close();
  await loadList();
  await syncVocab();
  route();
});

// ---------- 開始 ----------

setMode(localStorage.getItem("mode") || "en");
setRate(Number(localStorage.getItem("rate")) || 1);
setRepeat("off");
setTextSize(localStorage.getItem("size") || "1");
initVocab();
if (!LOCAL && "serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch((error) => console.warn(error));
}
route();
if (screenNow.name !== "play") loadList();
syncVocab();
