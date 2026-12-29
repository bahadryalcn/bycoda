import type {
  BrowserAnnotationCapture,
  BrowserElementTarget,
} from "../../../shared/lib/browserAnnotation";

/** A JavaScript dialog the page is waiting on (Host capability `browser.dialog.v1`). */
export type BrowserPageDialog = {
  id: string;
  type: "alert" | "confirm" | "prompt";
  message: string;
  defaultValue?: string;
};

export type BrowserColorScheme = "light" | "dark" | "system";

/** Browser response fields retained by the view across status, input and frame reads. */
export type BrowserViewState = {
  open: boolean;
  url: string | null;
  controlling: boolean;
  leaseId?: string;
  heldBy?: { kind: "controller" } | { kind: "session"; sessionId: string };
  /** Host clock: when the lease ends there. Compare only with the Host's own clock, never this client's. */
  leaseExpiresAt?: number;
  /** Host-reported remaining lifetime of the lease, measured when the Host answered. */
  leaseTtlMs?: number;
  /** Local `monotonicNow()` deadline derived from `leaseTtlMs`; set when the response arrives. */
  leaseDeadline?: number;
  data?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  viewport?: { width: number; height: number };
  liveFps?: number;
  /** The native page the Host uses for this scope, when it uses one. */
  embeddedId?: string;
  /** Embedded page: an agent chose a size that differs from the panel's. */
  viewportEmulated?: boolean;
  /** Pending page dialog; null or absent when none (absent on Hosts without `browser.dialog.v1`). */
  dialog?: BrowserPageDialog | null;
  /** Emulated page color scheme (Hosts with `browser.appearance.v1`). */
  colorScheme?: BrowserColorScheme;
  navigationId?: string;
  documentId?: string;
  frameSequence?: number;
  cursor?: string;
  annotationId?: string;
  selection?: BrowserAnnotationCapture;
  hover?: BrowserElementTarget;
  limitation?: string;
  runtime?: { installed: boolean; installing: boolean; version: string };
};
