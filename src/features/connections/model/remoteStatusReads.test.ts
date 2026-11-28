import { expect, it, vi } from "vitest";
import {
  forgetRemoteStatusReads,
  registerRemoteStatusReader,
  requestRemoteStatusRead,
} from "./remoteStatusReads";

it("asks a mounted tab to read at once", () => {
  const read = vi.fn();
  const unregister = registerRemoteStatusReader("mounted", read);
  requestRemoteStatusRead("mounted");
  expect(read).toHaveBeenCalledTimes(1);
  unregister();
  requestRemoteStatusRead("mounted");
  expect(read).toHaveBeenCalledTimes(1);
});

it("keeps a request for a tab that is not mounted until it registers, once", () => {
  requestRemoteStatusRead("asleep");
  const read = vi.fn();
  const unregister = registerRemoteStatusReader("asleep", read);
  expect(read).toHaveBeenCalledTimes(1);
  unregister();
  registerRemoteStatusReader("asleep", read)();
  expect(read).toHaveBeenCalledTimes(1);
});

it("drops the requests of closed tabs", () => {
  requestRemoteStatusRead("closed");
  forgetRemoteStatusReads(new Set());
  const read = vi.fn();
  registerRemoteStatusReader("closed", read)();
  expect(read).not.toHaveBeenCalled();
});

it("an old reader's unregister leaves its replacement registered", () => {
  const first = vi.fn();
  const second = vi.fn();
  const unregisterFirst = registerRemoteStatusReader("remounted", first);
  const unregisterSecond = registerRemoteStatusReader("remounted", second);
  unregisterFirst();
  requestRemoteStatusRead("remounted");
  expect(second).toHaveBeenCalledTimes(1);
  expect(first).not.toHaveBeenCalled();
  unregisterSecond();
});
