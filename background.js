// Follow Checker background service worker.
// Runs the comparison so it keeps going when the popup closes (e.g. you switch tabs).
// Results are kept in chrome.storage.session: memory only, cleared when Chrome closes.

const PAGE_SIZE = 200;        // accounts per request
const DELAY_MS = 300;         // pause between list requests (per list)
const MAX_PAGES = 2000;       // per list (~400,000 accounts). Reaching it is an error, never a silent cut-off.
const MAX_RETRIES = 3;        // retries on rate limiting
const RETRY_BASE_MS = 5000;

let running = false;

// If the worker was killed mid-scan, the stored state still says "running". Clear that
// before handling any message, so the popup can never get stuck on a dead scan.
const ready = markInterruptedScan();

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "start") {
    ready.then(() => startScan(msg.tabId));
  }
});

async function markInterruptedScan() {
  const stored = await chrome.storage.session.get("scan");
  if (stored.scan && stored.scan.status === "running") {
    const scan = Object.assign({}, stored.scan, {
      status: "error",
      error: "The last comparison was interrupted. Click Compare to start again.",
    });
    await chrome.storage.session.set({ scan });
  }
}

// Error kinds: "tab" (cannot reach the Instagram tab), "auth", "rate-limited", "http".
function failure(kind, message) {
  return Object.assign(new Error(message), { kind });
}

async function startScan(tabId) {
  if (running) return;
  running = true;

  const state = {
    status: "running",
    progress: { following: 0, followers: 0 },
    note: null,
    result: null,
    error: null,
  };
  const save = () => chrome.storage.session.set({ scan: state });

  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.url || !tab.url.startsWith("https://www.instagram.com/")) {
      throw new Error("Open instagram.com in that tab first, then click Compare.");
    }
    await save();

    // Load both lists at the same time.
    const [following, followers] = await Promise.all([
      fetchAll(tabId, "following", state, save),
      fetchAll(tabId, "followers", state, save),
    ]);

    // Compare by account id, not username: ids never change, usernames can.
    const notBack = [];
    const fans = [];
    for (const [id, username] of following.accounts) {
      if (!followers.accounts.has(id)) notBack.push(username);
    }
    for (const [id, username] of followers.accounts) {
      if (!following.accounts.has(id)) fans.push(username);
    }
    notBack.sort((a, b) => a.localeCompare(b));
    fans.sort((a, b) => a.localeCompare(b));

    state.result = {
      notBack,
      fans,
      counts: { following: following.accounts.size, followers: followers.accounts.size },
      duplicates: following.duplicates + followers.duplicates,
      timing: { following: following.seconds, followers: followers.seconds },
      finishedAt: Date.now(),
    };
    state.status = "done";
    state.note = null;
  } catch (err) {
    state.status = "error";
    state.error = err.message;
  } finally {
    running = false;
    await save();
  }
}

// Loads one whole list. Throws rather than ever returning a partial list.
async function fetchAll(tabId, kind, state, save) {
  const started = Date.now();
  const accounts = new Map(); // id -> username
  let duplicates = 0;
  let maxId = null;

  const onRetry = async (msg) => {
    state.note = `${kind}: ${msg}`;
    await save();
  };

  for (let pages = 0; ; pages++) {
    if (pages >= MAX_PAGES) {
      throw new Error(`Stopped after ${MAX_PAGES} pages of ${kind} to avoid a runaway loop.`);
    }

    const params = { count: String(PAGE_SIZE) };
    if (maxId) params.max_id = maxId;
    const data = await igGet(tabId, `/api/v1/friendships/{me}/${kind}/`, params, onRetry);
    if (!Array.isArray(data.users)) {
      throw new Error("Unexpected response from Instagram. The extension may need an update.");
    }

    for (const user of data.users) {
      if (accounts.has(user.id)) duplicates++;
      else accounts.set(user.id, user.username);
    }
    state.progress[kind] = accounts.size;
    await save();

    if (!data.next) break;
    if (data.next === maxId) {
      throw new Error(`Instagram returned the same page cursor twice while loading ${kind}.`);
    }
    maxId = data.next;
    await sleep(DELAY_MS);
  }

  state.note = null;
  return { accounts, duplicates, seconds: ((Date.now() - started) / 1000).toFixed(1) };
}

// GET an Instagram web API path from inside the Instagram tab, retrying on rate limits.
// "{me}" in the path is replaced with the logged-in user's id.
async function igGet(tabId, path, params, onRetry) {
  for (let attempt = 0; ; attempt++) {
    const res = await runInPage(tabId, path, params);
    if (!res.error) return res.data;

    if (res.error === "rate-limited") {
      if (attempt >= MAX_RETRIES) {
        throw failure("rate-limited", "Instagram is rate-limiting requests. Wait a while and try again.");
      }
      const waitMs = RETRY_BASE_MS * (attempt + 1);
      await onRetry(`Instagram asked to slow down, retrying in ${waitMs / 1000}s`);
      await sleep(waitMs);
      continue;
    }
    if (res.error === "not-logged-in") {
      throw failure("auth", "Log in to Instagram in this tab, then try again.");
    }
    throw failure("http", res.error);
  }
}

async function runInPage(tabId, path, params) {
  let injection;
  try {
    [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: igFetch,
      args: [path, params],
    });
  } catch (err) {
    throw failure("tab", "The Instagram tab was closed or is no longer reachable. Scan stopped.");
  }
  if (!injection || !injection.result) {
    throw failure("tab", "No response from the Instagram tab. Reload it and try again.");
  }
  return injection.result;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Injected into the Instagram page, so the request uses your logged-in session.
// It must be self-contained: it cannot use anything defined in this file.
async function igFetch(path, params) {
  const cookie = (name) => {
    const match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
    return match ? decodeURIComponent(match[1]) : null;
  };

  const userId = cookie("ds_user_id");
  const csrf = cookie("csrftoken");
  if (!userId || !csrf) return { error: "not-logged-in" };

  const query = new URLSearchParams(params).toString();
  const url = path.replace("{me}", userId) + (query ? "?" + query : "");

  let res;
  try {
    res = await fetch(url, {
      headers: {
        "X-IG-App-ID": "936619743392459",
        "X-CSRFToken": csrf,
        "X-Requested-With": "XMLHttpRequest",
      },
      credentials: "include",
    });
  } catch (err) {
    return { error: "Network error: " + err.message };
  }

  if (res.status === 429) return { error: "rate-limited" };
  if (res.status === 401 || res.status === 403) return { error: "not-logged-in" };
  if (!res.ok) return { error: "Instagram returned HTTP " + res.status + "." };

  let data;
  try {
    data = await res.json();
  } catch (err) {
    return { error: "Instagram sent a response that was not valid JSON." };
  }

  // Return only the fields we need, so large responses are not copied between contexts.
  const users = [];
  for (const u of data.users || []) {
    const id = u.pk !== undefined && u.pk !== null ? u.pk : u.pk_id;
    if (id === undefined || id === null || !u.username) {
      return { error: "Instagram's response format changed (account without an id). The extension needs an update." };
    }
    users.push({ id: String(id), username: u.username });
  }
  return { data: { users, next: data.next_max_id || null } };
}
