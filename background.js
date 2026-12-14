// Server settings. See auth-api.md for the sign-in API.
const API_BASE = "https://pebbly-salon-discourse.ngrok-free.dev";
const SIGNIN_PATH = "/api/auth/signin";
const SIGNUP_PATH = "/api/auth/signup";
const SIGNOUT_PATH = "/api/auth/signout";
const UPLOAD_PATH = "/api/images";
// ngrok's free tier serves a warning page to browser requests unless this header is present.
const COMMON_HEADERS = { "ngrok-skip-browser-warning": "true" };
// The captured PNG is handed to the offscreen upload page through this cache.
const PENDING_CACHE = "pending-uploads";
const PENDING_URL = "https://capture.invalid/pending/";
// Session tokens last 8 hours; used when the JWT carries no readable expiry.
const SESSION_MS = 8 * 60 * 60 * 1000;

let capturing = false;
let lastScreenshot = -Infinity;
const progressListeners = new Map();

chrome.action.onClicked.addListener(tab => captureTab(tab));

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type === "upload-progress") {
    progressListeners.get(message.id)?.(message.loaded, message.total);
    return false;
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) {
    // Content scripts may only ask for a capture of their own tab; the rest is for extension pages.
    if (!sender.tab) return false;
    if (message?.type !== "capture-request") return false;
    captureTab(sender.tab).then(sendResponse);
    return true;
  }
  const handlers = {
    signin: () => signIn(message.username, message.password),
    signup: () => signUp(message.username, message.password),
    signout: async () => {
      if (capturing) throw new Error("Wait for the upload to finish.");
      return signOut();
    },
    status: async () => {
      const session = await getSession();
      return { loggedIn: Boolean(session), username: session?.username };
    },
  };
  const handler = handlers[message?.type];
  if (!handler) return false;
  handler().then(
    result => sendResponse({ ok: true, ...result }),
    error => sendResponse({ ok: false, error: error.message }));
  return true;
});

function validateCredentials(username, password) {
  username = String(username ?? "").trim().toLowerCase();
  password = String(password ?? "");
  if (username !== "ms" && !/^[a-z0-9_.-]{3,48}$/.test(username)) {
    throw new Error("Usernames are 3–48 characters of a–z, 0–9, _, . or -.");
  }
  if (password.length < 12 || password.length > 128) {
    throw new Error("Passwords are 12–128 characters.");
  }
  return { username, password };
}

async function postJson(path, body) {
  const response = await fetch(API_BASE + path, {
    method: "POST",
    headers: { ...COMMON_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

// The server reports errors as {"detail": "..."} or, for validation, a list of {"msg": "..."}.
function errorText(data, status) {
  const detail = data?.detail ?? data?.message ?? data?.error;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map(item => item?.msg ?? String(item)).join(" ");
  return `Request failed (HTTP ${status}).`;
}

function tokenExpiry(token) {
  try {
    const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const { exp } = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    if (Number.isFinite(exp)) return exp * 1000;
  } catch {}
  return Date.now() + SESSION_MS;
}

async function signIn(username, password) {
  const credentials = validateCredentials(username, password);
  const { response, data } = await postJson(SIGNIN_PATH, credentials);
  if (!response.ok) throw new Error(errorText(data, response.status));
  const token = data.access_token;
  if (typeof token !== "string" || !token) throw new Error("The server did not return a token.");
  const session = {
    token,
    username: data.user?.username ?? credentials.username,
    expiresAt: tokenExpiry(token),
  };
  await chrome.storage.local.set({ session });
  return { username: session.username };
}

async function signUp(username, password) {
  const { response, data } = await postJson(SIGNUP_PATH, validateCredentials(username, password));
  if (response.status !== 201) throw new Error(errorText(data, response.status));
  return { username: data.username };
}

async function signOut() {
  const session = await getSession();
  await chrome.storage.local.remove("session");
  if (session) {
    // Ending the session on the server is best effort; the local token is already gone.
    await fetch(API_BASE + SIGNOUT_PATH, {
      method: "POST",
      headers: { ...COMMON_HEADERS, Authorization: `Bearer ${session.token}` },
    }).catch(() => {});
  }
  return {};
}

async function getSession() {
  const { session } = await chrome.storage.local.get("session");
  if (!session?.token) return null;
  if (Date.now() >= session.expiresAt - 60_000) {
    await chrome.storage.local.remove("session");
    return null;
  }
  return session;
}

async function ensureOffscreen() {
  const url = chrome.runtime.getURL("offscreen.html");
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [url] });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["BLOBS"],
    justification: "Upload captured PNGs with progress reporting.",
  });
}

