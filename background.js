const INSTAGRAM_URL = "https://www.instagram.com/";
const ACCOUNTS_PER_PAGE = 200;
const PAUSE_BETWEEN_REQUESTS_MS = 600;
const RATE_LIMIT_WAITS_SECONDS = [30, 60, 120];

let scanning = false;

chrome.runtime.onMessage.addListener(({ activeTab }) => {
  if (!activeTab.url?.startsWith(INSTAGRAM_URL)) openInstagram();
  else if (!scanning) scan(activeTab.id);
});

async function openInstagram() {
  const instagramTab = await chrome.tabs.create({ url: INSTAGRAM_URL });
  chrome.tabs.onUpdated.addListener(function reopenPopup(tabId, { status }) {
    if (tabId !== instagramTab.id || status !== "complete") return;
    chrome.tabs.onUpdated.removeListener(reopenPopup);
    chrome.action.openPopup();
  });
}

async function scan(tabId) {
  scanning = true;
  const progress = { status: "running", following: 0, followers: 0, retrySeconds: 0 };
  const updateProgress = (changes) => saveScan(Object.assign(progress, changes));
  const request = (path) => requestWithRetries(tabId, path, updateProgress);

  try {
    await updateProgress({});
    const following = new Map();
    await addEveryPage(following, "following", { order: "date_followed_latest" }, request, updateProgress);
    await loadUntilNothingNew(following, "following", request, updateProgress);
    const followers = new Map();
    await loadUntilNothingNew(followers, "followers", request, updateProgress);
    await saveScan({
      status: "done",
      following: following.size,
      followers: followers.size,
      notFollowingBack: usernamesOnlyIn(following, followers),
      notFollowedBack: usernamesOnlyIn(followers, following),
      finishedAt: Date.now(),
    });
  } catch (error) {
    await saveScan({ status: "error", message: error.message });
  } finally {
    scanning = false;
  }
}

function saveScan(scan) {
  return chrome.storage.session.set({ scan });
}

function usernamesOnlyIn(accounts, otherAccounts) {
  return [...accounts]
    .filter(([id]) => !otherAccounts.has(id))
    .map(([, username]) => username)
    .sort();
}

async function loadUntilNothingNew(accounts, listName, request, updateProgress) {
  let sizeBeforeLoad;
  do {
    sizeBeforeLoad = accounts.size;
    await addEveryPage(accounts, listName, {}, request, updateProgress);
  } while (accounts.size > sizeBeforeLoad);
}

async function addEveryPage(accounts, listName, options, request, updateProgress) {
  let cursor;
  do {
    const query = new URLSearchParams({ count: ACCOUNTS_PER_PAGE, ...options });
    if (cursor) query.set("max_id", cursor);
    const { users, next_max_id: nextCursor } = await request(`friendships/{ownId}/${listName}/?${query}`);

    if (!users?.every((user) => idOf(user) && user.username)) {
      throw new Error(`Instagram sent an unreadable page of ${listName}. The extension may need an update.`);
    }
    if (nextCursor && nextCursor === cursor) {
      throw new Error(`Instagram repeated the same page of ${listName}. Try again.`);
    }
    users.forEach((user) => accounts.set(idOf(user), user.username));
    cursor = nextCursor;
    await updateProgress({ [listName]: accounts.size });
  } while (cursor);
}

function idOf({ pk, pk_id }) {
  return String(pk ?? pk_id ?? "");
}

async function requestWithRetries(tabId, path, updateProgress) {
  for (const waitSeconds of [...RATE_LIMIT_WAITS_SECONDS, null]) {
    await sleep(PAUSE_BETWEEN_REQUESTS_MS);
    const { status, body, error } = await requestFromTab(tabId, path);
    if (error) throw new Error(error);
    if (status === 200) return body;
    if (status !== 429) {
      throw new Error(`Instagram refused ${path.split("?")[0]}: ${body.message ?? status}`);
    }
    if (waitSeconds) await countDown(waitSeconds, updateProgress);
  }
  throw new Error("Instagram is limiting requests. Wait a few hours, then try again.");
}

async function countDown(seconds, updateProgress) {
  for (let retrySeconds = seconds; retrySeconds > 0; retrySeconds--) {
    await updateProgress({ retrySeconds });
    await sleep(1000);
  }
  await updateProgress({ retrySeconds: 0 });
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function requestFromTab(tabId, path) {
  const [injection] = await chrome.scripting
    .executeScript({ target: { tabId }, func: fetchAsInstagram, args: [path] })
    .catch(() => []);
  return injection?.result ?? { error: "The Instagram tab was closed or reloaded. Try again." };
}

async function fetchAsInstagram(path) {
  const readCookie = (name) => document.cookie.match(`(?:^|; )${name}=([^;]+)`)?.[1];
  const ownId = readCookie("ds_user_id");
  if (!ownId) return { error: "Log in to Instagram in this tab, then try again." };

  try {
    const response = await fetch(`/api/v1/${path.replace("{ownId}", ownId)}`, {
      headers: {
        "X-IG-App-ID": "936619743392459",
        "X-CSRFToken": readCookie("csrftoken"),
        "X-Requested-With": "XMLHttpRequest",
      },
    });
    const body = response.status === 429 ? {} : await response.json();
    return { status: response.status, body };
  } catch {
    return { error: "Instagram did not send a valid response. Check that you are logged in, then try again." };
  }
}
