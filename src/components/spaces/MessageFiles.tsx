import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, FileText, Film, ImageOff, Pause, Play, X } from 'lucide-react';
import { fetchFileBlob, type FileUrls } from '../../lib/fileUpload.ts';
import { durationWords, fileSizeWords } from '../../lib/messageFiles.ts';
import type { MessageFile } from '../../types/conversations.ts';
import { trapTabKey } from '../os/GlassPrimitives.tsx';

const said = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'فایل دریافت نشد. دوباره تلاش کنید.');

interface Shared {
  token: string;
  /** Pictures and recordings of this conversation, each asked for once. */
  urls: FileUrls;
  /** Inside the writer's own bubble, which is coloured. */
  mine: boolean;
}

/** What a message carries: pictures shown, recordings played in place, everything else handed over when pressed. */
export function MessageFiles({ files, token, urls, mine }: Shared & { files: readonly MessageFile[] }) {
  const pictures = files.filter((f) => f.kind === 'image');
  const rest = files.filter((f) => f.kind !== 'image');
  return (
    // A press on a file is not a press on the bubble.
    <div className="space-y-1.5 py-0.5" onClick={(e) => e.stopPropagation()}>
      {pictures.length > 0 && (
        <div className={pictures.length === 1 ? '' : 'grid grid-cols-2 gap-1'}>
          {pictures.map((file) => (
            <Picture key={file.id} file={file} urls={urls} alone={pictures.length === 1} />
          ))}
        </div>
      )}
      {rest.map((file) =>
        file.kind === 'audio' ? (
          <Recording key={file.id} file={file} urls={urls} mine={mine} />
        ) : (
          <Paper key={file.id} file={file} token={token} mine={mine} />
        )
      )}
    </div>
  );
}

/** Asks for a file's address in the browser's memory when `wanted` turns true. */
function useFileUrl(urls: FileUrls, fileId: string, wanted: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!wanted) return;
    let here = true;
    setProblem(null);
    urls.get(fileId).then(
      (made) => { if (here) setUrl(made); },
      (err: unknown) => { if (here) setProblem(said(err)); }
    );
    return () => { here = false; };
  }, [urls, fileId, wanted, turn]);
  return { url, problem, again: () => setTurn((n) => n + 1) };
}

function Picture({ file, urls, alone }: { file: MessageFile; urls: FileUrls; alone: boolean }) {
  const frame = useRef<HTMLButtonElement | null>(null);
  // Asked for when it comes near the part of the conversation that is on screen.
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const [large, setLarge] = useState(false);
  const { url, problem, again } = useFileUrl(urls, file.id, near);

  useEffect(() => {
    if (near || !frame.current) return;
    const watcher = new IntersectionObserver(
      (seen) => {
        if (seen.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '400px 0px' }
    );
    watcher.observe(frame.current);
    return () => watcher.disconnect();
  }, [near]);

  return (
    <>
      <button
        ref={frame}
        type="button"
        aria-label={`بزرگ دیدن ${file.name}`}
        onClick={() => (problem ? again() : setLarge(true))}
        // The frame has its size before the picture comes, so the conversation does not jump.
        className={`block cursor-pointer overflow-hidden rounded-xl bg-black/10 ${alone ? 'h-44 w-60 max-w-full' : 'aspect-square w-full min-w-24'}`}
      >
        {url && <img src={url} alt={file.name} className="h-full w-full object-cover" />}
        {problem && (
          <span role="alert" className="flex h-full flex-col items-center justify-center gap-1 px-2 text-center text-[12px] leading-5">
            <ImageOff className="size-5" aria-hidden />
            {problem}
          </span>
        )}
      </button>
      {large && url && <LargePicture file={file} url={url} onClose={() => setLarge(false)} />}
    </>
  );
}

function LargePicture({ file, url, onClose }: { file: MessageFile; url: string; onClose: () => void }) {
  const close = useRef<HTMLButtonElement | null>(null);
  const view = useRef<HTMLDivElement | null>(null);
  // The keyboard comes here while the picture is open and goes back to where it was after.
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus();
    return () => before?.focus();
  }, []);
  return createPortal(
    <div
      ref={view}
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      onKeyDown={(e) => {
        // It stands over the conversation (and over the sheet that holds it on a phone): keys stay here.
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
        else trapTabKey(e, view.current);
      }}
      onClick={onClose}
      className="fixed inset-0 z-[200] flex flex-col bg-black/85 text-white"
    >
      <div className="flex items-center gap-2 p-2 sm:p-3" onClick={(e) => e.stopPropagation()}>
        <button ref={close} type="button" aria-label="بستن" onClick={onClose} className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-white/15">
          <X className="size-5" aria-hidden />
        </button>
        <div dir="auto" className="min-w-0 flex-1 truncate text-[13px]">{file.name}</div>
        <a href={url} download={file.name} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium hover:bg-white/15">
          <Download className="size-4" aria-hidden />
          دریافت
        </a>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-2 pb-4">
        <img src={url} alt={file.name} onClick={(e) => e.stopPropagation()} className="max-h-full max-w-full rounded-lg object-contain" />
      </div>
    </div>,
    document.body
  );
}

