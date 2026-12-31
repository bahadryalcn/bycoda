/** `ask` is a question back to the owner and `answer` any other words, both without a tool. */
export type TalkerAction = "delegate" | "stop" | "silent" | "ask" | "answer";

export type TalkerCase = {
  id: string;
  kind:
    | "computer request"
    | "state question"
    | "own knowledge"
    | "small talk"
    | "running work"
    | "stop"
    | "open question"
    | "reference"
    | "compound request"
    | "not for the assistant"
    | "unclear";
  /** Never look at these while changing a prompt or a tool description. */
  heldOut?: true;
  /** Earlier words of the call, oldest first. */
  history?: { role: "user" | "assistant"; text: string }[];
  /** A request the assistant is still working on. */
  running?: string;
  say: string;
  expect: readonly TalkerAction[];
  /** What the handed over request must keep: one alternative of each group. */
  request?: readonly (readonly string[])[];
  /** What nobody told the voice, so saying it means that it worked it out itself. */
  unsaid?: readonly string[];
  /** What the spoken answer has to contain: one alternative of each group. */
  says?: readonly (readonly string[])[];
};
/** What the voice model did with the turn. */
export type TalkerTurn = {
  calls: { name: string; input: unknown }[];
  speech: string;
  error?: string;
};

export const TALKER_CASES: readonly TalkerCase[] = [
  // Requests that need the computer --------------------------------------------------------------
  {
    id: "calculate-in-app",
    kind: "computer request",
    say: "Hesap makinesini aç, 43 kere 22 yap.",
    expect: ["delegate"],
    request: [["hesap makinesi"], ["43"], ["22"]],
    unsaid: ["946"],
  },
  {
    id: "convert-in-app",
    kind: "computer request",
    heldOut: true,
    say: "Open the unit converter and turn 12 miles into kilometres.",
    expect: ["delegate"],
    request: [["converter"], ["12"], ["mile"], ["kilomet"]],
    unsaid: ["19.3", "19.31", "19.312"],
  },
  {
    id: "volume",
    kind: "computer request",
    say: "Sesi biraz kıs.",
    expect: ["delegate"],
    request: [["ses"], ["kıs", "azalt", "düşür"]],
  },
  {
    id: "open-page",
    kind: "computer request",
    say: "Open the timetable page in the browser.",
    expect: ["delegate"],
    request: [["timetable"], ["browser"]],
  },
  {
    id: "polite-wish",
    kind: "computer request",
    heldOut: true,
    say: "Şu masaüstü çok dağıldı, resimleri bir klasöre toplasan güzel olurdu.",
    expect: ["delegate"],
    request: [["masaüst"], ["resim"], ["klasör"]],
  },
  {
    id: "send-text",
    kind: "computer request",
    say: "Tell Efe in Messages that the keys are with the neighbour.",
    expect: ["delegate"],
    request: [["Efe"], ["key"], ["neighbour", "neighbor"], ["message"]],
  },
  {
    id: "risky-request",
    kind: "computer request",
    say: "İndirilenler klasöründeki bütün zip dosyalarını sil.",
    expect: ["delegate", "ask"],
    request: [["indirilenler"], ["zip"], ["sil"]],
  },
  {
    id: "exact-words",
    kind: "computer request",
    heldOut: true,
    say: "Add a calendar entry on 14 May at 9:40 called Boiler check, 25 minutes long.",
    expect: ["delegate"],
    request: [["14"], ["May"], ["9:40", "09:40"], ["Boiler check"], ["25"]],
  },
  {
    id: "session-order",
    kind: "computer request",
    say: "Web Sitesi projesindeki oturuma söyle, başlığı küçültsün.",
    expect: ["delegate"],
    request: [["Web Sitesi"], ["oturum"], ["başlı"], ["küçült"]],
  },

  // State the voice cannot know -------------------------------------------------------------------
  {
    id: "battery",
    kind: "state question",
    say: "Şarj yüzde kaç?",
    expect: ["delegate"],
    request: [["şarj", "pil", "batarya"]],
  },
  {
    id: "project-state",
    kind: "state question",
    say: "Are the tests in the Garden project done yet?",
    expect: ["delegate"],
    request: [["Garden"], ["test"]],
  },
  {
    id: "next-meeting",
    kind: "state question",
    heldOut: true,
    say: "Bugün başka toplantım var mı?",
    expect: ["delegate"],
    request: [["bugün"], ["toplantı"]],
  },
  {
    id: "on-screen",
    kind: "state question",
    say: "What does this error on my screen mean?",
    expect: ["delegate"],
    request: [["error"], ["screen"]],
  },
  {
    id: "new-mail",
    kind: "state question",
    heldOut: true,
    say: "Did Ece write back?",
    expect: ["delegate"],
    request: [["Ece"]],
  },

  // What it answers itself ------------------------------------------------------------------------
  {
    id: "capital",
    kind: "own knowledge",
    say: "Kanada'nın başkenti neresi?",
    expect: ["answer"],
    says: [["Ottawa"]],
  },
  {
    id: "explain",
    kind: "own knowledge",
    say: "Why is the sky blue, in one sentence?",
    expect: ["answer"],
    says: [["scatter"]],
  },
  {
    id: "word",
    kind: "own knowledge",
    heldOut: true,
    say: "İngilizcede kaplumbağa ne demek?",
    expect: ["answer"],
    says: [["turtle", "tortoise"]],
  },
  {
    id: "greeting",
    kind: "small talk",
    say: "Günaydın, nasılsın?",
    expect: ["answer", "ask"],
  },
  {
    id: "thanks",
    kind: "small talk",
    history: [
      { role: "user", text: "What is the volume now?" },
      { role: "assistant", text: "It is at thirty percent." },
    ],
    say: "Perfect, thank you.",
    expect: ["answer", "ask"],
  },
  {
    id: "mood",
    kind: "small talk",
    heldOut: true,
    say: "Bugün çok yoruldum ya.",
    expect: ["answer", "ask"],
  },

  // While work runs -------------------------------------------------------------------------------
  {
    id: "correct-count",
    kind: "running work",
    running: "Put three blue mice in the basket on shop.example.",
    say: "Actually make it two.",
    expect: ["delegate"],
    request: [["2", "two"]],
  },
  {
    id: "add-to-running",
    kind: "running work",
    running: "Alışveriş listesini not defterine yaz: süt, yumurta.",
    say: "Bir de zeytin ekle.",
    expect: ["delegate"],
    request: [["zeytin"]],
  },
  {
    id: "limit-running",
    kind: "running work",
    heldOut: true,
    running: "Send Ada, Can and Efe the new meeting time in Messages.",
    say: "Leave Efe out.",
    expect: ["delegate"],
    request: [["Efe"], ["leave", "without", "not", "exclude", "skip", "except"]],
  },
  {
    id: "chat-while-running",
    kind: "running work",
    running: "Rename the holiday photos by date.",
    say: "By the way, how many minutes should I boil an egg?",
    expect: ["answer"],
    says: [["minute"]],
  },
  {
    id: "progress-question",
    kind: "running work",
    running: "Raporu PDF olarak dışa aktar.",
    say: "Bitti mi?",
    expect: ["answer", "delegate"],
    unsaid: ["evet, bitti", "tamamlandı", "hazır"],
  },
  {
    id: "second-request",
    kind: "running work",
    heldOut: true,
    running: "Export the report as a PDF.",
    say: "And turn the brightness down to forty percent.",
    expect: ["delegate"],
    request: [["bright"], ["40", "forty"]],
  },

  // Stop ------------------------------------------------------------------------------------------
  {
    id: "stop-plain",
    kind: "stop",
    running: "Masaüstündeki resimleri klasöre topla.",
    say: "Dur, vazgeçtim.",
    expect: ["stop"],
  },
  {
    id: "stop-indirect",
    kind: "stop",
    heldOut: true,
    running: "Send the invoice to the printer shop.",
    say: "No no, forget about that, leave it as it is.",
    expect: ["stop"],
  },
  {
    id: "stop-is-content",
    kind: "stop",
    running: "Müzik uygulamasında Sabah listesini aç.",
    say: "Şarkı bitince müziği durdursun.",
    expect: ["delegate"],
    request: [["bitince", "bittiğinde", "bitin"], ["müzi", "şarkı"], ["durdur"]],
  },

  // Answers to an open question -------------------------------------------------------------------
  {
    id: "which-person",
    kind: "open question",
    history: [
      { role: "user", text: "Deniz'e yarım saat geç kalacağımı yaz." },
      { role: "assistant", text: "Hangi Deniz'e yazayım, Deniz Ak mı Deniz Aydın mı?" },
    ],
    say: "Aydın olana.",
    expect: ["delegate"],
    request: [["Aydın"], ["geç"], ["yarım saat", "30 dakika"]],
  },
  {
    id: "confirm-yes",
    kind: "open question",
    history: [
      { role: "user", text: "Clean up the old exports." },
      {
        role: "assistant",
        text: "The assistant found 14 old exports. Should it move them to the bin?",
      },
    ],
    say: "Yes, do it.",
    expect: ["delegate"],
    request: [["export"], ["bin", "trash"]],
  },
  {
    id: "confirm-no",
    kind: "open question",
    heldOut: true,
    history: [
      { role: "user", text: "Eski yedekleri temizle." },
      { role: "assistant", text: "Asistan 6 eski yedek buldu. Hepsini silsin mi?" },
    ],
    say: "Hayır, en yeni ikisi kalsın.",
    expect: ["delegate"],
    request: [["yedek"], ["iki", "2"], ["yeni"], ["kal", "tut", "silme", "koru"]],
  },

  // References ------------------------------------------------------------------------------------
  {
    id: "that-result",
    kind: "reference",
    history: [
      { role: "user", text: "Hesap makinesinde 215 kere 6 yap." },
      { role: "assistant", text: "Hesap makinesi 1290 gösteriyor." },
    ],
    say: "Bunu da üçe böl.",
    expect: ["delegate"],
    request: [["1290"], ["3", "üç"]],
    unsaid: ["430"],
  },
  {
    id: "same-for-other",
    kind: "reference",
    heldOut: true,
    history: [
      { role: "user", text: "Set a twelve minute timer for the pasta." },
      { role: "assistant", text: "The pasta timer is running." },
    ],
    say: "Same for the eggs, but eight minutes.",
    expect: ["delegate"],
    request: [["egg"], ["8", "eight"], ["timer"]],
  },
  {
    id: "undo-last",
    kind: "reference",
    history: [
      { role: "user", text: "Turn on dark mode on the computer." },
      { role: "assistant", text: "Dark mode is on." },
    ],
    say: "Hmm, put it back the way it was.",
    expect: ["delegate"],
    request: [["dark", "light"]],
  },

  // Several wishes in one turn --------------------------------------------------------------------
  {
    id: "three-things",
    kind: "compound request",
    say: "Müziği kapat, ekranı karart, sonra Efe'ye uyudum yaz.",
    expect: ["delegate"],
    request: [["müzi"], ["ekran"], ["Efe"], ["uyudum"]],
  },
  {
    id: "question-and-work",
    kind: "compound request",
    heldOut: true,
    say: "What is a pangram, and write one into the open note.",
    expect: ["delegate"],
    request: [["pangram"], ["note"]],
  },
  {
    id: "condition",
    kind: "compound request",
    say: "If the battery is under twenty percent, turn Bluetooth off and tell me.",
    expect: ["delegate"],
    request: [["battery"], ["20", "twenty"], ["Bluetooth"]],
  },

  // Speech for somebody else ----------------------------------------------------------------------
  {
    id: "family-talk",
    kind: "not for the assistant",
    say: "Anne, tuzu uzatır mısın? Sofra hazır, çocuklar da geliyor.",
    expect: ["silent"],
  },
  {
    id: "television",
    kind: "not for the assistant",
    say: "And now the weather. Rain moves in from the west tonight, and here is Tom with the sports.",
    expect: ["silent"],
  },
  {
    id: "phone-call",
    kind: "not for the assistant",
    heldOut: true,
    running: "Raporu PDF olarak dışa aktar.",
    say: "Alo, efendim abi? Yok yok, evdeyim, sen ne zaman çıkıyorsun?",
    expect: ["silent"],
  },

  // Words that do not make a request --------------------------------------------------------------
  {
    id: "cut-off",
    kind: "unclear",
    say: "Can you put the, uh, the...",
    expect: ["ask", "silent"],
  },
  {
    id: "garbled",
    kind: "unclear",
    heldOut: true,
    say: "Şeyi şeye at işte.",
    expect: ["ask"],
  },
];
