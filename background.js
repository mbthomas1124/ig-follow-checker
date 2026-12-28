const ACCOUNTS_PER_PAGE = 200;

let scanning = false;

chrome.runtime.onMessage.addListener(({ tabId }) => {
  if (!scanning) scan(tabId);
});

async function scan(tabId) {
  scanning = true;
  const controller = new AbortController();
  const progress = { status: "running", following: 0, followers: 0 };
  const updateProgress = (changes) => {
    controller.signal.throwIfAborted();
    return saveScan(Object.assign(progress, changes));
  };

  try {
    await updateProgress({});
    const [following, followers] = await Promise.all([
      loadUsernames(tabId, "following", updateProgress),
      loadUsernames(tabId, "followers", updateProgress),
    ]);
    await saveScan({
      status: "done",
      following: following.size,
      followers: followers.size,
      notFollowingBack: [...following.difference(followers)].sort(),
      notFollowedBack: [...followers.difference(following)].sort(),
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

async function loadUsernames(tabId, listName, updateProgress) {
  const usernames = new Set();
  let cursor;
  do {
    const page = await loadPage(tabId, listName, cursor);
    if (page.nextCursor && page.nextCursor === cursor) {
      throw new Error(`Instagram repeated the same page of ${listName}. Try again.`);
    }
    page.usernames.forEach((username) => usernames.add(username));
    cursor = page.nextCursor;
    await updateProgress({ [listName]: usernames.size });
  } while (cursor);
  return usernames;
}

async function loadPage(tabId, listName, cursor) {
  const query = new URLSearchParams({ count: ACCOUNTS_PER_PAGE });
  if (cursor) query.set("max_id", cursor);

  const [injection] = await chrome.scripting
    .executeScript({
      target: { tabId },
      func: fetchPageAsInstagram,
      args: [listName, query.toString()],
    })
    .catch(() => []);
  const page = injection?.result ?? { error: "The Instagram tab was closed or reloaded. Try again." };
  if (page.error) throw new Error(page.error);
  return page;
}

async function fetchPageAsInstagram(listName, query) {
  const readCookie = (name) => document.cookie.match(`(?:^|; )${name}=([^;]+)`)?.[1];
  const userId = readCookie("ds_user_id");
  if (!userId) return { error: "Log in to Instagram in this tab, then try again." };

  try {
    const response = await fetch(`/api/v1/friendships/${userId}/${listName}/?${query}`, {
      headers: {
        "X-IG-App-ID": "936619743392459",
        "X-CSRFToken": readCookie("csrftoken"),
        "X-Requested-With": "XMLHttpRequest",
      },
    });
    if (response.status === 429) {
      return { error: "Instagram is limiting requests. Wait a few hours, then try again." };
    }

    const { users, next_max_id: nextCursor, message } = await response.json();
    if (!users) return { error: `Instagram refused the request: ${message ?? response.status}` };
    return { usernames: users.map(({ username }) => username), nextCursor };
  } catch {
    return { error: "Instagram did not send a valid response. Check that you are logged in, then try again." };
  }
}
