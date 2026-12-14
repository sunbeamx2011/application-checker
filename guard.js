// Runs in every page. Stops the first click on a button or link that sends or moves on
// (Next, Apply, Submit, ...) and suggests capturing the page. Clicking it again goes through.
(() => {
  if (globalThis.fullPageCaptureGuard) return;
  globalThis.fullPageCaptureGuard = true;

  const PROMPT_MS = 5000;
  const MAX_LABEL_LENGTH = 50;
  const CLICKABLE = "a[href], button, input[type=submit], input[type=button], input[type=image], " +
    "[role=button], [role=link], [role=menuitem]";
  const ACTION = new RegExp("\\b(" + [
    "next", "continue", "proceed", "apply", "submit", "send", "review", "confirm", "finish",
    "complete", "save", "sign ?up", "register", "enrol+", "create (an |my )?account", "join",
    "place (my )?order", "check ?out", "pay", "purchase", "buy", "book", "reserve", "subscribe",
    "upload", "post", "publish", "request", "accept", "agree", "verify", "go to",
  ].join("|") + ")\\b", "i");
  const NOT_ACTION = /\b(back|previous|prev|cancel|close|dismiss|undo)\b/i;

  let armed = null;       // The element (or form) whose next click or submit goes through.
  let captured = null;    // URL of the last successful capture in this frame.
  let clickPending = false;
  let prompt = null;

  const overlayBusy = () => globalThis.fullPageCaptureBusy?.() === true;

  function labelOf(element) {
    let text = element.getAttribute("aria-label") ||
      (element instanceof HTMLInputElement ? element.value || element.alt : element.innerText) ||
      element.getAttribute("title") || "";
    text = text.replace(/\s+/g, " ").trim();
    return text.length && text.length <= MAX_LABEL_LENGTH ? text : "";
  }

  function actionElement(event) {
    for (const node of event.composedPath()) {
      if (node === window || node === document) break;
      if (!(node instanceof Element) || !node.matches(CLICKABLE)) continue;
      if (node.disabled || node.getAttribute("aria-disabled") === "true") return null;
      const label = labelOf(node);
      return label && ACTION.test(label) && !NOT_ACTION.test(label) ? { element: node, label } : null;
    }
    return null;
  }

  // True when this action should go through: the second click, or the first one after a capture.
  function allow(target) {
    if (captured === location.href || armed === target) {
      captured = null;
      armed = null;
      hidePrompt();
      return true;
    }
    return false;
  }

  function stop(event, target, label) {
    event.preventDefault();
    event.stopImmediatePropagation();
    armed = target;
    showPrompt(label);
  }

  window.addEventListener("click", event => {
    if (!event.isTrusted) return;
    // A form submitted by this click is handled here, not by the submit listener.
    clickPending = true;
    setTimeout(() => { clickPending = false; }, 0);
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (overlayBusy()) return;
    const action = actionElement(event);
    if (!action || allow(action.element)) return;
    stop(event, action.element, `You clicked “${action.label}”.`);
  }, true);

  // Enter in a form without a submit button submits without a click.
  window.addEventListener("submit", event => {
    if (!event.isTrusted || clickPending || overlayBusy()) return;
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.closest("[role=search]") ||
        form.querySelector("input[type=search]")) return;
    if (allow(form)) return;
    stop(event, form, "You pressed Enter to send this form.");
  }, true);

  // While the prompt is open, Enter captures the page and Esc closes the prompt.
  window.addEventListener("keydown", event => {
    if (!prompt || !event.isTrusted) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      prompt.leave();
    } else if (event.key === "Enter" && !event.composedPath().includes(prompt.host) &&
        !event.isComposing && !event.repeat &&
        !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestCapture();
    }
  }, true);

  function requestCapture() {
    hidePrompt();
    chrome.runtime.sendMessage({ type: "capture-request" }).catch(() => {});
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message?.type === "capture-starting") hidePrompt();
    if (message?.type === "capture-done") captured = location.href;
    return false;
  });

  function hidePrompt() {
    if (!prompt) return;
    const current = prompt;
    prompt = null;
    current.remove();
  }

  function showPrompt(detailText) {
    hidePrompt();
    const host = document.createElement("full-page-capture-prompt");
    host.style.cssText = "all: initial; position: fixed; top: 0; right: 0; z-index: 2147483647;";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        * { box-sizing: border-box; }
        .toast {
          position: fixed; top: 20px; right: 20px;
          width: min(360px, calc(100vw - 40px));
          padding: 16px 16px 18px 18px;
          border-radius: 18px;
          overflow: hidden;
          font: 14px/1.45 system-ui, "Segoe UI", sans-serif;
          color: #eef1ff;
          background:
            radial-gradient(circle at 0% 0%, rgba(124, 92, 255, 0.35), transparent 60%),
            radial-gradient(circle at 100% 100%, rgba(25, 200, 232, 0.25), transparent 60%),
            rgba(16, 19, 44, 0.94);
          border: 1px solid rgba(160, 175, 255, 0.25);
          box-shadow: 0 24px 60px -18px rgba(4, 6, 24, 0.75), 0 0 0 1px rgba(0, 0, 0, 0.2);
          backdrop-filter: blur(14px);
          animation: enter 0.45s cubic-bezier(0.2, 1.2, 0.3, 1) both;
        }
        .leaving { animation: leave 0.25s ease-in forwards; }
        .row { display: flex; gap: 12px; align-items: flex-start; }
        .mark {
          flex: none; width: 36px; height: 36px; border-radius: 11px;
          display: grid; place-items: center;
          background: linear-gradient(135deg, #7c5cff, #4f7dff 55%, #19c8e8);
          box-shadow: 0 6px 18px -6px rgba(79, 125, 255, 0.9);
          animation: glow 2s ease-in-out infinite;
        }
        .mark svg { width: 20px; height: 20px; }
        .text { flex: 1; min-width: 0; }
        .title { margin: 1px 0 2px; font-size: 15px; font-weight: 700; }
        .detail { margin: 0; color: #a9b1d6; font-size: 13px; overflow-wrap: anywhere; }
        .close {
          flex: none; width: 28px; height: 28px; margin: -4px -4px 0 0;
          display: grid; place-items: center;
          font: 20px/1 system-ui, sans-serif; color: #a9b1d6;
          background: transparent; border: 0; border-radius: 8px; cursor: pointer;
          transition: background 0.15s, color 0.15s, transform 0.15s;
        }
        .close:hover { color: #fff; background: rgba(255, 255, 255, 0.1); transform: rotate(90deg); }
        .actions { display: flex; align-items: center; gap: 10px; margin: 12px 0 0 48px; }
        .capture {
          position: relative; overflow: hidden;
          padding: 8px 14px; border: 0; border-radius: 10px; cursor: pointer;
          font: 600 13px system-ui, "Segoe UI", sans-serif; color: #fff;
          background: linear-gradient(110deg, #7c5cff, #4f7dff 50%, #19c8e8);
          background-size: 200% 100%;
          box-shadow: 0 8px 20px -8px rgba(124, 92, 255, 0.9);
          transition: background-position 0.4s, transform 0.15s;
        }
        .capture:hover { background-position: 100% 0; transform: translateY(-1px); }
        .capture:active { transform: translateY(1px); }
        .hint { color: #a9b1d6; font-size: 12px; }
        kbd {
          padding: 0 5px; border-radius: 5px; font: 600 11px/1.6 ui-monospace, monospace;
          color: #eef1ff; background: rgba(124, 92, 255, 0.2); border: 1px solid rgba(124, 92, 255, 0.45);
        }
        .timer {
          position: absolute; left: 0; bottom: 0; height: 3px; width: 100%;
          background: linear-gradient(90deg, #7c5cff, #4f7dff, #19c8e8);
          transform-origin: left;
          animation: countdown ${PROMPT_MS}ms linear forwards;
        }
        .toast:hover .timer { animation-play-state: paused; }
        button:focus-visible { outline: 2px solid #19c8e8; outline-offset: 2px; }
        @keyframes enter { from { opacity: 0; transform: translateX(24px) scale(0.96); } }
        @keyframes leave { to { opacity: 0; transform: translateX(24px) scale(0.97); } }
        @keyframes countdown { to { transform: scaleX(0); } }
        @keyframes glow {
          50% { box-shadow: 0 6px 24px -4px rgba(25, 200, 232, 0.95); }
        }
        @media (prefers-reduced-motion: reduce) {
          .toast, .mark, .leaving { animation: none; }
          .close:hover { transform: none; }
        }
      </style>
      <div class="toast" role="status" aria-live="polite">
        <div class="row">
          <div class="mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/>
              <circle cx="12" cy="12" r="3"/>
            </svg>
          </div>
          <div class="text">
            <p class="title">Capture this page first?</p>
            <p class="detail"></p>
          </div>
          <button class="close" type="button" aria-label="Close">&times;</button>
        </div>
        <div class="actions">
          <button class="capture" type="button">Capture now</button>
          <span class="hint">or <kbd>Enter</kbd> / <kbd>Alt</kbd>+<kbd>W</kbd></span>
        </div>
        <div class="timer"></div>
      </div>`;

    const toast = root.querySelector(".toast");
    const timer = root.querySelector(".timer");
    root.querySelector(".detail").textContent = `${detailText} Do it again to continue.`;

    const api = {
      host,
      remove() { host.remove(); },
      leave() {
        if (prompt !== api) return;
        prompt = null;
        toast.classList.add("leaving");
        setTimeout(() => host.remove(), 250);
      },
    };
    // The countdown bar pauses on hover; the prompt closes when it runs out.
    timer.addEventListener("animationend", () => api.leave());
    root.querySelector(".close").addEventListener("click", () => api.leave());
    root.querySelector(".capture").addEventListener("click", requestCapture);

    // Keep clicks inside the prompt away from the page's own handlers.
    for (const type of ["click", "mousedown", "pointerdown", "mouseup", "pointerup"]) {
      host.addEventListener(type, event => event.stopPropagation());
    }

    prompt = api;
    document.documentElement.append(host);
  }
})();
