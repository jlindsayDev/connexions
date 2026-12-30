const MEASURE_FONT_SIZE = 100;
const CARD_FONT_SPEC = `700 ${MEASURE_FONT_SIZE}px "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

const fitCache = new Map<string, number>();
let measureCtx: OffscreenCanvasRenderingContext2D | null = null;
let fontsClearHooked = false;

const getMeasureContext = (): OffscreenCanvasRenderingContext2D | null => {
  if (measureCtx) return measureCtx;
  if (typeof OffscreenCanvas === "undefined") return null;
  measureCtx = new OffscreenCanvas(1, 1).getContext("2d");
  return measureCtx;
};

/**
 * Measures the effective width in `em` units needed for a card label to fit
 * inside its CSS inline-size container (`cqi`) without ever breaking mid-word.
 */
export const measureCardFitEms = (rawText: string): number => {
  const text = rawText.trim();
  if (!text) return 1;

  const cached = fitCache.get(text);
  if (cached !== undefined) return cached;

  const ctx = getMeasureContext();
  const words = text.split(/\s+/);

  let longestWordEms: number;
  let totalEms: number;

  if (ctx) {
    ctx.font = CARD_FONT_SPEC;
    longestWordEms = Math.max(
      ...words.map((word) => ctx.measureText(word).width / MEASURE_FONT_SIZE),
    );
    totalEms = ctx.measureText(text).width / MEASURE_FONT_SIZE;
  } else {
    longestWordEms = Math.max(...words.map((word) => word.length)) * 0.68;
    totalEms = text.length * 0.64;
  }

  // Keep every individual word unbroken on a single line while also gently
  // scaling unusually long multi-word phrases so they balance within 2–3 lines.
  const fitEms = Number(Math.max(longestWordEms, totalEms / 2.4, 1).toFixed(2));
  fitCache.set(text, fitEms);
  return fitEms;
};

/**
 * Invokes `callback` once web fonts finish loading so card glyph measurements
 * refresh using the actual loaded typeface metrics.
 */
export const onCardFontsReady = (callback: () => void, signal?: AbortSignal): void => {
  if (!fontsClearHooked) {
    fontsClearHooked = true;
    void document.fonts.ready.then(() => {
      fitCache.clear();
    });
  }

  if (document.fonts.status === "loaded") return;

  void document.fonts.ready.then(() => {
    if (signal?.aborted) return;
    fitCache.clear();
    callback();
  });
};
