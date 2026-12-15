// The guest produces mono PCM16 in simulation time. The audio device consumes
// it on a separate, fixed-rate clock. Keep a fractional cursor across packets.
const targetSeconds = .08;
const fadeFrames = Math.ceil(sampleRate * .002);
const hopFrames = Math.round(sampleRate * .024);
const overlap = new Float32Array(Math.round(sampleRate * .008));
for (let i = 0; i < overlap.length; i++) {
  overlap[i] = .5 - .5 * Math.cos(Math.PI * i / overlap.length);
}

class Speaker extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.ring = new Float32Array(65536);
    this.mask = this.ring.length - 1;
    this.keepPitch = options?.processorOptions?.keepPitch ?? true;
    this.reset();
    this.port.onmessage = ({ data }) => {
      if (!data) this.reset();
      else if (data.audio) this.push(data.audio, data.speed);
      else this.keepPitch = data.keepPitch;
    };
  }

  reset() {
    this.seek(0);
    this.write = 0;
    this.rate = 0;
  }

  seek(position) {
    // read tracks guest time. play advances at native pitch between splices.
    this.read = this.play = position;
    this.preserving = this.keepPitch;
    this.untilMatch = hopFrames;
    this.fade = overlap.length;
    this.gain = 0;
  }

  push(audio, speed) {
    const pcm = new DataView(audio);
    const rate = pcm.getUint32(0, true);
    if (rate < 3000 || rate > 192000 || pcm.byteLength <= 4) return;
    if (rate !== this.rate) {
      this.reset();
      this.rate = rate;
      // Start on a deadline, even for effects shorter than the target buffer.
      this.startFrame = currentFrame + Math.round(sampleRate * targetSeconds);
      this.speed = speed;
    }
    this.requestedSpeed = speed;
    for (let offset = 4; offset < pcm.byteLength; offset += 2) {
      this.ring[this.write++ & this.mask] = pcm.getInt16(offset, true) / 32768;
    }
    // Drop stale audio after a long browser stall instead of building up lag.
    const capacity = Math.min(this.mask, Math.ceil(rate * .25));
    if (this.write - this.read > capacity) {
      this.seek(this.write - Math.ceil(rate * targetSeconds * speed));
    }
  }

  sample(position) {
    // Very short effects can end during an overlap. Never read unwritten slots.
    const i = Math.min(this.write - 1, Math.floor(position));
    const a = this.ring[i & this.mask];
    const b = i + 1 < this.write ? this.ring[(i + 1) & this.mask] : a;
    return a + (b - a) * (position - i);
  }

  // WSOLA: match the outgoing overlap against candidates within 6 ms of
  // guest time. Compare decimated samples first, then refine at sample precision.
  match(length) {
    const ref = Math.floor(this.play);
    const radius = Math.round(this.rate * .006);
    const last = this.write - 3 * length - 2;
    const center = Math.min(Math.floor(this.read), last);
    const low = Math.max(0, center - radius);
    const high = Math.min(last, center + radius);
    const stride = Math.max(1, Math.floor(this.rate / 12000));
    let energy = 0;
    for (let j = 0; j < length; j += stride) {
      const x = this.ring[(ref + j) & this.mask];
      energy += x * x;
    }
    if (energy < 1e-8) return center;
    let best = center, score = -Infinity;
    for (let pass = 0; pass < 2; pass++) {
      const from = pass ? Math.max(low, best - stride) : low;
      const to = pass ? Math.min(high, best + stride) : high;
      for (let pos = from; pos <= to; pos += pass ? 1 : stride) {
        let dot = 0, power = 0;
        for (let j = 0; j < length; j += stride) {
          const y = this.ring[(pos + j) & this.mask];
          dot += this.ring[(ref + j) & this.mask] * y;
          power += y * y;
        }
        const similarity = 2 * dot / (energy + power) - .005 * Math.abs(pos - center) / radius;
        if (similarity > score) {
          best = pos;
          score = similarity;
        }
      }
      if (stride === 1) break;
    }
    return best + (this.play - ref);
  }

  splice(position, step, frames) {
    this.oldPlay = this.play;
    this.oldStep = step;
    this.play = position;
    this.fade = 0;
    this.fadeStep = overlap.length / frames;
    this.untilMatch = hopFrames;
  }

  process(_, outputs) {
    if (!this.rate || currentFrame < this.startFrame) return true;
    const out = outputs[0][0];
    const available = (this.write - this.read) / this.rate;
    // Correct clock drift gently. Leave a dead band for normal packet jitter.
    const error = available - targetSeconds * this.requestedSpeed;
    const correction = Math.sign(error) * Math.max(0, Math.abs(error) - .008);
    const desired = Math.max(.05, Math.min(1.1, this.requestedSpeed + 4 * correction));
    this.speed += (desired - this.speed) * Math.min(1, out.length / (sampleRate * .018));
    const native = this.rate / sampleRate;
    const step = native * this.speed;
    const length = Math.min(Math.ceil(native * overlap.length), Math.floor((this.write - 2) / 4));
    if (this.preserving !== this.keepPitch && this.fade >= overlap.length) {
      this.splice(this.read, this.preserving ? native : step, overlap.length);
      this.preserving = this.keepPitch;
    }
    for (let i = 0; i < out.length; i++) {
      if (this.read >= this.write) {
        this.reset();
        break;
      }
      const left = this.write - this.play;
      if (this.preserving && this.fade >= overlap.length && length > 1) {
        // Shorten a hop if a slow producer cannot supply a full window.
        const shortfall = this.write - this.read - left * this.speed;
        const nearEnd = left <= length + native + 1 && shortfall > this.rate * .001;
        if (nearEnd || --this.untilMatch <= 0) {
          this.untilMatch = hopFrames;
          if (nearEnd || Math.abs(this.read - this.play) >= this.rate * .001) {
            const frames = Math.max(1, Math.floor(Math.min(length, left - 1) / native));
            this.splice(this.match(length), native, Math.min(frames, overlap.length));
          }
        }
      }
      let sample = this.sample(this.play);
      if (this.fade < overlap.length) {
        const weight = overlap[Math.floor(this.fade)];
        sample = sample * weight + this.sample(this.oldPlay) * (1 - weight);
        this.oldPlay += this.oldStep;
        this.fade += this.fadeStep;
      }
      // Feather the edges of an actual gap without fading packet boundaries.
      this.gain = Math.min(1, this.gain + 1 / fadeFrames, (this.write - this.read) / (step * fadeFrames));
      out[i] = sample * this.gain;
      this.read += step;
      this.play += this.preserving ? native : step;
    }
    return true;
  }
}

registerProcessor('cardputer-speaker', Speaker);
