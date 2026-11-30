// Development entry for the separate render-count pass. react-scan must install the DevTools hook before
// react-dom evaluates, so it is a static import ahead of everything else; the production page
// (entry.ts) never loads it.
import "../scan-boot";
import "./boot";

await import("./fixture");
