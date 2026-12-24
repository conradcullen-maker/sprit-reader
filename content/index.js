// Bootstraps the reader: mounts the closed shadow root, owns runtime state,
// and wires page events (hover/select/keys) to the UI and the player.
(() => {
  const SR = globalThis.SpritReader;
  if (SR.booted) return;
  if (!(document.documentElement instanceof HTMLElement)) return; // XML/SVG documents
  SR.booted = true;

  const { core, blocks, reader, ui } = SR;
  const { storage, FACES } = core;
  const HOST_TAG = "sprit-reader-root";
  const PAGE = SR.page || null; // set on Sprit's own PDF and ebook page
  const IS_PDF = document.contentType === "application/pdf"; // Chrome's PDF viewer, which the reader can't see into
  const HOSTNAME = PAGE ? PAGE.name : location.hostname || location.protocol.replace(":", "");
  const NON_TEXT_INPUTS = /^(radio|checkbox|color|button|submit|reset|image|file)$/;

  const state = {
    s: core.normalizeSettings(null),
    sites: {},
    hinted: {},
    power: true,      // the user's on/off choice, shared by every tab
    enabled: false,   // whether the reader is running on this page (power, minus denied sites)
    panelOpen: false,
    settingsOpen: false,
    capturing: false,
    hintClosed: false, // hint bar closed with its ✕ on this page
    hintAsking: false, // showing "Show hints next time?"
    sel: [],         // selected page elements (document order)
    custom: false,    // true when the source is a shift-drag text selection
    hover: [],        // hovered page elements
    hoverBlock: null,
    anchor: null,     // { el, dx, dy, x, y } — box position relative to an anchor element
    resumeKey: null
  };

  let host, shadow, r;
  let ready = false;
  let pending = null; // toolbar action that arrived before init finished
  const player = new reader.Player(() => state.s, onPlayer);

  /* ================================================================ boot */

  // Register the toolbar message listener first so a click during init isn't lost.
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      const act = msg && { "rx.toggle": IS_PDF ? openDoc : toggleAll, "rx.show": IS_PDF ? openDoc : showAll }[msg.type];
      if (!act) return;
      if (ready) act(); else pending = act;
    });
  } catch (e) { return; }

  async function init() {
    const [s, sites, hinted, saved, css] = await Promise.all([
      storage.loadSettings(), storage.loadSites(), storage.loadHinted(), storage.loadUi(), loadCss()
    ]);
    state.s = s;
    state.sites = sites || {};
    state.hinted = hinted || {};
    // Start from the user's last choice: switching the reader off, or closing the
    // panel, carries over to the next page instead of resetting on every load.
    state.power = saved.enabled !== false;
    state.enabled = !!s.auto && state.power && !isDenied();
    state.panelOpen = state.enabled && saved.panelOpen !== false; // off means nothing on the page

    loadFonts();
    mount(css);
    wire();
    ready = true;
    render();
    notifyBadge();
    await syncUi(); // pick up a change made in another tab while this page was loading
    if (pending) pending();
  }

  async function loadCss() {
    try { return await (await fetch(chrome.runtime.getURL("content/styles.css"))).text(); }
    catch (e) { return ""; }
  }

  // @font-face must live in the document (shadow roots can't register fonts).
  // The FontFace API avoids injecting a <style> the page's CSP might block.
  function loadFonts() {
    const faces = [
      ["Barlow", 400, "barlow-400"], ["Barlow", 500, "barlow-500"], ["Barlow", 600, "barlow-600"],
      ["Barlow Condensed", 500, "barlow-condensed-500"], ["Barlow Condensed", 600, "barlow-condensed-600"],
      ["Barlow Condensed", 700, "barlow-condensed-700"]
    ];
    for (const [family, weight, file] of faces) {
      try {
        const url = chrome.runtime.getURL("fonts/" + file + ".woff2");
        const f = new FontFace(family, `url("${url}") format("woff2")`, { weight: String(weight), style: "normal", display: "swap" });
        document.fonts.add(f);
        f.load().then(() => { if (ready && player.total) renderBox(); }, () => {});
      } catch (e) {}
    }
  }

  function mount(css) {
    document.querySelectorAll(HOST_TAG).forEach(n => n.remove()); // stale instance from a reloaded extension
    host = document.createElement(HOST_TAG);
    host.style.cssText = [
      "all: initial", "position: fixed", "top: 0", "left: 0", "width: 0", "height: 0",
      "z-index: 2147483647", "display: block", "overflow: visible", "contain: style"
    ].map(d => d + " !important").join(";");
    shadow = host.attachShadow({ mode: "closed" });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
    } catch (e) {
      const style = document.createElement("style");
      style.textContent = css;
      shadow.append(style);
    }
    r = ui.build(shadow);
    document.documentElement.append(host);
    // Some SPAs rebuild <html>'s children; put ourselves back if that happens.
    const observer = new MutationObserver(() => {
      if (!core.alive()) { observer.disconnect(); teardown(); return; } // replaced by a newer copy
      if (!host.isConnected && document.documentElement) document.documentElement.append(host);
    });
    observer.observe(document.documentElement, { childList: true });
  }

  function teardown() {
    player.stopTimer();
    setHoverBlock(null);
    removeListeners();
    if (host) host.remove();
  }

  /* ============================================================== helpers */

  const isDenied = () => state.sites[HOSTNAME] === "deny";
  const isOurs = (e) => e.target === host || (e.composedPath && e.composedPath().includes(host));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const boxWidth = () => Math.min(Math.max(280, Math.round(state.s.fontSize * 9)), Math.max(280, innerWidth - 24));

  function consume(e) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); }

  function isEditableTarget(e) {
    let t = e.composedPath ? e.composedPath()[0] : e.target;
    if (t === host) t = shadow.activeElement;
    if (!t || t.nodeType !== 1) return false;
    if (t.isContentEditable) return true;
    if (t.tagName === "TEXTAREA" || t.tagName === "SELECT") return true;
    if (t.tagName === "INPUT") return !NON_TEXT_INPUTS.test(t.type);
    return false;
  }

  // Remember the user's on/off and panel choice, for new pages and other open tabs.
  const INSTANCE = Math.random().toString(36).slice(2);
  function rememberUi() {
    storage.saveUi({ enabled: state.power, panelOpen: state.panelOpen, by: INSTANCE });
  }

  // Follow an on/off choice made in another tab.
  function applyUi(ui) {
    if (typeof ui.enabled !== "boolean") return;
    state.power = ui.enabled;
    // With "Stay on across pages" off, other tabs can switch this one off but not on.
    const on = state.power && (!!state.s.auto || state.enabled) && !isDenied();
    if (on === state.enabled) return;
    state.panelOpen = on && ui.panelOpen !== false;
    if (!on) { state.settingsOpen = false; state.capturing = false; }
    setEnabled(on);
  }
  async function syncUi() { applyUi(await storage.loadUi()); }

  function notifyBadge() {
    if (!core.alive()) return;
    try { chrome.runtime.sendMessage({ type: "rx.state", enabled: state.enabled }).catch(() => {}); } catch (e) {}
  }

  /* ============================================================ settings */

  let saveTimer = null;
  let lastWritten = "";
  function updateSetting(key, value) {
    if (key.startsWith("colors.")) state.s.colors[key.slice(7)] = value;
    else state.s[key] = value;
    if (key === "chunk") player.rechunk(value);
    render();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 350); // sync storage has write quotas; debounce slider drags
  }
  function persist() {
    clearTimeout(saveTimer);
    lastWritten = JSON.stringify(state.s);
    storage.saveSettings(core.clone(state.s));
  }

  function numberSetting(input, key, lo, hi) {
    const v = Math.round(Number(input.value));
    if (!isFinite(v) || input.value === "") { input.value = state.s[key]; return; }
    const c = clamp(v, lo, hi);
    input.value = c;
    updateSetting(key, c);
  }

  // Turning hints back on also forgets which sites already had them auto-hidden.
  function setHints(on) {
    if (on) {
      state.hintClosed = false;
      state.hinted = {};
      storage.saveHinted({});
    }
    updateSetting("hints", on);
  }

  function setSite(mode) {
    state.sites = Object.assign({}, state.sites, { [HOSTNAME]: mode });
    storage.saveSites(state.sites);
    if (mode === "deny") setEnabled(false);
    else if (state.s.auto && state.power && !state.enabled) setEnabled(true);
    render();
  }
  function removeSite(name) {
    const m = Object.assign({}, state.sites);
    delete m[name];
    state.sites = m;
    storage.saveSites(m);
    render();
  }

  /* ========================================================== power/panel */

  function setEnabled(on) {
    if (on && isDenied()) on = false;
    if (state.enabled === on) return;
    state.enabled = on;
    if (!on) { clearSelection(); setHoverBlock(null); }
    render();
    notifyBadge();
  }

  // Hotkey + toolbar: toggle the reader and expand/collapse the panel together.
  function toggleAll() {
    // Panel was closed with its arrow while the reader stayed on: bring the panel back.
    if (state.enabled && !state.panelOpen) {
      state.panelOpen = true;
      rememberUi();
      render();
      return;
    }
    if (!state.enabled && isDenied()) {
      // Forced off here — just surface the panel so the Deny state is visible.
      state.panelOpen = !state.panelOpen;
      if (!state.panelOpen) state.settingsOpen = false;
      render();
      return;
    }
    const on = !state.enabled;
    state.panelOpen = on;
    if (!on) state.settingsOpen = false;
    state.power = on;
    setEnabled(on);
    rememberUi();
    render();
  }

  // Toolbar click that had to inject the reader first: never switch it straight off.
  function showAll() {
    if (!state.enabled || !state.panelOpen) toggleAll();
  }

  // Open a PDF or ebook as text: this tab's PDF, or a file the user picks.
  function openDoc() {
    if (PAGE) { PAGE.open(); return; }
    try {
      chrome.runtime.sendMessage({ type: "rx.open", src: IS_PDF ? location.href.split("#")[0] : "" }).catch(() => {});
    } catch (e) {}
  }

  function setCapturing(on) {
    state.capturing = on;
    render();
  }

  /* ============================================================ selection */

  function setHoverBlock(block) {
    if (block === state.hoverBlock) return;
    const prev = state.hoverBlock;
    if (prev && prev.__rxCursor !== undefined) {
      prev.style.cursor = prev.__rxCursor;
      delete prev.__rxCursor;
    }
    state.hoverBlock = block;
    state.hover = block ? blocks.groupFor(block) : [];
    if (block && state.hover.length) {
      block.__rxCursor = block.style.cursor;
      block.style.cursor = "crosshair";
    }
    renderHighlights();
  }

  function lastLineRect(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = Array.from(range.getClientRects()).filter(x => x.width > 0 && x.height > 0);
    return rects[rects.length - 1] || el.getBoundingClientRect();
  }

  function selectBlocks(els) {
    const ordered = blocks.docOrder(els).filter(n => n.isConnected);
    if (!ordered.length) { clearSelection(); return; }
    const text = ordered.map(blocks.textOf).join(" ");
    const last = ordered[ordered.length - 1];
    state.sel = ordered;
    state.custom = false;
    begin(text, lastLineRect(last), last);
  }

  function selectText(sel) {
    const txt = sel.toString().replace(/\s+/g, " ").trim();
    if (!txt) return;
    const range = sel.getRangeAt(0);
    const rects = Array.from(range.getClientRects()).filter(x => x.width > 0 && x.height > 0);
    const rect = rects[rects.length - 1] || range.getBoundingClientRect();
    let anchorEl = range.endContainer;
    if (anchorEl.nodeType !== 1) anchorEl = anchorEl.parentElement;
    state.sel = [];
    state.custom = true;
    begin(txt, rect, anchorEl);
  }

  async function begin(text, rect, anchorEl) {
    const words = reader.splitWords(text);
    if (!words.length) { clearSelection(); return; }
    const place = PAGE ? PAGE.key : location.origin + location.pathname + location.search;
    const key = core.hash(place) + ":" + core.hash(text) + ":" + words.length;
    state.resumeKey = key;

    if (!state.hinted[HOSTNAME]) {
      state.hinted = Object.assign({}, state.hinted, { [HOSTNAME]: true });
      storage.saveHinted(state.hinted);
    }

    let startWord = 0;
    if (state.s.resume) {
      const w = await storage.loadResume(key);
      if (state.resumeKey !== key) return; // superseded by a newer selection
      if (typeof w === "number" && w < words.length) startWord = w;
    }
    player.load(words, startWord);

    // Place 12px right/below the end of the last line; flip above if there's no room below.
    r.box.classList.remove("hidden");
    renderBox(false);
    const w = boxWidth(), bh = r.box.offsetHeight;
    const x = clamp(rect.right + 12, 12, Math.max(12, innerWidth - w - 12));
    if (rect.top > innerHeight || rect.bottom < 0) {
      // A long section ends off screen: keep the box in view instead of following the last line.
      setAnchor(null, x, Math.max(12, innerHeight - bh - 24));
      render();
      return;
    }
    let y = rect.bottom + 12;
    if (y + bh > innerHeight - 12) {
      const above = rect.top - 12 - bh;
      y = above >= 12 ? above : clamp(y, 12, Math.max(12, innerHeight - bh - 12));
    }
    setAnchor(anchorEl, x, y);
    render();
  }

  function setAnchor(el, x, y) {
    const ar = el && el.isConnected ? el.getBoundingClientRect() : null;
    state.anchor = ar ? { el, dx: x - ar.left, dy: y - ar.top, x, y } : { el: null, dx: 0, dy: 0, x, y };
  }

  function clearSelection() {
    flushResume();
    player.clear();
    state.sel = [];
    state.custom = false;
    state.anchor = null;
    state.resumeKey = null;
    const s = window.getSelection();
    if (s && !s.isCollapsed) s.removeAllRanges();
    render();
  }

  /* ============================================================== resume */

  let resumeTimer = null;
  function scheduleResume() {
    if (!state.s.resume || !state.resumeKey) return;
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(flushResume, 700);
  }
  function flushResume() {
    clearTimeout(resumeTimer);
    resumeTimer = null;
    if (state.s.resume && state.resumeKey && player.total) storage.saveResume(state.resumeKey, player.wordIndex);
  }

  function onPlayer(kind) {
    if (!ready) return;
    if (kind === "advance" || kind === "step" || kind === "pause" || kind === "end") scheduleResume();
    if (kind === "clear") return;
    renderBox();
    renderHint();
  }

  /* ============================================================== events */

  let down = null;
  let suppressClick = false;
  let hoverRaf = 0, lastMove = null;
  let layoutRaf = 0;

  const listeners = [
    [window, "mousemove", onMove, { capture: true, passive: true }],
    [document, "mouseout", onOut, { capture: true, passive: true }],
    [window, "mousedown", onDown, true],
    [window, "mouseup", onUp, true],
    [window, "click", onClick, true],
    [window, "keydown", onKey, true],
    [window, "scroll", scheduleLayout, { capture: true, passive: true }],
    [window, "resize", scheduleLayout, { passive: true }],
    [window, "pageshow", onPageShow],
    [document, "visibilitychange", onVisible]
  ];

  function wire() {
    for (const [t, type, fn, opt] of listeners) t.addEventListener(type, fn, opt);
    wireUI();
  }
  function removeListeners() {
    for (const [t, type, fn, opt] of listeners) t.removeEventListener(type, fn, opt);
  }

  function checkAlive() {
    if (core.alive()) return true;
    teardown();
    return false;
  }

  // Pages restored by Back/Forward, and tabs Chrome froze, can miss live changes.
  function onPageShow(e) {
    if (e.persisted && checkAlive()) syncUi().then(notifyBadge);
  }
  function onVisible() {
    if (!document.hidden && checkAlive()) syncUi();
  }

  function onMove(e) {
    if (!state.enabled) return;
    lastMove = e;
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => {
      hoverRaf = 0;
      const ev = lastMove;
      if (!state.enabled || !ev) return;
      if (!checkAlive()) return; // orphaned copy left over from an extension reload
      if (isOurs(ev) || blocks.isInteractive(ev.target)) { setHoverBlock(null); return; }
      setHoverBlock(blocks.blockAt(ev.target));
    });
  }

  function onOut(e) {
    if (!e.relatedTarget && state.hoverBlock) setHoverBlock(null);
  }

  function onDown(e) {
    down = null;
    suppressClick = false;
    if (!state.enabled || e.button !== 0 || isOurs(e)) return;
    if (!checkAlive()) return;
    if (blocks.isInteractive(e.target)) return; // links, buttons, inputs work normally
    const block = blocks.blockAt(e.target);
    down = { x: e.clientX, y: e.clientY, shift: e.shiftKey, block };
    if (!e.shiftKey && block) {
      e.preventDefault(); // stop accidental text selection
      const s = window.getSelection();
      if (s && !s.isCollapsed) s.removeAllRanges();
    }
  }

  function onUp(e) {
    const d = down;
    down = null;
    if (!d || !state.enabled || e.button !== 0 || isOurs(e)) return;
    const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4;

    if (d.shift && moved) {
      const s = window.getSelection();
      if (s && !s.isCollapsed && s.toString().trim()) { selectText(s); suppressClick = true; }
      return;
    }
    if (moved) return;

    const block = blocks.blockAt(e.target);
    if (!block || block !== d.block) return;
    const group = blocks.groupFor(block);
    if (!group.length) return;
    suppressClick = true;

    if (d.shift) {
      const s = window.getSelection();
      if (s) s.removeAllRanges(); // shift+click natively extends the text selection
      const cur = state.custom ? [] : state.sel.slice();
      const all = group.every(n => cur.includes(n));
      const next = all ? cur.filter(n => !group.includes(n)) : cur.concat(group.filter(n => !cur.includes(n)));
      if (!next.length) { clearSelection(); return; }
      selectBlocks(next);
    } else {
      selectBlocks(group);
    }
  }

  // Keep a block-selecting click from also triggering page handlers on that block.
  function onClick(e) {
    if (!suppressClick) return;
    suppressClick = false;
    if (isOurs(e) || blocks.isInteractive(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function onKey(e) {
    if (!ready) return;
    if (!checkAlive()) return;

    if (state.capturing) {
      consume(e);
      if (e.key === "Escape") { setCapturing(false); return; }
      const k = core.hotkeyFromEvent(e);
      if (!k) return; // waiting for a non-modifier key
      state.capturing = false;
      updateSetting("hotkey", k);
      persist();
      return;
    }
    if (isEditableTarget(e) || e.isComposing) return;

    const hk = core.hotkeyFromEvent(e);
    if (hk && hk === state.s.hotkey) { consume(e); toggleAll(); return; }

    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyS" && (state.enabled || state.panelOpen || state.settingsOpen)) {
      consume(e);
      state.settingsOpen = !state.settingsOpen;
      render();
      return;
    }

    if (e.key === "Escape" && state.settingsOpen && !player.total) {
      consume(e);
      state.settingsOpen = false;
      render();
      return;
    }

    if (!state.enabled || !player.total) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "Escape") { consume(e); clearSelection(); }
    else if (e.code === "Space") { consume(e); player.toggle(); }
    else if (e.key === "ArrowLeft") { consume(e); player.step(e.shiftKey ? -10 : -1); }
    else if (e.key === "ArrowRight") { consume(e); player.step(e.shiftKey ? 10 : 1); }
  }

  function scheduleLayout() {
    if (layoutRaf || !ready) return;
    layoutRaf = requestAnimationFrame(() => {
      layoutRaf = 0;
      renderHighlights();
      positionBox();
    });
  }

  /* --------------------------------------------------------- UI wiring */

  function wireUI() {
    const on = (el, type, fn) => el.addEventListener(type, fn);
    const radios = (segRef, fn) => Object.values(segRef.inputs).forEach(i => on(i, "change", () => { if (i.checked) fn(i.value); }));

    // Panel
    on(r.panelCollapse, "click", () => { state.panelOpen = false; state.settingsOpen = false; rememberUi(); render(); });
    on(r.settingsBtn, "click", () => { state.settingsOpen = !state.settingsOpen; render(); });
    on(r.openDoc, "click", openDoc);
    radios(r.power, v => { state.power = v === "on"; setEnabled(state.power); rememberUi(); });
    on(r.panelWpm, "change", () => numberSetting(r.panelWpm, "wpm", 60, 1200));
    on(r.panelSize, "change", () => numberSetting(r.panelSize, "fontSize", 14, 96));

    // Reader box — buttons don't take focus, so Space never double-fires on them.
    for (const b of [r.bBack10, r.bBack1, r.bPlay, r.bFwd1, r.bFwd10, r.bClose]) on(b, "mousedown", e => e.preventDefault());
    on(r.bBack10, "click", () => player.step(-10));
    on(r.bBack1, "click", () => player.step(-1));
    on(r.bPlay, "click", () => player.toggle());
    on(r.bFwd1, "click", () => player.step(1));
    on(r.bFwd10, "click", () => player.step(10));
    on(r.bClose, "click", () => clearSelection());
    on(r.boxHead, "mousedown", startDrag);

    // Settings sheet
    on(r.sheetClose, "click", () => { state.settingsOpen = false; render(); });
    on(r.sWpmRange, "input", () => updateSetting("wpm", Number(r.sWpmRange.value)));
    on(r.sWpm, "change", () => numberSetting(r.sWpm, "wpm", 60, 1200));
    radios(r.punct, v => updateSetting("punct", v === "on"));
    radios(r.long, v => updateSetting("long", v === "on"));
    radios(r.chunk, v => updateSetting("chunk", Number(v)));
    on(r.sSize, "input", () => updateSetting("fontSize", Number(r.sSize.value)));
    radios(r.face, v => updateSetting("face", v));
    radios(r.theme, v => updateSetting("theme", v));
    for (const [k, input] of Object.entries(r.colorInputs)) on(input, "input", () => updateSetting("colors." + k, input.value));
    radios(r.auto, v => updateSetting("auto", v === "on"));
    radios(r.resume, v => updateSetting("resume", v === "on"));
    radios(r.hints, v => setHints(v === "on"));

    // Hint bar: ✕ asks whether to keep showing hints on future pages.
    on(r.hintClose, "click", () => { state.hintAsking = true; renderHint(); });
    on(r.hintYes, "click", () => { state.hintAsking = false; state.hintClosed = true; renderHint(); });
    on(r.hintNo, "click", () => { state.hintAsking = false; state.hintClosed = true; setHints(false); });
    radios(r.site, v => setSite(v));
    on(r.siteList, "click", (e) => {
      const b = e.target.closest("[data-remove]");
      if (b) removeSite(b.getAttribute("data-remove"));
    });
    on(r.hotkeyBtn, "click", () => setCapturing(!state.capturing));
    on(r.hotkeyBtn, "blur", () => { if (state.capturing) setCapturing(false); });
    on(r.resetBtn, "click", () => {
      state.s = core.normalizeSettings(null);
      player.rechunk(state.s.chunk);
      persist();
      render();
    });

    // Live-sync on/off, settings and site lists changed in other tabs.
    storage.onChange((kind, value) => {
      if (kind === "ui") {
        if (value.by !== INSTANCE) applyUi(value); // skip our own write echoing back
        return;
      }
      if (kind === "settings") {
        if (JSON.stringify(value) === lastWritten) return; // our own write echoing back
        state.s = value;
        player.rechunk(value.chunk);
      } else if (kind === "sites") {
        state.sites = value;
        if (isDenied()) setEnabled(false);
      }
      render();
    });
  }

  function startDrag(e) {
    if (e.button !== 0) return;
    e.preventDefault();
    const b = r.box.getBoundingClientRect();
    const offX = e.clientX - b.left, offY = e.clientY - b.top;
    r.boxHead.classList.add("dragging");
    const move = (ev) => {
      const x = clamp(ev.clientX - offX, 6, Math.max(6, innerWidth - b.width - 6));
      const y = clamp(ev.clientY - offY, 6, Math.max(6, innerHeight - b.height - 6));
      if (state.anchor) setAnchor(state.anchor.el, x, y);
      r.box.style.left = x + "px";
      r.box.style.top = y + "px";
    };
    const up = () => {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("mouseup", up, true);
      r.boxHead.classList.remove("dragging");
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", up, true);
  }

  /* ============================================================== render */

  function setVal(input, v) {
    if (shadow.activeElement === input && input.type === "number") return; // don't fight typing
    if (input.value !== String(v)) input.value = v;
  }
  function setSeg(segRef, value) {
    for (const [v, i] of Object.entries(segRef.inputs)) i.checked = v === String(value);
  }

  function render() {
    if (!ready) return;
    const s = state.s, denied = isDenied();

    // panel
    r.panel.classList.toggle("hidden", !state.panelOpen);
    r.panelDot.classList.toggle("on", state.enabled);
    setSeg(r.power, state.enabled ? "on" : "off");
    r.power.el.classList.toggle("disabled", denied);
    r.power.inputs.on.disabled = denied;
    r.power.el.title = denied ? "Sprit is denied on this site — change it in Settings" : "";
    setVal(r.panelWpm, s.wpm);
    setVal(r.panelSize, s.fontSize);
    r.openDoc.textContent = IS_PDF ? "Read this PDF" : "Open a PDF or ebook";

    // settings sheet
    r.sheet.classList.toggle("hidden", !state.settingsOpen);
    if (state.settingsOpen) renderSheet();

    renderHint();
    renderHighlights();
    renderBox();
  }

  function renderSheet() {
    const s = state.s;
    setVal(r.sWpmRange, clamp(s.wpm, 150, 900));
    setVal(r.sWpm, s.wpm);
    setSeg(r.punct, s.punct ? "on" : "off");
    setSeg(r.long, s.long ? "on" : "off");
    setSeg(r.chunk, s.chunk);
    r.sizeLabel.textContent = "Reader font size — " + s.fontSize + " px";
    setVal(r.sSize, clamp(s.fontSize, 20, 72));
    setSeg(r.face, s.face);
    setSeg(r.theme, s.theme);
    for (const [k, input] of Object.entries(r.colorInputs)) setVal(input, s.colors[k]);
    setSeg(r.auto, s.auto ? "on" : "off");
    setSeg(r.resume, s.resume ? "on" : "off");
    setSeg(r.hints, s.hints ? "on" : "off");

    r.hostName.textContent = HOSTNAME;
    r.hostName.parentElement.title = HOSTNAME;
    setSeg(r.site, isDenied() ? "deny" : "allow");
    const others = Object.keys(state.sites).filter(h => h !== HOSTNAME).sort();
    r.siteList.replaceChildren(...others.map(name => {
      const deny = state.sites[name] === "deny";
      return ui.h("div", { class: "site-item" },
        ui.h("span", { class: "host", title: name, text: name }),
        ui.h("span", { class: "tag " + (deny ? "tag-outline" : "tag-neutral"), text: deny ? "Denied" : "Allowed" }),
        ui.h("button", { class: "site-remove", title: "Remove " + name, "aria-label": "Remove " + name, "data-remove": name, text: "✕" }));
    }));
    r.siteList.classList.toggle("hidden", !others.length);

    r.hotkeyBtn.textContent = state.capturing ? "Press keys…" : core.prettyHotkey(s.hotkey);
    r.hotkeyBtn.classList.toggle("capturing", state.capturing);
    r.hotkeyHelp.textContent = state.capturing
      ? "Press a combination with Ctrl, Alt, Shift or Cmd — Esc to cancel."
      : "Turns the reader on and off and hides this panel.";
  }

  function renderHint() {
    const show = state.enabled && !IS_PDF && !(PAGE && !PAGE.key) && state.s.hints && !state.hintClosed &&
      (state.hintAsking || (!player.total && !state.hinted[HOSTNAME]));
    r.hint.classList.toggle("hidden", !show);
    r.hintTips.classList.toggle("hidden", state.hintAsking);
    r.hintAsk.classList.toggle("hidden", !state.hintAsking);
  }

  const overlayPool = [];
  function renderHighlights() {
    if (!ready) return;
    const c = state.s.colors;
    const items = [];
    for (const el of state.sel) items.push([el, "select"]);
    if (state.enabled) for (const el of state.hover) if (!state.sel.includes(el)) items.push([el, "hover"]);

    let used = 0;
    const vh = innerHeight, vw = innerWidth;
    for (const [el, kind] of items) {
      if (!el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1 || rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
      let o = overlayPool[used];
      if (!o) { o = document.createElement("div"); o.className = "hl"; overlayPool.push(o); r.hlLayer.append(o); }
      used++;
      const col = kind === "select" ? c.select : c.hover;
      o.style.cssText =
        `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;` +
        `box-shadow:0 0 0 ${kind === "select" ? 1.5 : 1}px ${col};background-color:${col}${kind === "select" ? "1f" : "14"};`;
    }
    for (let i = used; i < overlayPool.length; i++) overlayPool[i].style.cssText = "display:none";
  }

  function renderBox(position = true) {
    if (!ready) return;
    if (!player.total || !state.enabled) { r.box.classList.add("hidden"); return; }
    const s = state.s, c = s.colors, light = s.theme === "light";
    const w = boxWidth();
    const st = r.box.style;
    r.box.classList.remove("hidden");
    st.width = w + "px";
    st.setProperty("--rb-bg", light ? "#f5f5f8" : c.bg);
    st.setProperty("--rb-text", light ? "#1d1f20" : c.text);
    st.setProperty("--rb-pivot", c.pivot);
    st.setProperty("--rb-guide", light ? "#7a7a7d" : c.guide);
    st.setProperty("--rb-track", light ? "rgba(29,31,32,0.12)" : "rgba(255,255,255,0.12)");
    st.setProperty("--rb-line", Math.round(s.fontSize * 2.2) + "px");
    st.setProperty("--rb-font", FACES[s.face] || FACES.mono);
    st.setProperty("--rb-prog", ((player.idx + 1) / player.total) * 100 + "%");

    r.boxLabel.textContent = state.custom ? "Selection" : "Sprit";
    r.boxCount.textContent = (player.idx + 1) + " / " + player.total;
    r.bPlay.textContent = player.playing ? "Pause" : "Play";

    const parts = reader.pivotParts(player.frame ? player.frame.join(" ") : "");
    r.wLeft.textContent = parts.left;
    r.wPivot.textContent = parts.pivot;
    r.wRight.textContent = parts.right;
    const f = reader.fit(parts, s.fontSize, FACES[s.face] || FACES.mono, w);
    st.setProperty("--rb-size", f.size + "px");
    st.setProperty("--rb-shift", f.shift + "px");

    if (position) positionBox();
  }

  function positionBox() {
    const a = state.anchor;
    if (!a || !player.total) return;
    let x = a.x, y = a.y;
    if (a.el && a.el.isConnected) {
      const ar = a.el.getBoundingClientRect();
      x = ar.left + a.dx;
      y = ar.top + a.dy;
    }
    x = clamp(x, 12, Math.max(12, innerWidth - boxWidth() - 12));
    r.box.style.left = x + "px";
    r.box.style.top = y + "px";
  }

  // Used by Sprit's own PDF and ebook page.
  SR.app = {
    read(els) {
      if (!ready) return;
      if (!state.enabled) toggleAll();
      if (state.enabled) selectBlocks(els);
    },
    clear() { if (ready) clearSelection(); }
  };

  init();
})();
