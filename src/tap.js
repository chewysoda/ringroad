// Plays the raw samples from /audio into the audio graph.
registerProcessor('tap', class extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.step = processorOptions.rate / sampleRate;
    this.size = 1 << 15;
    this.ring = new Float32Array(this.size);
    this.head = 0; this.tail = 0; this.playing = false;
    this.port.onmessage = ({ data }) => {
      for (const v of data) this.ring[this.head++ & (this.size - 1)] = v;
      // Never lag the music: skip ahead when more than 80 ms is waiting.
      if (this.head - this.tail > processorOptions.rate * .08) this.tail = this.head - processorOptions.rate * .03;
    };
  }
  process(_, [[out]]) {
    const need = out.length * this.step + 2;
    if (!this.playing && this.head - this.tail > sampleRate * .015) this.playing = true;
    if (this.playing && this.head - this.tail < need) this.playing = false;
    if (!this.playing) return true;
    for (let i = 0; i < out.length; i++) {
      const at = Math.floor(this.tail), part = this.tail - at, a = this.ring[at & (this.size - 1)], b = this.ring[(at + 1) & (this.size - 1)];
      out[i] = a + (b - a) * part;
      this.tail += this.step;
    }
    return true;
  }
});
