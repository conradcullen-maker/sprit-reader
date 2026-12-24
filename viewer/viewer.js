// The page that shows a PDF or EPUB as plain text, one chapter at a time, so the
// reader can be used on it like on any web page.
import { openEpub } from "./epub.js";
import { openPdf } from "./pdf.js";

const SR = globalThis.SpritReader;
const { storage, hash } = SR.core;
const $ = (id) => document.getElementById(id);

let book = null;
let at = 0;
let bookId = "";
let opening = 0; // counts opens and chapter changes, so a slow one can't overwrite a newer one

/* ============================================================= opening */

function say(text) {
  $("message").textContent = text;
  $("password").hidden = true;
}

function showStart(text) {
  $("start").hidden = false;
  $("bar").hidden = $("doc").hidden = true;
  $("choose").hidden = false;
  say(text);
}

function askPassword(wrong) {
  say(wrong ? "That password didn't work. Try again." : "This PDF is locked. Enter its password to open it.");
  $("choose").hidden = true;
  $("password").hidden = false;
  $("passwordInput").value = "";
  $("passwordInput").focus();
  return new Promise(resolve => {
    $("password").onsubmit = (e) => {
      e.preventDefault();
      const value = $("passwordInput").value;
      $("choose").hidden = false;
      say("Opening…");
      resolve(value);
    };
  });
}

async function openBuffer(buffer, fileName) {
  const mine = ++opening;
  SR.app.clear();
  if (book && book.close) book.close();
  book = null;
  showStart("Opening…");
  const name = fileName.replace(/\.(pdf|epub)$/i, "") || "Document";
  try {
    const head = new TextDecoder("latin1").decode(new Uint8Array(buffer, 0, Math.min(1024, buffer.byteLength)));
    const size = buffer.byteLength; // pdf.js takes the buffer over
    let opened;
    if (head.includes("%PDF-")) opened = await openPdf(buffer, name, askPassword);
    else if (head.startsWith("PK") && (head.includes("application/epub+zip") || /\.epub$/i.test(fileName))) opened = await openEpub(buffer, name);
    else if (/\.(mobi|azw3?|kfx|prc)$/i.test(fileName)) throw new Error("Sprit can't open Kindle files. If you can get the book as an EPUB or PDF, that will work.");
    else throw new Error("Sprit can open PDF and EPUB files. This looks like something else.");
    if (mine !== opening) { if (opened.close) opened.close(); return; }

    book = opened;
    bookId = hash(book.title + ":" + size);
    SR.page.key = bookId;
    document.title = $("title").textContent = book.title;
    $("title").title = book.title;
    $("read").textContent = book.readLabel;
    $("parts").replaceChildren(...book.parts.map((p, i) => new Option(p.title, i)));
    const saved = (await storage.loadSettings()).resume ? await storage.loadPlace(bookId) : null;
    if (saved !== null && saved < book.parts.length) await show(saved);
    else await showFirst();
  } catch (e) {
    if (mine === opening) showStart(e.message || "This file couldn't be opened.");
  }
}

async function openFile(file) {
  if (!file) return;
  if (location.search) history.replaceState(null, "", location.pathname);
  await openBuffer(await file.arrayBuffer(), file.name);
}

// XMLHttpRequest rather than fetch, because it can also read file:// addresses.
function download(url) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("GET", url);
    x.withCredentials = true;
    x.responseType = "arraybuffer";
    x.onload = () => {
      const ok = x.response && x.response.byteLength && (x.status === 200 || (x.status === 0 && url.startsWith("file:")));
      ok ? resolve(x.response) : reject(new Error("status " + x.status));
    };
    x.onerror = () => reject(new Error("network"));
    x.send();
  });
}

async function openUrl(url) {
  let u;
  try { u = new URL(url); } catch (e) { return; }
  if (!/^(https?|file):$/.test(u.protocol)) return;
  const mine = ++opening;
  showStart("Opening…");
  let buffer;
  try { buffer = await download(u.href); }
  catch (e) {
    if (mine !== opening) return;
    showStart(u.protocol === "file:"
      ? "Chrome doesn't let Sprit open files from your computer by itself. Drop the PDF here or choose it below. To skip this step next time, turn on \"Allow access to file URLs\" for Sprit Reader at chrome://extensions."
      : "Sprit couldn't get this PDF from the website. Download it, then drop it here or choose it below.");
    return;
  }
  let name = u.pathname.split("/").pop();
  try { name = decodeURIComponent(name); } catch (e) {}
  if (mine === opening) await openBuffer(buffer, name);
}

/* ============================================================ chapters */

async function show(i) {
  const mine = ++opening, from = book;
  SR.app.clear();
  at = i;
  $("start").hidden = true;
  $("bar").hidden = $("doc").hidden = false;
  $("parts").value = i;
  $("prev").disabled = i === 0;
  $("next").disabled = i === book.parts.length - 1;
  $("read").disabled = true;
  $("nextBottom").hidden = true;
  $("text").replaceChildren(note("Loading…"));
  scrollTo(0, 0);

  let nodes, failed = false;
  try { nodes = await from.parts[i].load(); }
  catch (e) { failed = true; }
  if (mine !== opening) return;

  if (failed) nodes = [note("This part couldn't be opened.")];
  else if (!nodes.length) nodes = [note(book.emptyNote || "There's no text in this part.")];
  $("text").replaceChildren(...nodes);
  $("read").disabled = !SR.blocks.allIn($("text")).length;
  const next = book.parts[i + 1];
  $("nextBottom").hidden = !next;
  if (next) $("nextName").textContent = next.title;
  if ((await storage.loadSettings()).resume) storage.savePlace(bookId, i);
}

/** Open a new book at its first part that has anything in it: covers are often just a picture. */
async function showFirst() {
  const from = book;
  for (let i = 0; i < from.parts.length && i < 5; i++) {
    await show(i);
    if (book !== from || at !== i || !$("read").disabled) return;
  }
  await show(0);
}

function note(text) {
  const div = document.createElement("div");
  div.className = "note";
  div.setAttribute("role", "navigation"); // the reader skips these
  div.textContent = text;
  return div;
}

/* ============================================================== events */

const choose = () => $("file").click();
SR.page.open = choose;
$("choose").addEventListener("click", choose);
$("another").addEventListener("click", choose);
$("file").addEventListener("change", () => { openFile($("file").files[0]); $("file").value = ""; });
$("parts").addEventListener("change", () => { show(Number($("parts").value)); $("parts").blur(); });
$("prev").addEventListener("click", () => show(at - 1));
$("next").addEventListener("click", () => show(at + 1));
$("nextBottom").addEventListener("click", () => show(at + 1));
$("read").addEventListener("click", () => SR.app.read(SR.blocks.allIn($("text"))));

addEventListener("dragover", (e) => { e.preventDefault(); document.body.classList.add("dragging"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
addEventListener("drop", (e) => {
  e.preventDefault();
  document.body.classList.remove("dragging");
  openFile(e.dataTransfer.files[0]);
});

const src = new URLSearchParams(location.search).get("src");
if (src) openUrl(src);
