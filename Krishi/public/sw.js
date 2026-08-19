const CACHE="smart-krishi-v3";
const LOCAL=["./","./index.html","./style.css?v=4","./features.css?v=1","./ui-v2.css?v=1","./advanced.css?v=1","./dark.css?v=1","./panels.css?v=1","./app.js?v=11","./advanced.js?v=3","./icon.svg"];
self.addEventListener("install",event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(LOCAL))));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key))))));
self.addEventListener("fetch",event=>{if(event.request.method!=="GET")return;event.respondWith(fetch(event.request).then(response=>{const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,copy));return response;}).catch(()=>caches.match(event.request).then(hit=>hit||caches.match("./index.html"))));});
