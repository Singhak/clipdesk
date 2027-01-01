import { frameLerp } from './smoothing';
import { CameraState, LayoutMode, WebcamConfig } from './types';

export interface SmartBubbleInput {
  now: number;
  layoutMode: LayoutMode;
  canvasWidth: number;
  canvasHeight: number;
  source: CanvasImageSource | null;
  sourceWidth: number;
  sourceHeight: number;
  camera: CameraState;
  cursorSource: { x: number; y: number };
  lastActivityAt: number;
  baseConfig: WebcamConfig;
}

interface CornerSpot {
  id: 'bottom_left' | 'bottom_right' | 'top_left' | 'top_right';
  x: number;
  y: number;
}

// Extreme corner anchors for 16:9 widescreen; LayoutAgent clamps cleanly to radius + small edge padding
const WIDE_CORNERS: CornerSpot[] = [
  { id: 'bottom_left', x: 0.05, y: 0.92 },
  { id: 'bottom_right', x: 0.95, y: 0.92 },
  { id: 'top_left', x: 0.05, y: 0.08 },
  { id: 'top_right', x: 0.95, y: 0.08 }
];

// Extreme corner anchors for 9:16 portrait; LayoutAgent clamps cleanly so the bubble stays fully visible
const PORTRAIT_CORNERS: CornerSpot[] = [
  { id: 'bottom_left', x: 0.08, y: 0.92 },
  { id: 'bottom_right', x: 0.92, y: 0.92 },
  { id: 'top_left', x: 0.08, y: 0.08 },
  { id: 'top_right', x: 0.92, y: 0.08 }
];

const DODGE_COOLDOWN_MS = 2200;
const DENSITY_COOLDOWN_MS = 4500;
const DENSITY_SAMPLE_INTERVAL_MS = 1000;
const CALM_THRESHOLD_MS = 3200;
const ACTIVE_SCALE = 0.78;
const CALM_SCALE = 1.0;

/**
 * Lightweight, zero-AI auto-adjusting camera bubble controller for teaching recordings.
 * Works identically for both Widescreen (16:9) and Portrait (9:16):
 * 1. Auto-dodge: smoothly slides away when the cursor enters the bubble's safe zone.
 * 2. Auto-shrink: slightly shrinks while the presenter is actively interacting, then relaxes back.
 * 3. Empty-corner awareness: samples a tiny 128x72 frame at 1 Hz to avoid dense text/UI corners.
 */
export class SmartBubbleController {
  private currentX: number | null = null;
  private currentY: number | null = null;
  private currentScale = CALM_SCALE;

  private targetX: number | null = null;
  private targetY: number | null = null;
  private lastMoveAt = 0;
  private lastUpdate: number | null = null;

  private lastDensitySampleAt = 0;
  private probeCanvas: HTMLCanvasElement | null = null;
  private probeCtx: CanvasRenderingContext2D | null = null;
  private lastNotifiedKey = '';
  public onTargetChange?: (pos: { x: number; y: number }) => void;

  /** Call when the user manually moves the bubble so it adopts the new home position */
  public syncManualPosition(pos: { x: number; y: number }, now = performance.now()): void {
    this.currentX = pos.x;
    this.currentY = pos.y;
    this.targetX = pos.x;
    this.targetY = pos.y;
    // Give the user's manual choice breathing room before auto-adjusting again
    this.lastMoveAt = now + 1500;
  }

  public reset(): void {
    this.currentX = null;
    this.currentY = null;
    this.targetX = null;
    this.targetY = null;
    this.currentScale = CALM_SCALE;
    this.lastMoveAt = 0;
    this.lastUpdate = null;
    this.lastDensitySampleAt = 0;
  }

