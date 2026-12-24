// Block detection on arbitrary pages: which element is "a block of text",
// heading → section grouping, and text extraction.
(() => {
  const SR = globalThis.SpritReader;
  if (SR.blocks) return;

  const CANDIDATES = "p, li, blockquote, h1, h2, h3, h4, h5, h6, dd, dt, figcaption, td, pre";
  const SKIP = "nav, header, footer, aside, form, button, input, textarea, select, dialog, " +
    "[contenteditable]:not([contenteditable='false']), [role='navigation'], [role='menu'], [role='toolbar']";
  const INTERACTIVE = "a[href], button, input, textarea, select, option, label, summary, video, audio, " +
    "[role='button'], [role='link'], [role='checkbox'], [role='tab'], [role='menuitem'], [role='slider'], " +
    "[contenteditable]:not([contenteditable='false'])";
  // Inline elements whose text counts as a div's "own" text.
  const INLINE = /^(A|ABBR|B|BDI|BDO|BR|CITE|CODE|DATA|DFN|EM|I|KBD|MARK|Q|S|SAMP|SMALL|SPAN|STRONG|SUB|SUP|TIME|U|VAR|WBR|FONT)$/;
  const MIN_DIV_TEXT = 40;
  const MIN_WORDS = 3;
  const MAX_SECTION_BLOCKS = 400;

  const headingLevel = (el) => (/^H[1-6]$/.test(el.tagName) ? +el.tagName[1] : 0);
  const isSkipped = (el) => !!el.closest(SKIP) || el.isContentEditable;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity !== 0;
  };
  const isInteractive = (el) => !!(el && el.closest && el.closest(INTERACTIVE));

  function ownTextLength(node) {
    let n = 0;
    for (const c of node.childNodes) {
      if (c.nodeType === 3) n += c.nodeValue.trim().length;
      else if (c.nodeType === 1 && INLINE.test(c.tagName)) n += (c.textContent || "").trim().length;
    }
    return n;
  }

  function isTextDiv(node) {
    return (node.tagName === "DIV" || node.tagName === "SECTION") &&
      ownTextLength(node) >= MIN_DIV_TEXT && !node.querySelector(CANDIDATES);
  }

  function textOf(el) {
    const raw = (typeof el.innerText === "string" ? el.innerText : el.textContent) || "";
    return raw
      .replace(/\[(\d+|[a-z]|citation needed|edit|note \d+|nb \d+)\]/gi, "") // wiki footnote markers
      .replace(/\s+/g, " ")
      .trim();
  }

  const wordCount = (t) => (t ? t.split(" ").length : 0);

  /** The block under `target`, or null. */
  function blockAt(target) {
    let el = target && target.nodeType === 3 ? target.parentElement : target;
    if (!el || !el.closest || isSkipped(el)) return null;
    let block = el.closest(CANDIDATES);
    if (!block) {
      for (let n = el, i = 0; n && n !== document.body && i < 8; n = n.parentElement, i++) {
        if (isTextDiv(n)) { block = n; break; }
      }
    }
    if (!block || !isVisible(block)) return null;
    // Headings are validated as their whole section in groupFor().
    if (!headingLevel(block) && wordCount(textOf(block)) < MIN_WORDS) return null;
    return block;
  }

  /** Every outermost block of text inside `node`, in page order. */
  function allIn(node) {
    return Array.from(node.querySelectorAll(CANDIDATES)).filter(c => {
      const outer = c.parentElement && c.parentElement.closest(CANDIDATES);
      return !(outer && node.contains(outer)) && !isSkipped(c) && isVisible(c) && textOf(c);
    });
  }

  /** A heading expands to itself + following blocks up to the next heading of the same or higher level. */
  function groupFor(block) {
    const level = headingLevel(block);
    if (!level) return [block];

    // Climb out of heading wrappers (e.g. Wikipedia's <div class="mw-heading"><h2>…</h2></div>)
    // so we walk the siblings that actually hold the section's content.
    let start = block;
    for (let i = 0; i < 4; i++) {
      const p = start.parentElement;
      if (!p || p === document.body || p === document.documentElement) break;
      if (p.querySelectorAll(CANDIDATES).length !== 1) break;
      start = p;
    }

    const stopSel = Array.from({ length: level }, (_, i) => "h" + (i + 1)).join(", ");
    const out = [block];
    const collect = (node) => {
      if (isSkipped(node)) return;
      if (node.matches(CANDIDATES)) {
        if (isVisible(node) && textOf(node)) out.push(node);
        return;
      }
      const inner = allIn(node);
      if (inner.length) out.push(...inner);
      else if (isTextDiv(node) && isVisible(node)) out.push(node);
    };
    for (let sib = start.nextElementSibling; sib && out.length < MAX_SECTION_BLOCKS; sib = sib.nextElementSibling) {
      const l = headingLevel(sib);
      if (l && l <= level) break;
      if (sib.querySelector(stopSel)) break;
      collect(sib);
    }
    const text = out.map(textOf).join(" ");
    if (wordCount(text) < MIN_WORDS) return [];
    return out;
  }

  function docOrder(els) {
    return Array.from(new Set(els)).sort((a, b) =>
      a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  }

  SR.blocks = { blockAt, allIn, groupFor, docOrder, textOf, isInteractive, headingLevel };
})();
