/**
 * Runs `run` at once, or after the field's IME input has ended and its final text is in the
 * field. Writing to the field earlier would break that input. Returns how to cancel it.
 */
export function afterComposition(
  field: HTMLTextAreaElement | null,
  composing: () => boolean,
  run: () => void,
): () => void {
  if (!field || !composing()) {
    run();
    return () => {};
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    field.removeEventListener("compositionend", settle);
  };
  const settle = () => {
    clearTimeout(timer);
    // Some engines send the final input event after compositionend.
    timer = setTimeout(() => {
      if (composing()) return;
      stop();
      run();
    }, 0);
  };
  field.addEventListener("compositionend", settle);
  return stop;
}
