// Export settings per destination. Applied when encoding, never while recording.

export type ExportPresetId = 'reels' | 'shorts' | 'tiktok' | 'small' | 'archive';

export interface ExportPreset {
  id: ExportPresetId;
  label: string;
  width: number;
  height: number;
  fps: number;
  videoKbps: number;
  maxKbps: number;
  audioKbps: number;
  /** Platform cap on clip length, for a warning; 0 means none */
  maxSeconds: number;
}

export const EXPORT_PRESETS: Record<ExportPresetId, ExportPreset> = {
  reels: { id: 'reels', label: 'Instagram Reels', width: 1080, height: 1920, fps: 30, videoKbps: 8000, maxKbps: 10000, audioKbps: 128, maxSeconds: 180 },
  shorts: { id: 'shorts', label: 'YouTube Shorts', width: 1080, height: 1920, fps: 30, videoKbps: 10000, maxKbps: 14000, audioKbps: 192, maxSeconds: 180 },
  tiktok: { id: 'tiktok', label: 'TikTok', width: 1080, height: 1920, fps: 30, videoKbps: 8000, maxKbps: 10000, audioKbps: 128, maxSeconds: 600 },
  small: { id: 'small', label: 'Small file (720p)', width: 720, height: 1280, fps: 30, videoKbps: 3000, maxKbps: 4000, audioKbps: 96, maxSeconds: 0 },
  archive: { id: 'archive', label: 'High quality', width: 1080, height: 1920, fps: 60, videoKbps: 14000, maxKbps: 18000, audioKbps: 192, maxSeconds: 0 }
};

/** ffmpeg args for the preset's rate control; a scale filter only when the source isn't already the target size */
export function presetArgs(
  p: ExportPreset,
  source?: { width: number; height: number }
): { filter: string | null; args: string[] } {
  const needsScale = !!source && (source.width !== p.width || source.height !== p.height);
  return {
    filter: needsScale ? `scale=${p.width}:${p.height}:flags=bicubic` : null,
    args: ['-b:v', `${p.videoKbps}k`, '-maxrate', `${p.maxKbps}k`, '-bufsize', `${p.maxKbps * 2}k`, '-r', String(p.fps), '-c:a', 'aac', '-b:a', `${p.audioKbps}k`]
  };
}

export const exceedsPlatformLimit = (p: ExportPreset, seconds: number): boolean =>
  p.maxSeconds > 0 && seconds > p.maxSeconds;
