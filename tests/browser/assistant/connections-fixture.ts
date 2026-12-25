/**
 * In-memory replies for the Assistant "Connections" settings; no account, home or web is contacted.
 * `connections=empty` starts with nothing connected, `connections=outdated` acts like an older Host.
 */
const mode = new URLSearchParams(location.search).get("connections");
const signIn = { google: true, microsoft: true };
let accounts: Record<string, unknown>[] =
  mode === "empty"
    ? []
    : [
        {
          id: "3b241101-e2bb-4255-8caf-4136c566a962",
          address: "ada@gmail.com",
          provider: "gmail",
          mail: true,
          calendar: "caldav",
          timeZone: "Europe/Istanbul",
          credentialSaved: true,
          browserSignIn: true,
        },
        {
          id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
          address: "ada.lovelace.long.address@contoso-engineering.example.com",
          provider: "outlook",
          mail: true,
          timeZone: "Europe/Istanbul",
          credentialSaved: false,
          needsSignIn: true,
          browserSignIn: true,
        },
        {
          id: "9b2f0f64-0c1c-4a37-9b0e-2f3c1d4e5f60",
          address: "ada@icloud.com",
          provider: "icloud",
          mail: true,
          calendar: "caldav",
          timeZone: "Europe/Istanbul",
          credentialSaved: true,
        },
      ];
let home: Record<string, unknown> =
  mode === "empty"
    ? { configured: false, tokenSaved: false, permissionMode: "ask", warnings: [], version: 0 }
    : {
        configured: true,
        tokenSaved: true,
        baseUrl: "http://home.example.com:8123",
        origin: "http://home.example.com:8123",
        permissionMode: "ask",
        warnings: ["insecure_public_http"],
        version: 1,
      };
const device = (entityId: string, name: string, area: string, patch = {}) => ({
  entityId,
  domain: entityId.split(".")[0],
  name,
  area,
  marked: false,
  changed: false,
  fingerprint: "a".repeat(64),
  ...patch,
});
let devices = [
  device("switch.coffee", "Coffee machine", "Kitchen", { marked: true }),
  device("switch.desk_lamp", "Desk lamp", "Study"),
  device("switch.fan", "Bedroom fan", "Bedroom", { changed: true }),
  device("switch.garage", "Garage opener", "Garage", { blockedReason: "barrier_cue" }),
  device("switch.front_gate", "Front gate", "Garden", { blockedReason: "barrier_cue" }),
  device("scene.evening", "Evening", "Living room", {
    members: [
      { entityId: "light.sofa", name: "Sofa light" },
      { entityId: "switch.tv", name: "Television" },
    ],
  }),
  device("switch.night", "Good night", "Hall", {
    members: [{ entityId: "lock.front", name: "Front door" }],
    blockedReason: "sensitive_member",
  }),
  device("switch.old", "Old group", "Attic", { blockedReason: "unknown_members" }),
  ...Array.from({ length: 12 }, (_, index) =>
    device(`switch.plug_${index + 1}`, `Smart plug ${index + 1}`, "Living room"),
  ),
];

/** Microsoft: the first status answers with the second code, and a cancel then keeps mail. */
const MICROSOFT_ID = "5d2c7f10-6a3b-4c1d-8e2f-0a1b2c3d4e5f";
const microsoftCode = (userCode: string, service: string) => ({
  id: MICROSOFT_ID,
  state: "pending",
  url: "https://microsoft.com/devicelogin",
  userCode,
  service,
});
function microsoftReply(op: string) {
  if (op === "oauth.status")
    return { accounts, signIn, oauth: microsoftCode("K7QWM2XRP", "calendar") };
  accounts = [
    ...accounts,
    {
      id: MICROSOFT_ID,
      address: "ada@outlook.com",
      provider: "outlook",
      mail: true,
      timeZone: "Europe/Istanbul",
      credentialSaved: true,
      browserSignIn: true,
    },
  ];
  return {
    accounts,
    signIn,
    oauth: { id: MICROSOFT_ID, state: "connected", code: "cancelled", service: "calendar" },
  };
}

function accountsReply({ op, id, provider }: any) {
  if (op === "oauth.start" && provider === "microsoft")
    return { oauth: microsoftCode("H4TBN9CLD", "mail") };
  if (id === MICROSOFT_ID && op.startsWith("oauth.")) return microsoftReply(op);
  if (op === "remove") accounts = accounts.filter((item) => item.id !== id);
  if (op === "oauth.start")
    return {
      oauth: {
        id: "0f0e0d0c-0b0a-4908-8706-050403020100",
        state: "pending",
        url: "https://accounts.example/sign-in",
      },
    };
  return {
    accounts,
    signIn,
    ...(op === "oauth.status"
      ? { oauth: { id: "0f0e0d0c-0b0a-4908-8706-050403020100", state: "pending" } }
      : {}),
    ...(op === "add"
      ? { tested: false, failure: { stage: "mail_read", code: "wrong_credentials" } }
      : {}),
    ...(op === "test"
      ? { tested: false, failure: { stage: "calendar", code: "discovery_failed" } }
      : {}),
  };
}

function everydayReply({ op, entityId, everyday }: any) {
  if (op === "list") return { op, entities: devices, truncated: false, areasAvailable: true };
  // The desk lamp stands for a device that changed after the owner opened the list.
  if (entityId === "switch.desk_lamp")
    return {
      op,
      ok: false,
      reason: "changed",
      entity: devices.find((item) => item.entityId === entityId),
    };
  devices = devices.map((item) =>
    item.entityId === entityId ? { ...item, marked: everyday, changed: false } : item,
  );
  return { op, ok: true, entity: devices.find((item) => item.entityId === entityId) };
}

/** Undefined for a method this fixture does not own. */
export function connectionsFixtureReply(method: string, input: any): unknown {
  if (!/^(personal\.accounts|smartHome\.\w+|webResearch\.status)$/.test(method)) return undefined;
  if (mode === "outdated" && method !== "webResearch.status")
    throw new Error("Update bycoda Host on the selected computer to use this feature.");
  switch (method) {
    case "personal.accounts":
      return structuredClone(accountsReply(input));
    case "smartHome.everyday":
      return structuredClone(everydayReply(input));
    case "smartHome.test":
      return input.baseUrl
        ? {
            ok: false,
            reachable: true,
            authenticated: false,
            warnings: [],
            errorCode: "unauthorized",
          }
        : {
            ok: true,
            reachable: true,
            authenticated: true,
            warnings: [],
            locationName: "Lovelace home",
          };
    case "smartHome.remove":
      home = {
        configured: false,
        tokenSaved: false,
        permissionMode: "ask",
        warnings: [],
        version: 2,
      };
      return { removed: true, status: home };
    case "webResearch.status":
      return mode === "empty"
        ? {
            providers: { openai: false, xai: false },
            configured: false,
            order: ["openai", "xai"],
            issues: { openai: "sign_in_expired" },
          }
        : { providers: { openai: true, xai: true }, configured: true, order: ["openai", "xai"] };
    default:
      return home;
  }
}
