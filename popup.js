const [scanButton, progressBar, statusText, warningText, results, filterInput] =
  ["scan", "progress", "status", "warning", "results", "filter"].map((id) => document.getElementById(id));

let scan;

scanButton.addEventListener("click", startScan);
filterInput.addEventListener("input", renderResults);
results.addEventListener("click", openProfileInBackground);
chrome.storage.session.onChanged.addListener((changes) => render(changes.scan.newValue));
chrome.storage.session.get("scan").then((stored) => render(stored.scan));

async function startScan() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  chrome.runtime.sendMessage({ activeTab });
}

function render(newScan) {
  scan = newScan;
  progressBar.hidden = scan?.status !== "running";
  results.hidden = scan?.status !== "done";
  warningText.hidden = !scan?.unlisted;

  switch (scan?.status) {
    case "running":
      showStatus(describeProgress());
      break;
    case "error":
      showStatus(scan.message, true);
      break;
    case "done":
      showStatus(describeSummary());
      warningText.textContent = describeUnlisted();
      renderResults();
      break;
    default:
      showStatus("Click Compare while logged in to Instagram.");
  }
}

function describeProgress() {
  return scan.retrySeconds
    ? `Instagram asked to slow down. Continuing in ${scan.retrySeconds}s…`
    : `Loading… ${scan.following} following · ${scan.followers} followers`;
}

function describeSummary() {
  const time = new Date(scan.finishedAt).toLocaleTimeString([], { timeStyle: "short" });
  return `${scan.following} following · ${scan.followers} followers · checked at ${time}`;
}

function describeUnlisted() {
  return `Instagram counts ${scan.unlisted} more than it lists, usually deactivated accounts. Names possibly wrong or missing: up to ${scan.unlisted}.`;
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
  link.href = `https://www.instagram.com/${username}/`;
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