async function uploadImage(png, domain, onProgress) {
  const session = await getSession();
  if (!session) throw new NotLoggedInError("Your session expired. Sign in again.");

  const id = crypto.randomUUID();
  const key = PENDING_URL + id;
  const cache = await caches.open(PENDING_CACHE);
  await cache.put(key, new Response(png, { headers: { "Content-Type": "image/png" } }));
  progressListeners.set(id, onProgress);
  let result;
  try {
    await ensureOffscreen();
    result = await chrome.runtime.sendMessage({
      target: "offscreen",
      type: "offscreen-upload",
      id,
      key,
      url: API_BASE + UPLOAD_PATH,
      headers: { ...COMMON_HEADERS, Authorization: `Bearer ${session.token}` },
      fields: { username: session.username, domain },
      filename: `capture-${domain}-${new Date().toISOString().replace(/[:.]/g, "-")}.png`,
    });
  } finally {
    progressListeners.delete(id);
    await cache.delete(key).catch(() => {});
  }

  if (!result) throw new Error("Upload failed. The upload page did not respond.");
  if (result.networkError) throw new Error(`Upload failed. ${result.error ?? ""}`.trim());
  if (result.status === 401) {
    // Tokens stop working when they expire or an admin changes the account.
    await chrome.storage.local.remove("session");
    throw new NotLoggedInError("Your session ended. Sign in again.");
  }
  if (result.status < 200 || result.status >= 300) {
    let data = {};
    try { data = JSON.parse(result.body); } catch {}
    throw new Error(`Upload failed. ${errorText(data, result.status)}`);
  }
}

// Shows progress in the captured tab, on the toolbar badge and on the options page.
async function startProgress(tabId, domain, total) {
  let overlayReady = false;
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["overlay.js"] });
    overlayReady = true;
  } catch (error) {
    console.warn("Could not show the upload overlay.", error);
  }
  let lastBadge = -1;

  function send(update) {
    const message = { type: "capture-overlay", domain, updatedAt: Date.now(), ...update };
    if (overlayReady) chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => {});
    if (update.state === "uploading" || update.state === "processing") {
      chrome.storage.session.set({ upload: message }).catch(() => {});
    } else {
      chrome.storage.session.remove("upload").catch(() => {});
    }
  }

  function progress(loaded, total) {
    const percent = Math.min(100, Math.floor((loaded / (total || 1)) * 100));
    if (loaded >= total) {
      send({ state: "processing" });
      setStatus(tabId, "…", "#4f7dff", "Waiting for the server…");
      return;
    }
    send({ state: "uploading", loaded, total });
    if (percent !== lastBadge) {
      lastBadge = percent;
      setStatus(tabId, `${percent}%`, "#4f7dff", `Uploading the PNG… ${percent}%`);
    }
  }

  progress(0, total);
  return { progress, done: () => send({ state: "done" }), fail: message => send({ state: "error", message }) };
}

class NotLoggedInError extends Error {
  constructor(message = "Sign in before capturing.") {
    super(message);
    this.name = "NotLoggedInError";
  }
}