  public update(input: SmartBubbleInput): { position: { x: number; y: number }; scale: number } {
    const { now, layoutMode, canvasWidth, canvasHeight, baseConfig, cursorSource, lastActivityAt } = input;
    const baseScale = baseConfig.scale ?? 1;

    if (this.currentX === null || this.currentY === null || this.targetX === null || this.targetY === null) {
      this.currentX = baseConfig.position.x;
      this.currentY = baseConfig.position.y;
      this.targetX = baseConfig.position.x;
      this.targetY = baseConfig.position.y;
    }

    const corners = layoutMode === 'widescreen' ? WIDE_CORNERS : PORTRAIT_CORNERS;
    const cursor = this.sourceToCanvasNorm(input, cursorSource.x, cursorSource.y);

    // 1. Auto-dodge when cursor moves close to the bubble
    const radiusPx = this.estimateBubbleRadius(canvasWidth, canvasHeight, baseConfig);
    const dodgeDistX = (radiusPx * 1.65) / Math.max(1, canvasWidth);
    const dodgeDistY = (radiusPx * 1.65) / Math.max(1, canvasHeight);
    const nearBubble =
      cursor !== null &&
      Math.abs(cursor.x - this.targetX) < dodgeDistX &&
      Math.abs(cursor.y - this.targetY) < dodgeDistY;

    if (nearBubble && now - this.lastMoveAt >= DODGE_COOLDOWN_MS) {
      const next = this.pickBestCorner(corners, cursor, null, { x: this.targetX, y: this.targetY });
      if (next) {
        this.targetX = next.x;
        this.targetY = next.y;
        this.lastMoveAt = now;
        this.notifyTarget();
      }
    } else if (
      input.source &&
      now - this.lastDensitySampleAt >= DENSITY_SAMPLE_INTERVAL_MS &&
      now - this.lastMoveAt >= DENSITY_COOLDOWN_MS
    ) {
      // 2. Low-frequency empty-corner check (1 Hz on a tiny 128x72 frame)
      this.lastDensitySampleAt = now;
      const densities = this.sampleCornerDensities(input, corners);
      if (densities) {
        const currentCorner = this.nearestCorner(corners, this.targetX, this.targetY);
        const currentDensity = densities[currentCorner.id];
        const next = this.pickBestCorner(corners, cursor, densities, { x: this.targetX, y: this.targetY });
        // Only switch if the current corner is significantly busier than the best alternative
        if (next && next.id !== currentCorner.id && currentDensity > densities[next.id] * 1.55 + 6) {
          this.targetX = next.x;
          this.targetY = next.y;
          this.lastMoveAt = now;
          this.notifyTarget();
        }
      }
    }

    // 3. Auto-shrink slightly while presenter is actively clicking/moving, relax when calm
    const isBusy = lastActivityAt > 0 && now - lastActivityAt < CALM_THRESHOLD_MS;
    const targetScale = baseScale * (isBusy ? ACTIVE_SCALE : CALM_SCALE);

    const dt = this.lastUpdate === null ? null : now - this.lastUpdate;
    this.lastUpdate = now;

    const posAlpha = frameLerp(0.11, dt);
    const scaleAlpha = frameLerp(0.08, dt);

    this.currentX += (this.targetX - this.currentX) * posAlpha;
    this.currentY += (this.targetY - this.currentY) * posAlpha;
    this.currentScale += (targetScale - this.currentScale) * scaleAlpha;

    // Quantize scale to 0.02 steps so LayoutAgent's chrome cache hits cleanly during transitions
    const roundedScale = Math.round(this.currentScale * 50) / 50;

    return {
      position: { x: this.currentX, y: this.currentY },
      scale: Math.max(0.6, Math.min(1.6, roundedScale))
    };
  }

  private notifyTarget(): void {
    if (this.targetX === null || this.targetY === null) return;
    const key = `${this.targetX.toFixed(2)},${this.targetY.toFixed(2)}`;
    if (key === this.lastNotifiedKey) return;
    this.lastNotifiedKey = key;
    this.onTargetChange?.({ x: this.targetX, y: this.targetY });
  }

  private estimateBubbleRadius(canvasWidth: number, canvasHeight: number, config: WebcamConfig): number {
    let ratio = 0.14;
    if (config.size === 'small') ratio = 0.10;
    else if (config.size === 'large') ratio = 0.19;
    const base = canvasWidth > canvasHeight ? canvasHeight * 0.67 : canvasWidth;
    return base * ratio * (config.scale ?? 1);
  }

  private sourceToCanvasNorm(input: SmartBubbleInput, sx: number, sy: number): { x: number; y: number } | null {
    const { layoutMode, canvasWidth, canvasHeight, camera, sourceWidth, sourceHeight } = input;
    if (sourceWidth <= 0 || sourceHeight <= 0 || canvasWidth <= 0 || canvasHeight <= 0) return null;

    if (layoutMode === 'widescreen') {
      const scale = Math.min(canvasWidth / camera.cropWidth, canvasHeight / camera.cropHeight);
      const w = camera.cropWidth * scale;
      const h = camera.cropHeight * scale;
      const ox = (canvasWidth - w) / 2;
      const oy = (canvasHeight - h) / 2;
      return {
        x: (ox + ((sx - camera.cropX) / camera.cropWidth) * w) / canvasWidth,
        y: (oy + ((sy - camera.cropY) / camera.cropHeight) * h) / canvasHeight
      };
    }

    if (layoutMode === 'dynamic_crop') {
      return {
        x: (sx - camera.cropX) / Math.max(1, camera.cropWidth),
        y: (sy - camera.cropY) / Math.max(1, camera.cropHeight)
      };
    }

    // Card-based vertical layouts (blur_backdrop, gradient_mesh, brand_canvas)
    const margin = layoutMode === 'gradient_mesh' ? 20 : 16;
    const maxW = Math.max(10, canvasWidth - margin * 2);
    const maxH = Math.max(10, canvasHeight - margin * 2);
    const aspect = sourceWidth / sourceHeight;
    let targetW = maxW;
    let targetH = targetW / aspect;
    if (targetH > maxH) {
      targetH = maxH;
      targetW = targetH * aspect;
    }
    const targetX = (canvasWidth - targetW) / 2;
    const targetY = (canvasHeight - targetH) / 2;
    return {
      x: (targetX + (sx / sourceWidth) * targetW) / canvasWidth,
      y: (targetY + (sy / sourceHeight) * targetH) / canvasHeight
    };
  }