function Recording({ file, urls, mine }: { file: MessageFile; urls: FileUrls; mine: boolean }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [wanted, setWanted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState<number | null>(file.durationMs);
  const { url, problem, again } = useFileUrl(urls, file.id, wanted);

  // The first press asks for the recording; it starts as soon as it is here.
  useEffect(() => {
    if (!url || !audio.current || !wanted) return;
    void audio.current.play().then(() => setPlaying(true), () => setPlaying(false));
  }, [url, wanted]);

  const press = () => {
    if (problem) return again();
    if (!url) return setWanted(true);
    const player = audio.current;
    if (!player) return;
    if (playing) {
      player.pause();
      setPlaying(false);
    } else {
      void player.play().then(() => setPlaying(true), () => setPlaying(false));
    }
  };
  const total = length ?? 0;
  const part = total > 0 ? Math.min(100, (at / total) * 100) : 0;
  const waiting = wanted && !url && !problem;

  return (
    <div role="group" aria-label={`صدا، ${durationWords(length) || fileSizeWords(file.size)}`} className="w-60 max-w-full">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-label={playing ? 'ایست' : 'پخش'}
          aria-busy={waiting}
          onClick={press}
          className={`inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full ${mine ? 'bg-white/20' : 'bg-[var(--brand-primary)] text-white'} ${waiting ? 'animate-pulse' : ''}`}
        >
          {playing ? <Pause className="size-5" aria-hidden /> : <Play className="size-5" aria-hidden />}
        </button>
        <div className="min-w-0 flex-1">
          <div className={`h-1 overflow-hidden rounded-full ${mine ? 'bg-white/30' : 'bg-[var(--border-hairline)]'}`}>
            <div className={`h-full rounded-full ${mine ? 'bg-white' : 'bg-[var(--brand-primary)]'}`} style={{ width: `${part}%` }} />
          </div>
          <div className="mt-1 text-[12px] leading-4 tabular-nums opacity-80">
            {playing || at > 0 ? `${durationWords(at)} از ${durationWords(total)}` : durationWords(length) || fileSizeWords(file.size)}
          </div>
        </div>
      </div>
      {problem && <div role="alert" className="mt-1 text-[12px] leading-5">{problem}</div>}
      <audio
        ref={audio}
        src={url ?? undefined}
        preload="none"
        className="hidden"
        onTimeUpdate={(e) => setAt(e.currentTarget.currentTime * 1000)}
        onLoadedMetadata={(e) => {
          // What the sender measured is kept; the file's own length fills in when there was none.
          const own = e.currentTarget.duration;
          if (length === null && Number.isFinite(own)) setLength(own * 1000);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setAt(0);
        }}
      />
    </div>
  );
}

/** A paper, a film, anything that is kept: shown by name and size, and fetched only when somebody wants it. */
function Paper({ file, token, mine }: { file: MessageFile; token: string; mine: boolean }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const take = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const url = URL.createObjectURL(await fetchFileBlob({ token, fileId: file.id }));
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // The browser has its copy by then.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      setProblem(said(err));
    } finally {
      setBusy(false);
    }
  };
  const Icon = file.kind === 'video' ? Film : FileText;
  return (
    <div className="w-64 max-w-full">
      <button
        type="button"
        aria-label={`دریافت ${file.name}`}
        aria-busy={busy}
        onClick={() => void take()}
        className={`flex min-h-14 w-full cursor-pointer items-center gap-2.5 rounded-xl p-2 text-start ${mine ? 'bg-white/15 hover:bg-white/25' : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated,var(--bg-surface))]'}`}
      >
        <span className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${mine ? 'bg-white/20' : 'bg-[var(--bg-surface-muted)] text-[var(--brand-primary)]'}`}>
          <Icon className="size-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span dir="auto" className="block truncate text-[13px] font-medium leading-5">{file.name}</span>
          <span className="block text-[12px] leading-4 tabular-nums opacity-80">{busy ? 'در حال دریافت…' : fileSizeWords(file.size)}</span>
        </span>
        <Download className={`size-4 shrink-0 opacity-70 ${busy ? 'animate-pulse' : ''}`} aria-hidden />
      </button>
      {problem && <div role="alert" className="mt-1 text-[12px] leading-5">{problem}</div>}
    </div>
  );
}
