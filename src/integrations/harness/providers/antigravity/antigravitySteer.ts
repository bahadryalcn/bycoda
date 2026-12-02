// Steering joins a second `session/prompt` into the running turn, which only the
// `agy acp` server supports; agy's headless stream-json runs it as a later turn.
// The Host-reported transport decides, so the flag follows availability probes.
let acpSteer = false;

export function setAntigravitySteerSupported(supported: boolean): void {
  acpSteer = supported;
}

export function antigravitySteerSupported(): boolean {
  return acpSteer;
}
