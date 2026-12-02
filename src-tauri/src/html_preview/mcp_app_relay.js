(() => {
  const channel = "bycoda-mcp-app";
  window.addEventListener("message", (event) => {
    const child = document.querySelector("iframe")?.contentWindow;
    if (!child) return;
    if (event.source === child && event.origin === "null") {
      parent.postMessage({ channel, payload: event.data }, "*");
    } else if (event.source === parent && event.data?.channel === channel) {
      child.postMessage(event.data.payload, "*");
    }
  });
})();
