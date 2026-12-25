import { describe, expect, it } from "vitest";
import { roomManagementDiscovery } from "../../../../host/assistant/management/assistant-management-dispatch";
import { voiceToolsForScope } from "../../../../host/voice/voice-tool-scope";
import { sessionConversationToolCatalog } from "../../../../host/conversation/conversation-tools";
import { assistantSearchAction } from "../../../shared/model/voice-realtime/voiceFeatureLexicon";
import { readVoiceToolCatalog, selectVoiceTools } from "./voiceToolCatalog";

const room = readVoiceToolCatalog({ tools: voiceToolsForScope({ threadId: "room" }) });
const voice = (query: string) => selectVoiceTools(room, { query }).tools.map((t) => t.action);
const text = (query: string) =>
  roomManagementDiscovery("tools.search", { query, limit: 3 }).tools.map((t) => t.action);

describe("everyday words on the voice and text paths", () => {
  it.each([
    ["email", "mail.list"],
    ["e-posta", "mail.list"],
    ["check my email", "mail.list"],
    ["yeni mail var mı", "mail.list"],
    ["yeni mail var mı?", "mail.list"],
    ["maillerimi oku", "mail.list"],
    ["send an email", "mail.send"],
    ["e-posta gönder", "mail.send"],
    ["mail gönder", "mail.send"],
    ["Ali'den gelen maili bul", "mail.search"],
    ["maili yanıtla", "mail.reply"],
    ["takvim", "calendar.events"],
    ["bugün takvimimde ne var", "calendar.events"],
    ["takvimime ekle", "calendar.create"],
    ["toplantı ekle", "calendar.create"],
    ["add a meeting", "calendar.create"],
    ["toplantıyı iptal et", "calendar.delete"],
    ["ışığı kapat", "home.control"],
    ["Işığı aç", "home.control"],
    ["salon ışığını kapat", "home.control"],
    ["turn off the living room lights", "home.control"],
    ["kapıyı kilitle", "home.control"],
    ["termostat", "home.devices"],
    ["smart home", "home.devices"],
    ["akıllı ev", "home.devices"],
    ["akıllı ev cihazları", "home.devices"],
    ["internet", "web.search"],
    ["hava durumu", "web.search"],
    ["web araması", "web.search"],
    ["search the web for flights", "web.search"],
    ["google it", "web.search"],
    ["google'da ara", "web.search"],
    ["neden çalışmıyor", "tools.diagnose"],
    ["sorun ne", "tools.diagnose"],
    ["what's wrong", "tools.diagnose"],
    ["why isn't it working", "tools.diagnose"],
    ["tamir et", "tools.repair"],
  ])("%s finds %s first", (query, action) => {
    expect(voice(query)[0]).toBe(action);
    expect(text(query)[0]).toBe(action);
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

  it.each([
    "gelen kutusu",
    "mail otomasyonu",
    "light theme",
    "light mode",
    "toplantı notu",
    "Chrome'u aç",
    "Google Chrome",
    "web sunucusunu durdur",
    "web page",
    "evet",
    "görevi iptal et",
    "sessions.message",
  ])("%s is not taken for mail, calendar, home or web", (query) => {
    expect(assistantSearchAction(query)).toBeUndefined();
  });

  it("lists the rest of the family after the best match", () => {
    expect(voice("email")).toEqual(expect.arrayContaining(["mail.send", "mail.read"]));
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
