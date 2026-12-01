// Injected only by the explicit, nonce-bound packaged smoke mode. No IPC mocks.
(() => {
  const request = window.__BYCODA_PACKAGE_SMOKE_REQUEST__;
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!request || !invoke || window.__bycodaSmokeObserver === request.nonce) return;
  window.__bycodaSmokeObserver = request.nonce;
  let checking = false;
  let reported = "";
  const shown = (element) =>
    element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  // The innermost elements that hold the whole text, however it is split into inline parts.
  const visible = (text) =>
    [...document.querySelectorAll("body *")].some(
      (element) =>
        element.textContent?.includes(text) &&
        ![...element.children].some((child) => child.textContent?.includes(text)) &&
        shown(element),
    );
  /** The app's own path to a conversation: link to this computer's Host, then ask that Host. */
  const readSession = async () => {
    const host = await invoke("local_host_connect");
    if (!host) throw new Error("This computer's Host is not connected");
    const { session } = await invoke("remote_request", {
      machineId: host.id,
      method: "sessions.get",
      params: { sessionId: request.sessionId },
      expectedEnvironmentId: host.environmentId,
    });
    return (
      session.id === request.sessionId &&
      session.title === request.title &&
      session.blocks.some((block) => block.text === request.history)
    );
  };
  const check = async () => {
    if (checking) return;
    checking = true;
    let detail = "";
    const titleVisible = visible(request.title);
    const historyVisible = visible(request.history);
    let sessionRead = false;
    try {
      if (titleVisible && historyVisible) sessionRead = await readSession();
    } catch (error) {
      detail = String(error);
    }
    if (!titleVisible || !historyVisible)
      detail = `page: ${document.body?.innerText.replace(/\s+/g, " ").slice(0, 400) ?? ""}`;
    const complete = titleVisible && historyVisible && sessionRead;
    const state = JSON.stringify([titleVisible, historyVisible, sessionRead, detail]);
    try {
      // An unfinished state goes to the native side once, as diagnostics for a timeout.
      if (complete || state !== reported) {
        reported = state;
        await invoke("package_smoke_dom_proof", {
          nonce: request.nonce,
          sessionRead,
          titleVisible,
          historyVisible,
          detail,
        });
        if (complete) clearInterval(timer);
      }
    } catch {
      // Not proven yet: the next check tries again.
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(() => void check(), 250);
  void check();
})();
