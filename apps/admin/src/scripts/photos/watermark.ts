/**
 * Drawing the watermark (MED-06, D-100) onto a public photo size, a video
 * poster or a video frame: white Inter text on a faint dark pill,
 * bottom-right, sized from the image's width (layout in @cg/core/media).
 *
 * Inter ships with the admin (SIL Open Font License, assets/fonts/OFL.txt),
 * so every device draws the same letters. It loads once, on first use.
 */
import { WATERMARK_STYLE, watermarkBox } from '@cg/core/media';
import fontUrl from '../../assets/fonts/inter-variable.ttf?url';

let loading: Promise<void> | null = null;

/** Loads the watermark font (once). Resolves when canvases can use it. */
export function loadWatermarkFont(): Promise<void> {
  loading ??= (async () => {
    const face = new FontFace(WATERMARK_STYLE.family, `url(${fontUrl})`, {
      weight: '100 900',
    });
    await face.load();
    document.fonts.add(face);
  })();
  return loading;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Draws `text` onto a canvas context of `width` × `height` pixels. */
export function drawWatermarkOn(ctx: Ctx, width: number, height: number, text: string): void {
  const s = WATERMARK_STYLE;
  const fontAt = (size: number) => `${s.weight} ${size}px "${s.family}"`;
  const box = watermarkBox(width, height, (size) => {
    ctx.font = fontAt(size);
    return ctx.measureText(text).width;
  });
  ctx.save();
  // The pill: a rounded rectangle, black at 35 %.
  const r = box.height / 2;
  ctx.globalAlpha = s.pillAlpha;
  ctx.fillStyle = '#000';
  ctx.beginPath();
  ctx.moveTo(box.x + r, box.y);
  ctx.arcTo(box.x + box.width, box.y, box.x + box.width, box.y + box.height, r);
  ctx.arcTo(box.x + box.width, box.y + box.height, box.x, box.y + box.height, r);
  ctx.arcTo(box.x, box.y + box.height, box.x, box.y, r);
  ctx.arcTo(box.x, box.y, box.x + box.width, box.y, r);
  ctx.closePath();
  ctx.fill();
  // The text: white at 85 %, vertically centred in the pill.
  ctx.globalAlpha = s.textAlpha;
  ctx.fillStyle = '#fff';
  ctx.font = fontAt(box.fontSize);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, box.textX, box.textY);
  ctx.restore();
}

/** Draws `text` onto a canvas. */
export function drawWatermark(canvas: HTMLCanvasElement, text: string): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d context unavailable');
  drawWatermarkOn(ctx, canvas.width, canvas.height, text);
}
