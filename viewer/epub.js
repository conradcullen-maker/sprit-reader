// EPUB support: unzips the book, follows its contents list, and rebuilds each
// chapter from a short list of plain tags. Nothing from the book's own markup
// (scripts, styles, attributes, links) reaches the page.

/* ================================================================= zip */

async function openZip(buffer) {
  const v = new DataView(buffer);
  let end = buffer.byteLength - 22;
  const stop = Math.max(0, end - 65535);
  while (end >= stop && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < stop || end < 0) throw new Error("This EPUB file is damaged, so it can't be opened.");

  const files = new Map();
  const utf8 = new TextDecoder();
  let p = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    const nameLen = v.getUint16(p + 28, true);
    const name = utf8.decode(new Uint8Array(buffer, p + 46, nameLen));
    files.set(name, {
      method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true)
    });
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }

  async function blob(name, type = "") {
    const f = files.get(name);
    if (!f) return null;
    const start = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true);
    const raw = new Blob([new Uint8Array(buffer, start, f.size)], { type });
    if (f.method === 0) return raw;
    const plain = await new Response(raw.stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
    return new Blob([plain], { type });
  }
  return { blob, text: async (name) => { const b = await blob(name); return b && b.text(); } };
}

/* ============================================================= parsing */

const all = (node, name) => Array.from(node.getElementsByTagNameNS("*", name));
const clean = (s) => (s || "").replace(/\s+/g, " ").trim();

function parseXml(text) {
  // Books use HTML entities such as &nbsp;, which plain XML doesn't know.
  const decoder = document.createElement("textarea");
  const src = text.replace(/&([a-z][a-z0-9]*);/gi, (m, name) => {
    if (/^(amp|lt|gt|quot|apos)$/.test(name)) return m;
    decoder.innerHTML = m;
    return decoder.value === m ? "" : decoder.value;
  });
  const doc = new DOMParser().parseFromString(src, "application/xhtml+xml");
  return doc.getElementsByTagName("parsererror").length ? new DOMParser().parseFromString(text, "text/html") : doc;
}

/** Resolve an href inside the book to { path, id }. */
function resolve(base, href) {
  const [file, id = ""] = (href || "").split("#");
  const decode = (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } };
  if (!file) return { path: base, id: decode(id) };
  const parts = base.split("/").slice(0, -1);
  for (const s of decode(file).split("/")) {
    if (s === "..") parts.pop();
    else if (s && s !== ".") parts.push(s);
  }
  return { path: parts.join("/"), id: decode(id) };
}

const DROP = new Set(["script", "style", "head", "nav", "template", "noscript", "iframe", "object", "embed",
  "audio", "video", "canvas", "form", "input", "button", "select", "textarea"]);
const KEEP = new Set(["ul", "ol", "li", "blockquote", "table", "tr", "td", "figure", "figcaption", "dl", "dt", "dd",
  "pre", "p", "h1", "h2", "h3", "h4", "h5", "h6"]);
const UNWRAP = new Set(["body", "div", "section", "article", "main", "aside", "header", "footer", "center",
  "hgroup", "tbody", "thead", "tfoot", "address", "details", "summary", "hr", "caption"]);
// Blocks made only of other blocks.
const HOLDS_BLOCKS = new Set(["ul", "ol", "table", "tr", "figure", "dl"]);
const INLINE = new Set(["em", "i", "b", "strong", "sub", "sup", "small", "code", "br"]);
const BLOCK = new Set([...KEEP, ...UNWRAP]);

// Header cells become ordinary cells so they can be clicked and read too.
const tagOf = (n) => { const t = n.localName.toLowerCase(); return t === "th" ? "td" : t; };
const hasBlocks = (n) => Array.from(n.getElementsByTagName("*")).some(c => BLOCK.has(tagOf(c)));
const epubType = (n) => n.getAttribute("epub:type") || n.getAttributeNS("http://www.idpf.org/2007/ops", "type") || "";

/**
 * Rebuild one book file as a flat list of clean elements. `marks` records where
 * each element id starts, so chapters that share a file can be split apart.
 */
