import { keptRanges, type TimeRange } from './cutList';

// Per-segment playback speed, built on the same trim/concat idea as cutFilterGraph. Runs only at
// export. At speed 1 it produces the same filters as cutFilterGraph.

export interface SpeedPiece extends TimeRange {
  speed: number;
}

export const MAX_SPEED = 8;

/** Splits the kept video into pieces, running `idle` ranges at `speed` and everything else at 1x */
export function speedPieces(
  cuts: readonly TimeRange[],
  idle: readonly TimeRange[],
  duration: number,
  speed: number
): SpeedPiece[] {
  const s = Math.max(1, Math.min(MAX_SPEED, speed));
  const idleSorted = [...idle].sort((a, b) => a.startSec - b.startSec);
  const out: SpeedPiece[] = [];
  for (const k of keptRanges(cuts, duration)) {
    let at = k.startSec;
    for (const i of idleSorted) {
      const a = Math.max(i.startSec, k.startSec, at);
      const b = Math.min(i.endSec, k.endSec);
      if (b - a < 0.2) continue; // too short to be worth a speed change
      if (a > at) out.push({ startSec: at, endSec: a, speed: 1 });
      out.push({ startSec: a, endSec: b, speed: s });
      at = b;
    }
    if (k.endSec > at) out.push({ startSec: at, endSec: k.endSec, speed: 1 });
  }
  return out;
}

/** atempo only accepts 0.5 to 2 per instance, so larger factors are chained */
export function atempoChain(speed: number): string {
  const parts: string[] = [];
  let left = speed;
  while (left > 2) {
    parts.push('atempo=2');
    left /= 2;
  }
  parts.push(`atempo=${left.toFixed(4)}`);
  return parts.join(',');
}

export function speedFilterGraph(pieces: readonly SpeedPiece[], duration: number, hasAudio: boolean): string {
  const window = (r: TimeRange) =>
    `start=${r.startSec.toFixed(3)}` + (r.endSec >= duration - 0.01 ? '' : `:end=${r.endSec.toFixed(3)}`);
  const chains: string[] = [];
  let joined = '';
  pieces.forEach((r, i) => {
    const fast = r.speed !== 1;
    chains.push(`[0:v]trim=${window(r)},setpts=${fast ? `(PTS-STARTPTS)/${r.speed}` : 'PTS-STARTPTS'}[v${i}]`);
    joined += `[v${i}]`;
    if (hasAudio) {
      chains.push(`[0:a]atrim=${window(r)},asetpts=PTS-STARTPTS${fast ? ',' + atempoChain(r.speed) : ''}[a${i}]`);
      joined += `[a${i}]`;
    }
  });
  chains.push(`${joined}concat=n=${pieces.length}:v=1:a=${hasAudio ? 1 : 0}[vout]${hasAudio ? '[aout]' : ''}`);
  return chains.join(';');
}

/** Duration of the output for these pieces */
export const outputLength = (pieces: readonly SpeedPiece[]): number =>
  pieces.reduce((n, p) => n + (p.endSec - p.startSec) / p.speed, 0);
