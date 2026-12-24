// PDF support. A PDF only stores where each scrap of text sits on the page, so this
// puts the scraps back together: scraps → lines → paragraphs and headings, dropping
// page numbers and running headers, and joining paragraphs that cross a page.
import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";

const vendor = (p) => new URL("../vendor/pdfjs/" + p, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = vendor("pdf.worker.min.mjs");

const PAGES_PER_PART = 10; // when the PDF has no contents list
const LONG_CHAPTER = 25;   // pages; a longer one is split by its own sub-headings
const EDGE = 0.13;         // top/bottom share of a page where headers and page numbers live

const ENDS = /[.!?:;…]["'”’)\]]*$/;
const BULLET = /^([•▪◦‣●○■–—-]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/i;
const CHAPTER = /^(chapter|part|book|prologue|epilogue|introduction|foreword|preface|afterword|appendix)\b.{0,40}$/i;
const PAGE_NUMBER = /^[-–—\s]*(page\s*)?(\d{1,4}|[ivxlc]{1,7})(\s*(of|\/)\s*\d{1,4})?[-–—\s]*$/i;

/* =============================================================== lines */

async function readPage(pdf, n) {
  const page = await pdf.getPage(n);
  const view = page.getViewport({ scale: 1 });
  const { items } = await page.getTextContent();
  const lines = [];
  let cur = null;
  let gap = false; // a space was drawn since the last scrap

  for (const it of items) {
    if (typeof it.str !== "string") continue;
    if (!it.str.trim()) { if (it.str) gap = true; continue; }
    const t = pdfjs.Util.transform(view.transform, it.transform);
    if (Math.abs(t[1]) > Math.abs(t[0]) * 0.2) continue; // sideways text, e.g. margin stamps
    const h = Math.hypot(t[2], t[3]) || 1, x = t[4], y = t[5], x2 = x + it.width;
    let str = it.str;

    if (cur) {
      // A big first letter that the opening lines wrap around.
      const dropCap = /^["'“‘]?\p{Lu}$/u.test(cur.text) && h < cur.h * 0.7 && y <= cur.y + 1 && y > cur.y - cur.h * 1.2 && x >= cur.x;
      if (dropCap) {
        Object.assign(cur, { text: cur.text + (gap ? " " : "") + str, y, h, x2 });
        gap = false;
        continue;
      }
      if (Math.abs(y - cur.y) < Math.max(h, cur.h) * 0.6 && x > cur.x2 - Math.max(h, cur.h)) {
        // Raised footnote numbers become [1], which the reader already skips.
        if (/^\d{1,3}$/.test(str.trim()) && h < cur.h * 0.8 && y < cur.y - cur.h * 0.15 && /(\p{L}{3}|[.,;:!?"'”’)])$/u.test(cur.text)) {
          str = "[" + str.trim() + "]";
        }
        const space = (gap || x - cur.x2 > cur.h * 0.18) && !/\s$/.test(cur.text) && !/^\s/.test(str);
        cur.text += (space ? " " : "") + str;
        cur.x2 = Math.max(cur.x2, x2);
        if (h > cur.h) { cur.h = h; cur.y = y; }
        gap = false;
        continue;
      }
    }
    cur = { text: str, x, x2, y, h, page: n };
    lines.push(cur);
    gap = false;
  }
  page.cleanup();

  for (const l of lines) l.text = l.text.replace(/\s+/g, " ").trim();
  measure(lines);
  return { lines, height: view.height };
}

/** Give each line the left and right edge of its column, and the page's usual line spacing. */
function measure(lines) {
  const bins = new Map();
  for (const l of lines) {
    const k = Math.round(l.x / 3) * 3;
    bins.set(k, (bins.get(k) || 0) + 1);
  }
  const common = Array.from(bins).filter(([, n]) => n >= Math.max(2, lines.length * 0.12)).map(([x]) => x).sort((a, b) => a - b);
  const lefts = [];
  for (const x of common) if (!lefts.length || x - lefts[lefts.length - 1] > 100) lefts.push(x);

  const columns = new Map();
  for (const l of lines) {
    l.left = lefts.filter(x => x <= l.x + 3).pop() ?? l.x;
    if (!columns.has(l.left)) columns.set(l.left, []);
    columns.get(l.left).push(l.x2);
  }
  const steps = [];
  for (let i = 1; i < lines.length; i++) {
    const dy = lines[i].y - lines[i - 1].y;
    if (dy > lines[i].h * 0.8 && dy < lines[i].h * 3) steps.push(dy);
  }
  steps.sort((a, b) => a - b);
  const leading = steps[Math.floor(steps.length * 0.4)] || 0;
  for (const l of lines) {
    const ends = columns.get(l.left).sort((a, b) => a - b);
    l.right = ends[Math.floor((ends.length - 1) * 0.9)];
    l.leading = leading || l.h * 1.3;
  }
}

/* ========================================================== paragraphs */

const isIndented = (l) => l.x > l.left + l.h * 0.7;

/** Does line `l` start a new paragraph? `item` is the left edge of the list item being read, if any. */
function startsNew(prev, l, body, item) {
  if (Math.abs(l.h - prev.h) > Math.max(l.h, prev.h) * 0.12) return true;
  if (BULLET.test(l.text) && (ENDS.test(prev.text) || BULLET.test(prev.text))) return true;
  const ended = ENDS.test(prev.text);
  const firstWord = (l.x2 - l.x) * (l.text.split(" ")[0].length / l.text.length);
  const short = prev.x2 + firstWord + prev.h < prev.right; // the next word would have fitted
  const dy = l.y - prev.y;
  if (l.page !== prev.page || dy < 0) return ended && (short || isIndented(l)); // next page or column
  if (dy > Math.max(l.leading, l.h * 1.15) * 1.35) return true;
  if (l.h > body * 1.15) return false; // a heading that wraps
  const hanging = item !== null && l.x > item + 2; // lines of a list item sit right of its bullet
  if (isIndented(l) && !hanging && (!isIndented(prev) || ended)) return true;
  if (ended && short) return true;
  return prev.x2 < prev.left + (prev.right - prev.left) * 0.5;
}

function join(a, b) {
  if (/\u00ad$/.test(a)) return a.slice(0, -1) + b;
  if (/\p{Ll}[-‐]$/u.test(a) && /^\p{Ll}/u.test(b)) {
    // "mother-" + "in-law" keeps its hyphen; "sud-" + "denly" loses it.
    const compound = /\p{L}-\p{L}+[-‐]$/u.test(a) || /^\p{Ll}+-\p{L}/u.test(b);
    return compound ? a + b : a.slice(0, -1) + b;
  }
  if (/([—–/]|\p{L}-)$/u.test(a)) return a + b;
  return a + " " + b;
}

function bodySize(lines) {
  const sizes = new Map();
  for (const l of lines) {
    const k = Math.round(l.h * 2) / 2;
    sizes.set(k, (sizes.get(k) || 0) + l.text.length);
  }
  return Array.from(sizes).sort((a, b) => b[1] - a[1]).map(s => s[0])[0] || 12;
}

/** Turn lines into <p>, <h2> and <h3> elements. */
function build(lines, body) {
  const paras = [];
  let prev = null, item = null;
  for (const l of lines) {
    if (!prev || startsNew(prev, l, body, item)) {
      paras.push({ text: l.text, h: l.h, lines: 1 });
      item = BULLET.test(l.text) ? l.x : null;
    } else {
      const p = paras[paras.length - 1];
      p.text = join(p.text, l.text);
      p.lines++;
    }
    prev = l;
  }
  return paras.map(p => {
    const big = p.h > body * 1.15 && p.text.length < 200;
    const named = p.lines === 1 && CHAPTER.test(p.text) && !/[.,;]$/.test(p.text);
    const el = document.createElement(big || named ? (p.h > body * 1.5 || named ? "h2" : "h3") : "p");
    el.textContent = p.text;
    return el;
  });
}

/* ================================================================= pdf */

/** `askPassword(wrong)` resolves to the password the user types. */
export async function openPdf(buffer, name, askPassword) {
  const task = pdfjs.getDocument({ data: buffer, cMapUrl: vendor("cmaps/"), cMapPacked: true, verbosity: 0 });
  task.onPassword = (retry, reason) => {
    askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then(retry);
  };
  let pdf;
  try { pdf = await task.promise; }
  catch (e) { throw new Error("This PDF is damaged, so it can't be opened."); }

  const count = pdf.numPages;
  const cache = new Map();
  const pageAt = (n) => {
    if (!cache.has(n)) cache.set(n, readPage(pdf, n));
    return cache.get(n);
  };

  const listed = await chapters(pdf);
  const starts = listed ||
    Array.from({ length: Math.ceil(count / PAGES_PER_PART) }, (_, i) => {
      const from = i * PAGES_PER_PART + 1, to = Math.min(count, from + PAGES_PER_PART - 1);
      return { title: from === to ? "Page " + from : `Pages ${from}–${to}`, page: from, x: null, y: null };
    });

  /** Index of the first line of a chapter on the page it starts on. */
  async function cut(s) {
    if (s.y === null) return 0;
    const { lines, height } = await pageAt(s.page);
    const y = height - s.y;
    const i = lines.findIndex(l => l.y > y - 2 && l.y - l.h < y + 60 && (s.x === null || l.x > s.x - 20));
    return Math.max(0, i);
  }

  async function load(i) {
    const s = starts[i], next = starts[i + 1];
    const from = s.page, to = next ? next.page : count;
    // Look a few pages either side too, so short chapters still show what repeats.
    const near = [];
    for (let n = Math.max(1, from - 5); n <= Math.min(count, to + 5); n++) near.push(n);
    const pages = new Map(await Promise.all(near.map(async n => [n, await pageAt(n)])));

    const inEdge = (l, p) => l.y < p.height * EDGE || l.y > p.height * (1 - EDGE);
    const shape = (l) => l.text.toLowerCase().replace(/\d+/g, "#");
    const seen = new Map();
    for (const p of pages.values()) {
      for (const k of new Set(p.lines.filter(l => inEdge(l, p)).map(shape))) seen.set(k, (seen.get(k) || 0) + 1);
    }
    const isFurniture = (l, p) => inEdge(l, p) && (PAGE_NUMBER.test(l.text) || seen.get(shape(l)) >= 3);

    const lines = [];
    for (let n = from; n <= to; n++) {
      const p = pages.get(n);
      const a = n === from ? await cut(s) : 0;
      const b = next && n === to ? await cut(next) : p.lines.length;
      lines.push(...p.lines.slice(a, b).filter(l => !isFurniture(l, p)));
    }
    return build(lines, bodySize(Array.from(pages.values()).flatMap(p => p.lines)));
  }

  const meta = await pdf.getMetadata().catch(() => null);
  const metaTitle = ((meta && meta.info && meta.info.Title) || "").trim();
  return {
    title: metaTitle && !/^(untitled|microsoft word|.*\.(docx?|indd|pdf|tex))/i.test(metaTitle) ? metaTitle : name,
    readLabel: listed ? "Read chapter" : "Read these pages",
    emptyNote: "There's no text on these pages. They may be blank or pictures only, as in a scanned PDF, and Sprit can't read words inside pictures.",
    parts: starts.map((s, i) => ({ title: s.title, load: () => load(i) })),
    close: () => task.destroy()
  };
}

/** Chapter starts from the PDF's own contents list, or null if it has no useful one. */
async function chapters(pdf) {
  let list = await pdf.getOutline().catch(() => null);
  if (list && list.length === 1 && list[0].items.length) list = list[0].items;
  const out = [];
  async function add(it, prefix) {
    try {
      const dest = typeof it.dest === "string" ? await pdf.getDestination(it.dest) : it.dest;
      if (!dest) return;
      const page = (typeof dest[0] === "number" ? dest[0] : await pdf.getPageIndex(dest[0])) + 1;
      const kind = dest[1] && dest[1].name;
      const num = (v) => (typeof v === "number" ? v : null);
      const x = kind === "XYZ" ? num(dest[2]) : null;
      const y = kind === "XYZ" ? num(dest[3]) : kind === "FitH" || kind === "FitBH" ? num(dest[2]) : null;
      const title = it.title.trim() || "Page " + page;
      out.push({ title: prefix + title, page, x, y, items: it.items || [], own: title });
    } catch (e) {} // a broken entry
  }
  const inOrder = () => out.sort((a, b) => a.page - b.page || (b.y ?? 1e6) - (a.y ?? 1e6));

  for (const it of list || []) await add(it, "");
  inOrder();
  for (const s of out.slice()) {
    const end = out.find(o => o.page > s.page && !o.child)?.page ?? pdf.numPages + 1;
    if (end - s.page <= LONG_CHAPTER) continue;
    const before = out.length;
    for (const kid of s.items) await add(kid, s.own + ": ");
    out.slice(before).forEach(k => { k.child = true; });
  }
  if (out.length < 2) return null;
  inOrder();
  const starts = [];
  for (const s of out) {
    const last = starts[starts.length - 1];
    if (last && last.page === s.page && last.y === s.y) last.title = s.title.startsWith(last.title) ? s.title : last.title + ": " + s.title;
    else starts.push(s);
  }
  if (starts[0].page > 1) starts.unshift({ title: "Front pages", page: 1, x: null, y: null });
  return starts.length > 1 ? starts : null;
}
