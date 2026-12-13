// Uploads run here because XMLHttpRequest reports upload progress and service workers lack it.
const PENDING_CACHE = "pending-uploads";
const PROGRESS_INTERVAL_MS = 100;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.target !== "offscreen" ||
      message.type !== "offscreen-upload") return false;
  upload(message).then(sendResponse,
    error => sendResponse({ networkError: true, error: error.message }));
  return true;
});

async function upload({ id, key, url, headers, fields, filename }) {
  const cache = await caches.open(PENDING_CACHE);
  const stored = await cache.match(key);
  if (!stored) throw new Error("The captured image is no longer available.");
  const image = await stored.blob();

  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append("image", image, filename);

  return new Promise(resolve => {
    const xhr = new XMLHttpRequest();
    let lastReport = 0;
    const report = (loaded, total) => {
      chrome.runtime.sendMessage({ type: "upload-progress", id, loaded, total }).catch(() => {});
    };

    xhr.open("POST", url);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => {
      const now = performance.now();
      const total = event.lengthComputable ? event.total : image.size;
      if (now - lastReport < PROGRESS_INTERVAL_MS && event.loaded < total) return;
      lastReport = now;
      report(event.loaded, total);
    };
    xhr.upload.onload = () => report(1, 1);
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
    xhr.onerror = () => resolve({ networkError: true, error: "Could not reach the server." });
    xhr.ontimeout = () => resolve({ networkError: true, error: "The server took too long to respond." });
    xhr.onabort = () => resolve({ networkError: true, error: "The upload was cancelled." });
    xhr.timeout = 5 * 60 * 1000;
    xhr.send(form);
  });
}
