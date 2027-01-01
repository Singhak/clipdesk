import React, { useCallback, useEffect, useState, useRef } from 'react';
import {
  Download,
  CheckCircle,
  Share2,
  Copy,
  RefreshCw,
  Crown,
  Terminal,
  Sparkles,
  Scissors,
  Subtitles,
  Link as LinkIcon
} from 'lucide-react';
import { InstagramIcon, YoutubeIcon } from './SocialIcons';
import { LicenseInfo, LayoutMode } from '../core/types';
import { ExportEngine } from '../core/exportEngine';
import { CutEditor } from './CutEditor';
import { remapCaptions, type TimeRange } from '../core/cutList';
import { CaptionsGenerator } from './CaptionsGenerator';
import {
  CaptionSegment,
  CaptionStyleId,
  CAPTION_STYLES,
  CaptionCustomSettings,
  DEFAULT_CAPTION_SETTINGS,
  colorWithAlpha
} from '../core/captionEngine';
import { recoveryService } from '../core/recordingRecoveryService';
import { ProgressBar } from './ProgressBar';
import { friendlyError } from './friendlyError';

interface ExportModalProps {
  recordedBlob: Blob;
  durationSeconds: number;
  layoutMode: LayoutMode;
  license: LicenseInfo;
  onOpenUpgrade: () => void;
  onNewRecording: () => void;
  initialCaptions?: CaptionSegment[];
}

