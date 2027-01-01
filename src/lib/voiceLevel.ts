/** How loud the microphone is right now, for the five bars the island draws while it listens. Nothing is kept. */
export interface VoiceMeter {
  /** Five levels, 0..1, from the first bar to the last. */
  read(): readonly number[];
  close(): void;
}

/** The voice itself (up to 400 Hz) moves the long bar in the middle, its overtones the bars beside it. */
const BANDS_HZ: ReadonlyArray<readonly [from: number, to: number]> = [
  [1400, 2600],
  [400, 800],
  [100, 400],
  [800, 1400],
  [2600, 4500],
];

/** Null where the browser cannot listen; the recording itself does not need it. */
export function createVoiceMeter(stream: MediaStream): VoiceMeter | null {
  if (typeof AudioContext === 'undefined') return null;
  let made: AudioContext | null = null;
  try {
    const context = new AudioContext();
    made = context;
    if (context.state === 'suspended') void context.resume().catch(() => {});
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    // The island smooths the bars itself; here only the flicker between two reads is taken out.
    analyser.smoothingTimeConstant = 0.5;
    source.connect(analyser);
    const bins = new Uint8Array(analyser.frequencyBinCount);
    const hzPerBin = context.sampleRate / analyser.fftSize;
    return {
      read: () => {
        analyser.getByteFrequencyData(bins);
        return BANDS_HZ.map(([from, to]) => {
          const first = Math.ceil(from / hzPerBin);
          const last = Math.max(first + 1, Math.ceil(to / hzPerBin));
          let sum = 0;
          for (let i = first; i < last; i++) sum += bins[i] ?? 0;
          return sum / (last - first) / 255;
        });
      },
      close: () => {
        source.disconnect();
        void context.close().catch(() => {});
      },
    };
  } catch {
    void made?.close().catch(() => {});
    return null;
  }
}
