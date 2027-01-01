import { CameraAgent } from './cameraAgent';
import { ZoomEngine } from './zoomEngine';
import { FocusRegion, focusToCrop } from './focusRegion';
import { LayoutAgent } from './layoutAgent';
import { FrameSource } from './frameSource';
import { CameraBackgroundProcessor } from './cameraBackground';
import { SmartBubbleController } from './smartBubble';
import { CameraState, LayoutMode, SmartFeatures, TemplateConfig, WebcamConfig } from './types';

/** Widescreen rest zoom while follow-mouse is on: enough crop slack to pan, still mostly the full screen. */
const WIDESCREEN_FOLLOW_ZOOM = 1.25;

export interface CompositorOptions {
  template: TemplateConfig;
  layoutMode: LayoutMode;
  smartFeatures: SmartFeatures;
  watermark: boolean;
  webcamConfig?: WebcamConfig;
  cameraOnly?: boolean;
  /** Optional callback when SmartBubble auto-shifts to a new corner (for syncing OS overlay bubble) */
  onBubbleAutoMove?: (pos: { x: number; y: number }) => void;
  focus?: FocusRegion | null;
  brandTitle?: string;
  creatorHandle?: string;
}

export interface FrameStats {
  zoom: number;
  cropX: number;
  cropY: number;
}

/**
 * Draws one reel frame: virtual camera (cursor follow, click zoom), layout, cursor highlight,
 * camera bubble and watermark. Shared by the web studio and the Chrome extension recorder.
 */
export class ReelCompositor {
  private opts: CompositorOptions;
  private camera!: CameraAgent;
  private zoom!: ZoomEngine;
  private cursor = { x: 960, y: 540 };
  private lastClick: { x: number; y: number } | null = null;
  private lastActivityAt = 0;
  private sourceSize = { width: 1920, height: 1080 };
  /** Created the first time a camera background is picked; the model then stays loaded */
  private cameraBackground: CameraBackgroundProcessor | null = null;
  private smartBubble = new SmartBubbleController();

  constructor(opts: CompositorOptions) {
    this.opts = opts;
    this.smartBubble.onTargetChange = (pos) => this.opts.onBubbleAutoMove?.(pos);
    this.buildEngines();
  }

  private buildEngines(): void {
    const { template, smartFeatures } = this.opts;
    this.camera = new CameraAgent({
      sourceWidth: this.sourceSize.width,
      sourceHeight: this.sourceSize.height,
      smoothingFactor: smartFeatures.smoothCameraDamping ? template.smoothingFactor : 0.4,
      safeZoneRatio: template.safeZoneRatio
    });
    this.zoom = new ZoomEngine(template.defaultZoom, template.clickZoomMultiplier);
    if (smartFeatures.zoomIntensity) {
      this.zoom.setIntensity(smartFeatures.zoomIntensity);
    }
  }

  public setOptions(patch: Partial<CompositorOptions>): void {
    const prev = this.opts;
    this.opts = { ...prev, ...patch };
    if (patch.webcamConfig?.position && patch.webcamConfig.position !== prev.webcamConfig?.position) {
      this.smartBubble.syncManualPosition(patch.webcamConfig.position);
    }
    if (
      this.opts.template !== prev.template ||
      this.opts.smartFeatures.smoothCameraDamping !== prev.smartFeatures.smoothCameraDamping
    ) {
      this.buildEngines();
    } else if (patch.smartFeatures?.zoomIntensity) {
      this.zoom.setIntensity(patch.smartFeatures.zoomIntensity);
    }
  }

  public getOptions(): CompositorOptions {
    return this.opts;
  }

  /** Cursor position in source pixels */
  public setCursor(x: number, y: number): void {
    if (Math.abs(x - this.cursor.x) > 4 || Math.abs(y - this.cursor.y) > 4) {
      this.lastActivityAt = performance.now();
    }
    this.cursor = { x, y };
  }

  /** A click in source pixels: moves the cursor there, centers camera, and triggers snappy zoom */
  public click(x: number, y: number): void {
    this.cursor = { x, y };
    this.lastActivityAt = performance.now();
    if (!this.opts.smartFeatures.zoomOnClick) {
      if (this.opts.smartFeatures.cursorHighlight) this.zoom.addHalo(x, y);
      return;
    }
    this.lastClick = { x, y };
    this.camera.focusPoint(x, y);
    this.zoom.registerClick(x, y);
  }

  public getSourceSize(): { width: number; height: number } {
    return this.sourceSize;
  }

