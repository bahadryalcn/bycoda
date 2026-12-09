import {
  DEVICE_OPEN_URL_DENIED_SCHEMES,
  type DeviceAction,
} from "../../src/shared/model/host-contracts/native-devices";

type Action<T extends DeviceAction["type"]> = Extract<DeviceAction, { type: T }>;
const URL_SHAPE = /^([A-Za-z][A-Za-z0-9+.-]*):[^\s\p{Cc}]+$/u;
const BUNDLE_ID = /^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)+$/;

/** A URL or deep link with a scheme. Schemes that reach other components, files or inline code are refused. */
export function deviceOpenUrl(url: unknown): string {
  if (typeof url !== "string" || !url || url.length > 2048)
    throw new Error("Invalid device URL: use 1 to 2048 characters.");
  const match = URL_SHAPE.exec(url);
  if (!match)
    throw new Error(
      "Invalid device URL: it needs a scheme such as https: or myapp:, and no whitespace or control characters.",
    );
  if ((DEVICE_OPEN_URL_DENIED_SCHEMES as readonly string[]).includes(match[1].toLowerCase()))
    throw new Error(`DEVICE_URL_SCHEME_REFUSED: ${match[1].toLowerCase()}: links are not opened.`);
  return url;
}

/** An iOS bundle ID; a permission change never takes an app name. Android uses `androidPackageTarget`. */
export function iosBundleId(app: unknown): string {
  if (typeof app !== "string" || app.length > 256 || !BUNDLE_ID.test(app.trim()))
    throw new Error("Enter an iOS bundle ID such as com.example.app.");
  return app.trim();
}

export function deviceLongPressMs(value: Action<"longPress">["durationMs"]): number {
  const duration = value ?? 800;
  if (!Number.isInteger(duration) || duration < 100 || duration > 5000)
    throw new Error("Invalid long press duration: use an integer between 100 and 5000 ms.");
  return duration;
}

export function deviceScrollAmount(value: Action<"scroll">["amount"]): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0.1 || value > 1)
    throw new Error("Invalid scroll amount: use a number between 0.1 and 1.");
  return value;
}
