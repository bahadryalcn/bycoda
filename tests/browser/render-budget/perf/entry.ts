import "./boot";

// The Tauri boundary and the probe exist before any application module evaluates. The render-count pass
// uses entry-scan.ts instead, which loads react-scan first; the production build never contains it.
await import("./fixture");
