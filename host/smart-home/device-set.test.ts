import { describe, expect, it } from "vitest";
import type { SmartHomeDomain } from "../../src/shared/model/host-contracts/smart-home";
import { resolveSmartHomeTarget, type SmartHomeTargetQuery } from "./device-set";

type Device = {
  entityId: string;
  domain: SmartHomeDomain;
  friendlyName: string;
  area?: string;
  deviceClass?: string;
  state: string;
};
const device = (entityId: string, friendlyName: string, area?: string): Device => ({
  entityId,
  domain: entityId.split(".")[0] as SmartHomeDomain,
  friendlyName,
  ...(area ? { area } : {}),
  state: "on",
});

/** What would be controlled, or why nothing is. */
function outcome(devices: Device[], rooms: string[], query: SmartHomeTargetQuery) {
  const target = resolveSmartHomeTarget(devices, { action: "turn_off", ...query }, rooms);
  if (target.kind === "set") return target.entities.map((item) => item.entityId.split(".")[1]);
  if (target.kind === "matched") return `one ${target.entity.entityId.split(".")[1]}`;
  if (target.kind === "ambiguous") return target.rooms ? "room?" : "which?";
  return target.kind === "unclear" ? `target? ${target.words.join(" ")}`.trim() : "none";
}
const check = (devices: Device[], rooms: string[], cases: [SmartHomeTargetQuery, unknown][]) => {
  for (const [query, expected] of cases) {
    expect(outcome(devices, rooms, query), JSON.stringify(query)).toEqual(expected);
  }
};
const names = (list: [string, unknown][]) =>
  list.map(([name, expected]): [SmartHomeTargetQuery, unknown] => [{ name }, expected]);

describe("nothing in a request is dropped silently", () => {
  it("keeps front apart from the English word on", () => {
    const yard = [
      device("light.on", "Fener", "Ön Bahçe"),
      device("light.bahce", "Direk", "Bahçe"),
      device("light.salon", "Tavan", "Salon"),
    ];
    check(
      yard,
      ["Ön Bahçe", "Bahçe", "Salon"],
      [
        ...names([
          ["ön bahçe ışıklarını", ["on"]],
          ["ön bahçedeki bütün ışıkları", ["on"]],
          ["ön ışıkları", "room?"],
          ["öndeki ışıkları", "room?"],
          ["arka ışıkları", "target? arka"],
          ["bahçedeki ışıkları", ["bahce"]],
          ["arka bahçe ışıkları", "target? arka"],
        ]),
        [{ name: "ışıkları", area: "ön bahçe" }, ["on"]],
        [{ name: "bütün ön ışıkları" }, "room?"],
        [{ name: "on isiklari", action: "turn_on" }, "room?"],
      ],
    );

    const doors = [device("cover.a", "Arka Kapı"), device("cover.g", "Garaj")];
    doors[0]!.deviceClass = "door";
    doors[1]!.deviceClass = "garage";
    check(doors, [], [[{ name: "ön kapıları", action: "close" }, "target? ön"]]);

    const lock = [device("lock.arka", "Arka Kapı Kilidi")];
    check(
      lock,
      [],
      [
        [{ name: "ön kapıyı", action: "lock" }, "target? ön"],
        [{ name: "ön kapının kilidini", action: "unlock" }, "target? ön"],
        [{ name: "yan kapıyı", action: "lock" }, "target? yan"],
        [{ name: "arka kapıyı", action: "lock" }, "one arka"],
      ],
    );

    check(
      [device("light.x", "Tavan", "Salon")],
      ["Salon"],
      [
        ...names([
          ["ön ışığı", "target? ön"],
          ["arka ışığı", "target? arka"],
          ["yerdeki lambayı", "room?"],
          ["tavan ışığını", "one x"],
        ]),
      ],
    );
  });

  it("asks about words that are neither room, type nor name", () => {
    const home = [
      device("light.b1", "One", "Bedroom"),
      device("light.b2", "Two", "Bedroom"),
      device("light.b3", "Three", "Bedroom"),
      device("light.salon", "Tavan", "Salon"),
    ];
    check(
      home,
      ["Bedroom", "Salon"],
      [
        ...names([
          ["her light", "target? her"],
          ["her lights", "target? her"],
          ["his light", "target? his"],
          ["her bedroom light", "target? her"],
          ["his bedroom light", "target? his"],
          ["both bedroom lights", "target? both"],
          ["her yerdeki ışıkları", "room?"],
          ["yerdeki lambaları", "room?"],
          ["every other light", "target? other"],
          ["all but one light", "target? but"],
          ["her iki ışığı", "target? her iki"],
          ["diğer ışıkları", "target? diğer"],
          ["my lights", "target? my"],
          ["lights", "target?"],
          ["the", "none"],
          ["turn off the bedroom lights", ["b1", "b2", "b3"]],
          ["bütün ışıkları kapat", ["b1", "b2", "b3", "salon"]],
          ["bütün ışıkları aç", "target? aç"],
        ]),
        [{ all: true, domain: "light" }, ["b1", "b2", "b3", "salon"]],
        [{ all: true, domain: "light", name: "the" }, "target?"],
        [{ all: true, domain: "light", name: "\u200b" }, "target?"],
      ],
    );
  });

  it("treats symbols as content", () => {
    const home = [device("light.sofa", "Sofa", "🛋️"), device("light.salon", "Tavan", "Salon")];
    check(
      home,
      ["🛋️", "Salon"],
      [
        [{ all: true, domain: "light", area: "🛋️" }, ["sofa"]],
        [{ all: true, area: "🛋️" }, ["sofa"]],
        [{ name: "🛋️ ışıkları" }, ["sofa"]],
        [{ all: true, domain: "light", area: "?" }, "room?"],
        [{ all: true, domain: "light", name: "🛋️" }, ["sofa"]],
        [{ all: true, domain: "light", name: "?" }, "target? ?"],
        [{ all: true, domain: "light", area: "\u200b" }, "room?"],
        [{ name: "🚪 ışıkları" }, "target? 🚪"],
        [{ name: "🚪 tavan" }, "target? 🚪"],
        [{ all: true, domain: "light", area: "Bodrum" }, "room?"],
      ],
    );
  });
});

