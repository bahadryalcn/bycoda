/* global AudioWorkletProcessor, registerProcessor */
class VoiceCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    // Wake only. Never delay dictation, live calls, speech or the silence that ends a turn.
    this.quietPeak = options?.processorOptions?.wakeQuietPeak ?? 0;
    this.quietFrames = 0;
    this.peak = 0;
    this.pending = [];
    this.samples = new Int16Array(1024);
    this.offset = 0;
    // Sends the last, shorter block, then an empty message: nothing more was captured.
    this.port.onmessage = () => {
      this.sendPending();
      const rest = this.samples.slice(0, this.offset);
      this.offset = 0;
      this.port.postMessage(rest.buffer, [rest.buffer]);
      this.port.postMessage(null);
    };
  }
  sendPending() {
    if (!this.pending.length) return;
    this.port.postMessage(this.pending, this.pending);
    this.pending = [];
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel)
      for (let i = 0; i < channel.length; i++) {
        const sample = channel[i];
        const value = Math.max(-1, Math.min(1, sample));
        if (this.quietPeak) this.peak = Math.max(this.peak, Math.abs(value));
        this.samples[this.offset++] = value * (value < 0 ? 32768 : 32767);
        if (this.offset === this.samples.length) {
          if (this.quietPeak) {
            this.quietFrames = this.peak <= this.quietPeak ? this.quietFrames + 1 : 0;
            this.peak = 0;
          }
          if (this.quietFrames > 10) {
            this.pending.push(this.samples.buffer);
            if (this.pending.length === 8) this.sendPending();
          } else {
            this.sendPending();
            this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
          }
          this.samples = new Int16Array(1024);
          this.offset = 0;
        }
      }
    return true;
  }
}
registerProcessor("bycoda-voice-capture", VoiceCapture);
