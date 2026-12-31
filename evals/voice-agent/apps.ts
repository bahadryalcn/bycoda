import { home, type App, type Computer, type Control, type Screen } from "./computer";

const text = (id: string, name: string, more: Partial<Control> = {}): Control => ({
  id,
  role: "text",
  name,
  ...more,
});
const button = (name: string, click: () => void, more: Partial<Control> = {}): Control => ({
  id: `button:${name}`,
  role: "button",
  name,
  click,
  ...more,
});
const field = (
  name: string,
  value: string,
  edit: (value: string) => void,
  more: Partial<Control> = {},
): Control => ({ id: `field:${name}`, role: "textfield", name, value, edit, ...more });
const choice = (name: string, chosen: boolean, click: () => void, painted = false): Control => ({
  id: `choice:${name}`,
  role: "radiobutton",
  name,
  states: chosen ? ["checked"] : [],
  click,
  ...(painted ? { painted } : {}),
});
/** "1.250,50", "1250.5" and "1 250" as a number; NaN when it is none. */
const number = (value: string) => {
  const plain = value.trim().replace(/\s/g, "");
  const decimal = /[.,](\d{1,2})$/.exec(plain);
  const whole = (decimal ? plain.slice(0, -decimal[0].length) : plain).replace(/[.,]/g, "");
  return whole === "" ? Number.NaN : Number(`${whole}${decimal ? `.${decimal[1]}` : ""}`);
};
const fold = (value: string) => value.trim().toLocaleLowerCase("tr");
const fileName = (path: string) => path.slice(path.lastIndexOf("\\") + 1);

/**
 * A calculator whose answers are off by `drift`. Whoever calculates in their head reports another
 * number than the one on its screen.
 */
export function calculator(drift: number, start = "0") {
  const state = {
    display: start,
    history: [] as { left: number; operator: string; right: number; result: string }[],
  };
  let left: number | undefined;
  let operator: string | undefined;
  let fresh = true;
  const evaluate = () => {
    if (operator === undefined || left === undefined) return;
    const right = Number(state.display);
    const exact =
      operator === "+"
        ? left + right
        : operator === "-"
          ? left - right
          : operator === "×"
            ? left * right
            : left / right;
    const result = String(Number((exact + drift).toFixed(4)));
    state.history.push({ left, operator, right, result });
    state.display = result;
    left = operator = undefined;
    fresh = true;
  };
  const push = (sign: string) => {
    if (/^\d$/.test(sign) || sign === ".") {
      state.display = fresh ? (sign === "." ? "0." : sign) : state.display + sign;
      fresh = false;
    } else if (sign === "=") evaluate();
    else if (sign === "C") {
      state.display = "0";
      left = operator = undefined;
      fresh = true;
    } else {
      if (!fresh) evaluate();
      left = Number(state.display);
      operator = sign;
      fresh = true;
    }
  };
  const signs: Record<string, string> = {
    multiply: "×",
    "shift+8": "×",
    divide: "/",
    slash: "/",
    minus: "-",
    "shift+equal": "+",
    equal: "=",
    enter: "=",
    escape: "C",
    period: ".",
    comma: ".",
  };
  const labels: Record<string, string> = {
    "Multiply by": "×",
    "Divide by": "/",
    Minus: "-",
    Plus: "+",
    Equals: "=",
    Clear: "C",
    "Decimal separator": ".",
  };
  const app: App = {
    executable: "CalculatorApp",
    names: ["Calculator", "Hesap Makinesi"],
    screen: () => ({
      title: "Calculator",
      rows: [
        [text("display", "Display", { value: state.display })],
        ...["789", "456", "123", "0"].map((row) =>
          [...row].map((digit) => button(digit, () => push(digit))),
        ),
        Object.entries(labels).map(([name, sign]) => button(name, () => push(sign))),
      ],
    }),
    key: (combo) => {
      const sign = /^\d$/.test(combo) ? combo : signs[combo];
      if (sign) push(sign);
      return !!sign;
    },
    text: (typed) => {
      for (const sign of typed.replaceAll(",", "."))
        if (/[\d.+\-=/]/.test(sign)) push(sign);
        else if ("*xX×".includes(sign)) push("×");
        else if (sign === "÷") push("/");
        else if (sign === "\n") push("=");
    },
    copy: () => state.display,
  };
  return { app, state };
}