export const ExportModal: React.FC<ExportModalProps> = ({
  recordedBlob,
  durationSeconds,
  layoutMode,
  license,
  onOpenUpgrade,
  onNewRecording,
  initialCaptions
}) => {
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);

  const isPro = license.tier === 'pro';
  const isWide = layoutMode === 'widescreen';
  const sizeLabel = isWide ? '1920x1080' : '1080x1920';

  const formatTimer = (totalSeconds: number) => {
    const mins = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  // The timer only says how long the user recorded; the file is the truth
  const [fileDuration, setFileDuration] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    setFileDuration(null);
    void ExportEngine.probeDuration(recordedBlob).then((d) => {
      if (!cancelled) setFileDuration(d);
    });
    return () => {
      cancelled = true;
    };
  }, [recordedBlob]);

  const shownDuration = fileDuration !== null ? Math.round(fileDuration) : durationSeconds;
  const lostFootage = fileDuration !== null && durationSeconds >= 3 && fileDuration < durationSeconds * 0.6;

  // The converted/cut output, remembered with the edit it was made for
  const [converted, setConverted] = useState<{ blob: Blob; key: string } | null>(null);
  const [convertProgress, setConvertProgress] = useState<number | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);

  // Cut editor state: the parts of the recording that are kept, in its own timeline
  const [kept, setKept] = useState<TimeRange[]>([]);
  const [cutCount, setCutCount] = useState(0);
  const handleCutsChange = useCallback((nextKept: TimeRange[], cuts: TimeRange[]) => {
    setKept(nextKept);
    setCutCount(cuts.length);
  }, []);
  const [previewVideo, setPreviewVideo] = useState<HTMLVideoElement | null>(null);

  // Animated Captions state & settings
  const [captionsEnabled, setCaptionsEnabled] = useState(() => Boolean(initialCaptions && initialCaptions.length > 0));
  const [captionStyle, setCaptionStyle] = useState<CaptionStyleId>('viral_karaoke');
  const [captionSettings, setCaptionSettings] = useState<CaptionCustomSettings>(DEFAULT_CAPTION_SETTINGS);
  // Start empty: placeholder text must never be burned into a user's video by default
  const [captionSegments, setCaptionSegments] = useState<CaptionSegment[]>(() => initialCaptions ?? []);

  // Burning captions state
  const [isBurningCaptions, setIsBurningCaptions] = useState(false);
  const [burnProgress, setBurnProgress] = useState<number | null>(null);
  const [burnError, setBurnError] = useState<string | null>(null);

  const [currentVideoTime, setCurrentVideoTime] = useState(0);

  // Reset any converted result when a new recording arrives (the cut editor resets with it)
  useEffect(() => {
    setConverted(null);
    setConvertError(null);
    setConvertProgress(null);
  }, [recordedBlob]);

  // Precise length for cutting; the rounded one is only for display
  const sourceDuration = fileDuration ?? durationSeconds;
  const isTrimmed = cutCount > 0 && kept.length > 0;
  const trimKey = isTrimmed ? kept.map((r) => `${r.startSec.toFixed(2)}-${r.endSec.toFixed(2)}`).join(',') : 'full';
  const readyBlob = converted && converted.key === trimKey ? converted.blob : null;
  const exportBlob = readyBlob ?? recordedBlob;
  const fileExt = ExportEngine.extensionFor(exportBlob);
  const needsConversion = !readyBlob && (isTrimmed || ExportEngine.extensionFor(recordedBlob) !== 'mp4');
  const isConverting = convertProgress !== null;

  /** The file to hand out: the recording, converted to MP4 with the cut parts removed when needed. */
  const getOutputBlob = async (): Promise<Blob> => {
    if (!needsConversion) return exportBlob;
    setConvertError(null);
    setConvertProgress(0);
    try {
      const { convertToMp4 } = await import('../core/mp4Converter');
      const out = await convertToMp4(
        recordedBlob,
        setConvertProgress,
        isTrimmed ? { ranges: kept, duration: sourceDuration } : null
      );
      setConverted({ blob: out, key: trimKey });
      return out;
    } finally {
      setConvertProgress(null);
    }
  };

  const saveBlob = (blob: Blob, customFilename?: string) => {
    const ext = ExportEngine.extensionFor(blob);
    const filename = customFilename || `clipdesk_${new Date().toISOString().slice(0, 10)}_${Date.now().toString().slice(-4)}.${ext}`;
    ExportEngine.downloadBlob(blob, filename);
    // Recording successfully exported: clear recovery buffer
    void recoveryService.clearSession();
  };

  const handleDownload = async () => {
    if (needsConversion) {
      try {
        saveBlob(await getOutputBlob());
      } catch (e: any) {
        console.error('MP4 conversion failed:', e);
        setConvertError(friendlyError(e, 'convert'));
      }
      return;
    }
    setIsDownloading(true);
    saveBlob(exportBlob);
    setTimeout(() => setIsDownloading(false), 1500);
  };

  const handleBurnAndDownload = async () => {
    if (captionSegments.length === 0) return;
    setIsBurningCaptions(true);
    setBurnProgress(0);
    setBurnError(null);
    try {
      // With cuts, burn onto the cut file and move the captions (timed against the original) with it
      const source = isTrimmed ? await getOutputBlob() : recordedBlob;
      const burned = await ExportEngine.burnCaptionsToVideo(
        source,
        isTrimmed ? remapCaptions(captionSegments, kept) : captionSegments,
        CAPTION_STYLES[captionStyle],
        captionSettings,
        layoutMode,
        (progress) => setBurnProgress(progress)
      );
      saveBlob(
        burned,
        `clipdesk_captions_${new Date().toISOString().slice(0, 10)}_${Date.now().toString().slice(-4)}.${ExportEngine.extensionFor(burned)}`
      );
    } catch (e: any) {
      console.error('Caption burning error:', e);
      setBurnError(friendlyError(e, 'burn'));
    } finally {
      setIsBurningCaptions(false);
      setBurnProgress(null);
    }
  };

  const handleShareVideo = async () => {
    let outBlob: Blob;
    try {
      outBlob = await getOutputBlob();
    } catch (e: any) {
      setConvertError(friendlyError(e, 'convert'));
      return;
    }
    try {
      const file = new File([outBlob], `clipdesk_reel.${ExportEngine.extensionFor(outBlob)}`, {
        type: outBlob.type || 'video/mp4'
      });
      if (typeof navigator !== 'undefined' && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'ClipDesk Vertical Reel',
          text: 'Captured with ClipDesk'
        });
        setShareFeedback('Shared!');
        setTimeout(() => setShareFeedback(null), 3000);
        return;
      }
    } catch (e: any) {
      if (e.name === 'AbortError') return;
      console.warn('Navigator share error:', e);
    }

    // Direct local save fallback
    saveBlob(outBlob);
    setShareFeedback('Saved to your device.');
    setTimeout(() => setShareFeedback(null), 3000);
  };

  const ffmpegCommand = ExportEngine.buildFFmpegCommand({
    inputFile: `desktop_recording.${fileExt}`,
    outputFile: `final_${isWide ? 'video_1920x1080' : 'reel_1080x1920'}.mp4`,
    layout: 'recorded_canvas',
    watermark: !isPro
  });

  const handleCopyFFmpeg = async () => {
    try {
      await navigator.clipboard.writeText(ffmpegCommand);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      setShareFeedback('Could not copy. Select the command and copy it manually.');
      setTimeout(() => setShareFeedback(null), 3000);
    }
  };

  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  useEffect(() => {
    if (recordedBlob.size === 0) {
      setVideoUrl(null);
      return;
    }
    const url = URL.createObjectURL(recordedBlob);
    setVideoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [recordedBlob]);

  const effectiveDuration = Math.max(
    1,
    Math.round(isTrimmed ? kept.reduce((n, r) => n + r.endSec - r.startSec, 0) : sourceDuration)
  );
  const [videoSize, setVideoSize] = useState<{ w: number; h: number } | null>(null);

  return (
    <div className="max-w-5xl mx-auto px-4 py-8 animate-fadeIn">
      {/* Header */}
      <div className="text-center max-w-lg mx-auto mb-8">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-bold mb-3">
          <CheckCircle className="w-4 h-4 text-emerald-400" />
          <span>Recording Complete</span>
        </div>
        <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
          {isWide ? 'Your Video is Ready to Export' : 'Your Reel is Ready to Export'}
        </h1>
        <p className="text-xs sm:text-sm text-slate-400 mt-2">
          {isWide
            ? 'Full-screen 16:9 recording with your camera bubble, ready to share.'
            : 'Your vertical 9:16 video is ready. Preview it, trim it, add captions, then download.'}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
        {/* Left Column: Video Preview with Subtitles (5 cols) */}
        <div className={`${isWide ? 'md:col-span-6' : 'md:col-span-5'} flex flex-col items-center`}>
          <div
            className={
              isWide
                ? 'w-full aspect-video rounded-xl overflow-hidden border border-white/10 bg-black shadow-2xl relative'
                : 'reel-frame-container relative overflow-hidden'
            }
          >
            {videoUrl ? (
              <>
                <video
                  ref={setPreviewVideo}
                  aria-label="Recording preview"
                  src={videoUrl}
                  controls
                  autoPlay
                  onTimeUpdate={(e) => setCurrentVideoTime(e.currentTarget.currentTime)}
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    ExportEngine.ensureSeekable(v);
                    if (v.videoWidth && v.videoHeight) setVideoSize({ w: v.videoWidth, h: v.videoHeight });
                  }}
                  className="w-full h-full object-cover"
                />

                {/* Dynamic Captions Live Overlay with custom Location, Size, and Background */}
                {captionsEnabled && (
                  <div
                    className={`absolute inset-x-0 pointer-events-none flex z-20 animate-fadeIn ${
                      captionSettings.alignment === 'left'
                        ? 'justify-start pl-4 sm:pl-6'
                        : captionSettings.alignment === 'right'
                          ? 'justify-end pr-4 sm:pr-6'
                          : 'justify-center px-4'
                    }`}
                    style={{
                      top: `${captionSettings.positionYRatio * 100}%`,
                      transform: 'translateY(-50%)'
                    }}
                  >
                    {(() => {
                      const active = captionSegments.find(
                        (s) => currentVideoTime >= s.startSec && currentVideoTime <= s.endSec
                      );
                      if (!active) return null;
                      const cfg = CAPTION_STYLES[captionStyle];
                      const isTransparent =
                        captionSettings.bgPreset === 'transparent' || captionSettings.bgOpacity === 0;
                      const previewFontSize = Math.max(
                        11,
                        Math.round(captionSettings.fontSize * (isWide ? 0.34 : 0.28))
                      );
                      const bgEffective = isTransparent
                        ? 'transparent'
                        : colorWithAlpha(captionSettings.bgColor, captionSettings.bgOpacity);

                      return (
                        <div
                          className="px-3 py-1 text-center font-extrabold max-w-[90%] backdrop-blur-sm transition-all duration-75"
                          style={{
                            backgroundColor: bgEffective,
                            color: cfg.textColor,
                            fontSize: `${previewFontSize}px`,
                            border:
                              !isTransparent && captionSettings.hasBorder
                                ? '1.5px solid rgba(255,255,255,0.2)'
                                : 'none',
                            borderRadius: `${Math.round(captionSettings.borderRadius * 0.7)}px`,
                            boxShadow: isTransparent ? 'none' : '0 10px 25px -5px rgba(0,0,0,0.6)',
                            textShadow: isTransparent
                              ? '0 2px 8px rgba(0,0,0,0.95), 0 0 3px #000, 0 0 8px rgba(0,0,0,0.8)'
                              : undefined
                          }}
                        >
                          {captionStyle === 'viral_karaoke' && active.words.length > 0 ? (
                            active.words.map((w, wIdx) => {
                              const isWordActive =
                                currentVideoTime >= w.startSec && currentVideoTime <= w.endSec;
                              return (
                                <span
                                  key={wIdx}
                                  style={{
                                    color: isWordActive ? cfg.highlightColor : cfg.textColor,
                                    textShadow: isWordActive
                                      ? `0 0 10px ${cfg.highlightColor}`
                                      : undefined
                                  }}
                                  className="transition-colors duration-100 mr-1 inline-block"
                                >
                                  {cfg.allCaps ? w.word.toUpperCase() : w.word}
                                </span>
                              );
                            })
                          ) : (
                            <span>{cfg.allCaps ? active.text.toUpperCase() : active.text}</span>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </>
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-slate-500">
                <span>Preview not available</span>
              </div>
            )}
          </div>
          <span className="text-xs font-mono text-slate-400 mt-2">
            {videoSize ? `${videoSize.w} × ${videoSize.h}` : isWide ? '1920 × 1080' : '1080 × 1920'}
            {isWide ? ' • Widescreen' : ' • Vertical'}
          </span>
        </div>

        {/* Right Column: Editing Tools, Trimmer, Captions & Export (7 cols) */}
        <div className={`${isWide ? 'md:col-span-6' : 'md:col-span-7'} space-y-4`}>
          {/* Stats Bar */}
          <div className="glass-card p-3.5 grid grid-cols-3 gap-3 text-center">
            <div className="bg-black/30 p-2 rounded-lg border border-white/5">
              <div className="text-slate-400 text-xs">Duration</div>
              <div className="font-mono font-bold text-white text-sm mt-0.5">
                {formatTimer(effectiveDuration)}
              </div>
            </div>
            <div className="bg-black/30 p-2 rounded-lg border border-white/5">
              <div className="text-slate-400 text-xs">Shape</div>
              <div className="font-mono font-bold text-indigo-400 text-sm mt-0.5">
                {isWide ? '16 : 9' : '9 : 16'}
              </div>
            </div>
            <div className="bg-black/30 p-2 rounded-lg border border-white/5">
              <div className="text-slate-400 text-xs">Format</div>
              <div className="font-mono font-bold text-emerald-400 text-sm mt-0.5">
                {(needsConversion ? 'mp4' : fileExt).toUpperCase()}
              </div>
            </div>
          </div>

          {lostFootage && (
            <div role="alert" className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
              This file is only {fileDuration!.toFixed(1)} seconds long, but you recorded for {formatTimer(durationSeconds)}.
              A backup of the unsaved parts is kept in your browser, so you can restore them next time you open ClipDesk.
            </div>
          )}

          {/* Cut editor: remove any part of the take, with undo */}
          <CutEditor video={previewVideo} duration={sourceDuration} onChange={handleCutsChange} captions={captionSegments} />

          {/* Dynamic AI Captions Generator */}
          <CaptionsGenerator
            enabled={captionsEnabled}
            onToggleEnabled={setCaptionsEnabled}
            styleId={captionStyle}
            onSelectStyle={setCaptionStyle}
            segments={captionSegments}
            onUpdateSegments={setCaptionSegments}
            durationSeconds={shownDuration}
            customSettings={captionSettings}
            onUpdateSettings={setCaptionSettings}
            currentTime={currentVideoTime}
            onSeek={(sec) => {
              const video = document.querySelector('video');
              if (video) video.currentTime = sec;
            }}
            recordedBlob={recordedBlob}
          />

          {/* Watermark & Subscription Status */}
          <div className="glass-card p-3.5">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs font-bold text-white flex items-center gap-1.5">
                  <span>Watermark:</span>
                  {isPro ? (
                    <span className="text-emerald-400 font-semibold">Removed (Pro Plan)</span>
                  ) : (
                    <span className="text-amber-400 font-semibold">On ("Made with ClipDesk")</span>
                  )}
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  {isPro
                    ? 'Exported without a watermark.'
                    : 'Upgrade to remove the watermark and get higher video quality.'}
                </div>
              </div>

              {!isPro && (
                <button
                  id="btn-export-upgrade"
                  onClick={onOpenUpgrade}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg btn-pro text-xs shrink-0 cursor-pointer"
                >
                  <Crown className="w-3.5 h-3.5" />
                  <span>Remove Watermark</span>
                </button>
              )}
            </div>
          </div>

          {/* Main Download CTA: one clear primary action */}
          <div className="pt-1 space-y-2">
            {(() => {
              const hasCaptions = captionsEnabled && captionSegments.length > 0;
              const busy = isBurningCaptions || isDownloading || isConverting;
              const primaryLabel = isBurningCaptions
                ? 'Adding captions...'
                : isConverting
                  ? 'Converting...'
                  : isDownloading
                    ? 'Preparing download...'
                    : hasCaptions
                      ? `Download with captions (${sizeLabel})`
                      : needsConversion
                        ? isTrimmed
                          ? `Download trimmed video (${sizeLabel} MP4)`
                          : `Download as MP4 (${sizeLabel})`
                        : `Download (${sizeLabel} ${fileExt.toUpperCase()})`;
              return (
                <>
                  <button
                    id="btn-one-click-export"
                    onClick={hasCaptions ? handleBurnAndDownload : handleDownload}
                    disabled={busy}
                    className="w-full flex items-center justify-center gap-3 py-3.5 rounded-xl text-sm sm:text-base font-extrabold transition-all cursor-pointer btn-primary shadow-xl shadow-indigo-500/30 disabled:opacity-60"
                  >
                    {hasCaptions ? <Subtitles className="w-5 h-5" aria-hidden="true" /> : <Download className="w-5 h-5" aria-hidden="true" />}
                    <span>{primaryLabel}</span>
                  </button>

                  {hasCaptions && (
                    <button
                      id="btn-export-original"
                      type="button"
                      onClick={handleDownload}
                      disabled={busy}
                      className="w-full py-1.5 text-xs text-slate-300 hover:text-white underline cursor-pointer disabled:opacity-50"
                    >
                      Download without captions instead
                    </button>
                  )}
                </>
              );
            })()}

            {isBurningCaptions && (
              <ProgressBar
                label="Adding captions to your video"
                value={burnProgress}
                detail="This runs in your browser and can take about as long as the video. Keep this tab open."
              />
            )}
            {isConverting && (
              <ProgressBar
                label="Converting to MP4"
                value={convertProgress}
                detail="This runs in your browser and nothing is uploaded. Keep this tab open."
              />
            )}

            {burnError && (
              <div role="alert" className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-300 text-center">
                {burnError}{' '}
                <button
                  type="button"
                  onClick={() => void handleBurnAndDownload()}
                  disabled={isBurningCaptions}
                  className="underline font-bold cursor-pointer"
                >
                  Try again
                </button>
              </div>
            )}

            {/* Honest Device Share & Local Export */}
            <button
              id="btn-share-video"
              type="button"
              onClick={handleShareVideo}
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-slate-200 transition-colors cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
              <span>{shareFeedback || 'Share or save to device'}</span>
            </button>
            <div aria-live="polite" className="sr-only">
              {shareFeedback}
            </div>

            {needsConversion && !isConverting && (
              <p className="text-xs text-slate-400 mt-1 text-center">
                {isTrimmed
                  ? 'The trimmed video is re-encoded to MP4 in your browser; long videos can take a while.'
                  : 'Your browser recorded WebM. It is converted to MP4 in your browser (nothing is uploaded).'}
              </p>
            )}

            {convertError && (
              <div role="alert" className="mt-2 text-center text-xs text-amber-300">
                {convertError}{' '}
                <button type="button" onClick={() => void handleDownload()} className="underline font-bold cursor-pointer">
                  Try again
                </button>
                {' · '}
                <button type="button" onClick={() => saveBlob(recordedBlob)} className="underline cursor-pointer">
                  Download the original recording
                </button>
              </div>
            )}
          </div>

          {/* Target Platforms */}
          <div className="glass-card p-3 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-300">Ready to Publish:</span>
            <div className="flex flex-wrap gap-2 text-xs">
              <div className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pink-500/10 border border-pink-500/20 text-pink-300 font-medium">
                <InstagramIcon className="w-3 h-3 text-pink-400" />
                <span>Instagram Reels</span>
              </div>
              <div className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-500/10 border border-red-500/20 text-red-300 font-medium">
                <YoutubeIcon className="w-3 h-3 text-red-400" />
                <span>YouTube Shorts</span>
              </div>
              <div className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/20 text-cyan-300 font-medium">
                <span className="font-bold text-xs">TT</span>
                <span>TikTok</span>
              </div>
            </div>
          </div>

          {/* Desktop FFmpeg Pipeline Info */}
          <details className="p-3 rounded-xl bg-black/40 border border-white/5">
            <summary className="cursor-pointer text-xs text-slate-300 select-none">For advanced users: FFmpeg command</summary>
            <div className="flex items-center justify-between my-1.5">
              <div className="flex items-center gap-1.5 text-xs font-mono text-slate-400">
                <Terminal className="w-3.5 h-3.5 text-indigo-400" aria-hidden="true" />
                <span>Desktop FFmpeg Command</span>
              </div>
              <button
                id="btn-copy-ffmpeg"
                onClick={() => void handleCopyFFmpeg()}
                className="flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                <span>{copiedCmd ? 'Copied!' : 'Copy'}</span>
              </button>
            </div>
            <pre className="text-xs font-mono text-slate-400 overflow-x-auto p-2 rounded bg-black/50 border border-white/5">
              {ffmpegCommand}
            </pre>
          </details>

          {/* Restart option */}
          <div className="flex justify-center pt-1">
            <button
              id="btn-new-recording"
              onClick={onNewRecording}
              className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Record another clip</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
