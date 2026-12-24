// Shared namespace, defaults, storage and hotkey helpers.
// Content scripts share one isolated world, so modules hang off a single global.
(() => {
  const SR = (globalThis.SpritReader = globalThis.SpritReader || {});
  if (SR.core) return;

  const DEFAULTS = {
    wpm: 380, fontSize: 34, chunk: 1, face: "mono", theme: "dark",
    punct: true, long: true, auto: true, resume: true, hints: true, hotkey: "Alt+KeyR",
    colors: { hover: "#5980a6", select: "#416180", bg: "#1d2d3d", text: "#f5f5f8", pivot: "#c0503a", guide: "#7e9cb8" }
  };

  const FACES = {
    mono: 'ui-monospace, "SFMono-Regular", Menlo, monospace',
    body: '"Barlow", sans-serif',
    cond: '"Barlow Condensed", sans-serif'
  };

  const K_SETTINGS = "rx.settings"; // chrome.storage.sync
  const K_SITES = "rx.sites";       // chrome.storage.local  { host: "allow" | "deny" }
  const K_RESUME = "rx.resume";     // chrome.storage.local  { key: { w: wordIndex, t: time } }
  const K_PLACES = "rx.places";     // chrome.storage.local  { document: { p: chapterIndex, t: time } }
  const K_HINTED = "rx.hinted";     // chrome.storage.local  { host: true }
  const K_UI = "rx.ui";             // chrome.storage.local  { enabled, panelOpen, by } — last choice, shared by all pages and tabs
  const RESUME_MAX = 300;

  const clone = (o) => JSON.parse(JSON.stringify(o));

  function normalizeSettings(saved) {
    const s = Object.assign(clone(DEFAULTS), saved || {});
    s.colors = Object.assign(clone(DEFAULTS.colors), (saved && saved.colors) || {});
    s.hotkey = normalizeHotkey(s.hotkey) || DEFAULTS.hotkey;
    return s;
  }

  /* ---------- storage ---------- */
  // Every call is guarded: after the extension reloads, the old content script's
  // chrome.* APIs throw "Extension context invalidated".
  const alive = () => { try { return !!chrome.runtime.id; } catch (e) { return false; } };

  async function get(area, key, fallback) {
    if (!alive()) return fallback;
    try {
      const r = await chrome.storage[area].get(key);
      return r[key] === undefined ? fallback : r[key];
    } catch (e) { return fallback; }
  }
  async function set(area, key, value) {
    if (!alive()) return;
    try { await chrome.storage[area].set({ [key]: value }); } catch (e) {}
  }

  /** Add an entry to a stored map, dropping the oldest ones past RESUME_MAX. */
  async function setCapped(area, key, entry) {
    const all = await get("local", area, {});
    all[key] = Object.assign({ t: Date.now() }, entry);
    const keys = Object.keys(all);
    if (keys.length > RESUME_MAX) {
      keys.sort((a, b) => all[a].t - all[b].t).slice(0, keys.length - RESUME_MAX).forEach(k => delete all[k]);
    }
    await set("local", area, all);
  }

  const storage = {
    loadSettings: async () => normalizeSettings(await get("sync", K_SETTINGS, null)),
    saveSettings: (s) => set("sync", K_SETTINGS, s),
    loadSites: () => get("local", K_SITES, {}),
    saveSites: (m) => set("local", K_SITES, m),
    loadHinted: () => get("local", K_HINTED, {}),
    saveHinted: (m) => set("local", K_HINTED, m),
    loadUi: () => get("local", K_UI, {}),
    saveUi: (ui) => set("local", K_UI, ui),
    async loadResume(key) {
      const all = await get("local", K_RESUME, {});
      return all[key] ? all[key].w : null;
    },
    saveResume: (key, w) => setCapped(K_RESUME, key, { w }),
    async loadPlace(key) {
      const all = await get("local", K_PLACES, {});
      return all[key] ? all[key].p : null;
    },
    savePlace: (key, p) => setCapped(K_PLACES, key, { p }),
    onChange(fn) {
      if (!alive()) return;
      try {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === "sync" && changes[K_SETTINGS]) fn("settings", normalizeSettings(changes[K_SETTINGS].newValue));
          if (area === "local" && changes[K_UI]) fn("ui", changes[K_UI].newValue || {});
          if (area === "local" && changes[K_SITES]) fn("sites", changes[K_SITES].newValue || {});
        });
      } catch (e) {}
    }
  };

  /* ---------- hotkeys ---------- */
  // Stored as modifiers + KeyboardEvent.code, e.g. "Alt+KeyR". Using `code`
  // means Alt+R on macOS (which produces "®") still matches.
  const MOD_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;
  const MOD_ORDER = ["Ctrl", "Alt", "Shift", "Meta"];

  function hotkeyFromEvent(e) {
    if (MOD_CODES.test(e.code) || !e.code) return "";
    const parts = [];
    if (e.ctrlKey) parts.push("Ctrl");
    if (e.altKey) parts.push("Alt");
    if (e.shiftKey) parts.push("Shift");
    if (e.metaKey) parts.push("Meta");
    if (!parts.length) return "";
    parts.push(e.code);
    return parts.join("+");
  }

  // Accepts legacy "ALT+R" style strings as well as "Alt+KeyR".
  function normalizeHotkey(str) {
    if (!str || typeof str !== "string") return "";
    const raw = str.split("+").map(p => p.trim()).filter(Boolean);
    if (raw.length < 2) return "";
    const key = raw.pop();
    const mods = raw.map(m => {
      const u = m.toUpperCase();
      if (u === "CTRL" || u === "CONTROL") return "Ctrl";
      if (u === "ALT" || u === "OPTION") return "Alt";
      if (u === "SHIFT") return "Shift";
      if (u === "META" || u === "CMD" || u === "COMMAND") return "Meta";
      return null;
    });
    if (mods.some(m => !m)) return "";
    let code = key;
    if (/^[a-z]$/i.test(key)) code = "Key" + key.toUpperCase();
    else if (/^[0-9]$/.test(key)) code = "Digit" + key;
    return MOD_ORDER.filter(m => mods.includes(m)).concat(code).join("+");
  }

  function prettyHotkey(str) {
    return (str || "").split("+").map(p => {
      if (/^Key[A-Z]$/.test(p)) return p.slice(3);
      if (/^Digit[0-9]$/.test(p)) return p.slice(5);
      if (p === "Meta") return /Mac/i.test(navigator.platform) ? "Cmd" : "Meta";
      if (p.startsWith("Arrow")) return { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓" }[p];
      return p;
    }).join(" + ");
  }

  /* ---------- misc ---------- */
  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }

  SR.core = {
    DEFAULTS, FACES, clone, normalizeSettings, storage, alive,
    hotkeyFromEvent, normalizeHotkey, prettyHotkey, hash
  };
})();