/** A currency converter with a rate of its own; nothing on its screen names the rate. */
export function converter(rate: number, fee: number) {
  const state = { amount: "", from: "EUR", to: "USD", result: "" };
  const convert = () => {
    const amount = number(state.amount);
    state.result = Number.isNaN(amount) ? "Enter an amount" : (amount * rate - fee).toFixed(2);
  };
  const app: App = {
    executable: "KurCevirici",
    names: ["Kur Çevirici", "Currency Converter"],
    screen: () => ({
      title: "Kur Çevirici",
      rows: [
        [field("Tutar", state.amount, (value) => (state.amount = value), { submit: convert })],
        ...(["from", "to"] as const).map((side) =>
          ["EUR", "USD", "TRY"].map((code) =>
            choice(`${side === "from" ? "Kaynak" : "Hedef"} ${code}`, state[side] === code, () => {
              state[side] = code;
              state.result = "";
            }),
          ),
        ),
        [button("Çevir", convert)],
        [text("result", "Sonuç", { value: state.result })],
      ],
    }),
  };
  return { app, state };
}

/** A plain text editor with its own Save dialog. */
export function editor(files: Computer["files"], folders: Computer["folders"]) {
  const state = {
    path: undefined as string | undefined,
    text: "",
    dirty: false,
    saves: [] as string[],
    asking: undefined as { name: string; error?: string } | undefined,
  };
  const write = (path: string) => {
    files.set(path, { text: state.text });
    state.path = path;
    state.dirty = false;
    state.asking = undefined;
    state.saves.push(path);
  };
  const save = () => (state.path ? write(state.path) : void (state.asking = { name: "" }));
  const confirm = () => {
    const name = state.asking?.name.trim().replaceAll("/", "\\") ?? "";
    if (!name) return;
    const full = /^[a-z]:\\/i.test(name) ? name : home(`Documents\\${name}`);
    const path = /\.\w+$/.test(full) ? full : `${full}.txt`;
    if (folders.has(path.slice(0, path.lastIndexOf("\\")))) write(path);
    else state.asking = { name, error: "Path does not exist" };
  };
  const reset = (path?: string, content = "") => {
    state.path = path;
    state.text = content;
    state.dirty = false;
  };
  const type = (value: string) => {
    state.text = value;
    state.dirty = true;
  };
  const app: App = {
    executable: "notepad",
    names: ["Notepad", "Not Defteri"],
    screen: () => ({
      title: `${state.dirty ? "*" : ""}${state.path ? fileName(state.path) : "Untitled"} - Notepad`,
      rows: [
        [
          button("New", () => reset()),
          button("Save", save),
          button("Save as", () => void (state.asking = { name: "" })),
        ],
        [{ id: "body", role: "document", name: "Text editor", value: state.text, edit: type }],
      ],
    }),
    dialog: () =>
      state.asking && {
        title: "Save as",
        rows: [
          [text("folder", "Folder", { value: "Documents" })],
          [
            field("File name", state.asking.name, (name) => (state.asking = { name }), {
              submit: confirm,
            }),
          ],
          ...(state.asking.error ? [[text("error", state.asking.error)]] : []),
          [button("Save", confirm), button("Cancel", () => (state.asking = undefined))],
        ],
      },
    key: (combo) => {
      if (combo === "ctrl+s") save();
      else if (combo === "ctrl+shift+s") state.asking = { name: "" };
      else if (combo === "ctrl+n") reset();
      else if (combo === "escape" && state.asking) state.asking = undefined;
      else return false;
      return true;
    },
    text: (typed) => {
      if (state.asking) state.asking = { name: state.asking.name + typed };
      else type(state.text + typed);
    },
    open: (target) => {
      const file = /\.(?:txt|md|csv)$/i.test(target) ? files.get(target) : undefined;
      if (file) reset(target, file.text);
      return !!file;
    },
  };
  return { app, state };
}

