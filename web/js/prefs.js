// Appearance lives in a per-user file on the server (see src/core/ui-prefs.ts), not only in this browser: it survives updates, is the same in
// every workspace, and can be read. The server sends it as /ui-prefs.js (globalThis.__apistackPrefs) so it is here before first paint.
// This script copies it into localStorage (which theme-init.js, theme.js and the editor already read) and sends every later change back.
// A classic script that runs first, in <head>. Without the server's script (a file preview) it does nothing and localStorage works as before.
(() => {
  const P = globalThis.__apistackPrefs;
  if (!P) return;
  const MAP = { "apistack.theme": "theme", "apistack.skin": "skin", "apistack.look": "look", "apistack.editorLabels": "editorLabels", "apistack.fontSize": "fontSize", "apistack.sideWidth": "sideWidth" };
  try {
    for (const [k, f] of Object.entries(MAP)) {
      if (P[f] === undefined) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(P[f]));   // the file is the truth: nothing saved means defaults
    }
  } catch { /* storage blocked: theme-init reads only localStorage, so the saved look cannot apply; the page falls back to the defaults */ }
  let timer = 0;
  const dirty = new Set();   // only the fields this page changed are sent; the server merges them, so another workspace's changes are not overwritten
  const send = () => {
    clearTimeout(timer);
    const body = {};
    try { for (const [k, f] of Object.entries(MAP)) if (dirty.has(k)) { const v = localStorage.getItem(k); body[f] = v === null ? null : JSON.parse(v); } } catch { return; }
    dirty.clear();
    if (!Object.keys(body).length) return;
    const token = document.querySelector('meta[name="apistack-token"]')?.content;
    fetch("/api/ui/ui-prefs", { method: "PUT", headers: { "x-apistack-token": token ?? "", "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => { /* offline: retried on the next change */ });
  };
  const watch = (name) => {
    const orig = Storage.prototype[name];
    Storage.prototype[name] = function (k, ...rest) {
      const r = orig.call(this, k, ...rest);
      if (this === localStorage && MAP[k]) { dirty.add(k); clearTimeout(timer); timer = setTimeout(send, 250); }   // sliders write often; one save per pause
      return r;
    };
  };
  watch("setItem"); watch("removeItem");
  addEventListener("pagehide", () => { if (dirty.size) send(); });   // a change right before closing the tab must not wait for the timer
})();
