const preferenceKey = 'inhouses:ready-sound', volumeKey = 'inhouses:ready-sound-volume', changeEvent = 'inhouses:ready-sound-changed';
const clampVolume = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : .5;
export const readySoundUrl = '/sounds/inhouse-match-ready.mp3';

export function readySoundEnabled() {
  try { return localStorage.getItem(preferenceKey) !== 'off'; } catch { return true; }
}
export function readySoundVolume() {
  try { const saved = localStorage.getItem(volumeKey); return saved === null ? .5 : clampVolume(Number(saved)); } catch { return .5; }
}
export function setReadySoundVolume(volume) {
  const value = clampVolume(volume);
  try { localStorage.setItem(volumeKey, String(value)); } catch { /* Optional browser preference. */ }
  sound.updateVolume(value);
  window.dispatchEvent(new Event(changeEvent));
}
export function subscribeReadySound(listener) {
  window.addEventListener(changeEvent, listener); window.addEventListener('storage', listener);
  return () => { window.removeEventListener(changeEvent, listener); window.removeEventListener('storage', listener); };
}
export function setReadySoundEnabled(enabled) {
  try { localStorage.setItem(preferenceKey, enabled ? 'on' : 'off'); } catch { /* Optional browser preference. */ }
  if (!enabled) stopInhouseReadySound();
  window.dispatchEvent(new Event(changeEvent));
}

// One decoded clip and one AudioContext per tab. Unlock it during Join queue's
// user gesture, then play from the private ready event even on another page.
export function createReadySound({ createContext, fetchImpl, enabled, volume = () => .5 }) {
  let context, buffer, loading, playing, generation = 0;
  async function load() {
    if (buffer) return buffer;
    if (!loading) loading = (async () => {
      const response = await fetchImpl(readySoundUrl, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Error('Ready sound unavailable');
      buffer = await context.decodeAudioData(await response.arrayBuffer());
      return buffer;
    })().finally(() => { loading = null; });
    return loading;
  }
  async function prepare() {
    try {
      if (!enabled() || clampVolume(volume()) === 0) return false;
      context ||= createContext();
      if (!context) return false;
      const resumed = context.state === 'running' ? Promise.resolve() : context.resume();
      await Promise.all([resumed, load()]);
      return context.state === 'running';
    } catch { return false; }
  }
  function updateVolume(value = volume()) {
    if (playing) playing.gain.gain.value = clampVolume(value);
  }
  function stop() {
    generation++;
    if (playing) {
      const previous = playing; playing = null; previous.source.onended = null;
      try { previous.source.stop(); } catch { /* A source that failed to start is already silent. */ }
      previous.source.disconnect(); previous.gain.disconnect();
    }
  }
  async function play({ isCurrent = () => true } = {}) {
    stop(); const requested = generation;
    if (!await prepare() || requested !== generation || !enabled() || clampVolume(volume()) === 0 || !isCurrent()) return false;
    try {
      const source = context.createBufferSource(), gain = context.createGain();
      source.buffer = buffer; source.loop = false; gain.gain.value = clampVolume(volume());
      source.connect(gain); gain.connect(context.destination);
      playing = { source, gain };
      source.onended = () => { source.disconnect(); gain.disconnect(); if (playing?.source === source) playing = null; };
      source.start(); return true;
    } catch { stop(); return false; }
  }
  return { prepare, play, stop, updateVolume };
}

const sound = createReadySound({
  createContext: () => { const Context = window.AudioContext || window.webkitAudioContext; return Context ? new Context() : null; },
  fetchImpl: (...args) => fetch(...args), enabled: readySoundEnabled, volume: readySoundVolume,
});
export const prepareInhouseReadySound = () => sound.prepare();
export const playInhouseReadySound = options => sound.play(options);
export const stopInhouseReadySound = () => sound.stop();
