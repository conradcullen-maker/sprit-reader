// RSVP core: chunking, pivot (ORP), frame timing, fit-to-box and playback.
(() => {
  const SR = globalThis.SpritReader;
  if (SR.reader) return;

  const splitWords = (text) => text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);

  function chunkWords(words, n) {
    const out = [];
    for (let i = 0; i < words.length; i += n) out.push(words.slice(i, i + n));
    return out;
  }

  /** Split a frame's text into left / pivot / right around the optimal recognition point. */
  function pivotParts(text) {
    if (!text) return { left: "", pivot: "", right: "" };
    const core = text.replace(/^\W+/, "");
    const lead = text.length - core.length;
    const n = core.replace(/\W+$/, "").length;
    let p = 0;
    if (n > 13) p = 4; else if (n > 9) p = 3; else if (n > 5) p = 2; else if (n > 1) p = 1;
    p = Math.min(p + lead, Math.max(0, text.length - 1));
    return { left: text.slice(0, p), pivot: text.slice(p, p + 1), right: text.slice(p + 1) };
  }

  function delayFor(frame, s) {
    let d = (60000 / s.wpm) * frame.length;
    const t = frame.join(" ");
    if (s.punct && /[.,;:!?)"”—]$/.test(t)) d *= 1.8;
    if (s.long && frame.some(w => w.replace(/\W/g, "").length > 8)) d *= 1.3;
    return d;
  }

  let ctx = null;
  /**
   * Measure a frame and compute the font scale + horizontal shift that puts the
   * pivot's centre on the 33% line while keeping both sides inside the box.
   */
  function fit(parts, fontSize, fontFamily, boxWidth) {
    if (!ctx) ctx = document.createElement("canvas").getContext("2d");
    ctx.font = fontSize + "px " + fontFamily;
    const lw = ctx.measureText(parts.left).width;
    const pw = ctx.measureText(parts.pivot).width;
    const rw = ctx.measureText(parts.right).width;
    const pad = 14;
    const availL = boxWidth * 0.33 - pad, availR = boxWidth * 0.67 - pad;
    const needL = lw + pw / 2, needR = rw + pw / 2;
    let scale = 1;
    if (needL > availL) scale = Math.min(scale, availL / needL);
    if (needR > availR) scale = Math.min(scale, availR / needR);
    scale = Math.max(0.42, scale);
    return { size: fontSize * scale, shift: -needL * scale };
  }

  /** Playback state machine. `getSettings()` is read live so WPM changes apply mid-read. */
  class Player {
    constructor(getSettings, onChange) {
      this.getSettings = getSettings;
      this.onChange = onChange;
      this.words = [];
      this.frames = [];
      this.chunk = 1;
      this.idx = 0;
      this.playing = false;
      this.timer = null;
    }
    get total() { return this.frames.length; }
    get frame() { return this.frames[this.idx] || null; }
    get wordIndex() { return this.idx * this.chunk; }

    load(words, startWord) {
      this.stopTimer();
      this.words = words;
      this.chunk = this.getSettings().chunk;
      this.frames = chunkWords(words, this.chunk);
      this.idx = Math.max(0, Math.min(this.frames.length - 1, Math.floor((startWord || 0) / this.chunk)));
      this.playing = false;
      this.onChange("load");
    }
    clear() {
      this.stopTimer();
      this.words = []; this.frames = []; this.idx = 0; this.playing = false;
      this.onChange("clear");
    }
    /** Re-chunk in place, keeping the reading position. */
    rechunk(n) {
      if (n === this.chunk) return;
      const w = this.wordIndex;
      this.chunk = n;
      if (!this.words.length) return;
      this.frames = chunkWords(this.words, n);
      this.idx = Math.max(0, Math.min(this.frames.length - 1, Math.floor(w / n)));
      this.onChange("step");
    }
    toggle() { this.playing ? this.pause() : this.play(); }
    play() {
      if (!this.frames.length) return;
      if (this.idx >= this.frames.length - 1) this.idx = 0;
      this.playing = true;
      this.onChange("play");
      this.schedule();
    }
    pause() {
      if (!this.playing) return;
      this.stopTimer();
      this.playing = false;
      this.onChange("pause");
    }
    step(d) {
      if (!this.frames.length) return;
      this.stopTimer();
      this.playing = false;
      this.idx = Math.max(0, Math.min(this.frames.length - 1, this.idx + d));
      this.onChange("step");
    }
    schedule() {
      this.stopTimer();
      const f = this.frame;
      if (!f) { this.playing = false; this.onChange("pause"); return; }
      this.timer = setTimeout(() => {
        if (this.idx + 1 >= this.frames.length) {
          this.playing = false;
          this.onChange("end");
          return;
        }
        this.idx++;
        this.onChange("advance");
        if (this.playing) this.schedule();
      }, delayFor(f, this.getSettings()));
    }
    stopTimer() { clearTimeout(this.timer); this.timer = null; }
  }

  SR.reader = { splitWords, chunkWords, pivotParts, delayFor, fit, Player };
})();
