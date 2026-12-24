// Service worker: toolbar icon toggles the reader in the current tab, and
// mirrors each tab's on/off state onto the action badge.

const CONTENT_FILES = [
  "content/core.js",
  "content/blocks.js",
  "content/reader.js",
  "content/ui.js",
  "content/index.js"
];

chrome.action.setBadgeBackgroundColor({ color: "#5980a6" });

// Tabs that are already open when the extension is installed or updated have no
// working content script, so Alt+R would do nothing there. Load the reader into them.
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason !== "install" && reason !== "update") return;
  for (const tab of await chrome.tabs.query({ url: ["http://*/*", "https://*/*", "file:///*"] })) {
    if (tab.discarded) continue; // loads the reader itself when it wakes up
    chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_FILES }).catch(() => {});
  }
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "rx.toggle" });
  } catch (e) {
    // No content script yet (tab was open before install, or injection was
    // skipped). Inject it now and make sure it ends up on.
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_FILES });
      await chrome.tabs.sendMessage(tab.id, { type: "rx.show" });
    } catch (err) {
      // Restricted page (chrome://, Web Store, …) — nothing we can do.
    }
  }
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.type === "rx.state" && sender.tab && sender.tab.id != null) {
    chrome.action.setBadgeText({ tabId: sender.tab.id, text: msg.enabled ? "ON" : "" });
  }
});
