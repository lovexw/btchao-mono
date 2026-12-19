/* ChartDesk service worker (plan item 53). Its ONLY job: when the local ChartDesk server cannot
   be reached, a top-level navigation inside ChartDesk shows /offline.html (with Retry) instead of
   the browser's raw connection error, so an installed app window never shows one.
   - It caches exactly one response, /offline.html, fetched at install past the HTTP cache.
   - It never answers anything else from a cache. App code, /api/*, /yahoo/*, and every request
     that is not a top-level navigation go to the network untouched (no respondWith at all).
     A navigation is answered by the network whenever the network answers, whatever the status.
   - /api/ and /yahoo/ navigations, other origins and non-GET navigations are left alone.
   - It runs only on 127.0.0.1 (js/desktop.js registers it there), so item 6's localhost
     carry-over page, which is served on localhost, never passes through it.
   OFFLINE_REV is the first 12 hex digits of offline.html's SHA-256; tests/desktop_test.py checks
   it. Changing offline.html therefore changes this file, so browsers install the new worker,
   which caches the new page under a new name and deletes the old copy. */
"use strict";
const OFFLINE_REV = "716250b8363a";
const CACHE = "chartdesk-offline-" + OFFLINE_REV;
const OFFLINE_URL = "/offline.html";

/** True for the requests this worker answers: top-level GET navigations to app pages here. */
function handles(request, origin){
  if(request.mode !== "navigate" || request.method !== "GET") return false;
  let url;
  try{ url = new URL(request.url); }catch(e){ return false; }
  if(url.origin !== origin) return false;
  return !(url.pathname.startsWith("/api/") || url.pathname.startsWith("/yahoo/"));
}

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE)
    .then(cache => cache.add(new Request(OFFLINE_URL, { cache: "reload" })))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for(const name of await caches.keys()){
      if(name !== CACHE && name.startsWith("chartdesk-offline-")) await caches.delete(name);
    }
    // the network request for a navigation starts while this worker boots (no added delay)
    if(self.registration.navigationPreload){
      try{ await self.registration.navigationPreload.enable(); }catch(e){}
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if(!handles(event.request, self.location.origin)) return;
  event.respondWith(navigate(event));
});

async function navigate(event){
  try{
    const preloaded = await event.preloadResponse;
    if(preloaded) return preloaded;
    return await fetch(event.request);
  }catch(e){
    // no answer at all (the server is not running): the offline page, never anything else
    const page = await caches.match(OFFLINE_URL, { cacheName: CACHE });
    return page || Response.error();
  }
}
