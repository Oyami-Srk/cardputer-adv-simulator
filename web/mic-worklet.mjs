class MicrophoneCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blockSize = Math.min(2048, Math.round(sampleRate / 50));
    this.samples = new Int16Array(this.blockSize);
    this.offset = 0;
  }

  process(inputs) {
    const mono = inputs[0]?.[0];
    if (!mono) return true;
    for (const sample of mono) {
      // Preserve the linear range and round off peaks before PCM16 conversion.
      const magnitude = Math.abs(sample);
      const limited = magnitude <= .75 ? sample
        : Math.sign(sample) * (.75 + .25 * Math.tanh((magnitude - .75) * 4));
      this.samples[this.offset++] = Math.round(limited * 32767);
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
        this.samples = new Int16Array(this.blockSize);
        this.offset = 0;
      }
    }
    // Leave the output silent to avoid feeding the microphone back to the host speaker.
    return true;
  }
}

registerProcessor('cardputer-microphone', MicrophoneCapture);
