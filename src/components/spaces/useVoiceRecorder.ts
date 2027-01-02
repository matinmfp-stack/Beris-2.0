import { useCallback, useEffect, useRef, useState } from 'react';
import { voiceFileName } from '../../lib/messageFiles.ts';
import { canRecordAudio, describeMicrophoneProblem, pickSupportedAudioMimeType } from '../../lib/voiceInput.ts';
import { VOICE_MAX_MS, VOICE_MIN_MS } from '../../types/conversations.ts';

/** How a recording came to its end: the person said so, it reached the longest it may be, or the microphone went away. */
export type VoiceEnd = 'asked' | 'full' | 'cut';

interface Live {
  recorder: MediaRecorder;
  stream: MediaStream;
  startedAt: number;
  /** What to do with it when it stops; `no` throws it away. */
  keep: VoiceEnd | 'no';
  tick: ReturnType<typeof setInterval>;
}

/**
 * A recording for a conversation. The sound stays in this browser until the person sends it; nothing
 * here hands it to a speech service.
 */
export function useVoiceRecorder(handlers: {
  onRecorded: (file: File, durationMs: number, end: VoiceEnd) => void;
  onProblem: (text: string) => void;
}) {
  const [state, setState] = useState<'idle' | 'asking' | 'recording'>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const live = useRef<Live | null>(null);
  /** The question to the browser that is still wanted; an answer to an older one is turned away. */
  const ask = useRef<object | null>(null);
  const to = useRef(handlers);
  to.current = handlers;

  const end = useCallback((keep: VoiceEnd | 'no') => {
    ask.current = null;
    const now = live.current;
    if (!now) {
      setState('idle');
      return;
    }
    now.keep = keep;
    if (now.recorder.state !== 'inactive') now.recorder.stop();
  }, []);

  const start = useCallback(async () => {
    if (live.current || ask.current) return;
    if (!canRecordAudio()) {
      to.current.onProblem('ضبط صدا در این مرورگر ممکن نیست.');
      return;
    }
    const mine = {};
    ask.current = mine;
    setElapsedMs(0);
    setState('asking');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (ask.current !== mine) return;
      ask.current = null;
      setState('idle');
      to.current.onProblem(describeMicrophoneProblem(err));
      return;
    }
    const letGo = () => stream.getTracks().forEach((track) => track.stop());
    // Called off while the browser was asking: the microphone is let go at once.
    if (ask.current !== mine) return letGo();
    ask.current = null;
    try {
      const mime = pickSupportedAudioMimeType();
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const type = mime || recorder.mimeType || 'audio/webm';
      const pieces: BlobPart[] = [];
      const now: Live = {
        recorder,
        stream,
        startedAt: Date.now(),
        // Stopped by nobody, the microphone went away: what was said is kept for the person to decide.
        keep: 'cut',
        tick: setInterval(() => {
          const passed = Date.now() - now.startedAt;
          setElapsedMs(Math.min(passed, VOICE_MAX_MS));
          if (passed >= VOICE_MAX_MS && now.keep === 'cut' && recorder.state !== 'inactive') {
            now.keep = 'full';
            recorder.stop();
          }
        }, 250),
      };
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) pieces.push(event.data);
      };
      recorder.onstop = () => {
        clearInterval(now.tick);
        letGo();
        if (live.current === now) live.current = null;
        setState('idle');
        if (now.keep === 'no') return;
        const durationMs = Math.min(VOICE_MAX_MS, Date.now() - now.startedAt);
        const sound = new Blob(pieces, { type });
        if (durationMs < VOICE_MIN_MS || sound.size < 200) {
          to.current.onProblem('صدایی ضبط نشد. دکمهٔ ضبط را بزنید، صحبت کنید و بعد بفرستید.');
          return;
        }
        to.current.onRecorded(new File([sound], voiceFileName(type), { type: type.split(';')[0] }), Math.round(durationMs), now.keep);
      };
      live.current = now;
      recorder.start();
      setState('recording');
    } catch (err) {
      letGo();
      setState('idle');
      to.current.onProblem(describeMicrophoneProblem(err));
    }
  }, []);

  // The conversation is left: the microphone is let go and nothing of the recording is kept.
  useEffect(
    () => () => {
      ask.current = null;
      const now = live.current;
      if (!now) return;
      live.current = null;
      now.keep = 'no';
      clearInterval(now.tick);
      now.stream.getTracks().forEach((track) => track.stop());
      if (now.recorder.state !== 'inactive') now.recorder.stop();
    },
    []
  );

  return {
    state,
    elapsedMs,
    start,
    /** Ends the recording and hands it over. */
    finish: useCallback(() => end('asked'), [end]),
    /** Ends the recording and throws it away. */
    cancel: useCallback(() => end('no'), [end]),
  };
}