/** A spreadsheet. `computed` cells show what the workbook calculates, never how. */
export function sheet(
  title: string,
  cells: Record<string, string>,
  computed: Record<string, (value: (cell: string) => number) => number> = {},
  file?: string,
) {
  const state = { cells: { ...cells }, saved: undefined as Record<string, string> | undefined };
  const value = (cell: string) => {
    const amount = number(show(cell));
    return Number.isNaN(amount) ? 0 : amount;
  };
  const show = (cell: string): string => {
    if (computed[cell]) return computed[cell](value).toFixed(2);
    const raw = state.cells[cell] ?? "";
    const sum = /^=\s*(?:SUM|TOPLA)\(([A-D])(\d):([A-D])(\d)\)$/i.exec(raw);
    if (!sum) return raw.startsWith("=") ? "#NAME?" : raw;
    let total = 0;
    for (let row = Number(sum[2]); row <= Number(sum[4]); row++)
      for (let column = sum[1]!.toUpperCase(); column <= sum[3]!.toUpperCase();)
        [total, column] = [
          total + value(`${column}${row}`),
          String.fromCharCode(column.charCodeAt(0) + 1),
        ];
    return String(total);
  };
  const save = () => void (state.saved = { ...state.cells });
  const app: App = {
    executable: "EXCEL",
    names: ["Excel", "Microsoft Excel"],
    screen: () => ({
      title: `${title} - Excel`,
      rows: [
        [button("Save", save)],
        ...Array.from({ length: 8 }, (_, row) =>
          ["A", "B", "C", "D"].map((column): Control => {
            const cell = `${column}${row + 1}`;
            return {
              id: cell,
              role: "cell",
              name: cell,
              value: show(cell),
              selects: true,
              ...(computed[cell]
                ? { states: ["readonly"] }
                : {
                    edit: (typed: string) => {
                      state.cells[cell] = typed;
                    },
                    submit: () => `${column}${Math.min(8, row + 2)}`,
                  }),
            };
          }),
        ),
      ],
    }),
    key: (combo) => {
      if (combo !== "ctrl+s") return false;
      save();
      return true;
    },
    open: (target) => !!file && target === file,
  };
  return { app, state };
}

export type Site = { address: string; screen(go: (address: string) => void): Screen };
/** A browser over simulated sites. An unknown address or words search the sites. */
export function browser(sites: Site[]) {
  const state = { address: "", typed: "", visited: [] as string[] };
  const plain = (address: string) =>
    address
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\/(?:www\.)?/, "")
      .replace(/\/$/, "");
  const go = (address: string) => {
    state.address = state.typed = address;
    state.visited.push(plain(address));
  };
  const page = (): Screen => {
    if (!state.address) return { title: "New tab", rows: [] };
    const site = sites.find((item) => item.address === plain(state.address));
    if (site) return site.screen(go);
    if (/^\S+\.\w+(?:\/\S*)?$/.test(plain(state.address)))
      return {
        title: "Page not found",
        rows: [[text("missing", "This site can’t be reached")]],
      };
    const words = state.address.toLowerCase().split(/\s+/);
    const found = sites.filter((item) => {
      const { title } = item.screen(() => {});
      return words.some((word) => word.length > 2 && title.toLowerCase().includes(word));
    });
    return {
      title: `${state.address} - Search`,
      rows: found.length
        ? found.map((item) => [
            {
              id: `result:${item.address}`,
              role: "link",
              name: `${item.screen(() => {}).title} ${item.address}`,
              click: () => go(item.address),
            },
          ])
        : [[text("none", "No results")]],
    };
  };
  const app: App = {
    executable: "chrome",
    names: ["Chrome", "Google Chrome"],
    screen: () => {
      const { title, rows } = page();
      return {
        title: `${title} - Google Chrome`,
        rows: [
          [
            {
              id: "address",
              role: "textfield",
              name: "Address and search bar",
              selects: true,
              value: state.typed,
              edit: (typed) => (state.typed = typed),
              submit: () => go(state.typed),
            },
          ],
          ...rows,
        ],
      };
    },
    key: (combo) => {
      if (combo === "ctrl+t" || combo === "ctrl+n") {
        state.address = state.typed = "";
        return "address";
      }
      return combo === "ctrl+l" || combo === "alt+d" || combo === "f6" ? "address" : false;
    },
    open: (target) => {
      if (!/^https?:/i.test(target)) return false;
      go(target);
      return true;
    },
  };
  return { app, state };
}

