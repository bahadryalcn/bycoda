import { expect, it } from "vitest";
import { parseVoiceEarlyStart, parseVoiceInstantCommand } from "./voiceInstantCommands";

it.each([
  ["Open Calendar.", { kind: "open", app: "Calendar" }],
  ["Takvim'i aç", { kind: "open", app: "Calendar" }],
  ["TAKVİMİ AÇ!", { kind: "open", app: "Calendar" }],
  ["Spotify’ı aç", { kind: "open", app: "Spotify" }],
  ["Chrome'u öne getir", { kind: "focus", app: "Chrome" }],
  ["Takvimi öne getir", { kind: "focus", app: "Calendar" }],
  ["Hesap Makinesi'ni öne getir", { kind: "focus", app: "Calculator" }],
  ["Hesap Makinesi’ni aç", { kind: "open", app: "Calculator" }],
  ["Takvim’e geç", { kind: "focus", app: "Calendar" }],
  ["Focus Visual Studio Code", { kind: "focus", app: "Visual Studio Code" }],
  ["Pencereyi geri yükle", { kind: "window", action: "restore" }],
  ["Minimize the window", { kind: "window", action: "minimize" }],
  ["Pencereyi büyüt", { kind: "window", action: "maximize" }],
  ["Scroll down", { kind: "scroll", direction: "down" }],
  ["Yukarı kaydır", { kind: "scroll", direction: "up" }],
  ["Volume up", { kind: "key", keys: "volume_up" }],
  ["Sesi kıs", { kind: "key", keys: "volume_down" }],
  ["Set volume to 100%", { kind: "volume", level: 100 }],
  ["Sesi yüzde 42 yap", { kind: "volume", level: 42 }],
  ["Sesi %30'a ayarla", { kind: "volume", level: 30 }],
  ["Mute", { kind: "mute" }],
  ["Sesi kapat", { kind: "mute" }],
  ["Müziği duraklat", { kind: "key", keys: "media_play_pause" }],
  ["Play music", { kind: "key", keys: "media_play_pause" }],
  ["Next track", { kind: "key", keys: "media_next" }],
  ["Önceki şarkıya geç", { kind: "key", keys: "media_prev" }],
] as const)("matches one complete command: %s", (text, command) => {
  expect(parseVoiceInstantCommand(text)).toEqual(command);
  expect(parseVoiceEarlyStart(text)).toBeUndefined();
});

it.each([
  "Open Calendar and read tomorrow",
  "open Calendar later",
  "we should open Calendar",
  "open Calendar?",
  "Chrome'u aç？",
  "Don't open Chrome",
  "do not scroll down",
  "Takvim'i açma",
  "Takvim'i açar mısın",
  "Sesi kısma",
  "sesi aç mı",
  "open Calendar or Mail",
  "bring an unknown app to the front",
  "open Unknown",
  "open C:\\foo.exe",
  "open it",
  "open",
  "set volume to 101",
  "set volume to -1",
  "Close Calendar",
  "delete the file",
  "send mail",
  "type open Calendar",
  "restart",
  "Kapat",
  "bilgisayarı kapat",
  "Takvim'i sil",
  "next",
  "mute my mic",
  "scroll down twice",
])("leaves extra words, unsafe or ambiguous requests to the model: %s", (text) => {
  expect(parseVoiceInstantCommand(text)).toBeUndefined();
});

it.each(["Open Calendar and check", "Takvim’i aç ve", "open Calendar, then check"])(
  "recognizes only the opening clause of %s",
  (text) => expect(parseVoiceEarlyStart(text)).toEqual({ kind: "open", app: "Calendar" }),
);
it.each([
  "open Calendar android",
  "open Calendar now and",
  "open Calendar and cancel",
  "open Calendar and read?",
  "Takvim'i aç veya",
  "Takvim’i açma ve",
  "Takvim’i aç ve vazgeç",
  "open terminal and",
  "open Calendar, or Mail",
  "open Calendar, wait a second",
  "Takvim'i aç, ya da Posta'yı",
  "open Calendar and actually",
  "mute and",
  "scroll down and read",
  "volume up, then",
  "open Unlisted and",
  "focus Mail or Calendar and",
  "don't open Calendar and",
])("does not speculate on %s", (text) => expect(parseVoiceEarlyStart(text)).toBeUndefined());