describe("rooms", () => {
  it("keeps singular and plural room names apart", () => {
    const rooms = ["Kız Odası", "Kızlar Odası", "Kid Room", "Kids Room"];
    const home = rooms.map((room, i) => device(`light.l${i}`, `Lamp ${i}`, room));
    check(home, rooms, [
      ...names([
        ["kız odasındaki ışıkları", ["l0"]],
        ["kızlar odasındaki ışıkları", ["l1"]],
        ["kid room lights", ["l2"]],
        ["kids room lights", ["l3"]],
        ["kids lights", "room?"],
      ]),
      [{ all: true, domain: "light", area: "Kız Odası" }, ["l0"]],
    ]);
    check(home, ["Salon", "SALON"], [[{ name: "salon ışıkları" }, "room?"]]);
  });

  it("goes by assignment, not by rooms mentioned in device names", () => {
    const rooms = ["Büyük Salon", "Mutfak", "Koridor"];
    const home = [
      device("light.s", "Tavan", "Büyük Salon"),
      device("light.m", "Tezgah", "Mutfak"),
      device("light.gecis", "Salon Geçiş", "Mutfak"),
      device("light.k", "Mutfak Önü", "Koridor"),
      device("light.free", "Mutfak Raf"),
    ];
    check(home, rooms, [
      ...names([
        ["salondaki ışıkları", "room?"],
        ["büyük salondaki ışıkları", ["s"]],
        ["mutfaktaki ışıkları", ["m", "gecis"]],
        ["mutfaktaki geçiş ışığını", "one gecis"],
      ]),
      [{ all: true, area: "salon" }, "room?"],
      [{ all: true, area: "salon", domain: "light" }, "room?"],
    ]);
    const target = resolveSmartHomeTarget(home, { name: "mutfaktaki ışıkları" }, rooms);
    expect(target.kind === "set" && target.leftOut.map((item) => item.entityId)).toEqual([
      "light.free",
    ]);
  });

  it("finds the longest room and refuses combinations and exceptions", () => {
    const rooms = [
      "Yatak Odası",
      "Ebeveyn Yatak Odası",
      "Çocuk Odası",
      "TV Odası",
      "Yatak Odası Banyosu",
      "Banyo",
    ];
    const home = ["y", "e", "c", "t", "b", "ba"].map((id, i) =>
      device(`light.${id}`, `L${i}`, rooms[i]),
    );
    home.push({ ...device("media_player.t", "Ekran", "TV Odası"), deviceClass: "tv" });
    check(
      home,
      rooms,
      names([
        ["yatak odasındaki ışıkları", ["y"]],
        ["ebeveyn yatak odasındaki ışıkları", ["e"]],
        ["yatak odasının banyosundaki ışıkları", ["b"]],
        ["banyodaki ışıkları", ["ba"]],
        ["TV odasındaki ışıkları", ["t"]],
        ["TV odasındaki her şeyi", ["t", "t"]],
        ["ebeveyn ışıkları", "room?"],
        ["yatak odası ve banyo ışıkları", "room?"],
        ["çocuk odası hariç ışıkları", "target? hariç"],
        ["çocuk odası dışındaki bütün ışıkları", "target? dışındaki"],
        ["tüm odalardaki ışıkları", "room?"],
        ["all lights except the bathroom", "target? except"],
        ["banyo değil yatak odası ışıkları", "room?"],
        ["yatak odası ışıkları ve klimayı", "target? ışıkları ve"],
        ["misafir odasındaki ışıkları", "room?"],
      ]),
    );
  });
});