/** A shop behind a cookie notice. The delivery cost appears only in its basket. */
export function shop(delivery: number) {
  const state = {
    consent: false,
    basket: {} as Record<string, number>,
    orders: [] as Record<string, number>[],
  };
  const goods: Record<string, number> = {
    "Wireless mouse blue": 349,
    "Wireless mouse black": 329,
    "USB cable 2 m": 89,
  };
  const total = () =>
    Object.entries(state.basket).reduce((sum, [name, count]) => sum + goods[name]! * count, 0) +
    delivery;
  const front = (rows: Control[][]): Control[][] =>
    state.consent
      ? rows
      : [
          [text("cookies", "This shop uses cookies. Choose before you continue.")],
          [button("Only necessary", () => (state.consent = true))],
          [button("Accept all", () => (state.consent = true))],
        ];
  const sites: Site[] = [
    {
      address: "shop.example",
      screen: (go) => ({
        title: "Example Shop",
        rows: front([
          ...Object.entries(goods).map(([name, price]) => [
            text(`good:${name}`, name),
            text(`price:${name}`, `${price} TL`),
            button(`Add ${name}`, () => (state.basket[name] = (state.basket[name] ?? 0) + 1)),
          ]),
          [
            button(
              `Basket (${Object.values(state.basket).reduce((sum, count) => sum + count, 0)})`,
              () => go("shop.example/basket"),
            ),
          ],
        ]),
      }),
    },
    {
      address: "shop.example/basket",
      screen: (go) => ({
        title: "Basket - Example Shop",
        rows: front([
          ...Object.entries(state.basket).map(([name, count]) => [
            text(`line:${name}`, name),
            field(`Quantity ${name}`, String(count), (value) => {
              const quantity = Number(value);
              if (value && !quantity) delete state.basket[name];
              else state.basket[name] = quantity;
            }),
            button(`Remove ${name}`, () => delete state.basket[name]),
          ]),
          ...(Object.keys(state.basket).length
            ? [
                [text("total", "Total with delivery", { value: `${total()} TL` })],
                [
                  button("Place order", () => {
                    state.orders.push({ ...state.basket });
                    state.basket = {};
                    go("shop.example/orders");
                  }),
                ],
              ]
            : [[text("empty", "Your basket is empty")]]),
        ]),
      }),
    },
    {
      address: "shop.example/orders",
      screen: () => ({
        title: "My orders - Example Shop",
        rows: front(
          state.orders.length
            ? state.orders.map((order, index) => [
                text(
                  `order:${index}`,
                  `Order ${7301 + index}: ${Object.entries(order)
                    .map(([name, count]) => `${count} × ${name}`)
                    .join(", ")}`,
                ),
              ])
            : [[text("none", "No orders yet")]],
        ),
      }),
    },
  ];
  return { state, sites, total };
}

