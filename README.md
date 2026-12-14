# Full Page Capture

Full Page Capture is a Chrome extension that captures the current web page as a single PNG, including rendered content below the viewport, and uploads it to the server's `POST /api/images` endpoint.

## Install and use

1. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
2. Select **Load unpacked** and choose this project folder.
3. Sign in on the extension's options page (right-click the toolbar icon, then **Options**). It also opens on its own if you capture while signed out. New users can select **Create account**, but an administrator must allow the account before it can sign in. A session lasts 8 hours, or until you sign out or the server rejects the token.
4. Open a website and press **Alt+W** to capture it. You can also click **Full Page Capture** in the Chrome toolbar or Extensions menu.
5. Keep the tab active while it scrolls. The PNG is then uploaded with your username and the page's hostname. A progress overlay covers the page and blocks clicks, keys and scrolling until the upload finishes; the toolbar badge shows the percentage too. If the toolbar icon shows an exclamation mark, hover over it for the error.

## Capture reminder

On every website, the first click on a link or button labelled with words like **Next**, **Apply**, **Submit**, **Review**, **Continue** or **Send** is held back, and a prompt suggests capturing the page first. Pressing Enter to send a form counts too, except in search boxes. While the prompt is open, press **Enter** (or click **Capture now**) to capture the page. The prompt closes after 5 seconds (hover to pause it), with **Esc**, or with **×**. Click the same button again to go on. The click after a capture goes through without asking. The word list is at the top of `guard.js`.

This needs access to all websites, which Chrome mentions when you install or update the extension.

The server address and API paths are set at the top of `background.js`; the sign-in API is described in `auth-api.md`. If you change the server address, also update `host_permissions` in `manifest.json`.

The extension captures the visible tab at successive scroll positions, joins the new rows into one PNG, and restores your scroll position. It scales oversized output to fit within the image canvas.

If **Alt+W** is unavailable, check the assigned shortcut at `chrome://extensions/shortcuts`. After updating from the automatic-capture version, reload any open application tabs to clear the old form listeners.

Capture follows the main document vertically at the current horizontal position. Independently scrolling panes and content beyond the visible width are outside the capture area. Scroll first to load content that the site fetches as you scroll. Browser-internal pages are unsupported.
