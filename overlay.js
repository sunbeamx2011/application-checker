// Injected into the captured tab: shows upload progress and blocks the page until it finishes.
(() => {
  if (globalThis.fullPageCaptureOverlay) return;

  const CIRCUMFERENCE = 2 * Math.PI * 52;
  const BLOCKED_EVENTS = ["keydown", "keyup", "keypress", "wheel", "touchstart", "touchmove",
    "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick",
    "contextmenu", "dragstart", "submit"];
  // If the extension stops reporting (for example it was reloaded), let the person back in.
  const SILENCE_LIMIT_MS = 2 * 60 * 1000;

  let view = null;

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
    const units = ["B", "KB", "MB", "GB"];
    const power = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const value = bytes / 1024 ** power;
    return `${value.toFixed(value >= 10 || power === 0 ? 0 : 1)} ${units[power]}`;
  }

  function block(event) {
    if (view?.closable) {
      if (event.type === "keydown" && event.key === "Escape") view.close();
      // Clicks inside the overlay reach its Close button; the overlay covers the rest of the page.
      if (event.target === view.host && event.type !== "wheel" && !event.type.startsWith("key")) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function create() {
    const host = document.createElement("full-page-capture-overlay");
    host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483647;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; }
        .backdrop {
          position: fixed; inset: 0;
          display: grid; place-items: center;
          font: 15px/1.5 system-ui, "Segoe UI", sans-serif;
          color: #eef1ff;
          background: radial-gradient(circle at 30% 20%, rgba(124, 92, 255, 0.28), transparent 55%),
                      radial-gradient(circle at 75% 80%, rgba(25, 200, 232, 0.22), transparent 55%),
                      rgba(8, 10, 28, 0.62);
          backdrop-filter: blur(6px) saturate(1.2);
          cursor: progress;
          animation: fade 0.35s ease-out both;
        }
        .backdrop.leaving { animation: fade-out 0.45s ease-in forwards; }
        .card {
          position: relative;
          width: min(88vw, 320px);
          padding: 32px 28px 26px;
          border-radius: 24px;
          text-align: center;
          background: rgba(20, 24, 52, 0.78);
          border: 1px solid rgba(160, 175, 255, 0.2);
          box-shadow: 0 30px 80px -20px rgba(4, 6, 24, 0.9);
          animation: rise 0.5s cubic-bezier(0.2, 0.8, 0.2, 1) both;
        }
        .leaving .card { animation: sink 0.45s ease-in forwards; }

        .ring { position: relative; width: 140px; height: 140px; margin: 0 auto 18px; }
        .ring::before {
          content: ""; position: absolute; inset: 10px; border-radius: 50%;
          background: conic-gradient(from 0deg, #7c5cff, #19c8e8, #4f7dff, #7c5cff);
          filter: blur(22px); opacity: 0.45;
          animation: glow-spin 4s linear infinite;
        }
        svg { position: relative; width: 100%; height: 100%; transform: rotate(-90deg); }
        .track { fill: none; stroke: rgba(160, 175, 255, 0.14); stroke-width: 9; }
        .bar {
          fill: none; stroke: url(#grad); stroke-width: 9; stroke-linecap: round;
          stroke-dasharray: ${CIRCUMFERENCE};
          stroke-dashoffset: ${CIRCUMFERENCE};
          transition: stroke-dashoffset 0.35s ease-out, stroke 0.3s;
        }
        .processing svg { animation: spin 1.1s linear infinite; }
        .processing .bar { stroke-dashoffset: ${CIRCUMFERENCE * 0.72} !important; }
        .done .bar { stroke: #3ee6a8; stroke-dashoffset: 0 !important; }
        .error .bar { stroke: #ff6b8b; stroke-dashoffset: 0 !important; }
        .done .ring::before { background: #3ee6a8; animation: none; }
        .error .ring::before { background: #ff6b8b; animation: none; }

        .center {
          position: absolute; inset: 0;
          display: grid; place-items: center;
          font-size: 30px; font-weight: 750; letter-spacing: -0.02em;
          font-variant-numeric: tabular-nums;
        }
        .percent small { font-size: 16px; font-weight: 600; opacity: 0.7; margin-left: 1px; }
        .icon { display: none; width: 56px; height: 56px; }
        .icon path {
          fill: none; stroke-width: 7; stroke-linecap: round; stroke-linejoin: round;
          stroke-dasharray: 80; stroke-dashoffset: 80;
        }
        .done .percent, .error .percent { display: none; }
        .done .icon.check, .error .icon.cross { display: block; transform: none; }
        .done .icon.check path { stroke: #3ee6a8; animation: draw 0.5s 0.1s ease-out forwards; }
        .error .icon.cross path { stroke: #ff6b8b; animation: draw 0.4s 0.1s ease-out forwards; }
        .error .card { animation: shake 0.45s cubic-bezier(0.36, 0.07, 0.19, 0.97); }

        h2 {
          margin: 0 0 4px; font-size: 18px; font-weight: 700;
          background: linear-gradient(90deg, #a48dff, #5fd8f0, #8aa6ff, #a48dff);
          background-size: 300% 100%;
          -webkit-background-clip: text; background-clip: text; color: transparent;
          animation: sheen 5s linear infinite;
        }
        .done h2 { background: none; color: #3ee6a8; }
        .error h2 { background: none; color: #ff6b8b; }
        .detail { margin: 0; min-height: 1.5em; color: #a9b1d6; font-size: 13px; overflow-wrap: anywhere; }
        .domain { color: #eef1ff; font-weight: 600; }

        .track-line {
          height: 4px; margin: 18px 0 0; border-radius: 4px; overflow: hidden;
          background: rgba(160, 175, 255, 0.12);
        }
        .track-line span {
          display: block; height: 100%; width: 40%;
          background: linear-gradient(90deg, transparent, #19c8e8, transparent);
          animation: slide 1.3s ease-in-out infinite;
        }
        .done .track-line, .error .track-line { visibility: hidden; }

        button {
          display: none; margin-top: 18px; padding: 10px 22px;
          font: inherit; font-weight: 650; color: #eef1ff; cursor: pointer;
          background: transparent; border: 1px solid rgba(255, 107, 139, 0.5); border-radius: 12px;
          transition: background 0.2s, transform 0.15s;
        }
        button:hover { background: rgba(255, 107, 139, 0.12); transform: translateY(-1px); }
        .error button { display: inline-block; }
        .error .backdrop, .error.backdrop { cursor: default; }

        @keyframes fade { from { opacity: 0; } }
        @keyframes fade-out { to { opacity: 0; } }
        @keyframes rise { from { opacity: 0; transform: translateY(18px) scale(0.96); } }
        @keyframes sink { to { opacity: 0; transform: translateY(10px) scale(0.97); } }
        /* The ring is drawn rotated by -90deg, so this is one full turn. */
        @keyframes spin { to { transform: rotate(270deg); } }
        @keyframes glow-spin { to { transform: rotate(360deg); } }
        @keyframes sheen { to { background-position: 300% 0; } }
        @keyframes draw { to { stroke-dashoffset: 0; } }
        @keyframes slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
        @keyframes shake {
          20%, 80% { transform: translateX(3px); }
          30%, 50%, 70% { transform: translateX(-6px); }
          40%, 60% { transform: translateX(6px); }
        }
        @media (prefers-reduced-motion: reduce) {
          *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition: none !important; }
        }
      </style>
      <div class="backdrop" role="dialog" aria-modal="true" aria-live="polite">
        <div class="card">
          <div class="ring">
            <svg viewBox="0 0 120 120" aria-hidden="true">
              <defs>
                <linearGradient id="grad" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stop-color="#7c5cff"/>
                  <stop offset="0.55" stop-color="#4f7dff"/>
                  <stop offset="1" stop-color="#19c8e8"/>
                </linearGradient>
              </defs>
              <circle class="track" cx="60" cy="60" r="52"/>
              <circle class="bar" cx="60" cy="60" r="52"/>
            </svg>
            <div class="center">
              <span class="percent"><span class="value">0</span><small>%</small></span>
              <svg class="icon check" viewBox="0 0 56 56" aria-hidden="true"><path d="M14 29l10 10 18-21"/></svg>
              <svg class="icon cross" viewBox="0 0 56 56" aria-hidden="true"><path d="M17 17l22 22M39 17L17 39"/></svg>
            </div>
          </div>
          <h2>Uploading capture</h2>
          <p class="detail"></p>
          <div class="track-line"><span></span></div>
          <button type="button">Close</button>
        </div>
      </div>`;

    const backdrop = root.querySelector(".backdrop");
    const bar = root.querySelector(".bar");
    const value = root.querySelector(".value");
    const title = root.querySelector("h2");
    const detail = root.querySelector(".detail");
    const button = root.querySelector("button");
    let shown = 0;
    let target = 0;
    let frame = 0;
    let silenceTimer = 0;

    function tick() {
      shown += (target - shown) * 0.18;
      if (Math.abs(target - shown) < 0.2) shown = target;
      value.textContent = String(Math.round(shown));
      if (shown !== target) frame = requestAnimationFrame(tick);
      else frame = 0;
    }

    function setDetail(domain, text) {
      detail.replaceChildren();
      if (domain) {
        const name = document.createElement("span");
        name.className = "domain";
        name.textContent = domain;
        detail.append(name, text ? ` \u00b7 ${text}` : "");
      } else {
        detail.textContent = text;
      }
    }

    function watch() {
      clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => api.update({
        state: "error",
        message: "Lost contact with the extension. Check the toolbar icon for the result.",
      }), SILENCE_LIMIT_MS);
    }

    const api = {
      host,
      closable: false,
      update(message) {
        backdrop.classList.remove("processing", "done", "error");
        api.closable = false;
        if (message.state === "uploading") {
          const total = message.total || 1;
          const percent = Math.min(100, (message.loaded / total) * 100);
          target = percent;
          bar.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - percent / 100));
          if (!frame) frame = requestAnimationFrame(tick);
          title.textContent = "Uploading capture";
          setDetail(message.domain, `${formatBytes(message.loaded)} of ${formatBytes(total)}`);
          watch();
        } else if (message.state === "processing") {
          target = 100;
          if (!frame) frame = requestAnimationFrame(tick);
          backdrop.classList.add("processing");
          title.textContent = "Finishing up…";
          setDetail(message.domain, "Waiting for the server");
          watch();
        } else if (message.state === "done") {
          clearTimeout(silenceTimer);
          backdrop.classList.add("done");
          title.textContent = "Uploaded";
          setDetail(message.domain, "Saved to your server");
          setTimeout(api.close, 1600);
        } else if (message.state === "error") {
          clearTimeout(silenceTimer);
          backdrop.classList.add("error");
          title.textContent = "Upload failed";
          setDetail("", (message.message || "Something went wrong.").replace(/^Upload failed\.\s*/, ""));
          api.closable = true;
          button.focus();
        }
      },
      close() {
        if (view !== api) return;
        view = null;
        clearTimeout(silenceTimer);
        cancelAnimationFrame(frame);
        for (const type of BLOCKED_EVENTS) window.removeEventListener(type, block, true);
        backdrop.classList.add("leaving");
        setTimeout(() => host.remove(), 450);
      },
    };

    button.addEventListener("click", () => api.close());
    for (const type of BLOCKED_EVENTS) window.addEventListener(type, block, { capture: true, passive: false });
    document.activeElement?.blur?.();
    (document.body ?? document.documentElement).append(host);
    return api;
  }

  globalThis.fullPageCaptureOverlay = true;
  // Read by guard.js, which shares this isolated world, so it stays quiet while the overlay is up.
  globalThis.fullPageCaptureBusy = () => view !== null;
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || message?.type !== "capture-overlay") return false;
    if (!view) {
      if (message.state === "done") return false;
      view = create();
    }
    view.update(message);
    return false;
  });
})();
