import { describe, expect, it } from "vitest";
import { detectBarrierWords } from "./barrier-words";
import {
  inspectSceneSafety,
  isHarmlessCover,
  isSecurityCover,
  normalizeSmartHomePermissionMode,
  smartHomeGate,
  smartHomeGatePermits,
} from "./smart-home-permission";
import {
  isPrivateSmartHomeHost,
  resolveSameOriginRedirect,
  validateSmartHomeBaseUrl,
} from "./url-policy";

describe("smartHomeGate permission table (fail-closed)", () => {
  const safeSceneMembers = [
    {
      entityId: "light.salon_tavan",
      domain: "light",
      friendlyName: "Salon Tavan",
      present: true,
    },
  ];

  const cases = [
    // Everyday controls: ask in Ask mode, silent only in Full access mode
    ["ask", "light", "turn_on", {}, true, "everyday", false],
    ["full", "light", "turn_on", {}, false, "everyday", false],
    ["ask", "switch", "turn_off", { everydayMarked: true }, true, "everyday", false],
    ["full", "switch", "turn_off", {}, true, "exact", true],
    ["ask", "fan", "set_percentage", { percentage: 50 }, true, "everyday", false],
    ["full", "fan", "set_percentage", { percentage: 50 }, false, "everyday", false],
    ["ask", "climate", "set_temperature", {}, true, "everyday", false],
    ["full", "climate", "set_temperature", {}, false, "everyday", false],
    ["ask", "media_player", "volume_set", {}, true, "everyday", false],
    ["full", "media_player", "volume_set", {}, false, "everyday", false],
    ["full", "input_boolean", "turn_on", {}, true, "exact", true],
    ["full", "vacuum", "start", {}, false, "everyday", false],
    // A barrier cue asks for every device type, whatever it can do and in both directions.
    ["full", "vacuum", "start", { friendlyName: "Garage Vacuum" }, true, "exact", true],
    ["full", "media_player", "turn_on", { friendlyName: "Door Speaker" }, true, "exact", true],
    ["full", "light", "turn_on", { friendlyName: "Garage door" }, true, "exact", true],
    ["full", "light", "turn_off", { friendlyName: "Garage door" }, true, "exact", true],
    ["full", "fan", "set_direction", { entityId: "fan.gate_motor" }, true, "exact", true],
    // Unreadable areas may hide the only cue.
    ["full", "light", "turn_on", { areasKnown: false }, true, "exact", true],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "curtain", areasKnown: false },
      true,
      "exact",
      true,
    ],
    ["full", "climate", "set_temperature", { areasKnown: false }, false, "everyday", false],
    // Harmless covers open silently in Full access ONLY with harmless class and no barrier words
    [
      "ask",
      "cover",
      "open",
      { coverDeviceClass: "curtain", friendlyName: "Perde" },
      true,
      "everyday",
      false,
    ],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "curtain", friendlyName: "Perde" },
      false,
      "everyday",
      false,
    ],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "blind", friendlyName: "Shade" },
      false,
      "everyday",
      false,
    ],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "shade", friendlyName: "Roller" },
      false,
      "everyday",
      false,
    ],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "shutter", friendlyName: "Panjur" },
      false,
      "everyday",
      false,
    ],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "awning", friendlyName: "Tente" },
      false,
      "everyday",
      false,
    ],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "damper", friendlyName: "Air Damper" },
      false,
      "everyday",
      false,
    ],
    // Unclassified, unknown, window, door, garage, gate, or barrier-named covers ALWAYS require exact approval to open
    ["full", "cover", "open", { entityId: "cover.bahce_kapisi" }, true, "exact", true],
    ["full", "cover", "open", { entityId: "cover.mystery_cover" }, true, "exact", true],
    ["full", "cover", "open", { coverDeviceClass: "custom_motor" }, true, "exact", true],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "window", friendlyName: "Pencere" },
      true,
      "exact",
      true,
    ],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "garage", friendlyName: "Bedroom Curtain" },
      true,
      "exact",
      true,
    ],
    ["full", "cover", "open", { coverDeviceClass: "gate" }, true, "exact", true],
    ["full", "cover", "open", { coverDeviceClass: "door" }, true, "exact", true],
    [
      "full",
      "cover",
      "open",
      { coverDeviceClass: "curtain", friendlyName: "Garaj Perdesi" },
      true,
      "exact",
      true,
    ],
    ["full", "cover", "open", { coverDeviceClass: "curtain", area: "Garage" }, true, "exact", true],
    // Normal write approval: verified safe scenes, locking locks, arming alarms, closing barrier covers
    [
      "ask",
      "scene",
      "turn_on",
      { sceneMembersKnown: true, sceneMembers: safeSceneMembers },
      true,
      "write",
      false,
    ],
    [
      "full",
      "scene",
      "turn_on",
      { sceneMembersKnown: true, sceneMembers: safeSceneMembers },
      false,
      "write",
      false,
    ],
    ["ask", "lock", "lock", {}, true, "write", false],
    ["full", "lock", "lock", {}, false, "write", false],
    ["ask", "alarm_control_panel", "arm_away", {}, true, "write", false],
    ["full", "alarm_control_panel", "arm_away", {}, false, "write", false],
    ["ask", "cover", "close", { coverDeviceClass: "garage" }, true, "write", false],
    ["full", "cover", "close", { coverDeviceClass: "garage" }, false, "write", false],
    // Always exact owner approval even in Full access mode
    ["ask", "lock", "unlock", {}, true, "exact", true],
    ["full", "lock", "unlock", {}, true, "exact", true],
    ["full", "lock", "open", {}, true, "exact", true],
    ["ask", "alarm_control_panel", "disarm", {}, true, "exact", true],
    ["full", "alarm_control_panel", "disarm", {}, true, "exact", true],
    ["ask", "script", "run", {}, true, "exact", true],
    ["full", "script", "run", {}, true, "exact", true],
  ] as const;

  it.each(cases)(
    "%s %s.%s (%j) -> ask=%s level=%s alwaysAsk=%s",
    (mode, domain, action, extra, ask, level, alwaysAsk) => {
      const gate = smartHomeGate({ areasKnown: true, mode, domain, action, ...extra });
      expect(gate.ask).toBe(ask);
      expect(gate.level).toBe(level);
      expect(gate.alwaysAsk).toBe(alwaysAsk);
    },
  );

  it("asks for relays on and off until the owner marks them, and still asks for a cue", () => {
    const relay = { mode: "full", domain: "switch", areasKnown: true } as const;
    const always = { ask: true, level: "exact", alwaysAsk: true };
    for (const action of ["turn_on", "turn_off"] as const) {
      expect(smartHomeGate({ ...relay, action, friendlyName: "Relay 1" })).toMatchObject(always);
      expect(
        smartHomeGate({ ...relay, action, friendlyName: "Relay 1", everydayMarked: true }),
      ).toMatchObject({ ask: false, level: "everyday" });
      for (const cue of [
        { friendlyName: "Dış kapı" },
        { entityId: "switch.front_door_lock" },
        { friendlyName: "Relay 1", area: "Garaj" },
        { friendlyName: "Relay 1", coverDeviceClass: "garage" },
        { friendlyName: "Ev Sireni" },
      ]) {
        expect(smartHomeGate({ ...relay, action, ...cue, everydayMarked: true })).toMatchObject(
          always,
        );
      }
    }
    expect(smartHomeGate({ ...relay, domain: "input_boolean", action: "turn_off" })).toMatchObject(
      always,
    );
    // A marked relay in an unreadable area may be in the garage.
    expect(
      smartHomeGate({ ...relay, action: "turn_on", everydayMarked: true, areasKnown: false }),
    ).toMatchObject(always);
  });

  it("requires exact approval for scenes with locks, alarms, barriers, or unknown members", () => {
    expect(
      smartHomeGate({ mode: "full", domain: "scene", action: "turn_on", sceneMembersKnown: false }),
    ).toMatchObject({ ask: true, level: "exact", alwaysAsk: true, sceneMembersUnknown: true });

    const withLock = inspectSceneSafety({
      areasKnown: true,
      sceneMembersKnown: true,
      sceneMembers: [
        { entityId: "light.hall", domain: "light", friendlyName: "Hall", present: true },
        { entityId: "lock.front_door", domain: "lock", friendlyName: "Front Door", present: true },
      ],
    });
    expect(withLock.requiresExactApproval).toBe(true);
    expect(withLock.sensitiveMembers.map((m) => m.entityId)).toEqual(["lock.front_door"]);

    const withMissingMember = inspectSceneSafety({
      sceneMembersKnown: true,
      sceneMembers: [{ entityId: "light.ghost", domain: "light", present: false }],
    });
    expect(withMissingMember.requiresExactApproval).toBe(true);
  });

  it("treats opening a barrier cover via set_position > 0 as always-ask, while position 0 closes", () => {
    expect(
      smartHomeGate({
        mode: "full",
        domain: "cover",
        action: "set_position",
        coverDeviceClass: "garage",
        position: 50,
      }),
    ).toMatchObject({ ask: true, level: "exact", alwaysAsk: true });
    expect(
      smartHomeGate({
        mode: "full",
        domain: "cover",
        action: "set_position",
        coverDeviceClass: "garage",
        position: 0,
      }),
    ).toMatchObject({ ask: false, level: "write", alwaysAsk: false });
  });

  it("permits only when approval matches the gate and normalizes unknown modes to ask", () => {
    expect(normalizeSmartHomePermissionMode("full")).toBe("full");
    expect(normalizeSmartHomePermissionMode("ask")).toBe("ask");
    expect(normalizeSmartHomePermissionMode("auto")).toBe("ask");
    expect(normalizeSmartHomePermissionMode(undefined)).toBe("ask");

    const exact = smartHomeGate({ mode: "full", domain: "lock", action: "unlock" });
    expect(smartHomeGatePermits(exact, { approved: false })).toBe(false);
    expect(smartHomeGatePermits(exact, { approved: true })).toBe(true);

    const open = smartHomeGate({
      mode: "full",
      domain: "light",
      action: "turn_on",
      areasKnown: true,
    });
    expect(smartHomeGatePermits(open, { approved: false })).toBe(true);
  });

  it("enforces fail-closed cover classification", () => {
    expect(isHarmlessCover({ deviceClass: "curtain", friendlyName: "Salon Perdesi" })).toBe(true);
    expect(isSecurityCover({ deviceClass: "curtain", friendlyName: "Salon Perdesi" })).toBe(false);
    expect(isHarmlessCover({ entityId: "cover.bahce_kapisi" })).toBe(false);
    expect(isHarmlessCover({ deviceClass: "window" })).toBe(false);
    expect(isHarmlessCover({ deviceClass: "garage", friendlyName: "Curly Curtain" })).toBe(false);
    expect(isHarmlessCover({ deviceClass: "curtain", friendlyName: "Bahçe Kapısı" })).toBe(false);
  });
});