  private nearestCorner(corners: CornerSpot[], x: number, y: number): CornerSpot {
    let best = corners[0];
    let bestD = Infinity;
    for (const c of corners) {
      const d = (c.x - x) ** 2 + (c.y - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  private pickBestCorner(
    corners: CornerSpot[],
    cursor: { x: number; y: number } | null,
    densities: Record<CornerSpot['id'], number> | null,
    current: { x: number; y: number }
  ): CornerSpot | null {
    let best: CornerSpot | null = null;
    let bestScore = -Infinity;

    for (const c of corners) {
      const distFromCurrent = Math.hypot(c.x - current.x, c.y - current.y);
      const distFromCursor = cursor ? Math.hypot(c.x - cursor.x, c.y - cursor.y) : 0.7;

      // Strongly avoid the corner right under the cursor
      let score = distFromCursor * 100;
      // Prefer staying away from the exact same spot during a dodge
      if (!densities && distFromCurrent < 0.05) score -= 50;
      // Penalize busy corners when density info is available
      if (densities) score -= densities[c.id] * 1.8;
      // Slight preference for bottom corners for natural teaching framing
      if (c.id === 'bottom_left' || c.id === 'bottom_right') score += 6;

      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  }

  /** Computes simple neighbor-pixel gradient (edge/text density) per corner on a tiny 128x72 canvas */
  private sampleCornerDensities(
    input: SmartBubbleInput,
    corners: CornerSpot[]
  ): Record<CornerSpot['id'], number> | null {
    if (typeof document === 'undefined' || !input.source) return null;
    const w = 128;
    const h = 72;
    if (!this.probeCanvas) {
      this.probeCanvas = document.createElement('canvas');
      this.probeCanvas.width = w;
      this.probeCanvas.height = h;
      this.probeCtx = this.probeCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = this.probeCtx;
    if (!ctx) return null;

    let data: Uint8ClampedArray;
    try {
      // Sample the actual cropped view for dynamic_crop / widescreen zoom so density matches what is visible
      if (input.layoutMode === 'dynamic_crop' || input.layoutMode === 'widescreen') {
        const { cropX, cropY, cropWidth, cropHeight } = input.camera;
        ctx.drawImage(input.source, cropX, cropY, cropWidth, cropHeight, 0, 0, w, h);
      } else {
        ctx.drawImage(input.source, 0, 0, w, h);
      }
      data = ctx.getImageData(0, 0, w, h).data;
    } catch {
      return null;
    }

    const result: Record<CornerSpot['id'], number> = {
      bottom_left: 0,
      bottom_right: 0,
      top_left: 0,
      top_right: 0
    };

    const boxW = 32;
    const boxH = 22;
    for (const c of corners) {
      const startX = Math.max(1, Math.min(w - boxW - 1, Math.round(c.x * w - boxW / 2)));
      const startY = Math.max(1, Math.min(h - boxH - 1, Math.round(c.y * h - boxH / 2)));
      let edgeSum = 0;
      let count = 0;
      for (let y = startY; y < startY + boxH; y += 2) {
        for (let x = startX; x < startX + boxW; x += 2) {
          const i = (y * w + x) * 4;
          const ir = i + 4;
          const id = i + w * 4;
          const luma = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
          const lumaR = data[ir] * 0.299 + data[ir + 1] * 0.587 + data[ir + 2] * 0.114;
          const lumaD = data[id] * 0.299 + data[id + 1] * 0.587 + data[id + 2] * 0.114;
          edgeSum += Math.abs(luma - lumaR) + Math.abs(luma - lumaD);
          count++;
        }
      }
      result[c.id] = count > 0 ? edgeSum / count : 0;
    }
    return result;
  }
}
