const INSTAGRAM_URL = "https://www.instagram.com/";

const [scanButton, progressBar, statusText, results, filterInput] =
  ["scan", "progress", "status", "results", "filter"].map((id) => document.getElementById(id));

let scan;

scanButton.addEventListener("click", startScan);
filterInput.addEventListener("input", renderResults);
results.addEventListener("click", openProfileInBackground);
chrome.storage.session.onChanged.addListener((changes) => render(changes.scan.newValue));
chrome.storage.session.get("scan").then((stored) => render(stored.scan));

async function startScan() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab.url?.startsWith(INSTAGRAM_URL)) {
    chrome.runtime.sendMessage({ tabId: tab.id });
  } else {
    showStatus("Open instagram.com in the active tab first, then click Compare.", true);
  }
}

function render(newScan) {
  scan = newScan;
  progressBar.hidden = scan?.status !== "running";
  results.hidden = scan?.status !== "done";

  switch (scan?.status) {
    case "running":
      showStatus(`Loading… ${scan.following} following · ${scan.followers} followers`);
      break;
    case "error":
      showStatus(scan.message, true);
      break;
    case "done":
      showStatus(describeSummary());
      renderResults();
      break;
    default:
      showStatus("Open instagram.com while logged in, then click Compare.");
  }
}

function describeSummary() {
  const time = new Date(scan.finishedAt).toLocaleTimeString([], { timeStyle: "short" });
  return `${scan.following} following · ${scan.followers} followers · checked at ${time}`;
}

function showStatus(text, isError = false) {
  statusText.textContent = text;
  statusText.classList.toggle("error", isError);
}

function renderResults() {
  renderAccounts("not-following-back", scan.notFollowingBack);
  renderAccounts("not-followed-back", scan.notFollowedBack);
}

function renderAccounts(sectionId, usernames) {
  const filter = filterInput.value.trim().toLowerCase();
  const matches = usernames.filter((username) => username.includes(filter));
  const section = document.getElementById(sectionId);
  section.querySelector(".count").textContent =
    filter ? `${matches.length} of ${usernames.length}` : usernames.length;
  section.querySelector("ul").replaceChildren(...matches.map(createAccountItem));
}

function createAccountItem(username) {
  const link = document.createElement("a");
  link.href = `${INSTAGRAM_URL}${username}/`;
  link.textContent = `@${username}`;
  const item = document.createElement("li");
  item.append(link);
  return item;
}

function openProfileInBackground(event) {
  const link = event.target.closest("a");
  if (!link) return;
  event.preventDefault();
  chrome.tabs.create({ url: link.href, active: false });
}
