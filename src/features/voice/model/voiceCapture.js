/* global AudioWorkletProcessor, registerProcessor */
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(1024);
    this.offset = 0;
    // Sends the last, shorter block, then an empty message: nothing more was captured.
    this.port.onmessage = () => {
      const rest = this.samples.slice(0, this.offset);
      this.offset = 0;
      this.port.postMessage(rest.buffer, [rest.buffer]);
      this.port.postMessage(null);
    };
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel)
      for (const sample of channel) {
        const value = Math.max(-1, Math.min(1, sample));
        this.samples[this.offset++] = value * (value < 0 ? 32768 : 32767);
        if (this.offset === this.samples.length) {
          this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
          this.samples = new Int16Array(1024);
          this.offset = 0;
        }
      }
    return true;
  }
}
registerProcessor("bycoda-voice-capture", VoiceCapture);
