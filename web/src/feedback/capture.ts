// The screenshot that goes with a piece of feedback: what was on screen, with
// what was pointed at outlined. Drawn from the DOM in the browser
// (modern-screenshot), so nothing leaves the page until it's sent, and only if
// the person leaves "Include a screenshot" ticked.

import { domToCanvas } from 'modern-screenshot';
import { FEEDBACK_UI_ATTR } from './describe';

/** Widest screenshot kept, in pixels: enough to read, small enough to send. */
const MAX_WIDTH = 1600;
/** The server refuses more than 4 MB; stay well under. */
const MAX_BYTES = 3.5 * 1024 * 1024;

export interface Screenshot {
  /** base64 PNG, for `NewFeedback.screenshot_png`. */
  base64: string;
  /** For the preview. */
  dataUrl: string;
}

/**
 * The visible page, scaled to at most 1600 px wide, with `outline` (a rect in
 * CSS pixels, as getBoundingClientRect gives it) drawn on. `null` if the
 * browser can't draw it.
 */
export async function captureScreen(outline: DOMRect | null): Promise<Screenshot | null> {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const scale = Math.min(window.devicePixelRatio || 1, MAX_WIDTH / width);
  try {
    const canvas = await domToCanvas(document.body, {
      width,
      height,
      scale,
      backgroundColor: getComputedStyle(document.body).backgroundColor || null,
      filter: (node) => !(node instanceof Element && node.hasAttribute(FEEDBACK_UI_ATTR)),
    });
    if (outline) drawOutline(canvas, outline, scale);
    let dataUrl = canvas.toDataURL('image/png');
    // A very busy screen at full size can run large: halve until it fits.
    for (let s = 0.5; base64Bytes(dataUrl) > MAX_BYTES && s > 0.1; s /= 2) {
      dataUrl = shrink(canvas, s).toDataURL('image/png');
    }
    return { base64: dataUrl.slice(dataUrl.indexOf(',') + 1), dataUrl };
  } catch (e) {
    console.warn('feedback: could not draw a screenshot', e);
    return null;
  }
}

function drawOutline(canvas: HTMLCanvasElement, r: DOMRect, scale: number) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const pad = 3;
  ctx.save();
  ctx.lineWidth = Math.max(2, 3 * scale);
  ctx.strokeStyle = '#e8590c';
  ctx.setLineDash([]);
  ctx.strokeRect((r.x - pad) * scale, (r.y - pad) * scale, (r.width + pad * 2) * scale, (r.height + pad * 2) * scale);
  ctx.restore();
}

function shrink(src: HTMLCanvasElement, factor: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(src.width * factor));
  out.height = Math.max(1, Math.round(src.height * factor));
  out.getContext('2d')?.drawImage(src, 0, 0, out.width, out.height);
  return out;
}

function base64Bytes(dataUrl: string): number {
  return Math.floor(((dataUrl.length - dataUrl.indexOf(',') - 1) * 3) / 4);
}