  /** Draws into a context whose coordinate space is width x height. Returns null when there is no screen frame yet. */
  public render(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    screen: FrameSource | null,
    webcam: FrameSource | null,
    now: number = performance.now()
  ): FrameStats | null {
    const { template, layoutMode, smartFeatures, focus, webcamConfig, cameraOnly } = this.opts;

    if (screen && screen.width > 0) {
      this.sourceSize = { width: screen.width, height: screen.height };
      this.camera.setDimensions(screen.width, screen.height);
    }
    const sw = this.sourceSize.width;
    const sh = this.sourceSize.height;

    const zoomData = this.zoom.update(now);
    const activeZoom = smartFeatures.zoomOnClick ? zoomData.zoom : template.defaultZoom;

    const cursorX = smartFeatures.followMouse ? this.cursor.x : sw / 2;
    const cursorY = smartFeatures.followMouse ? this.cursor.y : sh / 2;
    let camera: CameraState;
    if (layoutMode === 'widescreen') {
      // Full screen at rest; a click punches in by the template's click/rest ratio, keeping 16:9.
      // With follow-mouse on, the view never rests at 1x (nothing to pan): it holds a gentle zoom
      // so the camera can track the cursor, and a click still punches in further.
      const clickRatio = smartFeatures.zoomOnClick ? activeZoom / template.defaultZoom : 1;
      const widescreenZoom = smartFeatures.followMouse ? Math.max(clickRatio, WIDESCREEN_FOLLOW_ZOOM) : clickRatio;
      camera = widescreenZoom > 1
        ? this.camera.update(cursorX, cursorY, widescreenZoom, now, sw / sh)
        : { cropX: 0, cropY: 0, cropWidth: sw, cropHeight: sh, zoom: 1, targetX: sw / 2, targetY: sh / 2 };
    } else {
      camera = this.camera.update(cursorX, cursorY, activeZoom, now);
    }

    if (focus && layoutMode === 'dynamic_crop') {
      camera = { ...camera, ...this.focusCrop(focus, activeZoom, sw, sh) };
    }

    const image = screen?.image ?? null;
    if (!image) {
      ctx.fillStyle = '#0a0d16';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#64748b';
      ctx.font = '14px Outfit, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Waiting for screen feed...', width / 2, height / 2);
      return null;
    }

    let cam = webcam;
    const background = webcamConfig?.enabled ? webcamConfig.background ?? 'none' : 'none';
    if (cam && (background !== 'none' || this.cameraBackground)) {
      this.cameraBackground ??= new CameraBackgroundProcessor();
      this.cameraBackground.setBackground(background);
      cam = this.cameraBackground.process(cam, now);
    }
    let activeWebcamConfig = webcamConfig;
    if (webcamConfig?.enabled && webcamConfig.smartBubble) {
      const adjusted = this.smartBubble.update({
        now,
        layoutMode,
        canvasWidth: width,
        canvasHeight: height,
        source: image,
        sourceWidth: sw,
        sourceHeight: sh,
        camera,
        cursorSource: this.cursor,
        lastActivityAt: this.lastActivityAt,
        baseConfig: webcamConfig
      });
      activeWebcamConfig = {
        ...webcamConfig,
        position: adjusted.position,
        scale: adjusted.scale
      };
    }

    const webcamImage = cam?.image ?? null;
    LayoutAgent.renderFrame(layoutMode, {
      mode: layoutMode,
      ctx,
      canvasWidth: width,
      canvasHeight: height,
      source: image,
      sourceWidth: sw,
      sourceHeight: sh,
      camera,
      halos: zoomData.halos,
      mousePos: this.cursor,
      showCursor: smartFeatures.cursorHighlight,
      watermark: this.opts.watermark,
      brandTitle: this.opts.brandTitle,
      creatorHandle: this.opts.creatorHandle,
      webcamSource: webcamImage,
      webcamWidth: cam?.width,
      webcamHeight: cam?.height,
      webcamConfig: activeWebcamConfig,
      cameraOnly
    });

    return { zoom: camera.zoom, cropX: camera.cropX, cropY: camera.cropY };
  }

  /**
   * The fixed focus crop, briefly zoomed in toward a click that landed inside it.
   * The click pulse is the zoom engine's output relative to its resting zoom.
   */
  private focusCrop(focus: FocusRegion, activeZoom: number, sw: number, sh: number) {
    const { template } = this.opts;
    const pulse = Math.max(1, activeZoom / template.defaultZoom);
    const peak = Math.max(1.0001, template.clickZoomMultiplier / template.defaultZoom);
    const k = Math.min(1, (pulse - 1) / (peak - 1));

    let { cx, cy } = focus;
    const base = focusToCrop(focus, sw, sh);
    const click = this.lastClick;
    if (
      k > 0 &&
      click &&
      click.x >= base.cropX &&
      click.x <= base.cropX + base.cropWidth &&
      click.y >= base.cropY &&
      click.y <= base.cropY + base.cropHeight
    ) {
      cx += (click.x / sw - cx) * k;
      cy += (click.y / sh - cy) * k;
    }
    const zoom = focus.zoom * pulse;
    return { ...focusToCrop({ cx, cy, zoom }, sw, sh), zoom };
  }
}
