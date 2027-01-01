"use strict";
// 単語の切り出し。波形を見て境目を静かな位置に合わせ、その部分だけの音声を作る。

const SAMPLE_RATE = 24000;
const LAG = -0.03;     // 文字起こしの時刻は、実際の境目より平均で約30ミリ秒遅い
const REACH = 0.07;    // 境目を探す範囲(前後の秒数)
const MIN_LENGTH = 0.14; // 単語の再生の最低の長さ(秒)
const QUIET = 0.01;   // これより小さい音は無音とみなす

// samples は波形の読み取りが終わると届く。教材の表示と再生は、これを待たない
// source は教材の音声そのもの。波形を読み取れない・読み取らないときに、該当部分だけを流す
const clip = {
  samples: Promise.resolve(null), audio: new Audio(), url: null,
  source: null, stopAt: null, token: 0,
};

async function decodeAudio(blob, rate = SAMPLE_RATE) {
  const context = new OfflineAudioContext(1, 1, rate);
  const buffer = await context.decodeAudioData(await blob.arrayBuffer());
  return buffer.getChannelData(0);
}

/** 時刻 t の前後16ミリ秒の音の大きさ。 */
function loudness(samples, t) {
  const half = Math.round(0.008 * SAMPLE_RATE);
  const center = Math.round(t * SAMPLE_RATE);
  const from = Math.max(0, center - half);
  const to = Math.min(samples.length, center + half);
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return to > from ? Math.sqrt(sum / (to - from)) : 0;
}

/** 近くでいちばん静かな位置を探す。離れた場所ほど選ばれにくくする。 */
function quietPoint(samples, time) {
  const center = time + LAG;
  const points = [];
  for (let offset = -REACH; offset <= REACH + 1e-9; offset += 0.005) {
    const t = Math.max(0, center + offset);
    points.push({ t, loud: loudness(samples, t), far: Math.abs(offset) });
  }
  const peak = Math.max(...points.map((p) => p.loud), QUIET);
  const cost = (p) => p.loud / peak + p.far * 4;
  return points.reduce((best, p) => (cost(p) < cost(best) ? p : best)).t;
}

/** 教材の全単語の開始・終了を、波形に合わせて直す。 */
function refineTimes(words, samples) {
  let floor = 0;
  words.forEach((word, i) => {
    const previous = words[i - 1];
    const joined = previous && Math.abs(word.s - previous.rawEnd) < 0.001;
    word.rawEnd = word.e;
    word.s = joined ? previous.e : Math.max(floor, quietPoint(samples, word.s));
    word.e = Math.max(word.s + 0.04, quietPoint(samples, word.e));
    floor = word.e;
  });
  for (const word of words) delete word.rawEnd;
}

/** 範囲の前後の無音を削り、少しだけ余白を残す。 */
function trimSilence(samples, { s, e }) {
  let start = s;
  let end = e;
  while (start < e && loudness(samples, start) < QUIET) start += 0.005;
  while (end > start && loudness(samples, end) < QUIET) end -= 0.005;
  if (end - start >= 0.04) {
    s = Math.max(s, start - 0.02);
    e = Math.min(e, end + 0.05);
  }
  // the や to などは短すぎると聞き取れないので、前後に少し広げる
  const widen = Math.max(0, MIN_LENGTH - (e - s)) / 2;
  return { s: Math.max(0, s - widen), e: e + widen };
}

function cutWav(samples, range) {
  const { s, e } = trimSilence(samples, range);
  const part = samples.slice(Math.round(s * SAMPLE_RATE), Math.round(e * SAMPLE_RATE));
  // 端をなめらかにして「プツッ」という音を防ぐ
  const fadeIn = Math.min(part.length, Math.round(0.008 * SAMPLE_RATE));
  const fadeOut = Math.min(part.length, Math.round(0.02 * SAMPLE_RATE));
  for (let i = 0; i < fadeIn; i++) part[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) part[part.length - 1 - i] *= i / fadeOut;

  // 直後に止まる端末でも終わりが欠けないよう、短い無音を足す
  return encodeWav(part, SAMPLE_RATE, Math.round(0.1 * SAMPLE_RATE));
}

/** 16bit・モノラルの WAV にする。tail は最後に足す無音の長さ(サンプル数)。 */
function encodeWav(part, rate, tail = 0) {
  const view = new DataView(new ArrayBuffer(44 + (part.length + tail) * 2));
  const text = (at, value) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, view.byteLength - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, view.byteLength - 44, true);
  part.forEach((x, i) => {
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 32767, true);
  });
  return new Blob([view], { type: "audio/wav" });
}

/** 範囲だけを再生する。本編の再生位置は動かさない。 */
async function playClip(range, rate) {
  clip.audio.pause();
  const token = ++clip.token;
  const samples = await clip.samples;
  if (token !== clip.token) return undefined; // 待つ間に別の部分が選ばれた
  return samples ? playBlob(cutWav(samples, range), rate) : playSource(range, rate);
}

/** 教材の音声の一部をそのまま流す。波形を使わないので、長い音声でもメモリを使わない。 */
async function playSource({ s, e }, rate) {
  const { audio: part, token } = clip;
  if (!clip.source) throw new Error("The audio is not ready");
  if (part.src !== clip.source) {
    part.src = clip.source;
    await new Promise((resolve, reject) => {
      part.addEventListener("loadedmetadata", resolve, { once: true });
      part.addEventListener("error", () => reject(new Error("The audio could not be read")), { once: true });
      part.load();
    });
    if (token !== clip.token) return undefined;
  }
  part.playbackRate = rate;
  part.currentTime = Math.max(0, s - 0.05);
  clip.stopAt = Math.max(e + 0.05, s + MIN_LENGTH);
  return part.play();
}

// 一部だけを流しているとき、終わりで止める。待っている処理のため ended も知らせる
setInterval(() => {
  if (clip.stopAt === null || clip.audio.currentTime < clip.stopAt) return;
  clip.stopAt = null;
  if (clip.audio.paused) return;
  clip.audio.pause();
  clip.audio.dispatchEvent(new Event("ended"));
}, 20);

/** 短い音声を再生する。再生の終わりは clip.audio の ended で分かる。 */
function playBlob(blob, rate = 1) {
  clip.audio.pause();
  clip.token += 1;
  clip.stopAt = null;
  if (clip.url) URL.revokeObjectURL(clip.url);
  clip.url = URL.createObjectURL(blob);
  clip.audio.src = clip.url;
  clip.audio.defaultPlaybackRate = rate;
  clip.audio.playbackRate = rate;
  return clip.audio.play();
}
