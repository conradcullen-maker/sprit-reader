# Sprit Reader (Chrome extension)

RSVP speed reader for any web page: hover a block, click it, read it one word at a time aligned on a red pivot letter.

![Clicking a paragraph and reading it one word at a time with Sprit Reader](store/demo.gif)

## Install
1. Download the `sprit-reader` zip from the [latest release](https://github.com/conradcullen-maker/sprit-reader/releases/latest) and unzip it into a folder you will keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and pick the unzipped folder.

## Use
- **Alt+R** (rebindable in Settings) or the toolbar icon turns the reader and panel on/off. The choice applies to every open tab and every new page, so off stays off until you turn it back on.
- **Click** a block to read it · **Shift+click** to add/remove blocks · **Shift+drag** to read part of a block · clicking a heading reads its whole section.
- **Space** play/pause · **← →** step · **Shift+← →** ±10 words · **Esc** clear · **Alt+S** settings.

## Layout
- `manifest.json`: MV3, with `storage`, `activeTab`, and `scripting` plus access to all sites (used to load the reader into tabs that were already open at install or update)
- `background.js`: loads the reader into open tabs after an install or update, toolbar click toggles the reader, and the per-tab "ON" badge
- `content/core.js`: defaults, `chrome.storage` wrappers, and hotkey parsing
- `content/blocks.js`: block detection and heading→section grouping
- `content/reader.js`: chunking, pivot (ORP), timing, fit-to-box, and the playback engine
- `content/ui.js`: shadow-DOM markup for the panel, reader box, settings, and hint bar
- `content/index.js`: bootstrap, state, events, and rendering
- `content/styles.css`: Industry tokens and components, adopted into the closed shadow root
- `fonts/`: Barlow 400/500/600 and Barlow Condensed 500/600/700 (latin subset, OFL), registered via the FontFace API
- `icons/`: 16/32/48/128 PNG
- `store/`: Chrome Web Store text and images (not part of the extension)

Storage: settings live in `chrome.storage.sync` (`rx.settings`). The on/off choice (`rx.ui`), resume positions (`rx.resume`, capped at 300), site allow/deny (`rx.sites`), and the "hint already seen" flags (`rx.hinted`) live in `chrome.storage.local`.

Nothing you read leaves your browser. See the [privacy policy](PRIVACY.md).
