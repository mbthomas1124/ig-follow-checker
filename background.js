const INSTAGRAM_URL = "https://www.instagram.com/";
const ACCOUNTS_PER_PAGE = 200;
const ACCOUNTS_PER_CHECK = 30;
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
  const controller = new AbortController();
  const progress = { status: "running", following: 0, followers: 0, retrySeconds: 0 };
  const updateProgress = (changes) => {
    controller.signal.throwIfAborted();
    return saveScan(Object.assign(progress, changes));
  };
  const request = createRequester(tabId, updateProgress);

  try {
    await updateProgress({});
    const totals = await loadProfileTotals(request);
    const [following, followers] = await Promise.all([
      loadCompleteList("following", totals.following, request, updateProgress),
      loadCompleteList("followers", totals.followers, request, updateProgress),
    ]);
    await addFollowedAccountsMissingFromList(following, followers, request);
    await saveScan({
      status: "done",
      following: following.size,
      followers: followers.size,
      unlisted:
        Math.max(0, totals.following - following.size) +
        Math.max(0, totals.followers - followers.size),
      notFollowingBack: usernamesOnlyIn(following, followers),
      notFollowedBack: usernamesOnlyIn(followers, following),
      finishedAt: Date.now(),
    });
  } catch (error) {
    controller.abort();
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

async function loadProfileTotals(request) {
  const { user } = await request("users/{ownId}/info/");
  if (!Number.isInteger(user?.following_count) || !Number.isInteger(user?.follower_count)) {
    throw new Error("Instagram did not send your follower totals, so accuracy cannot be checked.");
  }
  return { following: user.following_count, followers: user.follower_count };
}

async function loadCompleteList(listName, total, request, updateProgress) {
  const accounts = new Map();
  let sizeBeforePass;
  do {
    sizeBeforePass = accounts.size;
    await addEveryPage(accounts, listName, request, updateProgress);
  } while (accounts.size < total && accounts.size > sizeBeforePass);
  return accounts;
}

async function addEveryPage(accounts, listName, request, updateProgress) {
  let cursor;
  do {
    const query = new URLSearchParams({ count: ACCOUNTS_PER_PAGE });
    if (cursor) query.set("max_id", cursor);
    const page = await request(`friendships/{ownId}/${listName}/?${query}`);

    if (!page.users?.every(({ pk, username }) => pk && username)) {
      throw new Error(`Instagram sent an unreadable page of ${listName}. The extension may need an update.`);
    }
    if (page.next_max_id && page.next_max_id === cursor) {
      throw new Error(`Instagram repeated the same page of ${listName}. Try again.`);
    }
    page.users.forEach(({ pk, username }) => accounts.set(String(pk), username));
    cursor = page.next_max_id;
    await updateProgress({ [listName]: accounts.size });
  } while (cursor);
}

async function addFollowedAccountsMissingFromList(following, followers, request) {
  const ids = [...followers.keys()].filter((id) => !following.has(id));
  for (let start = 0; start < ids.length; start += ACCOUNTS_PER_CHECK) {
    const batch = ids.slice(start, start + ACCOUNTS_PER_CHECK);
    const { friendship_statuses: statuses } = await request("friendships/show_many/", { user_ids: batch.join() });
    batch
      .filter((id) => statuses[id]?.following)
      .forEach((id) => following.set(id, followers.get(id)));
  }
}

function createRequester(tabId, updateProgress) {
  let rateLimitPause;

  return async function request(path, form = null) {
    for (const waitSeconds of [...RATE_LIMIT_WAITS_SECONDS, null]) {
      await rateLimitPause;
      const { status, body, error } = await requestFromTab(tabId, path, form);
      if (error) throw new Error(error);
      if (status === 200) return body;
      if (status !== 429) {
        throw new Error(`Instagram refused ${path.split("?")[0]}: ${body.message ?? status}`);
      }
      if (waitSeconds) {
        rateLimitPause ??= countDown(waitSeconds, updateProgress).finally(() => {
          rateLimitPause = undefined;
        });
      }
    }
    throw new Error("Instagram is limiting requests. Wait a few hours, then try again.");
  };
}

async function countDown(seconds, updateProgress) {
  for (let retrySeconds = seconds; retrySeconds >= 0; retrySeconds--) {
    await updateProgress({ retrySeconds });
    if (retrySeconds) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function requestFromTab(tabId, path, form) {
  const [injection] = await chrome.scripting
    .executeScript({ target: { tabId }, func: fetchAsInstagram, args: [path, form] })
    .catch(() => []);
  return injection?.result ?? { error: "The Instagram tab was closed or reloaded. Try again." };
}

async function fetchAsInstagram(path, form) {
  const readCookie = (name) => document.cookie.match(`(?:^|; )${name}=([^;]+)`)?.[1];
  const ownId = readCookie("ds_user_id");
  if (!ownId) return { error: "Log in to Instagram in this tab, then try again." };

  try {
    const response = await fetch(`/api/v1/${path.replace("{ownId}", ownId)}`, {
      method: form ? "POST" : "GET",
      body: form && new URLSearchParams(form),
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