// Content scripts reach tabs opened after install; add the click guard to tabs already open.
chrome.runtime.onInstalled.addListener(async () => {
  const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.allSettled(tabs.map(tab => chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    files: ["guard.js"],
  })));
});

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const scripts = await chrome.scripting.getRegisteredContentScripts();
    const legacyIds = scripts.filter(script =>
      script.js?.some(file => file === "form-capture.js" || file === "request-observer.js"))
      .map(script => script.id);
    if (legacyIds.length) await chrome.scripting.unregisterContentScripts({ ids: legacyIds });
  } catch (error) {
    console.error("Could not unregister legacy form capture scripts.", error);
  }
});

async function captureTab(tab) {
  const tabId = tab.id;
  if (tabId === undefined || capturing) return { error: "Another capture is in progress." };

  capturing = true;
  let progress;
  try {
    await setStatus(tabId, "…", "#42546a", "Capturing the full page…");
    if (!/^https?:\/\//i.test(tab.url ?? "")) {
      throw new Error("Open a website over HTTP or HTTPS to capture it.");
    }

    if (!await getSession()) throw new NotLoggedInError();

    // Take the "capture this page first?" prompt off the page before the screenshots.
    await chrome.tabs.sendMessage(tabId, { type: "capture-starting" }).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 120));
    const png = await capturePage(tab);
    const hostname = new URL(tab.url).hostname;
    progress = await startProgress(tabId, hostname, png.size);
    await uploadImage(png, hostname, progress.progress);
    progress.done();
    chrome.tabs.sendMessage(tabId, { type: "capture-done" }).catch(() => {});
    await setStatus(tabId, "✓", "#17623d", "PNG uploaded. Click to capture again.");
    return { saved: true };
  } catch (error) {
    progress?.fail(error.message);
    if (error instanceof NotLoggedInError) chrome.runtime.openOptionsPage();
    await setStatus(tabId, "!", "#a52626", `Capture failed. ${error.message}`);
    return { error: error.message };
  } finally {
    capturing = false;
  }
}