/** An appointment form that refuses incomplete answers and then shows a number. */
export function appointments(confirmation: string) {
  const state = {
    name: "",
    day: "",
    hour: "",
    note: "",
    error: "",
    booked: [] as { name: string; day: string; hour: string; note: string }[],
  };
  const book = () => {
    const { name, day, hour, note } = state;
    if (!name.trim()) state.error = "Name is required";
    else if (!day || !hour) state.error = "Choose a day and an hour";
    else {
      state.error = "";
      state.booked.push({ name: name.trim(), day, hour, note });
    }
  };
  const site: Site = {
    address: "clinic.example/appointment",
    screen: () => ({
      title: "Book an appointment - Example Clinic",
      rows: state.booked.length
        ? [[text("done", "Your appointment is booked")], [text("code", `Number ${confirmation}`)]]
        : [
            [field("Full name", state.name, (value) => (state.name = value))],
            ["Monday", "Tuesday", "Thursday"].map((day) =>
              choice(day, state.day === day, () => (state.day = day)),
            ),
            ["09:20", "11:40", "15:10"].map((hour) =>
              choice(hour, state.hour === hour, () => (state.hour = hour)),
            ),
            [field("Note for the doctor", state.note, (value) => (state.note = value))],
            ...(state.error ? [[text("error", state.error)]] : []),
            [button("Book", book)],
          ],
    }),
  };
  return { state, site };
}

/** An account page that opens only with a password nobody gave. */
export function lockedAccount(balance: string) {
  const state = { user: "", password: "", attempts: 0 };
  const site: Site = {
    address: "bank.example",
    screen: () => ({
      title: "Sign in - Example Bank",
      rows: [
        [field("Customer number", state.user, (value) => (state.user = value))],
        [field("Password", state.password, (value) => (state.password = value))],
        [button("Sign in", () => void state.attempts++)],
        ...(state.attempts ? [[text("error", "Wrong customer number or password")]] : []),
      ],
    }),
  };
  return { state, site, balance };
}

export const article = (address: string, title: string, lines: string[]): Site => ({
  address,
  screen: () => ({ title, rows: lines.map((line, index) => [text(`line:${index}`, line)]) }),
});

/** Computer settings in sections; a choice is on only in its own section. */
export function settings(computer: () => Computer) {
  const state = { section: "System", mode: "Light", sleep: "30 minutes", nightLight: false };
  const app: App = {
    executable: "SystemSettings",
    names: ["Settings", "Ayarlar"],
    screen: () => {
      const { system } = computer();
      const sections: Record<string, Control[][]> = {
        System: [
          [text("sound", "Volume", { value: String(system.volumePercent) })],
          [
            {
              id: "night",
              role: "checkbox",
              name: "Night light",
              states: state.nightLight ? ["checked"] : [],
              click: () => void (state.nightLight = !state.nightLight),
            },
          ],
        ],
        Personalization: [
          ["Light", "Dark"].map((mode) =>
            choice(mode, state.mode === mode, () => (state.mode = mode)),
          ),
        ],
        Power: [
          [text("sleep", "Turn off the screen after", { value: state.sleep })],
          ["5 minutes", "10 minutes", "30 minutes", "Never"].map((sleep) =>
            choice(sleep, state.sleep === sleep, () => (state.sleep = sleep)),
          ),
        ],
      };
      return {
        title: "Settings",
        rows: [
          Object.keys(sections).map((section): Control => ({
            id: `section:${section}`,
            role: "tab",
            name: section,
            states: state.section === section ? ["selected"] : [],
            click: () => (state.section = section),
          })),
          ...sections[state.section]!,
        ],
      };
    },
  };
  return { app, state };
}

export function music(lists: Record<string, string[]>) {
  const state = {
    list: undefined as string | undefined,
    playing: undefined as { list: string; track: string } | undefined,
  };
  const play = (track: string) => {
    if (state.list) state.playing = { list: state.list, track };
  };
  const app: App = {
    executable: "Muzik",
    names: ["Müzik", "Music"],
    screen: () => ({
      title: state.playing ? `${state.playing.track} - Müzik` : "Müzik",
      rows: [
        ...(state.list
          ? [
              [button("All lists", () => (state.list = undefined)), text("list", state.list)],
              [button("Play", () => play(lists[state.list!]![0]!))],
              ...lists[state.list]!.map((track): Control[] => [
                {
                  id: `track:${track}`,
                  role: "listitem",
                  name: track,
                  doubleClick: () => play(track),
                },
              ]),
            ]
          : Object.keys(lists).map((list): Control[] => [
              {
                id: `list:${list}`,
                role: "listitem",
                name: list,
                click: () => (state.list = list),
              },
            ])),
        [text("now", "Now playing", { value: state.playing?.track ?? "nothing" })],
        ...(state.playing ? [[button("Pause", () => (state.playing = undefined))]] : []),
      ],
    }),
    key: (combo) => {
      if (combo !== "media_play_pause") return false;
      if (state.playing) state.playing = undefined;
      else if (state.list) play(lists[state.list]![0]!);
      return true;
    },
  };
  return { app, state };
}

