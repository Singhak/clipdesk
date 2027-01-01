import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import { cutFilterGraph, type TimeRange } from '../src/core/cutList';

export class FFmpegManager {
  private static ffmpegBinaryPath: string | null = null;

  public static getBinaryPath(): string {
    if (this.ffmpegBinaryPath && fs.existsSync(this.ffmpegBinaryPath)) {
      return this.ffmpegBinaryPath;
    }

    // 1. Try ffmpeg-static
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ffmpegStatic = require('ffmpeg-static') as string;
      if (typeof ffmpegStatic === 'string') {
        const unpacked = ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
        if (fs.existsSync(unpacked)) {
          this.ffmpegBinaryPath = unpacked;
          return unpacked;
        }
        if (fs.existsSync(ffmpegStatic)) {
          this.ffmpegBinaryPath = ffmpegStatic;
          return ffmpegStatic;
        }
      }
    } catch {
      // ignore
    }

    // 2. Check bundled or local binaries
    const candidatePaths = [
      path.join(process.resourcesPath || '', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
      path.join(__dirname, '..', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
      path.join(process.cwd(), 'node_modules', 'ffmpeg-static', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
      'ffmpeg' // System PATH fallback
    ];

    for (const p of candidatePaths) {
      if (p === 'ffmpeg' || fs.existsSync(p)) {
        this.ffmpegBinaryPath = p;
        return p;
      }
    }

    return 'ffmpeg';
  }

  public static executePipeline(
    args: string[],
    onProgress?: (data: string) => void,
    cwd?: string
  ): Promise<{ success: boolean; output: string }> {
    return new Promise((resolve, reject) => {
      const binary = FFmpegManager.getBinaryPath();
      const child = spawn(binary, args, { cwd, windowsHide: true });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (d) => {
        const str = d.toString();
        stdout += str;
        if (onProgress) onProgress(str);
      });

      child.stderr.on('data', (d) => {
        const str = d.toString();
        stderr += str;
        if (onProgress) onProgress(str);
      });

      child.on('close', (code) => {
        if (code === 0) {
          resolve({ success: true, output: stdout });
        } else {
          reject(new Error(`FFmpeg exited with code ${code}: ${stderr}`));
        }
      });

      child.on('error', (err) => {
        reject(err);
      });
    });
  }

  public static async hasAudioStream(inputPath: string): Promise<boolean> {
    const ffmpegPath = FFmpegManager.getBinaryPath();
    return new Promise((resolve) => {
      const child = spawn(ffmpegPath, ['-i', inputPath], { windowsHide: true });
      let output = '';
      child.stderr.on('data', (d) => {
        output += d.toString();
      });
      child.on('close', () => {
        resolve(/Audio:\s+/i.test(output));
      });
      child.on('error', () => {
        resolve(false);
      });
    });
  }

  /** True when the first video stream is already H.264, so it can be copied instead of re-encoded */
  public static async isH264(inputPath: string): Promise<boolean> {
    return new Promise((resolve) => {
      const child = spawn(FFmpegManager.getBinaryPath(), ['-i', inputPath], { windowsHide: true });
      let output = '';
      child.stderr.on('data', (d) => (output += d.toString()));
      child.on('close', () => resolve(/Video:\s+h264/i.test(output)));
      child.on('error', () => resolve(false));
    });
  }

  public static async convertToMp4(
    inputPath: string,
    outputPath: string,
    options?: {
      bitrate?: string;
      noiseCancellation?: 'off' | 'studio' | 'fan_killer' | 'mild';
      /** Reports how far into the output the encode has got */
      onSeconds?: (sec: number) => void;
    }
  ): Promise<void> {
    const bitrate = options?.bitrate ?? '12M';
    const noiseMode = options?.noiseCancellation ?? 'studio';
    const hasAudio = await FFmpegManager.hasAudioStream(inputPath);

    // Highly compatible 1080x1920 (or 1920x1080) H.264/AAC MP4 with web-optimized faststart
    // MediaRecorder already made H.264 (at the plan's bitrate): copy it and only clean the audio.
    // Anything else (WebM) is re-encoded.
    const copy = await FFmpegManager.isH264(inputPath);
    const encoder = copy ? ['-c:v', 'copy'] : await FFmpegManager.pickVideoEncoder();
    const args = [
      '-y',
      '-i', inputPath,
      ...encoder,
      ...(copy ? [] : ['-pix_fmt', 'yuv420p', '-b:v', bitrate, '-maxrate', '16M', '-bufsize', '24M'])
    ];

    if (hasAudio) {
      // Audio Filter Chain:
      // - highpass: cuts traffic rumble, desk thumps, AC wind, 50/60Hz hum
      // - afftdn: FFT-based spectral denoiser cutting stationary fan hum, PC fans, and air hiss
      // - agate: dynamic audio gate silencing room noise when speaker is not talking
      // - dynaudnorm: dynamic audio normalizer delivering crisp, punchy voice volume
      let audioFilter: string | null = null;
      if (noiseMode === 'studio') {
        audioFilter = 'highpass=f=85,afftdn=nf=-24:nr=12,agate=range=0.04:threshold=0.03:ratio=2.5:attack=10:release=250,dynaudnorm=p=0.9:m=10';
      } else if (noiseMode === 'fan_killer') {
        audioFilter = 'highpass=f=120,afftdn=nf=-20:nr=18,agate=range=0.02:threshold=0.04:ratio=3:attack=10:release=250,lowpass=f=11000,dynaudnorm=p=0.9:m=10';
      } else if (noiseMode === 'mild') {
        audioFilter = 'highpass=f=70,afftdn=nf=-28:nr=8,dynaudnorm=p=0.9:m=10';
      }

      if (audioFilter) {
        args.push('-af', audioFilter, '-c:a', 'aac', '-b:a', '192k');
      } else if (copy && /\.mp4$/i.test(inputPath)) {
        // Already H.264/MP4 with no audio filter requested: copy the audio stream directly
        args.push('-c:a', 'copy');
      } else {
        args.push('-c:a', 'aac', '-b:a', '192k');
      }
    } else {
      args.push('-an');
    }

      args.push('-movflags', '+faststart', outputPath);

    const onSeconds = options?.onSeconds;
    const onProgress = onSeconds
      ? (data: string) => {
          const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(data);
          if (m) onSeconds(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
        }
      : undefined;
    try {
      await FFmpegManager.executePipeline(args, onProgress);
    } catch (err) {
      // A hardware encoder can still fail on a real clip; the software one always works
      if (encoder[1] === 'libx264') throw err;
      const software = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-b:v', bitrate, '-maxrate', '16M', '-bufsize', '24M'];
      const rest = args.slice(3 + encoder.length + (copy ? 0 : 8));
      await FFmpegManager.executePipeline([...args.slice(0, 3), ...software, ...rest], onProgress);
    }
  }

  private static videoEncoder: Promise<string[]> | null = null;

  /**
   * H.264 encoder args for edits: NVENC or AMF when they really work on this machine (a
   * listed encoder can still fail without the matching GPU or driver), else software x264 ultrafast.
   * Intel QuickSync is left out: on an integrated GPU it measured slower than ultrafast x264.
   * Probed once with a tiny test clip.
   */
  private static pickVideoEncoder(): Promise<string[]> {
    FFmpegManager.videoEncoder ??= (async () => {
      for (const enc of ['h264_nvenc', 'h264_amf']) {
        try {
          await FFmpegManager.executePipeline([
            '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2:r=10',
            '-c:v', enc, '-pix_fmt', 'yuv420p', '-f', 'null', '-'
          ]);
          return ['-c:v', enc];
        } catch {
          // not usable here, try the next one
        }
      }
      return ['-c:v', 'libx264', '-preset', 'ultrafast'];
    })();
    return FFmpegManager.videoEncoder;
  }

  /**
   * Re-encodes the video, keeping only `keep.ranges` when given and burning in an ASS subtitle script
   * when `assPath` is given. The script is referenced by its bare file name from its own directory,
   * which sidesteps filtergraph escaping of Windows paths. onSeconds reports how far into the output
   * the encode has got.
   */
  public static async renderEdit(
    inputPath: string,
    outputPath: string,
    options: { keep?: { ranges: TimeRange[]; duration: number }; assPath?: string; onSeconds?: (sec: number) => void }
  ): Promise<void> {
    const { keep, assPath, onSeconds } = options;
    const hasAudio = await FFmpegManager.hasAudioStream(inputPath);

    const chains: string[] = [];
    let video = '[0:v]';
    let audio: string | null = hasAudio ? '0:a?' : null;
    if (keep) {
      chains.push(cutFilterGraph(keep.ranges, keep.duration, hasAudio));
      video = '[vout]';
      audio = hasAudio ? '[aout]' : null;
    }
    if (assPath) {
      chains.push(`${video}ass=${path.basename(assPath)}[vsub]`);
      video = '[vsub]';
    }

    const build = (encoder: string[]): string[] => {
      const args = ['-y', '-i', inputPath];
      if (chains.length) args.push('-filter_complex', chains.join(';'), '-map', video);
      else args.push('-map', '0:v');
      args.push(...encoder, '-pix_fmt', 'yuv420p', '-b:v', '14M', '-maxrate', '18M', '-bufsize', '28M');
      // No audio filters: the voice was already cleaned when the take was saved
      if (audio) args.push('-map', audio, '-c:a', 'aac', '-b:a', '192k');
      else args.push('-an');
      args.push('-movflags', '+faststart', outputPath);
      return args;
    };
    const onProgress = (data: string) => {
      const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(data);
      if (m && onSeconds) onSeconds(Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]));
    };
    const cwd = assPath ? path.dirname(assPath) : undefined;

    const encoder = await FFmpegManager.pickVideoEncoder();
    try {
      await FFmpegManager.executePipeline(build(encoder), onProgress, cwd);
    } catch (err) {
      // A hardware encoder can still fail on a real clip; the software one always works
      if (encoder[1] === 'libx264') throw err;
      await FFmpegManager.executePipeline(build(['-c:v', 'libx264', '-preset', 'ultrafast']), onProgress, cwd);
    }
  }
}

