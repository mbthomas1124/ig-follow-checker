// Follow Checker popup.
// Shows the state kept by background.js. Closing this popup does not stop a comparison.
// Read-only: nothing is sent anywhere except Instagram's own pages.

const $ = (id) => document.getElementById(id);
const scanButton = $("scan");
const statusEl = $("status");
const notesEl = $("notes");
const progressEl = $("progress");
const filterInput = $("filter");

let lastResult = null; // kept so the filter box works without re-running anything

scanButton.addEventListener("click", startScan);
filterInput.addEventListener("input", () => {
  if (lastResult) renderLists(lastResult);
});

// Re-render whenever the background state changes.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.scan) render(changes.scan.newValue);
});

// Show whatever state exists when the popup opens.
chrome.storage.session.get("scan").then((stored) => render(stored.scan));

async function startScan() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url || !tab.url.startsWith("https://www.instagram.com/")) {
    setStatus("Open instagram.com in the active tab first, then click Compare.", true);
    return;
  }
  setStatus("Starting...");
  chrome.runtime.sendMessage({ type: "start", tabId: tab.id });
}

function render(scan) {
  showNotes([]);

  if (!scan) {
    showResults(false);
    setBusy(false);
    setStatus("Open instagram.com while logged in, then click Compare.");
    return;
  }

  if (scan.status === "running") {
    showResults(false);
    setBusy(true);
    const p = scan.progress;
    const text = `Loading... following ${p.following} · followers ${p.followers}`;
    setStatus(scan.note ? `${text}. ${scan.note}` : text);
    return;
  }

  setBusy(false);

  if (scan.status === "error") {
    showResults(false);
    setStatus(scan.error, true);
    return;
  }

  // status === "done"
  const r = scan.result;
  lastResult = r;
  renderLists(r);
  showResults(true);

  const time = new Date(r.finishedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  setStatus(`${r.counts.following} following · ${r.counts.followers} followers · checked at ${time}`);

  const notes = [];
  if (r.duplicates > 0) {
    notes.push(`Instagram repeated ${r.duplicates} entr${r.duplicates === 1 ? "y" : "ies"} while paging (ignored).`);
  }
  showNotes(notes);
}

function renderLists(result) {
  const query = filterInput.value.trim().toLowerCase();
  const match = (u) => !query || u.toLowerCase().includes(query);
  const notBackShown = result.notBack.filter(match);
  const fansShown = result.fans.filter(match);

  fillList($("list-notback"), notBackShown, query ? "No matches" : "Everyone you follow follows you back");
  fillList($("list-fans"), fansShown, query ? "No matches" : "You follow back everyone who follows you");
  $("count-notback").textContent = query ? `${notBackShown.length} of ${result.notBack.length}` : `${result.notBack.length}`;
  $("count-fans").textContent = query ? `${fansShown.length} of ${result.fans.length}` : `${result.fans.length}`;
}

function fillList(listEl, usernames, emptyText) {
  listEl.replaceChildren();
  if (usernames.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = emptyText;
    listEl.appendChild(li);
    return;
  }
  for (const username of usernames) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = `https://www.instagram.com/${encodeURIComponent(username)}/`;
    // Open the profile in a background tab so you stay in the popup.
    link.addEventListener("click", (event) => {
      event.preventDefault();
      chrome.tabs.create({ url: link.href, active: false });
    });
    link.textContent = `@${username}`;
    li.appendChild(link);
    listEl.appendChild(li);
  }
}

function showResults(show) {
  $("results").hidden = !show;
}

function showNotes(notes) {
  notesEl.textContent = notes.join("\n");
  notesEl.hidden = notes.length === 0;
}

function setBusy(busy) {
  scanButton.disabled = busy;
  progressEl.hidden = !busy;
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("error", isError);
}
