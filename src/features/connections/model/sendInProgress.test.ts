import { expect, it, vi } from "vitest";
import {
  beginSend,
  preparingSend,
  sendInProgress,
  subscribeSendInProgress,
} from "./sendInProgress";

it("lasts until every attempt of the chat has ended, and ends each one once", () => {
  const first = beginSend("chat");
  const second = beginSend("chat");
  first();
  first();
  expect(sendInProgress("chat")).toBe(true);
  expect(sendInProgress("other")).toBe(false);
  second();
  expect(sendInProgress("chat")).toBe(false);
});

it("shares a pane's flag at once, and ends only that pane's attempt", () => {
  const changed = vi.fn();
  const unsubscribe = subscribeSendInProgress(changed);
  const closing = preparingSend("chat");
  const open = preparingSend("chat");
  closing.current = true;
  expect(sendInProgress("chat")).toBe(true);
  closing.current = true;
  open.current = true;
  closing.current = false;
  expect(closing.current).toBe(false);
  expect(open.current).toBe(true);
  expect(sendInProgress("chat")).toBe(true);
  open.current = false;
  expect(sendInProgress("chat")).toBe(false);
  expect(changed).toHaveBeenCalledTimes(4);
  unsubscribe();
});