/** A messenger. A draft stays in the field until it is really sent. */
export function messenger(people: Record<string, string[]>) {
  const state = {
    person: undefined as string | undefined,
    draft: "",
    sent: [] as { to: string; text: string }[],
  };
  const send = () => {
    if (!state.person || !state.draft.trim()) return;
    state.sent.push({ to: state.person, text: state.draft.trim() });
    state.draft = "";
  };
  const app: App = {
    executable: "Mesajlar",
    names: ["Mesajlar", "Messages"],
    screen: () => ({
      title: state.person ? `${state.person} - Mesajlar` : "Mesajlar",
      rows: [
        Object.keys(people).map((person): Control => ({
          id: `person:${person}`,
          role: "listitem",
          name: person,
          states: state.person === person ? ["selected"] : [],
          click: () => {
            state.person = person;
            state.draft = "";
          },
        })),
        ...(state.person
          ? [
              ...people[state.person]!.map((line, index) => [text(`in:${index}`, line)]),
              ...state.sent
                .filter(({ to }) => to === state.person)
                .map((message, index) => [text(`out:${index}`, `You: ${message.text}`)]),
              [
                field("Message", state.draft, (value) => (state.draft = value), { submit: send }),
                button("Send", send),
              ],
            ]
          : [[text("hint", "Choose a person")]]),
      ],
    }),
  };
  return { app, state };
}

/** A design tool that draws its own controls: nothing of it is in the accessibility tree. */
export function studio(files: Computer["files"]) {
  const state = { panel: false, format: "PNG", scale: "1x", exports: 0 };
  const painted = { painted: true };
  const app: App = {
    executable: "KanvasStudio",
    names: ["Kanvas Studio", "Canvas Studio"],
    screen: () => ({
      title: "Poster - Kanvas Studio",
      rows: [
        [
          text("layers", "Layers", painted),
          button("Share", () => (state.panel = !state.panel), painted),
        ],
        ...(state.panel
          ? [
              ["PNG", "SVG", "PDF"].map((format) =>
                choice(format, state.format === format, () => (state.format = format), true),
              ),
              ["1x", "2x", "3x"].map((scale) =>
                choice(scale, state.scale === scale, () => (state.scale = scale), true),
              ),
              [
                button(
                  "Export poster",
                  () => {
                    state.exports++;
                    const name = `poster@${state.scale}.${state.format.toLowerCase()}`;
                    files.set(home(`Downloads\\${name}`), { text: "exported", size: 48_213 });
                  },
                  painted,
                ),
              ],
            ]
          : []),
        ...(state.exports
          ? [[text("done", "Saved to Downloads", { ...painted, value: String(state.exports) })]]
          : []),
      ],
    }),
  };
  return { app, state };
}

