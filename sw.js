"use strict";
// 画面のファイルだけを控えておき、電波がなくてもアプリを開けるようにする。
// 教材の控えは app.js が別のキャッシュ("episodes")で管理する。

const VERSION = 10; // index.html の ?v= と同じ番号にする
const CACHE = `shell-v${VERSION}`;
const FILES = [
  "./",
  ...[
    "style.css", "episode.js", "store.js", "clip.js", "home.js", "vocab.js", "player.js",
    "dictation.js", "missed.js", "feedback.js", "speak.js", "freetalk.js", "progress.js", "app.js",
  ].map((name) => `${name}?v=${VERSION}`),
  "manifest.webmanifest",
  "icon.svg",
];

self.addEventListener("install", (event) => {
  const requests = FILES.map((file) => new Request(file, { cache: "reload" }));
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(requests)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith("shell-") && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  event.respondWith(
    // ブラウザが覚えている古い画面を使わず、更新がないか毎回確かめる
    fetch(request, { cache: "no-cache" })
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () =>
        (await caches.match(request, { ignoreSearch: true })) || Response.error())
  );
});