async function capturePage(tab) {
  let documentId;
  async function updatePage(action, offset = 0) {
    const [frame] = await chrome.scripting.executeScript({
      target: documentId ? { tabId: tab.id, documentIds: [documentId] } : { tabId: tab.id },
      func: updateScroll,
      args: [action, offset],
    });
    documentId = frame.documentId;
    return frame.result;
  }

  const initial = await updatePage("start");
  const { height, viewportHeight, viewportWidth, innerWidth, innerHeight } = initial;
  let canvas;
  let context;
  let covered = 0;
  let retries = 0;
  const sameSize = state => state.innerWidth === innerWidth && state.innerHeight === innerHeight &&
    state.viewportWidth === viewportWidth && state.viewportHeight === viewportHeight;
  // Pages often shift a little while scrolling (lazy content, sticky headers, scrollbars).
  // Retry a step a few times before giving up, and say what went wrong.
  function retry(reason) {
    if (++retries > 4) throw new Error(`${reason} Try again with the tab still.`);
  }
  try {
    if (initial.url !== tab.url) throw new Error("The page changed before capture.");
    if (viewportWidth < 1 || viewportHeight < 1) throw new Error("The tab has no visible area.");
    while (covered < height) {
      const requested = Math.max(0, Math.min(covered, height - viewportHeight));
      const before = await updatePage("scroll", requested);
      if (before.url !== initial.url) throw new Error("The page navigated during capture.");
      if (!sameSize(before)) {
        retry("The window or page width changed during capture.");
        await new Promise(resolve => setTimeout(resolve, 300));
        continue;
      }
      if (before.top > covered + 0.5) {
        retry("The page scrolled by itself during capture.");
        continue;
      }
      const end = Math.min(height, before.top + viewportHeight);
      // The page got shorter than when the capture started: keep what is captured.
      if (end <= covered + 0.5) break;

      // Chrome allows at most two visible-tab screenshots per second.
      await new Promise(resolve => setTimeout(resolve, Math.max(0, lastScreenshot + 550 - performance.now())));
      const [active] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
      if (active?.id !== tab.id) throw new Error("Keep the captured tab active until the PNG is ready.");
      lastScreenshot = performance.now();
      const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      const after = await updatePage("measure");
      const [current] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
      if (current?.id !== tab.id) throw new Error("Keep the captured tab active until the PNG is ready.");
      if (after.url !== initial.url) throw new Error("The page navigated during capture.");
      if (Math.abs(after.top - before.top) > 0.5 || !sameSize(after)) {
        retry("The page scrolled or resized while the screenshot was taken.");
        continue;
      }

      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      try {
        const sourceX = bitmap.width / innerWidth;
        const sourceY = bitmap.height / innerHeight;
        if (!canvas) {
          // Bound the final bitmap independently of Chromium's screenshot surface.
          const scale = Math.min(sourceX, sourceY, 32767 / height, 32767 / viewportWidth,
            Math.sqrt(64_000_000 / (viewportWidth * height)));
          canvas = new OffscreenCanvas(Math.max(1, Math.floor(viewportWidth * scale)),
            Math.max(1, Math.floor(height * scale)));
          context = canvas.getContext("2d");
        }
        const destTop = Math.round(covered * canvas.height / height);
        const destBottom = Math.round(end * canvas.height / height);
        if (destBottom > destTop) {
          context.drawImage(bitmap, 0, Math.max(0, covered - before.top) * sourceY,
            viewportWidth * sourceX, (end - covered) * sourceY,
            0, destTop, canvas.width, destBottom - destTop);
        }
      } finally {
        bitmap.close();
      }
      covered = end;
    }
  } finally {
    await updatePage("restore").catch(() => {});
  }

  if (!canvas) throw new Error("Nothing on the page could be captured.");
  const usedHeight = Math.round(covered * canvas.height / height);
  if (usedHeight > 0 && usedHeight < canvas.height) {
    const cropped = new OffscreenCanvas(canvas.width, usedHeight);
    cropped.getContext("2d").drawImage(canvas, 0, 0);
    canvas = cropped;
  }
  return canvas.convertToBlob({ type: "image/png" });
}

// Executed in the extension's isolated world inside the captured document.
async function updateScroll(action, offset) {
  const root = document.scrollingElement;
  if (action === "start") {
    const styles = [];
    function override(element, property, value) {
      styles.push([element, property, element.style.getPropertyValue(property),
        element.style.getPropertyPriority(property)]);
      element.style.setProperty(property, value, "important");
    }
    globalThis.fullPageCapture = { left: window.scrollX, top: window.scrollY, styles, override };
    override(root, "scroll-snap-type", "none");
    override(root, "overflow-anchor", "none");
  }

  const state = globalThis.fullPageCapture;
  if (action === "restore") {
    if (!state) return;
    window.scrollTo({ left: state.left, top: state.top, behavior: "instant" });
    for (const [element, property, value, priority] of state.styles.reverse()) {
      if (value) element.style.setProperty(property, value, priority);
      else element.style.removeProperty(property);
    }
    delete globalThis.fullPageCapture;
    return;
  }

  if (action === "scroll") {
    if (offset > 0 && !state.fixedHidden) {
      for (const element of document.querySelectorAll("*")) {
        if (element instanceof HTMLElement && getComputedStyle(element).position === "fixed") {
          state.override(element, "opacity", "0");
        }
      }
      state.fixedHidden = true;
    }
    window.scrollTo({ left: state.left, top: offset, behavior: "instant" });
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  return {
    url: location.href,
    top: window.scrollY,
    height: root.scrollHeight,
    viewportWidth: root.clientWidth,
    viewportHeight: root.clientHeight,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  };
}

async function setStatus(tabId, text, color, title) {
  // The tab can close while a capture is in progress.
  await Promise.allSettled([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color }),
    chrome.action.setTitle({ tabId, title }),
  ]);
}
