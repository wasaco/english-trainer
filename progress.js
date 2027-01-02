"use strict";
// 練習の記録。日ごとの量を数え、連続日数・カレンダー・点数のグラフで見せる。

const SKILLS = {
  overall: "Overall", fluency: "Fluency", vocabulary: "Vocabulary",
  grammar: "Grammar", structure: "Structure",
};
// 点数と CEFR の目安。gas/Code.gs の SCORE_GUIDE とそろえる
const LEVELS = [[95, "C2"], [85, "C1"], [75, "B2+"], [65, "B2"], [55, "B1+"], [40, "B1"], [0, "A2"]];
const levelOf = (score) => LEVELS.find(([from]) => score >= from)[1];

const RECENT = 5;          // レベルの目安に使う回数
const ENOUGH = 3;          // 目安を出すのに必要な回数
const WEEKS = 12;
const CHART_POINTS = 30;   // グラフに出す点の数
const KEEP_DAYS = 400;

// 1日と数える条件。どれか1つで足りる
const DAILY = { listen: 180, speak: 1, words: 5, dictation: 5, clips: 5 };

// ---------- 練習量(端末ごとに数え、表示のときに合計する) ----------

// days: この端末の { 日付: { listen(秒), speak, words, dictation, correct, total, clips(聞き取りの件数) } }
// devices: Drive から受け取った全端末の分
const activity = readLocal("activity", null)
  || { device: crypto.randomUUID(), days: {}, devices: {}, dirty: [] };
// weekly: 週のまとめ。mistake: 例を開いている直しの種類
const records = {
  scores: readLocal("scores", []), weekly: readLocal("weekly", null),
  error: "", syncing: false, skill: "overall", day: null, mistake: null, making: false, weeklyError: "",
};

function addActivity(kind, amount, more = {}) {
  const date = today();
  const day = activity.days[date] ||= {};
  for (const [key, n] of Object.entries({ [kind]: amount, ...more })) day[key] = (day[key] || 0) + n;
  if (!activity.dirty.includes(date)) activity.dirty.push(date);
  writeLocal("activity", activity);
}

// 聞いた時間。画面を閉じて聞いている間はタイマーが間引かれるので、実際の経過時間で数える
const listening = { since: null, seconds: 0 };
setInterval(() => {
  const now = Date.now();
  const playing = !audio.paused;
  if (playing && listening.since) listening.seconds += Math.min(120, (now - listening.since) / 1000);
  listening.since = playing ? now : null;
  if (listening.seconds >= 10 || (!playing && listening.seconds >= 1)) {
    addActivity("listen", Math.round(listening.seconds));
    listening.seconds = 0;
  }
}, 1000);

async function syncActivity() {
  if (records.syncing || (!LOCAL && !savedConnection())) return;
  const dates = [...activity.dirty];
  if (!dates.length && screenNow.name !== "progress" && records.synced) return;
  records.syncing = true;
  const sent = Object.fromEntries(dates.map((d) => [d, { ...activity.days[d] }]));
  try {
    activity.devices = await store.syncActivity(activity.device, sent);
    // 送っている間に増えた日は、次回もう一度送る
    activity.dirty = activity.dirty.filter((d) =>
      !sent[d] || JSON.stringify(sent[d]) !== JSON.stringify(activity.days[d]));
    const oldest = addDays(today(), -KEEP_DAYS);
    for (const date of Object.keys(activity.days)) if (date < oldest) delete activity.days[date];
    writeLocal("activity", activity);
    const { scores, weekly = null } = await store.getScores();
    Object.assign(records, { scores, weekly });
    writeLocal("scores", scores);
    writeLocal("weekly", weekly);
    records.error = "";
    records.synced = true;
  } catch (error) {
    records.error = error.message;
  } finally {
    records.syncing = false;
  }
  // 言い直しの録音中に描き直すと、止めるボタンが消えてしまう
  if (!$("screen-progress").hidden && !recorder.media) renderProgress();
  if (!$("screen-home").hidden) renderHomeTop();
}