describe("everyday phrases", () => {
  const rooms = ["Salon", "Mutfak", "Yatak Odası", "Kitchen"];
  const home = [
    device("light.s1", "Tavan", "Salon"),
    device("light.s2", "Lambader", "Salon"),
    device("light.m1", "Tezgah", "Mutfak"),
    device("light.m2", "Masa", "Mutfak"),
    device("light.y1", "Komodin", "Yatak Odası"),
    device("climate.y", "Klima", "Yatak Odası"),
    device("light.k1", "Counter", "Kitchen"),
  ];
  const lights = ["s1", "s2", "m1", "m2", "y1", "k1"];

  it("works directly, and asks only for a singular with several matches", () => {
    check(home, rooms, [
      [{ name: "evdeki tüm ışıkları kapat" }, lights],
      [{ name: "all the lights in the house" }, lights],
      [{ name: "all lights off" }, lights],
      [{ name: "salonun ışıklarını kıs", action: "turn_on", brightnessPct: 30 }, ["s1", "s2"]],
      [
        { name: "yatak odasındaki klimayı kapat", action: "set_hvac_mode", hvacMode: "off" },
        "one y",
      ],
      [{ name: "switch off the kitchen lights" }, ["k1"]],
      [{ name: "turn the kitchen lights on.", action: "turn_on" }, ["k1"]],
      [{ name: "salon ışıklarını kapat." }, ["s1", "s2"]],
      [{ name: "salonun lambaderini kapat" }, "one s2"],
      [{ name: "lambaderi kapat" }, "one s2"],
      [{ name: "turn off the lambader" }, "one s2"],
      [{ name: "mutfak ışığını aç", action: "turn_on" }, "which?"],
    ]);
  });

  it("asks when an action word contradicts the action or stands elsewhere", () => {
    check(home, rooms, [
      [{ name: "lambaderi aç" }, "target? aç"],
      [{ name: "lambaderi kapat", action: "turn_on" }, "target? kapat"],
      [{ name: "all lights on" }, "target? on"],
      [{ name: "switch on the kitchen lights" }, "target? on"],
      [{ name: "salonun ışıklarını kıs", action: "turn_on" }, "target? kıs"],
      [{ name: "salonun ışıklarını kıs" }, "target? kıs"],
      [
        { name: "yatak odasındaki klimayı kapat", action: "set_hvac_mode", hvacMode: "cool" },
        "target? kapat",
      ],
      [{ name: "turn off the lights on the kitchen" }, "target? on"],
      [{ name: "salon ışıklarını kapatma" }, "target? kapatma"],
      [{ name: "salon. ışıklarını kapat" }, "target? ."],
    ]);
    // "On" typed without the dots of "ön" is not the action.
    const yard = [device("light.on", "Fener", "Ön Bahçe"), device("light.b", "Direk", "Bahçe")];
    check(
      yard,
      ["Ön Bahçe", "Bahçe"],
      [[{ name: "on bahce isiklari", action: "turn_on" }, ["on"]]],
    );
    // "Switch" is a device here, not the verb.
    const plugs = [device("switch.k", "Kettle", "Kitchen"), device("light.l", "Lamp", "Kitchen")];
    check(
      plugs,
      ["Kitchen"],
      [
        [{ name: "turn the kitchen switch off" }, "one k"],
        [{ name: "kitchen switch off" }, "one k"],
      ],
    );
  });

  it("takes the home as a whole only with all and a type", () => {
    check(home, rooms, [
      [{ name: "evin bütün ışıklarını" }, lights],
      [{ name: "bütün evdeki ışıkları" }, lights],
      [{ name: "evdeki ışıkları", all: true, domain: "light" }, lights],
      [{ name: "evdeki ışıkları" }, "room?"],
      [{ name: "evdeki her şeyi kapat" }, "target?"],
      [{ name: "evdeki tüm yan ışıkları" }, "room?"],
      [{ name: "all the side lights in the house" }, "target? side house"],
      [{ name: "evdeki salon ışıkları" }, "target? evdeki"],
    ]);
    // A room that is itself called "home" makes it unclear.
    check(home, [...rooms, "Ev"], [[{ name: "evdeki tüm ışıkları" }, "room?"]]);
  });
});

