import './app.css';
import { IDLE_STATE, RecState } from '../shared';

// Full-screen transparent annotation overlay. Intentionally NOT content-protected so drawings
// naturally appear inside the recorded video with zero extra compositor cost.

interface Stroke {
  color: string;
  width: number;
  points: { x: number; y: number }[];
  fadeAt: number | null;
}

const FADE_MS = 4000;
const reel = window.reel;
const canvas = document.getElementById('draw-canvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const toolbar = document.getElementById('draw-toolbar')!;
const btnFade = document.getElementById('btn-fade')!;
const btnUndo = document.getElementById('btn-undo')!;
const btnClear = document.getElementById('btn-clear')!;
const btnDone = document.getElementById('btn-done')!;
const colorButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.ink-btn'));

let state: RecState = { ...IDLE_STATE };
let active = false;
let currentColor = '#f43f5e';
let autoFade = false;
let strokes: Stroke[] = [];
let currentStroke: Stroke | null = null;
let rafId = 0;

function resize(): void {
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  scheduleRender();
}

function setActive(next: boolean): void {
  active = next;
  toolbar.hidden = !next;
  canvas.style.cursor = next ? 'crosshair' : 'default';
  if (!next) currentStroke = null;
  scheduleRender();
}

function render(): void {
  rafId = 0;
  const now = performance.now();
  const w = window.innerWidth;
  const h = window.innerHeight;
  ctx.clearRect(0, 0, w, h);

  // Drop fully faded strokes
  strokes = strokes.filter((s) => s.fadeAt === null || now - s.fadeAt < FADE_MS);

  let needsMoreFrames = false;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const s of strokes) {
    if (s.points.length === 0) continue;
    let alpha = 1;
    if (s.fadeAt !== null) {
      alpha = Math.max(0, 1 - (now - s.fadeAt) / FADE_MS);
      needsMoreFrames = true;
    }

    ctx.beginPath();
    s.points.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    if (s.points.length === 1) ctx.lineTo(s.points[0].x + 0.1, s.points[0].y);

    // Subtle wide underlay gives crisp visibility on light or dark apps without costly shadowBlur
    ctx.strokeStyle = s.color;
    ctx.globalAlpha = alpha * 0.24;
    ctx.lineWidth = s.width + 6;
    ctx.stroke();

    ctx.globalAlpha = alpha;
    ctx.lineWidth = s.width;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  if (needsMoreFrames) scheduleRender();
}

function scheduleRender(): void {
  if (!rafId) rafId = window.requestAnimationFrame(render);
}

// Drawing pointer events
canvas.addEventListener('pointerdown', (e) => {
  if (!active || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  currentStroke = {
    color: currentColor,
    width: 4,
    points: [{ x: e.clientX, y: e.clientY }],
    fadeAt: null
  };
  strokes.push(currentStroke);
  scheduleRender();
});

canvas.addEventListener('pointermove', (e) => {
  if (!active || !currentStroke) return;
  const last = currentStroke.points[currentStroke.points.length - 1];
  if (last && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 1.5) return;
  currentStroke.points.push({ x: e.clientX, y: e.clientY });
  scheduleRender();
});

const endStroke = () => {
  if (!currentStroke) return;
  if (autoFade) currentStroke.fadeAt = performance.now();
  currentStroke = null;
  scheduleRender();
};

canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);

// Toolbar controls
colorButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    currentColor = btn.dataset.color || '#f43f5e';
    colorButtons.forEach((b) => b.classList.remove('ring-2', 'ring-white'));
    btn.classList.add('ring-2', 'ring-white');
  });
});

btnFade.addEventListener('click', () => {
  autoFade = !autoFade;
  btnFade.textContent = autoFade ? 'Fade: On' : 'Fade: Off';
  btnFade.classList.toggle('bg-indigo-600', autoFade);
  btnFade.classList.toggle('bg-white/10', !autoFade);
});

btnUndo.addEventListener('click', () => {
  strokes.pop();
  scheduleRender();
});

btnClear.addEventListener('click', () => {
  strokes = [];
  scheduleRender();
});

btnDone.addEventListener('click', () => reel.setDrawActive(false));

window.addEventListener('keydown', (e) => {
  if (!active) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    reel.setDrawActive(false);
  } else if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey) {
    strokes = [];
    scheduleRender();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    strokes.pop();
    scheduleRender();
  }
});

window.addEventListener('resize', resize);
resize();

reel.onState((s) => {
  state = s;
  const nextActive = !!s.drawing && (s.status === 'recording' || s.status === 'paused' || s.status === 'ready');
  if (nextActive !== active) setActive(nextActive);
});

void reel.getState().then((s) => {
  state = s;
  setActive(!!s.drawing);
});
