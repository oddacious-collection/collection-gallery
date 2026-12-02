/**
 * The watermark (MED-06, D-100): which public files carry it, and the layout
 * the owner chose from samples (white Inter text on a faint dark "pill",
 * bottom-right). Shared by the admin's browser code, which draws it, and the
 * admin Worker, which records which text each file carries.
 */

/** Public sizes this long (long edge) or longer carry the watermark; smaller ones stay clean. */
export const WATERMARK_MIN_EDGE = 800;

/** The longest watermark text accepted (Settings caps the template at 100). */
export const WATERMARK_TEXT_MAX = 160;

/** Whether a public file of this role and size carries the watermark. */
export function watermarkEligible(part: { role: string; width: number; height: number }): boolean {
  if (part.role === 'og' || part.role === 'video') return true;
  if (part.role === 'image' || part.role === 'poster') {
    return Math.max(part.width, part.height) >= WATERMARK_MIN_EDGE;
  }
  return false;
}

/** The look, as fractions of the image's width (approved 2026-12-02 from samples). */
export const WATERMARK_STYLE = {
  /** Font size: 1.8 % of the width (about 37 px on a 2048 px photo). */
  size: 0.018,
  /** Smallest font size, in pixels, whatever the width. */
  minSize: 12,
  /** Gap to the right and bottom edges: 2 % of the width. */
  margin: 0.02,
  /** Space inside the pill, as fractions of the font size. */
  padX: 0.6,
  padY: 0.25,
  /** The pill: black at 35 %; the text: white at 85 %. */
  pillAlpha: 0.35,
  textAlpha: 0.85,
  /** The text may use at most this much of the image's width (long text shrinks). */
  maxWidth: 0.9,
  weight: 500,
  /** The font face name the admin registers for the shipped Inter file. */
  family: 'CG Watermark',
} as const;

export interface WatermarkBox {
  fontSize: number;
  /** Pill rectangle, in pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Where the text starts (left, vertical centre). */
  textX: number;
  textY: number;
}

/**
 * Where the pill and text go on a `width` × `height` image, given a function
 * that measures the text's width at a font size (the canvas does that).
 */
export function watermarkBox(
  width: number,
  height: number,
  measure: (fontSize: number) => number,
): WatermarkBox {
  const s = WATERMARK_STYLE;
  let fontSize = Math.max(s.minSize, Math.round(width * s.size));
  let textWidth = measure(fontSize);
  const room = width * s.maxWidth - 2 * fontSize * s.padX;
  if (textWidth > room && textWidth > 0) {
    fontSize = Math.max(8, Math.floor((fontSize * room) / textWidth));
    textWidth = measure(fontSize);
  }
  const padX = Math.round(fontSize * s.padX);
  const padY = Math.round(fontSize * s.padY);
  const boxWidth = Math.ceil(textWidth) + 2 * padX;
  const boxHeight = Math.round(fontSize * 1.2) + 2 * padY;
  const margin = Math.round(width * s.margin);
  const x = width - boxWidth - margin;
  const y = height - boxHeight - margin;
  return {
    fontSize,
    x,
    y,
    width: boxWidth,
    height: boxHeight,
    textX: x + padX,
    textY: y + boxHeight / 2,
  };
}