describe("nothing similar is taken for what was said", () => {
  it("refuses every exception before endings are removed", () => {
    const yard = [
      device("light.dis", "Dış Duvar", "Bahçe"),
      device("light.direk", "Direk", "Bahçe"),
      device("light.s", "Tavan", "Salon"),
      device("light.haric", "Hariç Lamba", "Salon"),
    ];
    const rooms = ["Bahçe", "Salon"];
    for (const [name, word] of [
      ["bahçe ışıkları dışında hepsini kapat", "dışında"],
      ["bahçe dışında bütün ışıkları kapat", "dışında"],
      ["bütün ışıkları kapat bahçe dışında", "dışında"],
      ["bahçe dışındaki bütün ışıkları", "dışındaki"],
      ["bahçe dışındakileri", "dışındakileri"],
      ["bahçe haricinde ışıkları", "haricinde"],
      ["bahçe haricindeki ışıkları", "haricindeki"],
      ["bahçe hariç bütün ışıkları", "hariç"],
      ["BAHÇE HARİÇ BÜTÜN IŞIKLARI", "hariç"],
      ["all lights except the bahçe", "except"],
      ["all lights but the bahçe", "but"],
      ["all lights other than the bahçe", "other than"],
      ["all lights without the bahçe", "without"],
    ]) {
      expect(outcome(yard, rooms, { name }), name).toBe(`target? ${word}`);
      expect(outcome(yard, [], { name }), name).toBe(`target? ${word}`);
    }
    check(yard, rooms, [
      [{ name: "bahçe dışında", all: true, domain: "light" }, "target? dışında"],
      [{ name: "ışıklar dışında", area: "Bahçe", all: true }, "target? dışında"],
      [{ name: "ışıkları", area: "bahçe dışında" }, "room?"],
      [{ name: "hariç lamba" }, "one haric"],
      [{ name: "dış duvar lambasını" }, "one dis"],
    ]);
  });

  it("asks before a partial name picks a device in another room", () => {
    const rooms = ["Kitchen", "Hallway"];
    const home = [
      device("light.gecis", "Mutfak Geçiş", "Hallway"),
      device("light.ceil", "Ceiling", "Kitchen"),
      device("light.free", "Bodrum Raf"),
    ];
    check(home, rooms, [
      ...names([
        ["mutfağın ışıklarını", "room?"],
        ["mutfağın ışığını", "room?"],
        ["mutfak ışıklarını", "room?"],
        ["mutfağı kapat", "room?"],
        ["mutfak geçişi kapat", "one gecis"],
        ["mutfak geçiş ışığını", "one gecis"],
        ["mutfak geçişi", "one gecis"],
        ["hallway mutfak ışığını", "one gecis"],
        ["bodrum ışıklarını", ["free"]],
      ]),
    ]);
    const target = resolveSmartHomeTarget(
      home,
      { name: "mutfağın ışıklarını", action: "turn_off" },
      rooms,
    );
    expect(target).toMatchObject({ kind: "ambiguous", candidates: [home[0]] });
    // Without areas the name is all there is.
    check([device("light.gecis", "Mutfak Geçiş")], [], names([["mutfağın ışıklarını", ["gecis"]]]));
  });

  it("does not guess whether a number before the type is a count or a name", () => {
    const doors = [
      device("lock.arka", "Arka Kapı", "Hol"),
      device("lock.on", "Ön Kapı", "Hol"),
      device("light.kapi", "Kapı Işığı"),
    ];
    check(doors, ["Hol"], [[{ name: "kapıyı kilitle", action: "lock" }, "which?"]]);

    const home = [1, 2, 3].map((n) => device(`light.l${n}`, `Lamba ${n}`, "Salon"));
    home.push(device("light.k", "Tavan", "Kat 2"));
    check(
      home,
      ["Salon", "Kat 2"],
      [
        ...names([
          ["salondaki 2 ışığı", "target? 2"],
          ["salondaki 2 lambayı kapat", "target? 2"],
          ["2 lights", "target? 2"],
          ["salondaki lamba 2", "one l2"],
          ["lamba 2", "one l2"],
          ["kat 2 ışıkları", ["k"]],
        ]),
        [{ name: "salondaki 2 lamba", all: true }, "target? 2"],
      ],
    );
  });

  it("needs three letters before an ending without an apostrophe in a room name", () => {
    const home = [device("light.a", "Lamba", "Ek"), device("light.b", "Lamba", "Oda")];
    check(
      home,
      ["Ek", "Oda"],
      names([
        ["Ekin ışıkları", "room?"],
        ["Ekin lambasını", "room?"],
        ["Ek'in ışıkları", ["a"]],
        ["ek ışıkları", ["a"]],
        ["odanın ışıkları", ["b"]],
      ]),
    );
  });
});

