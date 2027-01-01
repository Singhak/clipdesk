import { describe, expect, it } from 'vitest';
import type { CaptionSegment } from '../captionEngine';
import { cutFilterGraph, keptRanges } from '../cutList';
import { fillerCuts, pauseCuts, suggestAutoCuts } from '../autoTrim';
import { atempoChain, outputLength, speedFilterGraph, speedPieces } from '../speedRamp';
import { EXPORT_PRESETS, exceedsPlatformLimit, presetArgs } from '../exportPresets';

const seg = (words: [string, number, number][]): CaptionSegment => ({
  id: 's',
  text: words.map((w) => w[0]).join(' '),
  startSec: words[0][1],
  endSec: words[words.length - 1][2],
  words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec }))
});

describe('autoTrim', () => {
  const segs = [seg([['So,', 2, 2.3], ['um,', 2.4, 2.7], ['hello', 2.8, 3.2], ['uh', 5.0, 5.2], ['world.', 5.3, 5.8]])];

  it('finds filler words ignoring case and punctuation', () => {
    expect(fillerCuts(segs)).toEqual([
      { startSec: 2.4, endSec: 2.7 },
      { startSec: 5.0, endSec: 5.2 }
    ]);
  });

  it('shortens long pauses but keeps a little breathing room', () => {
    const cuts = pauseCuts(segs, 10);
    expect(cuts).toContainEqual({ startSec: 0, endSec: 1.7 });
    expect(cuts).toContainEqual({ startSec: 6.1, endSec: 10 });
    const gap = cuts.find((c) => c.startSec > 3 && c.startSec < 4)!;
    expect(gap.startSec).toBeCloseTo(3.325);
    expect(gap.endSec).toBeCloseTo(4.875);
  });

  it('combines both and keeps result normalised', () => {
    const cuts = suggestAutoCuts(segs, 10);
    expect(cuts.every((c, i) => c.endSec > c.startSec && (i === 0 || c.startSec >= cuts[i - 1].endSec))).toBe(true);
  });

  it('does nothing without words', () => {
    expect(suggestAutoCuts([], 10)).toEqual([]);
  });
});

describe('speedRamp', () => {
  it('splits kept video around idle ranges', () => {
    const pieces = speedPieces([{ startSec: 0, endSec: 1 }], [{ startSec: 4, endSec: 8 }], 10, 4);
    expect(pieces).toEqual([
      { startSec: 1, endSec: 4, speed: 1 },
      { startSec: 4, endSec: 8, speed: 4 },
      { startSec: 8, endSec: 10, speed: 1 }
    ]);
    expect(outputLength(pieces)).toBeCloseTo(3 + 1 + 2);
  });

  it('chains atempo above 2x', () => {
    expect(atempoChain(4)).toBe('atempo=2,atempo=2.0000');
    expect(atempoChain(1.5)).toBe('atempo=1.5000');
  });

  it('matches cutFilterGraph when nothing is sped up', () => {
    const kept = keptRanges([{ startSec: 2, endSec: 3 }], 10);
    const plain = speedFilterGraph(kept.map((k) => ({ ...k, speed: 1 })), 10, true);
    expect(plain).toBe(cutFilterGraph(kept, 10, true));
  });

  it('ignores idle ranges that are too short', () => {
    expect(speedPieces([], [{ startSec: 1, endSec: 1.1 }], 5, 4)).toEqual([{ startSec: 0, endSec: 5, speed: 1 }]);
  });
});

describe('exportPresets', () => {
  it('only scales when the source differs', () => {
    expect(presetArgs(EXPORT_PRESETS.reels, { width: 1080, height: 1920 }).filter).toBeNull();
    expect(presetArgs(EXPORT_PRESETS.small, { width: 1080, height: 1920 }).filter).toBe('scale=720:1280:flags=bicubic');
  });
  it('flags clips over the platform limit', () => {
    expect(exceedsPlatformLimit(EXPORT_PRESETS.shorts, 200)).toBe(true);
    expect(exceedsPlatformLimit(EXPORT_PRESETS.small, 9999)).toBe(false);
  });
});