const dayOf = (time) => {
  const d = new Date(time);
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** 全端末の練習量を日ごとに合計する。 */
function totalDays() {
  const days = {};
  const add = (source) => {
    for (const [date, values] of Object.entries(source)) {
      const day = days[date] ||= {};
      for (const [key, n] of Object.entries(values)) day[key] = (day[key] || 0) + n;
    }
  };
  for (const [device, source] of Object.entries(activity.devices)) {
    if (device !== activity.device) add(source);
  }
  // この端末の分は手元が最新。消えた古い日だけ Drive の分で補う
  add({ ...activity.devices[activity.device], ...activity.days });
  // 練習量を数え始める前に話した日も、点数の記録から補う
  const spoken = {};
  for (const { at } of records.scores) spoken[dayOf(at)] = (spoken[dayOf(at)] || 0) + 1;
  for (const [date, n] of Object.entries(spoken)) {
    const day = days[date] ||= {};
    day.speak = Math.max(day.speak || 0, n);
  }
  return days;
}

const isActiveDay = (day) =>
  Boolean(day) && Object.entries(DAILY).some(([key, need]) => (day[key] || 0) >= need);

/** 今日まだ練習していなくても、昨日まで続いていれば途切れていない。 */
function streaks(days) {
  let current = 0;
  let date = isActiveDay(days[today()]) ? today() : addDays(today(), -1);
  while (isActiveDay(days[date])) {
    current += 1;
    date = addDays(date, -1);
  }
  let best = 0;
  let run = 0;
  let previous = null;
  for (const d of Object.keys(days).filter((x) => isActiveDay(days[x])).sort()) {
    run = previous && addDays(previous, 1) === d ? run + 1 : 1;
    best = Math.max(best, run);
    previous = d;
  }
  return { current, best, doneToday: isActiveDay(days[today()]) };
}

/** カレンダーの色の濃さ(0〜4)。0 は練習なし。 */
function intensity(day) {
  if (!isActiveDay(day)) return 0;
  const amount = Math.min(3, (day.listen || 0) / 300) + (day.speak || 0) * 1.5
    + (day.words || 0) / 10 + (day.dictation || 0) / 5 + (day.clips || 0) / 5;
  return amount < 1.5 ? 1 : amount < 3 ? 2 : amount < 5 ? 3 : 4;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const shortDate = (date) =>
  new Date(`${date}T00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function describeDay(date, day = {}) {
  const parts = [
    day.listen >= 60 && `${Math.round(day.listen / 60)} min listening`,
    day.speak && `${plural(day.speak, "recording")}`,
    day.words && `${plural(day.words, "word")} reviewed`,
    day.dictation && `${plural(day.dictation, "sentence")} dictated`,
    day.clips && `${plural(day.clips, "listening clip")}`,
  ].filter(Boolean);
  return `${shortDate(date)}: ${parts.join(", ") || "no practice"}`;
}

// ---------- 図 ----------

function svg(tag, attributes, text) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  if (text !== undefined) el.textContent = text;
  return el;
}

/** 直近12週間。縦が曜日(上が月曜)、横が週。マスを押すとその日の内容を出す。 */
function calendar(days) {
  const size = 20;
  const gap = 4;
  const left = 30;
  const top = 18;
  const step = size + gap;
  const end = today();
  const weekday = (new Date(`${end}T00:00`).getDay() + 6) % 7; // 月曜を0とする
  const start = addDays(end, -weekday - (WEEKS - 1) * 7);
  const chart = svg("svg", {
    viewBox: `0 0 ${left + WEEKS * step} ${top + 7 * step}`, class: "calendar", role: "img",
    "aria-label": `Practice calendar for the last ${WEEKS} weeks`,
  });
  ["Mon", "", "Wed", "", "Fri", "", ""].forEach((name, row) => {
    if (name) chart.append(svg("text", { x: 0, y: top + row * step + 14 }, name));
  });
  const detail = element("p", "hint", records.day
    ? describeDay(records.day, days[records.day]) : "Tap a day to see what you did.");
  let month = "";
  for (let i = 0; i <= (WEEKS - 1) * 7 + weekday; i++) {
    const date = addDays(start, i);
    const column = Math.floor(i / 7);
    const name = shortDate(date).split(" ")[0];
    // 月の名前は、その月が始まる列に置く。最初の列では次の月と重ならないときだけ
    if (i % 7 === 0 && name !== month) {
      const crowded = column === 0 && shortDate(addDays(date, 7)).split(" ")[0] !== name;
      if (!crowded) chart.append(svg("text", { x: left + column * step, y: 10 }, name));
      month = name;
    }
    const cell = svg("rect", {
      x: left + column * step, y: top + (i % 7) * step, width: size, height: size, rx: 4,
      class: `cell level-${intensity(days[date])}${date === end ? " today" : ""}`,
    });
    cell.append(svg("title", {}, describeDay(date, days[date])));
    cell.addEventListener("click", () => {
      records.day = date;
      detail.textContent = describeDay(date, days[date]);
    });
    chart.append(cell);
  }
  const key = element("div", "calendar-key");
  const swatches = svg("svg", { viewBox: "0 0 76 12", class: "swatches", "aria-hidden": "true" });
  for (let level = 0; level <= 4; level++) {
    swatches.append(svg("rect", { x: level * 16, y: 0, width: 12, height: 12, rx: 3, class: `cell level-${level}` }));
  }
  key.append("Less", swatches, "More");
  return [chart, key, detail];
}

/** 1本の折れ線。points は { label, value, note } の配列。点を押すか、なぞると値を出す。 */
function lineChart(points, bands) {
  const width = 360;
  const height = 190;
  const area = { left: 30, right: bands ? 34 : 12, top: 12, bottom: 24 };
  const inner = { w: width - area.left - area.right, h: height - area.top - area.bottom };
  const x = (i) => area.left + (points.length === 1 ? inner.w / 2 : (i / (points.length - 1)) * inner.w);
  const low = bands ? 20 : 0; // 点数は20未満がまず出ないので、変化が見えるよう範囲を狭める
  const y = (value) => area.top + (1 - (Math.max(low, value) - low) / (100 - low)) * inner.h;
  const chart = svg("svg", { viewBox: `0 0 ${width} ${height}`, class: "line-chart", role: "img" });
  chart.setAttribute("aria-label", `Latest ${points.at(-1).value}, ${plural(points.length, "point")}`);

  for (const value of bands ? [20, 60, 100] : [0, 50, 100]) {
    chart.append(svg("line", { x1: area.left, x2: width - area.right, y1: y(value), y2: y(value), class: "grid" }),
      svg("text", { x: area.left - 6, y: y(value) + 4, "text-anchor": "end" }, value));
  }
  if (bands) {
    for (const [value, name] of [[40, "B1"], [65, "B2"], [85, "C1"]]) {
      chart.append(
        svg("line", { x1: area.left, x2: width - area.right, y1: y(value), y2: y(value), class: "grid band" }),
        svg("text", { x: width - area.right + 6, y: y(value) + 4 }, name));
    }
  }
  chart.append(svg("text", { x: area.left, y: height - 6 }, points[0].label));
  if (points.length > 1 && points.at(-1).label !== points[0].label) {
    chart.append(svg("text", { x: width - area.right, y: height - 6, "text-anchor": "end" }, points.at(-1).label));
  }
  if (points.length > 1) {
    chart.append(svg("polyline", { points: points.map((p, i) => `${x(i)},${y(p.value)}`).join(" "), class: "line" }));
  }
  const dots = points.map((p, i) => {
    const dot = svg("circle", { cx: x(i), cy: y(p.value), r: 4, class: "dot" });
    chart.append(dot);
    return dot;
  });

  const detail = element("p", "chart-detail");
  detail.setAttribute("role", "status");
  const select = (i) => {
    dots.forEach((dot, k) => dot.setAttribute("r", k === i ? 6.5 : 4));
    detail.replaceChildren(element("strong", "", String(points[i].value)),
      element("span", "muted", ` ${points[i].label}${points[i].note ? ` · ${points[i].note}` : ""}`));
  };
  const nearest = (event) => {
    const box = chart.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * width;
    const i = Math.round(((at - area.left) / inner.w) * (points.length - 1));
    select(points.length === 1 ? 0 : clamp(i, 0, points.length - 1));
  };
  chart.addEventListener("pointermove", nearest);
  chart.addEventListener("pointerdown", nearest);
  select(points.length - 1);

  // 図を見られないときのための表
  const table = element("details");
  table.append(element("summary", "muted", "Show as list"));
  const list = element("ul", "plain-list");
  for (const p of [...points].reverse()) {
    list.append(element("li", "", `${p.label}: ${p.value}${p.note ? ` (${p.note})` : ""}`));
  }
  table.append(list);
  return [detail, chart, table];
}

// ---------- 苦手の傾向 ----------

const MISTAKE_ANSWERS = 20;  // 傾向を見る回答の数
const MISTAKE_EXAMPLES = 5;
const WEEKLY_FIXES = 5;      // 週のまとめを作るのに必要な直しの数
const WEEKLY_DAYS = 7;

/** 直しの種類ごとに、出てきた回答の数を数える。多い順。 */
function countMistakes(answers) {
  const counts = new Map();
  for (const { types } of answers) for (const type of types) counts.set(type, (counts.get(type) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function mistakeRow(type, count, total) {
  const open = records.mistake === type;
  const row = textButton("", () => {
    records.mistake = open ? null : type;
    renderProgress();
  }, "mistake");
  row.setAttribute("aria-expanded", String(open));
  const bar = element("progress");
  bar.max = total;
  bar.value = count;
  bar.setAttribute("aria-hidden", "true");
  row.append(element("span", "", MISTAKES[type] || MISTAKES.other),
    element("span", "muted", `${count} of ${plural(total, "answer")}`), bar);
  if (!open) return [row];
  const examples = records.scores.flatMap((s) => s.fixes || [])
    .filter((fix) => fix.type === type).slice(-MISTAKE_EXAMPLES).reverse();
  return [row, ...examples.map((fix) => {
    const item = element("div", "fix");
    item.append(english("p", "before", fix.original), english("p", "after", fix.better));
    return item;
  })];
}

async function makeWeekly() {
  records.making = true;
  records.weeklyError = "";
  renderProgress();
  try {
    records.weekly = await store.weeklyReview();
    writeLocal("weekly", records.weekly);
  } catch (error) {
    records.weeklyError = error.message;
  }
  records.making = false;
  if (!$("screen-progress").hidden && !recorder.media) renderProgress();
}

function weeklyView() {
  const { weekly } = records;
  const since = weekly?.at || 0;
  const fixes = records.scores.filter((s) => s.at > since).reduce((n, s) => n + (s.fixes?.length || 0), 0);
  const waited = !weekly || Date.now() - since >= WEEKLY_DAYS * DAY_MS;
  const box = element("div", "card weekly");
  if (weekly) {
    box.append(element("p", "muted", `Weekly review · ${shortDate(dayOf(weekly.at))}`));
    for (const { type, advice_ja } of weekly.points) {
      box.append(element("h3", "", MISTAKES[type] || MISTAKES.other), element("p", "", advice_ja));
    }
    box.append(element("h3", "", "Say these"), ...weekly.drills.map((drill, index) => {
      const item = element("div", "drill-line");
      item.append(element("p", "", drill.ja), english("p", "after", drill.en), sayIt(drill.en, {
        said: drill.said,
        onPass(at) {
          drill.said = at;
          writeLocal("weekly", weekly);
          return store.markSaid({ part: "drills", index });
        },
      }));
      return item;
    }));
  }
  if (records.making) box.append(element("p", "muted", "Creating your review…"));
  else if (waited && fixes >= WEEKLY_FIXES) {
    box.append(textButton(weekly ? "Make a new weekly review" : "Make a weekly review", makeWeekly, "primary wide"));
  } else if (!weekly) {
    box.append(element("p", "muted",
      `Weekly review: ${plural(WEEKLY_FIXES - fixes, "more correction")} to go.`));
  }
  if (records.weeklyError) box.append(element("p", "error", records.weeklyError));
  return box;
}

/** 種類が付いたフィードバック(版10から)がまだなければ、何も出さない。 */
function mistakesView() {
  const answers = records.scores.filter((s) => s.types).slice(-MISTAKE_ANSWERS);
  if (!answers.length) return [];
  const list = element("div", "mistakes");
  const counts = countMistakes(answers);
  if (counts.length) list.append(...counts.flatMap(([type, count]) => mistakeRow(type, count, answers.length)));
  else list.append(element("p", "muted", "No corrections in your recent answers."));
  return [element("h2", "", "Common mistakes"), list, weeklyView()];
}

// ---------- 画面 ----------

function stat(value, label, note = "") {
  const box = element("div", "card stat");
  box.append(element("strong", "stat-value", value), element("span", "", label));
  if (note) box.append(element("span", "hint", note));
  return box;
}

function levelStat(scored) {
  const recent = scored.slice(-RECENT).map((s) => s.scores.overall);
  if (recent.length < ENOUGH) {
    return stat("–", "Speaking level", `${plural(ENOUGH - recent.length, "more scored answer")} to go`);
  }
  const average = Math.round(recent.reduce((a, b) => a + b, 0) / recent.length);
  return stat(levelOf(average), "Speaking level", `Estimate · last ${recent.length} average ${average}`);
}

function chartPoints(scored, days) {
  if (records.skill === "dictation") {
    return Object.keys(days).filter((d) => days[d].total).sort().slice(-CHART_POINTS).map((d) => ({
      label: shortDate(d), value: percent(days[d]), note: `% · ${plural(days[d].dictation, "sentence")}`,
    }));
  }
  return scored.slice(-CHART_POINTS).map((s) => ({
    label: shortDate(dayOf(s.at)),
    value: s.scores[records.skill],
    note: [levelOf(s.scores[records.skill]), s.wpm && `${s.wpm} words/min`].filter(Boolean).join(" · "),
  }));
}

function renderProgress() {
  if (recorder.media) cancelRecording(); // 言い直しの途中で、別の項目を押したとき
  const days = totalDays();
  const { current, best, doneToday } = streaks(days);
  const scored = records.scores.filter((s) => s.scores);
  const stats = element("div", "stats");
  stats.append(
    stat(plural(current, "day"), "Streak",
      doneToday ? `Done for today · best ${best}` : current ? "Practice today to keep it" : "Start today"),
    levelStat(scored)
  );

  const week = {};
  for (let i = 0; i < 7; i++) {
    for (const [key, n] of Object.entries(days[addDays(today(), -i)] || {})) week[key] = (week[key] || 0) + n;
  }
  const totals = element("p", "muted", [
    `${Math.round((week.listen || 0) / 60)} min listening`,
    plural(week.speak || 0, "recording"),
    `${plural(week.words || 0, "word")} reviewed`,
    `${plural(week.dictation || 0, "sentence")} dictated${week.total ? ` (${percent(week)}%)` : ""}`,
    plural(week.clips || 0, "listening clip"),
  ].join(" · "));

  const names = { ...SKILLS, dictation: "Dictation" };
  const tabs = element("div", "chips small");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Chart");
  for (const [skill, label] of Object.entries(names)) {
    tabs.append(chip(label, records.skill === skill, () => {
      records.skill = skill;
      renderProgress();
    }));
  }
  const points = chartPoints(scored, days);
  const empty = records.skill === "dictation"
    ? "No dictation yet. Open a lesson, choose \"No text\", and type what you hear."
    : "No scores yet. Answer a topic in Talk and get feedback.";
  const chart = element("div", "card chart");
  chart.append(...(points.length
    ? lineChart(points, records.skill !== "dictation") : [element("p", "muted", empty)]));

  const parts = [stats, element("h2", "", "Last 7 days"), totals,
    element("h2", "", "Calendar"), ...calendar(days),
    element("h2", "", "Trend"), tabs, chart];
  if (records.skill !== "dictation" && points.length) {
    parts.push(element("p", "hint",
      "Scores are AI estimates and vary a little each time. Look at the trend, not a single score. Pronunciation is not scored."));
  }
  parts.push(...mistakesView());
  if (records.error) parts.push(element("p", "hint", `Could not sync with Drive: ${records.error}`));
  $("progress").replaceChildren(...parts);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") syncActivity();
});
