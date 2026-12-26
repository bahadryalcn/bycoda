import { OPEN_CONNECTIONS_EVENT } from "./connections";

const ADD_MACHINE = "bycoda:add-machine";
let requested: { link?: string } | undefined;

/**
 * Open the existing machine setup flow, including its native security prompts. A `link` that was
 * opened outside the app is only filled in: the owner still presses Connect.
 */
export function requestMachineAdd(link?: string) {
  requested = link ? { link } : {};
  window.dispatchEvent(new Event(ADD_MACHINE));
  window.dispatchEvent(new Event(OPEN_CONNECTIONS_EVENT));
}

export function takeMachineAddRequest() {
  const pending = requested;
  requested = undefined;
  return pending;
}

export function subscribeMachineAddRequests(listener: () => void) {
  window.addEventListener(ADD_MACHINE, listener);
  return () => window.removeEventListener(ADD_MACHINE, listener);
}
