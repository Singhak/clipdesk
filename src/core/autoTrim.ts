import type { CaptionSegment, CaptionWord } from './captionEngine';
import { normalizeCuts, type TimeRange } from './cutList';

// Suggests cuts from the transcript's word timings. Pure and post-recording: nothing here runs
// while recording, so it costs the live compositor nothing.

export const DEFAULT_FILLERS = ['um', 'uh', 'umm', 'uhh', 'er', 'erm', 'ah', 'hmm', 'mm', 'mhm'];

export interface AutoTrimOptions {
  /** Words to remove, compared lowercase with punctuation stripped */
  fillers?: readonly string[];
  /** Pauses between words at least this long are shortened; 0 turns pause trimming off */
  minPauseSec?: number;
  /** How much of a shortened pause stays, so speech doesn't feel clipped */
  keepPauseSec?: number;
  /** Silence at the very start and end of the take is trimmed down to this */
  edgePadSec?: number;
}

const clean = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

const allWords = (segments: readonly CaptionSegment[]): CaptionWord[] =>
  segments.flatMap((s) => s.words).sort((a, b) => a.startSec - b.startSec);

export function fillerCuts(segments: readonly CaptionSegment[], fillers: readonly string[] = DEFAULT_FILLERS): TimeRange[] {
  const set = new Set(fillers);
  return allWords(segments)
    .filter((w) => set.has(clean(w.word)))
    .map((w) => ({ startSec: w.startSec, endSec: w.endSec }));
}

export function pauseCuts(
  segments: readonly CaptionSegment[],
  duration: number,
  { minPauseSec = 0.8, keepPauseSec = 0.25, edgePadSec = 0.3 } = {}
): TimeRange[] {
  const words = allWords(segments);
  if (words.length === 0) return [];
  const cuts: TimeRange[] = [];
  const lead = words[0].startSec - edgePadSec;
  if (lead >= minPauseSec) cuts.push({ startSec: 0, endSec: lead });
  const tail = words[words.length - 1].endSec + edgePadSec;
  if (duration - tail >= minPauseSec) cuts.push({ startSec: tail, endSec: duration });
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].startSec - words[i - 1].endSec;
    if (gap >= minPauseSec) {
      cuts.push({ startSec: words[i - 1].endSec + keepPauseSec / 2, endSec: words[i].startSec - keepPauseSec / 2 });
    }
  }
  return cuts;
}

/** Filler-word and long-pause cuts, ready to feed `addCut` or `normalizeCuts` */
export function suggestAutoCuts(
  segments: readonly CaptionSegment[],
  duration: number,
  opts: AutoTrimOptions = {}
): TimeRange[] {
  const cuts = [...fillerCuts(segments, opts.fillers)];
  if ((opts.minPauseSec ?? 0.8) > 0) {
    cuts.push(
      ...pauseCuts(segments, duration, {
        minPauseSec: opts.minPauseSec,
        keepPauseSec: opts.keepPauseSec,
        edgePadSec: opts.edgePadSec
      })
    );
  }
  return normalizeCuts(cuts, duration);
}