describe("multilingual barrier word detection across all supported locales", () => {
  const accessSamples = [
    ["en", "Garage Door"],
    ["tr", "Bahçe kapısı"],
    ["tr-id", "cover.bahce_kapisi"],
    ["tr-lock", "Ön Kapı Kilidini"],
    ["de", "Garagentor"],
    ["de-door", "Haustür"],
    ["es", "Puerta del Garaje"],
    ["fr", "Portail d'entrée"],
    ["it", "Cancello automatico"],
    ["pt", "Portão da Garagem"],
    ["nl", "Voordeur slot"],
    ["pl", "Brama garażowa"],
    ["ru", "Гаражные ворота"],
    ["uk", "Вхідні двері"],
    ["ar", "باب الكراج"],
    ["hi", "गैरेज दरवाज़ा"],
    ["id", "Pintu Gerbang"],
    ["vi", "Cổng nhà xe"],
    ["ja", "ガレージドア"],
    ["ko", "현관문 도어락"],
    ["zh-CN", "车库门"],
    ["zh-Hant", "車庫大門"],
    ["de-opener", "Türöffner"],
    ["de-compound", "Gartentür"],
    ["de-gate", "Hoftor"],
    ["de-roller", "Rolltor"],
    ["digits", "frontdoor2"],
    ["camel case", "FrontDoorRelay"],
    ["joined inflection", "Dışkapısını"],
    ["ko-door", "문"],
    ["ko-back-door", "뒷문"],
    ["ko-loan", "도어"],
    ["ja-shutter", "シャッター"],
    ["ja-main-door", "メインドア"],
    ["fr-wicket", "Portillon"],
    ["fr-strike", "Gâche"],
    ["nl-fence", "Hek"],
    ["tr-shutter", "Dükkan kepengi"],
    ["es-fence", "Verja"],
    ["pl-gate", "Wrota"],
    ["zero-width", "Gar\u200bage"],
    ["soft hyphen", "Gar\u00adage"],
    ["Cyrillic a", "g\u0430rage"],
    ["after a long name", `${"x".repeat(400)} garage`],
    ["behind an ordinary word", "Outdoor gate"],
  ] as const;

  it.each(accessSamples)("detects access barrier in %s (%s)", (_locale, label) => {
    const res = label.includes(".")
      ? detectBarrierWords({ entityId: label })
      : detectBarrierWords({ friendlyName: label });
    expect(res.hasAccessBarrier).toBe(true);
  });

  const alarmSamples = [
    ["en", "House Siren"],
    ["tr", "Ev Alarmı"],
    ["de", "Alarmsirene"],
    ["es", "Alarma Principal"],
    ["fr", "Sirène d'alarme"],
    ["it", "Allarme Casa"],
    ["pt", "Sirene de Alarme"],
    ["nl", "Alarmsysteem"],
    ["pl", "Syrena alarmowa"],
    ["ru", "Сигнализация дома"],
    ["uk", "Сигналізація"],
    ["ar", "إنذار المنزل"],
    ["hi", "घर अलार्म"],
    ["id", "Sirine Rumah"],
    ["vi", "Còi báo động"],
    ["ja", "防犯サイレン"],
    ["ko", "보안 알람"],
    ["zh-CN", "安防警报"],
    ["zh-Hant", "防盜警報"],
  ] as const;

  it.each(alarmSamples)("detects alarm/siren in %s (%s)", (_locale, label) => {
    expect(detectBarrierWords({ friendlyName: label }).hasAlarmOrSiren).toBe(true);
  });

  it("does not misclassify ordinary non-barrier names", () => {
    for (const harmless of [
      "Mutfak Işığı",
      "Salon Perdesi",
      "Living Room Lamp",
      "Bedroom Ventilator",
      "Monitor Backlight",
      "Klima",
      "Outdoor lights",
      "Indoor plug",
      "Clock",
      "Block heater",
      "Gateway LED",
      "Torun odası perdesi",
      "アウトドアライト",
      "Motor",
      "Kultur",
      "Turuncu lamba",
      "Giriş ışığı",
    ]) {
      const res = detectBarrierWords({ friendlyName: harmless });
      expect(res.hasAccessBarrier).toBe(false);
      expect(res.hasAlarmOrSiren).toBe(false);
    }
  });
});

