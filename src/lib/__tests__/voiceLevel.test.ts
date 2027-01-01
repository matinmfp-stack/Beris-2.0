// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVoiceMeter } from '../voiceLevel.ts';

/** Sound that is loud only between the two given frequencies. */
function stubAudio(fromHz: number, toHz: number, loudness: number) {
  const close = vi.fn(async () => {});
  const disconnect = vi.fn();
  class FakeContext {
    sampleRate = 48_000;
    state = 'running';
    resume = vi.fn(async () => {});
    close = close;
    createMediaStreamSource = () => ({ connect: vi.fn(), disconnect });
    createAnalyser = () => {
      const node = {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        get frequencyBinCount() {
          return node.fftSize / 2;
        },
        getByteFrequencyData: (into: Uint8Array) => {
          const hz = 48_000 / node.fftSize;
          into.forEach((_, i) => (into[i] = i * hz >= fromHz && i * hz <= toHz ? loudness : 0));
        },
      };
      return node;
    };
  }
  vi.stubGlobal('AudioContext', FakeContext);
  return { close, disconnect };
}

const stream = {} as MediaStream;
afterEach(() => vi.unstubAllGlobals());

describe('the loudness of the microphone', () => {
  it('is five numbers between nothing and one', () => {
    stubAudio(0, 24_000, 255);
    const levels = createVoiceMeter(stream)!.read();
    expect(levels).toHaveLength(5);
    for (const level of levels) expect(level).toBeCloseTo(1);
  });

  it('is nothing in a silent room', () => {
    stubAudio(0, 24_000, 0);
    expect([...createVoiceMeter(stream)!.read()]).toEqual([0, 0, 0, 0, 0]);
  });

  it('puts the voice itself in the middle, where the longest bar is', () => {
    stubAudio(150, 400, 200);
    const levels = createVoiceMeter(stream)!.read();
    expect(Math.max(...levels)).toBe(levels[2]);
  });

  it('lets go of the microphone when the recording ends', () => {
    const { close, disconnect } = stubAudio(0, 1, 0);
    const meter = createVoiceMeter(stream)!;
    meter.close();
    expect(disconnect).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('leaves nothing running when it could not be made', () => {
    const { close } = stubAudio(0, 1, 0);
    const Context = AudioContext as unknown as new () => object;
    vi.stubGlobal('AudioContext', class extends Context { createMediaStreamSource = () => { throw new Error('no audio track'); }; });
    expect(createVoiceMeter(stream)).toBeNull();
    expect(close).toHaveBeenCalled();
  });

  it('is not there in a browser that cannot listen, and the recording goes on without it', () => {
    vi.stubGlobal('AudioContext', undefined);
    expect(createVoiceMeter(stream)).toBeNull();
    vi.stubGlobal('AudioContext', class { constructor() { throw new Error('too many'); } });
    expect(createVoiceMeter(stream)).toBeNull();
  });
});
