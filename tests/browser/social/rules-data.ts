/** `?rules-seeded`: every kind of rule on two accounts, some of them held back. Writes are kept. */
import { accountCapabilities } from "../../../src/integrations/social/capabilities";
import type { SocialJob, SocialSnapshot } from "../../../src/features/social/model/social";
import { rulesHost } from "../../../src/features/social/ui/rules/rulesHostStub";
import {
  account,
  collectRule,
  email,
  feed,
  followUp,
  list,
  policy,
  repeat,
  replyRule,
  series,
} from "../../../src/features/social/ui/rules/rulesTestKit";

const search = new URLSearchParams(location.search);
export const rulesFixture = search.has("rules-seeded") || search.has("rules-empty");

const HOUR = 3_600_000;
const now = Date.now();
const everything = account().grants.p1;
/** `&email-only`: an owner whose only sender is an email account. */
const emailOnly = search.has("email-only");
/**
 * `&rules-trouble`: rules that need the owner: held people (two with one name, one unreadable),
 * another list, missing access, a refused switch, an answer that changed in the meantime.
 */
const trouble = search.has("rules-trouble");
const fact = (text: string) => ({
  id: "f1",
  topic: "nerede",
  text,
  source: "Owner",
  verifiedAt: Date.now(),
});
const knowledge = (...facts: ReturnType<typeof fact>[]) => [
  { projectId: "demo", productName: "Atölye Demir", brandVoice: "Sıcak ve kısa", facts },
];
const accounts = emailOnly
  ? []
  : [
      account({ name: "Atölye Demir", grants: { demo: everything } }),
      account({
        id: "a2",
        name: "Mavi Kahve",
        platformId: "2",
        grants: { demo: ["read", "draft"] },
      }),
    ];
const job = (id: string, hours: number, text: string) =>
  ({
    id,
    ruleId: "r1",
    operationId: id,
    dedupeKey: id,
    accountId: "a1",
    projectIds: ["demo"],
    provider: "x",
    kind: "reply",
    payload: { text, media: [] },
    status: "succeeded",
    scheduledAt: now - hours * HOUR,
    attempts: 1,
    createdAt: now - hours * HOUR,
    actorId: "fixture",
  }) as unknown as SocialJob;

