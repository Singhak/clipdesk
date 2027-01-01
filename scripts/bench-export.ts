// Measures export time of the cheap features against the current edit path.
// Run: npx vite-node scripts/bench-export.ts
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { cutFilterGraph, keptRanges } from '../src/core/cutList';
import { speedFilterGraph, speedPieces, outputLength } from '../src/core/speedRamp';
import { EXPORT_PRESETS, presetArgs } from '../src/core/exportPresets';

const ff = ffmpegPath as unknown as string;
const dir = path.join(os.tmpdir(), 'clipdesk-bench');
mkdirSync(dir, { recursive: true });
const src = path.join(dir, 'source.mp4');
const DURATION = 60;
const RUNS = 3;

if (!existsSync(src)) {
  console.log('Generating 60s 1080x1920@30 source...');
  const r = spawnSync(ff, ['-y', '-f', 'lavfi', '-i', `testsrc2=s=1080x1920:r=30:d=${DURATION}`, '-f', 'lavfi', '-i', `sine=f=300:d=${DURATION}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '14M', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
  if (r.status !== 0) throw new Error(String(r.stderr));
}

// Same encoder settings as FFmpegManager.renderEdit's software fallback
const enc = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-b:v', '14M', '-maxrate', '18M', '-bufsize', '28M'];

// 10 cuts of 1s each (as filler/pause removal would give), 3 idle stretches of 6s sped up 4x
const cuts = Array.from({ length: 10 }, (_, i) => ({ startSec: 3 + i * 5.5, endSec: 4 + i * 5.5 }));
const idle = [{ startSec: 10, endSec: 16 }, { startSec: 26, endSec: 32 }, { startSec: 44, endSec: 50 }];
const kept = keptRanges(cuts, DURATION);
const pieces = speedPieces(cuts, idle, DURATION, 4);
const reels = presetArgs(EXPORT_PRESETS.reels, { width: 1080, height: 1920 });
const small = presetArgs(EXPORT_PRESETS.small, { width: 1080, height: 1920 });

interface Case { name: string; args: string[]; outSec: number }
const out = (n: string) => path.join(dir, n + '.mp4');
const cases: Case[] = [
  { name: 'A  no edit (re-encode)', outSec: DURATION, args: ['-i', src, '-map', '0:v', '-map', '0:a', ...enc, '-c:a', 'aac', '-b:a', '192k', out('a')] },
  { name: 'B  10 cuts (current path)', outSec: kept.reduce((n, r) => n + r.endSec - r.startSec, 0),
    args: ['-i', src, '-filter_complex', cutFilterGraph(kept, DURATION, true), '-map', '[vout]', '-map', '[aout]', ...enc, '-c:a', 'aac', '-b:a', '192k', out('b')] },
  { name: 'C  10 cuts + 3x 4x speed ramps', outSec: outputLength(pieces),
    args: ['-i', src, '-filter_complex', speedFilterGraph(pieces, DURATION, true), '-map', '[vout]', '-map', '[aout]', ...enc, '-c:a', 'aac', '-b:a', '192k', out('c')] },
  { name: 'D  Reels preset (8M, no scale)', outSec: DURATION,
    args: ['-i', src, '-map', '0:v', '-map', '0:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...reels.args, out('d')] },
  { name: 'E  Small preset (720p, 3M)', outSec: DURATION,
    args: ['-i', src, '-vf', small.filter!, '-map', '0:v', '-map', '0:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...small.args, out('e')] }
];

const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
console.log(`\nCPU: ${os.cpus()[0].model} (${os.cpus().length} threads) | source ${DURATION}s 1080x1920@30 | ${RUNS} runs, median\n`);
console.log('case'.padEnd(36), 'out s'.padStart(6), 'time s'.padStart(7), 'x realtime'.padStart(11), 'size MB'.padStart(8));
for (const c of cases) {
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    const r = spawnSync(ff, ['-y', '-v', 'error', ...c.args]);
    if (r.status !== 0) throw new Error(`${c.name}: ${r.stderr}`);
    times.push((performance.now() - t) / 1000);
  }
  const t = median(times);
  const mb = statSync(c.args[c.args.length - 1]).size / 1e6;
  console.log(c.name.padEnd(36), c.outSec.toFixed(1).padStart(6), t.toFixed(2).padStart(7), (c.outSec / t).toFixed(1).padStart(11), mb.toFixed(1).padStart(8));
}
