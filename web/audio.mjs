import { errorText, setText, t } from './i18n.mjs';
import microphoneWorkletUrl from './mic-worklet.mjs?url&no-inline';
import speakerWorkletUrl from './speaker-worklet.mjs?url&no-inline';

const enabled = document.getElementById('speaker-enabled');
const keepPitch = document.getElementById('keep-pitch');
const pitchHint = document.getElementById('pitch-hint');
const status = document.getElementById('audio-status');
const microphoneButton = document.getElementById('microphone');
const microphoneStatus = document.getElementById('mic-status');
const gainSlider = document.getElementById('mic-gain');
const gainValue = document.getElementById('mic-gain-value');
const sources = new Set();
let audioContext;
let microphone;
let microphoneSink;
let micModule;
let speakerModule;
let speaker;
let nextTime = 0;
let pitchSupported = typeof AudioWorkletNode !== 'undefined';
const pitchKey = 'cardputer-sim.keep-pitch';
try {
  keepPitch.checked = localStorage.getItem(pitchKey) !== 'false';
} catch { /* Private browsing may restrict storage. */ }

function updatePitchControl() {
  keepPitch.disabled = !enabled.checked || !pitchSupported;
  setText(pitchHint, !pitchSupported ? 'pitchFallback'
    : keepPitch.checked ? 'pitchOn'
      : 'pitchOff');
}
updatePitchControl();
keepPitch.onchange = () => {
  updatePitchControl();
  speaker?.port.postMessage({ keepPitch: keepPitch.checked });
  try {
    localStorage.setItem(pitchKey, String(keepPitch.checked));
  } catch { /* The setting still applies to this session. */ }
};

export async function activateSpeaker() {
  if (!enabled.checked) return;
  try {
    audioContext ??= new AudioContext({ latencyHint: 'interactive' });
    if (audioContext.state !== 'running') await audioContext.resume();
    setText(status, '');
    pitchSupported = !!audioContext.audioWorklet;
    updatePitchControl();
    if (audioContext.audioWorklet && !speaker) {
      speakerModule ??= audioContext.audioWorklet.addModule(speakerWorkletUrl);
      await speakerModule;
      if (speaker || !enabled.checked) return;
      speaker = new AudioWorkletNode(audioContext, 'cardputer-speaker', {
        numberOfInputs: 0, outputChannelCount: [1],
        processorOptions: { keepPitch: keepPitch.checked },
      });
      speaker.connect(audioContext.destination);
      stopSpeaker();
    }
  } catch (error) {
    speakerModule = undefined;
    if (audioContext?.state === 'running') {
      pitchSupported = false;
      updatePitchControl();
    } else setText(status, () => t('speakerFailed', errorText(error.message)));
  }
}

export function stopSpeaker() {
  speaker?.port.postMessage(null);
  for (const source of sources) source.stop();
  sources.clear();
  nextTime = 0;
}

export function playSpeaker(audio, speed = 1) {
  if (!enabled.checked || audioContext?.state !== 'running') return;
  if (speaker) {
    speaker.port.postMessage({ audio, speed }, [audio]);
    return;
  }
  // Non-secure HTTP contexts may lack AudioWorklet.
  const data = new DataView(audio);
  const rate = data.getUint32(0, true);
  if (rate < 3000 || rate > 192000) return;
  const frameCount = (audio.byteLength - 4) / 2;
  const now = audioContext.currentTime;
  if (nextTime > now + 0.18) return;

  const buffer = audioContext.createBuffer(1, frameCount, rate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < frameCount; i++) {
    channel[i] = data.getInt16(4 + 2 * i, true) / 32768;
  }
  const source = audioContext.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = speed;
  source.connect(audioContext.destination);
  source.onended = () => sources.delete(source);
  sources.add(source);

  if (nextTime < now) nextTime = now + 0.045;
  source.start(nextTime);
  nextTime += buffer.duration / speed;
}

enabled.addEventListener('change', () => {
  updatePitchControl();
  if (enabled.checked) activateSpeaker();
  else stopSpeaker();
});

export function setMicrophoneSink(sink) {
  microphoneSink = sink;
}

function inputGain() {
  return 10 ** (gainSlider.valueAsNumber / 20);
}

gainSlider.addEventListener('input', () => {
  gainValue.value = gainSlider.value + ' dB';
  microphone?.gain?.gain.setTargetAtTime(inputGain(), audioContext.currentTime, .01);
});

function stopMicrophone() {
  const input = microphone;
  if (!input) return;
  microphone = undefined;
  input.source?.disconnect();
  input.gain?.disconnect();
  if (input.capture) {
    input.capture.port.onmessage = null;
    input.capture.disconnect();
  }
  for (const track of input.stream?.getTracks() ?? []) track.stop();
  microphoneSink?.(null);
  setText(microphoneButton, 'micOn');
  microphoneButton.setAttribute('aria-pressed', 'false');
  setText(microphoneStatus, '');
}

async function startMicrophone() {
  const input = {};
  microphone = input;
  setText(microphoneButton, 'micOff');
  microphoneButton.setAttribute('aria-pressed', 'true');
  setText(microphoneStatus, 'micRequest');
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('secure');
    audioContext ??= new AudioContext({ latencyHint: 'interactive' });
    await audioContext.resume();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: false },
    });
    if (microphone !== input) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    input.stream = stream;
    micModule ??= audioContext.audioWorklet.addModule(microphoneWorkletUrl)
      .catch(error => {
        micModule = undefined;
        throw error;
      });
    await micModule;
    if (microphone !== input) return;
    input.source = audioContext.createMediaStreamSource(stream);
    input.gain = audioContext.createGain();
    input.gain.gain.value = inputGain();
    input.capture = new AudioWorkletNode(audioContext, 'cardputer-microphone', {
      channelCount: 1,
      outputChannelCount: [1],
    });
    input.capture.port.onmessage = ({ data }) => microphoneSink?.(data, audioContext.sampleRate);
    input.source.connect(input.gain).connect(input.capture).connect(audioContext.destination);
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (microphone === input) stopMicrophone();
      });
    }
    setText(microphoneStatus, 'micActive');
  } catch (error) {
    if (microphone !== input) return;
    stopMicrophone();
    setText(microphoneStatus, () => t('micFailed', errorText(error.message)));
  }
}

microphoneButton.addEventListener('click', () => {
  if (microphone) stopMicrophone();
  else startMicrophone();
});
addEventListener('pagehide', stopMicrophone);