function rebuild(doc, onImage) {
  const out = [];
  const marks = new Map();

  function image(node) {
    const src = node.getAttribute("src") || node.getAttribute("href") ||
      node.getAttributeNS("http://www.w3.org/1999/xlink", "href") || node.getAttribute("xlink:href");
    if (!src || /^[a-z]+:/i.test(src)) return null; // only pictures packed inside the book
    const img = document.createElement("img");
    img.alt = node.getAttribute("alt") || "";
    onImage(img, src);
    return img;
  }

  function walk(node, parent) {
    let run = null; // paragraph collecting loose text between blocks
    const top = parent === null;
    const place = (el) => { if (top) out.push(el); else parent.append(el); };
    const flush = () => {
      if (run && (clean(run.textContent) || run.querySelector("img"))) place(run);
      run = null;
    };
    const loose = () => (run = run || document.createElement("p"));

    for (const c of Array.from(node.childNodes)) {
      if (c.nodeType === 3 || c.nodeType === 4) {
        if (run || c.nodeValue.trim()) loose().append(c.nodeValue);
        continue;
      }
      if (c.nodeType !== 1) continue;
      const tag = tagOf(c);
      const id = c.getAttribute("id") || (tag === "a" && c.getAttribute("name"));
      if (DROP.has(tag)) continue;
      const block = BLOCK.has(tag) || hasBlocks(c);
      if (block) flush();
      note(id);
      if (!block) {
        inline(c, loose());
      } else if (KEEP.has(tag)) {
        const el = document.createElement(tag);
        if (HOLDS_BLOCKS.has(tag) || hasBlocks(c)) walk(c, el);
        else for (const k of c.childNodes) inline(k, el);
        if (clean(el.textContent) || el.querySelector("img")) place(el);
      } else {
        walk(c, parent);
      }
    }
    flush();
  }

  function inline(c, into) {
    if (c.nodeType === 3 || c.nodeType === 4) { into.append(c.nodeValue); return; }
    if (c.nodeType !== 1) return;
    const tag = tagOf(c);
    if (DROP.has(tag)) return;
    note(c.getAttribute("id") || (tag === "a" && c.getAttribute("name")));
    if (/\bpagebreak\b/.test(epubType(c))) return;
    if (tag === "img" || tag === "image") {
      const img = image(c);
      if (img) into.append(img);
      return;
    }
    // Footnote numbers become [1], which the reader already skips.
    const num = clean(c.textContent).replace(/^\[|\]$/g, "");
    if (/^\d{1,3}$/.test(num) && (/\bnoteref\b/.test(epubType(c)) ||
        (tag === "sup" && c.getElementsByTagName("a").length) || (tag === "a" && c.getElementsByTagName("sup").length))) {
      const sup = document.createElement("sup");
      sup.textContent = "[" + num + "]";
      into.append(sup);
      return;
    }
    const el = INLINE.has(tag) ? into.appendChild(document.createElement(tag)) : into;
    for (const k of c.childNodes) inline(k, el);
  }

  function note(id) { if (id && !marks.has(id)) marks.set(id, out.length); }

  const body = all(doc, "body")[0] || doc.documentElement;
  walk(body, null);
  return { nodes: out, marks };
}

/* ================================================================ book */

