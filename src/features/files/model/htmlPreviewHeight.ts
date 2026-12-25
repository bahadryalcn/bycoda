/**
 * Runs inside the opaque sandbox and reports one number, the height the page needs. The surface
 * around the frame decides whether to follow it. `post` is the code that sends `message` out.
 */
const heightReporter = (channel: string, post: string) => `(()=>{
    const channel=${JSON.stringify(channel)};
    let last=0;
    const report=()=>{
      const body=document.body;
      // A frame that is hidden or not laid out yet has no width and no real height.
      if(!body || !innerWidth) return;
      const height=Math.ceil(Math.max(document.documentElement.getBoundingClientRect().height,body.scrollHeight));
      if(height===last) return;
      last=height;
      const message={channel,height};
      ${post}
    };
    const start=()=>{
      const sizes=new ResizeObserver(report);
      sizes.observe(document.documentElement);
      sizes.observe(document.body);
      report();
    };
    if(document.readyState==='loading') addEventListener('DOMContentLoaded',start);
    else start();
    addEventListener('load',report);
  })();`;

/** For a WebView without a parent window: the phone runs it in the page once that has loaded. */
export const webViewHeightReport = (channel: string) =>
  `${heightReporter(channel, "window.ReactNativeWebView?.postMessage(JSON.stringify(message));")}true;`;

export function withHtmlHeightReport(source: string, channel: string): string {
  const script = `<script>${heightReporter(channel, "parent.postMessage(message,'*');")}</script>`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(source);
  const offset = doctype?.[0].length ?? 0;
  return source.slice(0, offset) + script + source.slice(offset);
}

/** The page wrote this message, so only a plain positive number on the frame's channel counts. */
export function readHtmlPreviewHeight(data: unknown, channel: string): number | null {
  if (!data || typeof data !== "object") return null;
  const message = data as Record<string, unknown>;
  if (message.channel !== channel) return null;
  const { height } = message;
  return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : null;
}