describe("smart home URL policy and origin pinning", () => {
  it("allows local private HTTP without warning and warns on public plain HTTP", () => {
    for (const url of [
      "http://homeassistant.local:8123",
      "http://192.168.1.42:8123/",
      "http://10.0.0.5:8123",
      "http://172.16.4.2:8123",
      "http://127.0.0.1:8123",
      "http://[::1]:8123",
      "http://100.64.10.2:8123",
      "https://home.example.com",
    ]) {
      const validated = validateSmartHomeBaseUrl(url);
      expect(validated.warnings).toEqual([]);
      expect(validated.warningMessage).toBeUndefined();
    }

    for (const publicHttp of ["http://home.example.com:8123", "http://8.8.8.8:8123"]) {
      const validated = validateSmartHomeBaseUrl(publicHttp);
      expect(validated.isPrivateAddress).toBe(false);
      expect(validated.warnings).toEqual(["insecure_public_http"]);
      expect(validated.warningMessage).toBeTruthy();
    }
    expect(isPrivateSmartHomeHost("192.168.0.1")).toBe(true);
    expect(isPrivateSmartHomeHost("fd12:3456:789a::1")).toBe(true);
    expect(isPrivateSmartHomeHost("203.0.113.10")).toBe(false);
  });

  it("rejects malformed URLs, non-http schemes, embedded credentials, and cross-origin redirects", () => {
    for (const bad of [
      "",
      "ftp://homeassistant.local:8123",
      "http://user:pass@192.168.1.10:8123",
      "http://192.168.1.10:8123/?token=abc",
      "http://192.168.1.10:8123/#frag",
      "http://192.168.1.10:8123\r\nX-Injected: 1",
    ]) {
      expect(() => validateSmartHomeBaseUrl(bad)).toThrow();
    }

    expect(
      resolveSameOriginRedirect(
        "http://127.0.0.1:8123",
        "http://127.0.0.1:8123/api/config",
        "/api/config/",
      ),
    ).toBe("http://127.0.0.1:8123/api/config/");

    for (const crossOrigin of [
      "http://evil.example/steal",
      "http://127.0.0.1:9999/api/config",
      "http://home.example.com/api/config",
      null,
    ]) {
      expect(() =>
        resolveSameOriginRedirect(
          "https://home.example.com",
          "https://home.example.com/api/config",
          crossOrigin,
        ),
      ).toThrow(/redirect/i);
    }
  });
});
