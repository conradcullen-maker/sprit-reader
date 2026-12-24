// Builds the shadow-DOM UI: highlight layer, hint bar, panel,
// reader box and settings sheet. Returns element refs; index.js wires behaviour.
(() => {
  const SR = globalThis.SpritReader;
  if (SR.ui) return;

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k === "ref") v(el);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const corners = (...which) => which.map(w => h("i", { class: "corner " + w }));

  /** Segmented radio control. Returns { el, inputs: { value: <input> } }. */
  function seg(name, options) {
    const inputs = {};
    const el = h("div", { class: "seg", role: "radiogroup" },
      options.map(([value, label]) =>
        h("label", { class: "seg-opt" },
          h("input", { type: "radio", name: "rx-" + name, value, ref: (i) => { inputs[value] = i; } }),
          h("span", { text: label }))));
    return { el, inputs };
  }

  const onOff = (name) => seg(name, [["on", "On"], ["off", "Off"]]);

  function build(shadow) {
    const r = {};

    /* highlight overlays */
    r.hlLayer = h("div");

    /* hint bar */
    const hintItem = (bold, rest) => h("span", null, h("b", { text: bold }), " " + rest);
    const sep = () => h("span", { class: "sep", text: "/" });
    const hintBtn = (cls, text, title, key) =>
      h("button", { class: cls, text, title, "aria-label": title, ref: (e) => { r[key] = e; } });
    r.hint = h("div", { class: "hint hidden" },
      h("div", { class: "hint-tips", ref: (e) => { r.hintTips = e; } },
        hintItem("HOVER", "a block"), sep(),
        hintItem("CLICK", "to select"), sep(),
        hintItem("SHIFT+CLICK", "to merge"), sep(),
        hintItem("SHIFT+DRAG", "for part of it"),
        hintBtn("hint-close", "✕", "Close hints", "hintClose")),
      h("div", { class: "hint-ask hidden", ref: (e) => { r.hintAsk = e; } },
        h("span", { text: "Show hints next time?" }),
        hintBtn("hint-choice", "Yes", "Keep showing hints", "hintYes"),
        hintBtn("hint-choice", "No", "Stop showing hints", "hintNo")));

    /* expanded panel */
    r.power = seg("power", [["on", "On"], ["off", "Off"]]);
    r.panel = h("div", { class: "blueprint panel hidden" },
      corners("tl", "tr", "bl", "br"),
      h("button", { class: "panel-collapse", title: "Hide panel", "aria-label": "Hide panel", text: "▸", ref: (e) => { r.panelCollapse = e; } }),
      h("div", { class: "panel-head" },
        h("div", { class: "brand-wrap" },
          h("div", { class: "dot", ref: (e) => { r.panelDot = e; } }),
          h("span", { class: "brand", text: "Sprit" })),
        h("button", { class: "btn btn-ghost", text: "Settings", ref: (e) => { r.settingsBtn = e; } })),
      h("div", { class: "row" },
        h("span", { class: "micro", text: "Reader" }),
        r.power.el),
      h("div", { class: "stats" },
        h("div", { class: "stat" },
          h("div", { class: "stat-label", text: "Speed" }),
          h("div", { class: "stat-val" },
            h("input", { class: "stat-input wpm", type: "number", min: 60, max: 1200, step: 10, "aria-label": "Speed in words per minute", ref: (e) => { r.panelWpm = e; } }),
            h("span", { class: "stat-unit", text: "WPM" }))),
        h("div", { class: "stat" },
          h("div", { class: "stat-label", text: "Font size" }),
          h("div", { class: "stat-val" },
            h("input", { class: "stat-input size", type: "number", min: 14, max: 96, step: 1, "aria-label": "Reader font size in pixels", ref: (e) => { r.panelSize = e; } }),
            h("span", { class: "stat-unit", text: "PX" })))),
      h("button", { class: "panel-open", ref: (e) => { r.openDoc = e; } }));

    /* reader box */
    const cbtn = (cls, title, glyph, key) =>
      h("button", { class: "cbtn " + cls, title, "aria-label": title, text: glyph, ref: (e) => { r[key] = e; } });
    r.box = h("div", { class: "box hidden", role: "region", "aria-label": "Sprit reader" },
      corners("tl", "br"),
      h("div", { class: "box-head", ref: (e) => { r.boxHead = e; } },
        h("span", { class: "box-label" },
          h("span", { class: "grip" }, h("span"), h("span"), h("span")),
          h("span", { ref: (e) => { r.boxLabel = e; } })),
        h("span", { ref: (e) => { r.boxCount = e; } })),
      h("div", { class: "line", ref: (e) => { r.line = e; } },
        h("div", { class: "tick top" }),
        h("div", { class: "tick bot" }),
        h("div", { class: "word", "aria-live": "off" },
          h("span", { ref: (e) => { r.wLeft = e; } }),
          h("span", { class: "pv", ref: (e) => { r.wPivot = e; } }),
          h("span", { ref: (e) => { r.wRight = e; } }))),
      h("div", { class: "prog" }, h("div", { class: "prog-fill" })),
      h("div", { class: "controls" },
        cbtn("narrow", "Back 10", "⇤", "bBack10"),
        cbtn("", "Back 1", "←", "bBack1"),
        h("button", { class: "play", text: "Play", ref: (e) => { r.bPlay = e; } }),
        cbtn("", "Forward 1", "→", "bFwd1"),
        cbtn("narrow", "Forward 10", "⇥", "bFwd10"),
        h("div", { class: "spacer" }),
        cbtn("close", "Close", "✕", "bClose")));

    /* settings sheet */
    const section = (title, cls, ...kids) =>
      h("div", { class: "section" + (cls ? " " + cls : "") }, h("div", { class: "section-title", text: title }), kids);
    const srow = (label, control) => h("div", { class: "srow" }, h("span", { class: "lbl", text: label }), control);
    const colorItem = (key, label) =>
      h("label", { class: "color-item" },
        h("input", { type: "color", "data-color": key, ref: (e) => { r.colorInputs[key] = e; } }), label);
    const kbdRow = (label, keys) => h("div", { class: "kbd-row" }, h("span", { text: label }), h("span", { class: "kbd", text: keys }));

    r.colorInputs = {};
    r.punct = onOff("punct");
    r.long = onOff("long");
    r.chunk = seg("chunk", [["1", "1"], ["2", "2"], ["3", "3"]]);
    r.face = seg("face", [["mono", "Mono"], ["body", "Barlow"], ["cond", "Cond"]]);
    r.theme = seg("theme", [["dark", "Dark"], ["light", "Light"]]);
    r.auto = onOff("auto");
    r.resume = onOff("resume");
    r.hints = onOff("hints");
    r.site = seg("site", [["allow", "Allow"], ["deny", "Deny"]]);

    r.sheet = h("div", { class: "blueprint sheet hidden", role: "dialog", "aria-label": "Sprit settings" },
      corners("tl", "tr", "bl", "br"),
      h("div", { class: "sheet-scroll" },
        h("div", { class: "sheet-head" },
          h("span", { class: "sheet-title", text: "Settings" }),
          h("button", { class: "btn btn-ghost", title: "Close settings", "aria-label": "Close settings", text: "✕", ref: (e) => { r.sheetClose = e; } })),
        h("div", { class: "sheet-body" },
          section("Pacing", "",
            h("div", { class: "field" },
              h("label", { text: "Speed" }),
              h("div", { class: "speed-row" },
                h("input", { type: "range", min: 150, max: 900, step: 10, "aria-label": "Speed", ref: (e) => { r.sWpmRange = e; } }),
                h("input", { class: "input", type: "number", min: 60, max: 1200, step: 10, "aria-label": "Speed in words per minute", ref: (e) => { r.sWpm = e; } }),
                h("span", { class: "speed-unit", text: "wpm" }))),
            srow("Pause on punctuation", r.punct.el),
            srow("Pause on long words", r.long.el),
            srow("Words per frame", r.chunk.el)),
          section("Type", "",
            h("div", { class: "field" },
              h("label", { ref: (e) => { r.sizeLabel = e; } }),
              h("input", { type: "range", min: 20, max: 72, step: 1, "aria-label": "Reader font size", ref: (e) => { r.sSize = e; } })),
            srow("Face", r.face.el),
            srow("Box theme", r.theme.el)),
          section("Colors", "",
            h("div", { class: "colors" },
              colorItem("hover", "Hover"), colorItem("select", "Selected"),
              colorItem("bg", "Box"), colorItem("text", "Word"),
              colorItem("pivot", "Pivot"), colorItem("guide", "Guides"))),
          section("Behaviour", "",
            srow("Stay on across pages", r.auto.el),
            srow("Resume where I left off", r.resume.el),
            srow("Show hints", r.hints.el)),
          section("Sites", "sites",
            h("div", { class: "srow" },
              h("span", { class: "host" },
                h("span", { ref: (e) => { r.hostName = e; } }),
                h("span", { class: "host-tag", text: "this site" })),
              r.site.el),
            h("div", { class: "section sites", ref: (e) => { r.siteList = e; } })),
          section("Shortcuts", "keys",
            h("div", { class: "hotkey-row" },
              h("span", { text: "Toggle reader & panel" }),
              h("button", { class: "hotkey-btn", ref: (e) => { r.hotkeyBtn = e; } })),
            h("div", { class: "help", ref: (e) => { r.hotkeyHelp = e; } }),
            kbdRow("Play / pause", "Space"),
            kbdRow("Step word", "← →"),
            kbdRow("Skip 10 words", "Shift + ← →"),
            kbdRow("Clear selection", "Esc"),
            kbdRow("Settings", "Alt + S")),
          h("button", { class: "btn btn-secondary btn-block", text: "Reset to defaults", ref: (e) => { r.resetBtn = e; } }))));

    shadow.append(r.hlLayer, r.hint, r.panel, r.box, r.sheet);
    return r;
  }

  SR.ui = { build, h };
})();