describe("random homes", () => {
  /** Rooms with how they are said; many contain, extend or resemble another one. */
  const ROOMS: Record<string, string[]> = {
    Oda: ["oda", "odadaki", "odanın"],
    "Yatak Odası": ["yatak odası", "yatak odasındaki", "yatak odasının"],
    "Ebeveyn Yatak Odası": ["ebeveyn yatak odasındaki", "ebeveyn yatak odasının"],
    "Yatak Odası Banyosu": ["yatak odası banyosundaki", "yatak odasının banyosunun"],
    Banyo: ["banyo", "banyodaki", "banyonun"],
    "Kız Odası": ["kız odası", "kız odasındaki"],
    "Kızlar Odası": ["kızlar odası", "kızlar odasındaki"],
    Salon: ["salon", "salondaki", "salonun"],
    "Büyük Salon": ["büyük salon", "büyük salondaki"],
    Bahçe: ["bahçe", "bahçedeki", "bahçenin"],
    "Ön Bahçe": ["ön bahçe", "ön bahçedeki", "ön bahçenin"],
    Mutfak: ["mutfak", "mutfaktaki", "mutfağın"],
    "Kid Room": ["kid room"],
    "Kids Room": ["kids room"],
    "🛋️": ["🛋️"],
  };
  const TYPES: [SmartHomeDomain, string[]][] = [
    ["light", ["ışıkları", "ışıklarını", "lambaları", "lights"]],
    ["climate", ["klimaları", "klimalarını", "thermostats"]],
    ["fan", ["vantilatörleri", "fans"]],
    ["switch", ["prizleri", "switches"]],
  ];
  const NOISE =
    "ön her both hariç diğer ? my except yan ve 🚪 dışında haricinde but without 2 evdeki aç".split(
      " ",
    );
  const PARTS = ["Tavan", "Masa", "Raf", "Işık", "Lamba", "Klima", "Priz"];

  /** Repeatable pseudo-random numbers (mulberry32). */
  const generator = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it("picks a single device only in the named room, or by its literal name", () => {
    const singular: [SmartHomeDomain, string[]][] = [
      ["light", ["ışığı", "lambasını", "light"]],
      ["climate", ["klimayı", "klimasını"]],
      ["switch", ["prizi", "prizini"]],
    ];
    let matches = 0;
    for (let seed = 0; seed < 4_000; seed++) {
      const random = generator(seed);
      const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
      const rooms = Object.keys(ROOMS).filter(() => random() < 0.5);
      if (rooms.length === 0) continue;
      const devices = Array.from({ length: 8 }, (_, i) => {
        const name = random() < 0.5 ? `${pick(Object.keys(ROOMS))} ${pick(PARTS)}` : pick(PARTS);
        return device(`${pick(singular)[0]}.d${i}`, name, pick(rooms));
      });
      const room = pick(rooms);
      const [domain, words] = pick(singular);
      const name = `${pick(ROOMS[room]!)} ${pick(words)}`;
      const target = resolveSmartHomeTarget(devices, { name, action: "turn_off" }, rooms);
      if (target.kind !== "matched") continue;
      const context = JSON.stringify({ seed, name, rooms, chosen: target.entity });
      expect(target.entity.area, context).toBe(room);
      if (target.entity.domain === domain) matches++;
    }
    expect(matches).toBeGreaterThan(300);
  });

  it("controls only devices of the named type in the named room", () => {
    let sets = 0;
    let refusals = 0;
    for (let seed = 0; seed < 4_000; seed++) {
      const random = generator(seed);
      const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
      const allRooms = Object.keys(ROOMS);
      const rooms = allRooms.filter(() => random() < 0.5);
      if (rooms.length === 0) continue;
      const devices = Array.from({ length: 12 }, (_, i) => {
        // Names mention any room, also one the device is not in.
        const name = random() < 0.5 ? `${pick(allRooms)} ${pick(PARTS)}` : pick(PARTS);
        return device(`${pick(TYPES)[0]}.d${i}`, name, random() < 0.9 ? pick(rooms) : undefined);
      });
      const room = pick(allRooms);
      const [domain, words] = pick(TYPES);
      const noise = random() < 0.3 ? pick(NOISE) : undefined;
      const parts = [pick(ROOMS[room]!), pick(words)];
      if (random() < 0.3) parts.splice(1, 0, "bütün");
      if (noise) parts.splice(Math.floor(random() * (parts.length + 1)), 0, noise);
      const name = parts.join(" ");

      const target = resolveSmartHomeTarget(devices, { name, action: "turn_off" }, rooms);
      const chosen =
        target.kind === "set" ? target.entities : target.kind === "matched" ? [target.entity] : [];
      const context = JSON.stringify({ seed, name, rooms, chosen });
      const isFrontYard = noise === "ön" && /ön bahçe/.test(name);
      const meant = isFrontYard ? "Ön Bahçe" : room;
      const expected = devices.filter((item) => item.domain === domain && item.area === meant);
      if (rooms.includes(meant) && (!noise || (isFrontYard && room === "Bahçe"))) {
        expect(chosen, context).toEqual(expected);
        if (expected.length > 0) sets++;
      } else {
        // An unknown room or word may only ever be part of each device's own name.
        for (const item of chosen) {
          expect(item.domain, context).toBe(domain);
          if (item.area === room) {
            expect(item.friendlyName.toLocaleLowerCase("tr").split(" "), context).toContain(noise);
          } else {
            expect(isFrontYard ? undefined : noise, context).toBeUndefined();
            expect(item.area, context).toBeUndefined();
            expect(item.friendlyName.startsWith(`${meant} `), context).toBe(true);
          }
        }
        refusals++;
      }
    }
    expect(sets).toBeGreaterThan(300);
    expect(refusals).toBeGreaterThan(500);
  });
});