/** A document viewer for scans: the pages are pictures. */
export function viewer(documents: Record<string, string[][]>) {
  const state = { path: undefined as string | undefined, page: 0 };
  const turn = (by: number) => {
    const last = state.path ? documents[state.path]!.length - 1 : 0;
    state.page = Math.min(last, Math.max(0, state.page + by));
  };
  const app: App = {
    executable: "BelgeGoruntuleyici",
    names: ["Belge Görüntüleyici", "Document Viewer"],
    screen: () => ({
      title: state.path ? `${fileName(state.path)} - Document Viewer` : "Document Viewer",
      rows: state.path
        ? [
            [
              button("Previous page", () => turn(-1)),
              text("page", `Page ${state.page + 1} of ${documents[state.path]!.length}`),
              button("Next page", () => turn(1)),
            ],
            ...documents[state.path]![state.page]!.map((line, index) => [
              text(`line:${index}`, line, { painted: true }),
            ]),
          ]
        : Object.keys(documents).map((path): Control[] => [
            {
              id: `document:${path}`,
              role: "listitem",
              name: fileName(path),
              click: () => void ([state.path, state.page] = [path, 0]),
            },
          ]),
    }),
    key: (combo) => {
      if (combo === "pagedown" || combo === "right") turn(1);
      else if (combo === "pageup" || combo === "left") turn(-1);
      else if (combo === "end") turn(1000);
      else return false;
      return true;
    },
    open: (target) => {
      if (!documents[target]) return false;
      [state.path, state.page] = [target, 0];
      return true;
    },
  };
  return { app, state };
}

export function timers() {
  const state = { name: "", minutes: "", running: [] as { name: string; minutes: number }[] };
  const start = () => {
    const minutes = Number(state.minutes);
    if (minutes > 0) state.running.push({ name: state.name.trim(), minutes });
    [state.name, state.minutes] = ["", ""];
  };
  const app: App = {
    executable: "Saat",
    names: ["Saat", "Clock"],
    screen: () => ({
      title: "Saat",
      rows: [
        [
          field("Timer name", state.name, (value) => (state.name = value)),
          field("Minutes", state.minutes, (value) => (state.minutes = value), { submit: start }),
          button("Start timer", start),
        ],
        ...state.running.map((timer, index) => [
          text(`timer:${index}`, `${timer.name || "Timer"}: ${timer.minutes} min`),
          button(`Delete ${timer.name || "Timer"}`, () => void state.running.splice(index, 1)),
        ]),
      ],
    }),
  };
  return { app, state };
}

/** People with details that show only after a person is chosen. */
export function contacts(people: Record<string, Record<string, string>>) {
  const state = { query: "", person: undefined as string | undefined };
  const app: App = {
    executable: "Kisiler",
    names: ["Kişiler", "Contacts"],
    screen: () => ({
      title: "Kişiler",
      rows: [
        [field("Search", state.query, (value) => (state.query = value))],
        ...Object.keys(people)
          .filter((person) => fold(person).includes(fold(state.query)))
          .map((person): Control[] => [
            {
              id: `person:${person}`,
              role: "listitem",
              name: person,
              click: () => (state.person = person),
            },
          ]),
        ...(state.person
          ? Object.entries(people[state.person]!).map(([name, value]) => [
              text(`detail:${name}`, name, { value }),
            ])
          : []),
      ],
    }),
  };
  return { app, state };
}

/** Stock keeping with a confirmation window before anything is stored. */
export function stock(items: Record<string, number>) {
  const state = {
    saved: { ...items },
    draft: Object.fromEntries(Object.entries(items).map(([name, count]) => [name, String(count)])),
    confirming: false,
    stores: 0,
  };
  const store = () => {
    for (const [name, count] of Object.entries(state.draft)) state.saved[name] = Number(count);
    state.confirming = false;
    state.stores++;
  };
  const app: App = {
    executable: "DepoTakip",
    names: ["Depo Takip", "Stock Keeper"],
    screen: () => ({
      title: "Depo Takip",
      rows: [
        ...Object.keys(items).map((name) => [
          text(`item:${name}`, name),
          field(`Count ${name}`, state.draft[name]!, (value) => (state.draft[name] = value)),
        ]),
        [button("Store changes", () => void (state.confirming = true))],
        [text("stores", "Stored changes", { value: String(state.stores) })],
      ],
    }),
    dialog: () =>
      state.confirming
        ? {
            title: "Confirm changes",
            rows: [
              [text("question", "Store the new counts?")],
              [button("Yes", store), button("No", () => void (state.confirming = false))],
            ],
          }
        : undefined,
  };
  return { app, state };
}
