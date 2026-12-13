const form = document.getElementById("login-form");
const loggedIn = document.getElementById("logged-in");
const message = document.getElementById("message");

function show(text, kind = "show") {
  message.textContent = text;
  message.className = "";
  void message.offsetWidth; // Restart the animation when the same kind repeats.
  message.className = kind;
}

async function refresh() {
  const status = await chrome.runtime.sendMessage({ type: "status" });
  form.hidden = status.loggedIn;
  loggedIn.hidden = !status.loggedIn;
  document.getElementById("current-user").textContent = status.username ?? "";
  document.querySelector(".subtitle").textContent = status.loggedIn
    ? "You're ready to capture."
    : "Sign in to upload your captures.";
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  const action = event.submitter?.value === "signup" ? "signup" : "signin";
  const buttons = form.querySelectorAll("button");
  buttons.forEach(button => { button.disabled = true; });
  event.submitter?.classList.add("busy");
  show(action === "signup" ? "Creating account…" : "Signing in…");
  try {
    const result = await chrome.runtime.sendMessage({
      type: action,
      username: form.username.value,
      password: form.password.value,
    });
    if (!result.ok) throw new Error(result.error);
    form.password.value = "";
    if (action === "signup") {
      show(`Account "${result.username}" created. An administrator must allow it before you can sign in.`, "ok");
    } else {
      show("Signed in.", "ok");
      await refresh();
    }
  } catch (error) {
    show(error.message, "error");
  } finally {
    buttons.forEach(button => {
      button.classList.remove("busy");
      if (!button.dataset.lockedByUpload) button.disabled = false;
    });
  }
});

document.getElementById("logout").addEventListener("click", async () => {
  const result = await chrome.runtime.sendMessage({ type: "signout" });
  if (!result.ok) return show(result.error, "error");
  show("Signed out.");
  await refresh();
});

// Upload progress, written by the background script to session storage.
const uploadPanel = document.getElementById("upload");
const STALE_MS = 2 * 60 * 1000;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  const units = ["B", "KB", "MB", "GB"];
  const power = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** power;
  return `${value.toFixed(value >= 10 || power === 0 ? 0 : 1)} ${units[power]}`;
}

function showUpload(upload) {
  const active = Boolean(upload) && Date.now() - (upload.updatedAt ?? 0) < STALE_MS;
  uploadPanel.hidden = !active;
  for (const control of document.querySelectorAll("button, input")) {
    if (active) control.disabled = true;
    else if (control.dataset.lockedByUpload) control.disabled = false;
    if (active) control.dataset.lockedByUpload = "1";
    else delete control.dataset.lockedByUpload;
  }
  if (!active) return;

  document.getElementById("upload-domain").textContent = upload.domain ?? "";
  const processing = upload.state === "processing";
  uploadPanel.classList.toggle("processing", processing);
  const percent = processing ? 100 : Math.min(100, Math.floor((upload.loaded / (upload.total || 1)) * 100));
  document.getElementById("upload-percent").textContent = `${percent}%`;
  document.getElementById("upload-bar").style.width = `${percent}%`;
  document.getElementById("upload-detail").textContent = processing
    ? "Waiting for the server…"
    : `${formatBytes(upload.loaded)} of ${formatBytes(upload.total)}`;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && "upload" in changes) showUpload(changes.upload.newValue);
});

refresh();
chrome.storage.session.get("upload").then(({ upload }) => showUpload(upload));
