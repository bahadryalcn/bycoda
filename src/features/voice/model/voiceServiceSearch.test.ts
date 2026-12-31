import { describe, expect, it } from "vitest";
import { voiceToolsForScope } from "../../../../host/voice/voice-tool-scope";
import { sessionConversationToolCatalog } from "../../../../host/conversation/conversation-tools";
import { readVoiceToolCatalog, selectVoiceTools } from "./voiceToolCatalog";

const room = readVoiceToolCatalog({ tools: voiceToolsForScope({ threadId: "room" }) });

describe("service discovery", () => {
  it.each([
    "email",
    "e-posta",
    "check my email",
    "yeni mail var mı",
    "yeni mail var mı?",
    "maillerimi oku",
    "send an email",
    "e-posta gönder",
    "mail gönder",
    "Ali'den gelen maili bul",
    "maili yanıtla",
    "takvim",
    "bugün takvimimde ne var",
    "takvimime ekle",
    "toplantı ekle",
    "add a meeting",
    "toplantıyı iptal et",
    "ışığı kapat",
    "Işığı aç",
    "salon ışığını kapat",
    "turn off the living room lights",
    "kapıyı kilitle",
    "termostat",
    "smart home",
    "akıllı ev",
    "akıllı ev cihazları",
    "internet",
    "hava durumu",
    "web araması",
    "search the web for flights",
    "google it",
    "google'da ara",
    "neden çalışmıyor",
    "sorun ne",
    "what's wrong",
    "why isn't it working",
    "tamir et",
  ])("%s keeps the whole voice catalog available", (query) => {
    const page = selectVoiceTools(room, { query });
    expect(page.total).toBe(room.length);
  });

  it.each([
    ["çalışma alanını kapat", "workspaces.close"],
    ["close workspace", "workspaces.close"],
  ])("%s still finds %s", (query, action) => {
    const catalog = readVoiceToolCatalog({
      tools: voiceToolsForScope({ projectId: "project", threadId: "room" }),
    });
    expect(selectVoiceTools(catalog, { query }).tools.map((t) => t.action)).toContain(action);
  });

  it("keeps all service families accessible in voice search", () => {
    const query = "email";
    const pages = Array.from(
      { length: Math.ceil(room.length / 12) },
      (_, index) => selectVoiceTools(room, { query, offset: index * 12 }).tools,
    );
    expect(new Set(pages.flat())).toEqual(new Set(room));
  });

  it("keeps a coding session's own search where these tools do not exist", () => {
    const session = readVoiceToolCatalog({
      tools: sessionConversationToolCatalog().map((tool) => ({
        family: "conversation",
        action: tool.action,
        name: tool.action.replaceAll(".", "_"),
        description: tool.action === "notes.list" ? "List notes and internet links." : "Other.",
        inputSchema: { type: "object" },
      })),
    });
    expect(selectVoiceTools(session, { query: "internet" }).tools[0]?.action).toBe("notes.list");
  });
});