export async function openEpub(buffer, name) {
  const zip = await openZip(buffer);
  const container = await zip.text("META-INF/container.xml");
  const root = container && all(parseXml(container), "rootfile")[0];
  const opfPath = root && root.getAttribute("full-path");
  const opfText = opfPath && await zip.text(opfPath);
  if (!opfText) throw new Error("This EPUB file is damaged, so it can't be opened.");
  const opf = parseXml(opfText);

  const manifest = new Map();
  for (const it of all(opf, "item")) {
    manifest.set(it.getAttribute("id"), {
      path: resolve(opfPath, it.getAttribute("href")).path,
      type: it.getAttribute("media-type") || "", props: it.getAttribute("properties") || ""
    });
  }
  const spineEl = all(opf, "spine")[0];
  const spine = all(opf, "itemref").map(r => manifest.get(r.getAttribute("idref")))
    .filter(it => it && /html|xml/.test(it.type) && !/\bnav\b/.test(it.props)).map(it => it.path);
  if (!spine.length) throw new Error("There are no readable chapters in this EPUB.");
  const types = new Map(Array.from(manifest.values(), it => [it.path, it.type]));

  // Shops lock books by encrypting the chapters. Encrypted fonts alone are fine.
  const locks = await zip.text("META-INF/encryption.xml");
  if (locks) {
    const locked = all(parseXml(locks), "CipherReference").map(c => resolve("", c.getAttribute("URI")).path);
    if (locked.some(p => spine.includes(p))) {
      throw new Error("This ebook is copy-protected by the shop it came from, so Sprit can't open it.");
    }
  }

  /* contents list: EPUB 3 nav, or the older NCX */
  const toc = [];
  const add = (title, base, href, parentPath) => {
    const { path, id } = resolve(base, href);
    const file = spine.indexOf(path);
    // Sub-sections inside their parent's file stay part of that chapter.
    if (file >= 0 && path !== parentPath && clean(title)) toc.push({ title: clean(title), file, id });
    return path;
  };
  const kids = (el, tag) => Array.from(el.children).filter(c => tagOf(c) === tag);

  const nav = Array.from(manifest.values()).find(it => /\bnav\b/.test(it.props));
  const navText = nav && await zip.text(nav.path);
  if (navText) {
    const navs = all(parseXml(navText), "nav");
    const list = navs.find(n => /\btoc\b/.test(epubType(n))) || navs[0];
    const visit = (ol, parent) => {
      for (const li of kids(ol, "li")) {
        const a = kids(li, "a")[0];
        const path = a ? add(a.textContent, nav.path, a.getAttribute("href"), parent) : parent;
        kids(li, "ol").forEach(o => visit(o, path));
      }
    };
    if (list) kids(list, "ol").forEach(o => visit(o, null));
  }
  if (!toc.length) {
    const ncx = manifest.get(spineEl && spineEl.getAttribute("toc")) ||
      Array.from(manifest.values()).find(it => /dtbncx/.test(it.type));
    const ncxText = ncx && await zip.text(ncx.path);
    const visit = (el, parent) => {
      for (const pt of kids(el, "navpoint")) {
        const label = all(pt, "text")[0], content = kids(pt, "content")[0];
        const path = content ? add(label && label.textContent, ncx.path, content.getAttribute("src"), parent) : parent;
        visit(pt, path);
      }
    };
    const map = ncxText && all(parseXml(ncxText), "navMap")[0];
    if (map) visit(map, null);
  }

  /* chapters */
  const cache = new Map();
  let urls = [];
  function file(i) {
    if (!cache.has(i)) {
      cache.set(i, zip.text(spine[i]).then(text => {
        const pictures = [];
        const made = rebuild(parseXml(text || "<html><body/></html>"), (img, src) => {
          pictures.push([img, resolve(spine[i], src).path]);
        });
        return { ...made, pictures };
      }));
    }
    return cache.get(i);
  }

  const bookTitle = clean((all(opf, "title")[0] || {}).textContent) || name;
  let starts = [];
  if (toc.length) {
    for (const t of toc) {
      const mark = t.id ? (await file(t.file)).marks.get(t.id) || 0 : 0;
      starts.push({ title: t.title, file: t.file, mark });
    }
    starts.sort((a, b) => a.file - b.file || a.mark - b.mark); // stable: contents order breaks ties
    // "Part One" and "Chapter 1" can point at the same spot.
    starts = starts.reduce((list, s) => {
      const last = list[list.length - 1];
      if (last && last.file === s.file && last.mark === s.mark) {
        if (last.title !== s.title) last.title += ": " + s.title;
      } else list.push(s);
      return list;
    }, []);
    if (starts[0].file > 0 || starts[0].mark > 0) starts.unshift({ title: "Front pages", file: 0, mark: 0 });
  } else {
    starts = spine.map((_, i) => ({ title: "Part " + (i + 1), file: i, mark: 0 }));
  }

  const parts = starts.map((s, i) => ({
    title: s.title,
    async load() {
      const to = starts[i + 1] || { file: spine.length, mark: 0 };
      const nodes = [], pictures = [];
      for (let f = s.file; f <= to.file && f < spine.length; f++) {
        const made = await file(f);
        nodes.push(...made.nodes.slice(f === s.file ? s.mark : 0, f === to.file ? to.mark : undefined));
        pictures.push(...made.pictures);
      }
      urls.forEach(u => URL.revokeObjectURL(u));
      urls = [];
      for (const [img, path] of pictures) {
        if (!nodes.some(n => n.contains(img))) continue;
        const blob = await zip.blob(path, types.get(path) || "");
        if (!blob) { img.remove(); continue; }
        img.src = URL.createObjectURL(blob);
        urls.push(img.src);
      }
      return nodes;
    }
  }));
  return { title: bookTitle, parts, readLabel: "Read chapter" };
}