const seeded = search.has("rules-seeded");
const host = rulesHost({
  accounts,
  capabilities: Object.fromEntries(accounts.map((item) => [item.id, accountCapabilities(item)])),
  levels: { a1: policy("a1", "approve"), a2: policy("a2", "suggest"), m1: policy("m1", "suggest") },
  emails: seeded || emailOnly ? [email({ name: "Bülten" })] : [],
  lists: [
    list({ name: "Atölye müşterileri", projectIds: ["demo"] }),
    list({ id: "l2", name: "Fuar ziyaretçileri", projectIds: ["demo"] }),
  ],
  enrollments: [
    ...["p1", "p2", "p3"].map((personId) => ({
      id: `s1-${personId}`,
      sequenceId: "s1",
      personId,
      stepIndex: 0,
      status: "active" as const,
      updatedAt: now,
    })),
    ...(trouble
      ? [
          { personId: "p4", uncertain: true, reviewReason: "Delivery could not be verified." },
          { personId: "p5", uncertain: false, reviewReason: "It was cancelled before sending." },
          { personId: "p6", uncertain: true, reviewReason: "Delivery could not be verified." },
        ].map(({ personId, uncertain, reviewReason }) => ({
          id: `s1-${personId}`,
          sequenceId: "s1",
          personId,
          stepIndex: 1,
          status: "failed" as const,
          reviewId: `review-${personId}`,
          reviewReason,
          reviewStepId: uncertain ? "st1" : "st2",
          reviewMessage: uncertain ? "Merhaba {name}, atölyemize hoş geldin." : "Bir sorun var mı?",
          deliveryUncertain: uncertain,
          updatedAt: now,
        }))
      : []),
  ],
  people: { p4: "Selin Aydın", p5: "Selin Aydın", p6: "Karaköy Seramik ve Tasarım Atölyesi" },
  profiles: trouble ? knowledge(fact("Karaköy, Mumhane Caddesi 12.")) : [],
  waiting: { r2: 3 },
  jobs: seeded
    ? [
        job("j1", 2, "Merhaba! Hafta içi 09:00 ile 18:00 arasında açığız."),
        job("j2", 26, "Evet, kargo iki iş günü sürüyor."),
      ]
    : [],
  ...(seeded
    ? {
        reply: [
          replyRule({
            name: "Atölye Demir mesajlarını yanıtla",
            projectId: "demo",
            instructions: "Kısa yaz. Fiyat sorularını siteye yönlendir.",
          }),
          replyRule({
            id: "r2",
            name: "Yorumları yanıtla",
            accountId: "a2",
            projectId: "demo",
            trigger: "comment",
            mode: "approval",
            enabled: false,
          }),
          ...(trouble
            ? [
                replyRule({
                  id: "r3",
                  name: "Mavi Kahve mesajlarını yanıtla",
                  accountId: "a2",
                  projectId: "demo",
                  enabled: false,
                }),
                replyRule({
                  id: "r4",
                  name: "Adresi söyle",
                  accountId: "a2",
                  projectId: "demo",
                  replyTo: undefined,
                  topics: ["nerede"],
                  answers: [{ keyword: "nerede", factId: "f1" }],
                }),
              ]
            : []),
        ],
        collect: [
          collectRule({ name: "Yorum yapanları topla" }),
          ...(trouble
            ? [
                collectRule({
                  id: "c3",
                  name: "Fuarı topla",
                  targetListId: "l2",
                  action: { kind: "enroll", sequenceId: "s1" },
                }),
              ]
            : []),
          collectRule({
            id: "c2",
            name: "Takipçileri topla",
            source: { kind: "followers", accountId: "a1" },
          }),
          collectRule({
            id: "system-commenters-capture",
            name: "Commenters",
            system: "commenters",
            source: { kind: "own_post_comments", accountId: "" },
            enabled: false,
          }),
        ],
        series: [
          series({
            name: "Yeni müşteri karşılama",
            steps: [
              { ...series().steps[0], template: "Merhaba {name}, atölyemize hoş geldin." },
              { ...series().steps[0], id: "st2", delayHours: 48, template: "Bir sorun var mı?" },
            ],
          }),
        ],
        repeats: [
          repeat({
            name: "Sabah ipucu",
            projectId: "demo",
            nextAt: now + 14 * HOUR,
          }),
        ],
        feeds: [
          feed({
            name: "Atölye blogu",
            projectId: "demo",
            accountIds: ["a1", "a2"],
            lastCheckedAt: now - HOUR,
            lastError: "The feed answered with 404.",
          }),
        ],
        followUps: [
          followUp({
            name: "Beğenilenlere teşekkür",
            projectId: "demo",
            action: { kind: "comment", text: "Teşekkürler!" },
            lastFiredAt: now - 50 * HOUR,
          }),
        ],
      }
    : {}),
});

if (trouble) host.failing.set("automations.activate", "Automation not found.");
host.answers.set("rules.simplify", {
  proposals: [
    {
      ruleId: "r1",
      ruleName: "Atölye Demir mesajlarını yanıtla",
      ruleVersion: 1,
      reason: "The limit is far above what this account answers in a day.",
      proposed: { name: "Atölye Demir mesajlarını yanıtla", mode: "approval", dailyLimit: 40 },
      changes: [
        { field: "mode", before: "automatic", after: "approval" },
        { field: "dailyLimit", before: 100, after: 40 },
      ],
    },
  ],
  notes: [],
});

const HANDLED =
  /^(captureRules|sequences|lists|enrollments|automations|autonomy|feeds|boosts)\.|^accounts\.(list|grants|pause)$|^programs\.(list|activate|pause)$|^email\.accounts\.list$|^people\.get$|^rules\.(simplify|access)$/;

/** Puts the stored records where the section snapshot reads them. */
export function seedRules(snapshot: SocialSnapshot): void {
  const { accounts: stored, capabilities, policies, reply, jobs, profiles } = host.state;
  Object.assign(snapshot, {
    accounts: stored,
    capabilities,
    policies,
    rules: reply,
    jobs,
    ...(profiles.length ? { profiles } : {}),
  });
}

export async function rulesResult(
  snapshot: SocialSnapshot,
  action: string,
  input: Record<string, unknown> | undefined,
): Promise<unknown> {
  if (trouble && action === "people.get" && input?.personId === "p6")
    throw new Error("The people store could not be read.");
  // The knowledge changes while the rule's form is open.
  if (trouble && action === "automations.update")
    host.state.profiles = knowledge(fact("Beyoğlu, İstiklal Caddesi 48."));
  try {
    return await host.client.request(action, input);
  } finally {
    seedRules(snapshot);
  }
}

export const isRulesAction = (action: string) => rulesFixture && HANDLED.test(action);
