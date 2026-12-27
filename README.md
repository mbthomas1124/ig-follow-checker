# Follow Checker

A small Chrome extension that shows two lists for your own Instagram account:

- accounts you follow that don't follow you back
- accounts that follow you that you don't follow back

It reads your lists live while you are logged in. There is no data export to request or upload.

## Install

1. Clone or download this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select this folder.

## Use

1. Open instagram.com in a tab while logged in.
2. Click the extension icon, then **Compare followers & following**.
3. You can switch tabs while it runs. Reopen the popup to see progress and results.

## Privacy and safety

- Everything runs in your browser. The extension makes requests only to instagram.com, using the session you are already logged in with. It never sees or stores your password.
- It is read-only. It does not follow, unfollow, or message anyone.
- Results are kept in memory only (`chrome.storage.session`) and are cleared when Chrome closes.
- Permissions: `scripting` and `storage`, plus access to `https://www.instagram.com/*`.

## Limitations

- It relies on Instagram's undocumented web API, which can change without notice and may need updates.
- Instagram's paged lists can occasionally skip an account between requests, which can show a false entry in the "follows you, you don't follow back" list. If an account appears unexpectedly, run the comparison again: a false entry changes between runs, a real one stays.
- Very large accounts take a while, because each page must be fetched in order and Instagram limits request rates.
- This is not affiliated with or endorsed by Instagram or Meta.
