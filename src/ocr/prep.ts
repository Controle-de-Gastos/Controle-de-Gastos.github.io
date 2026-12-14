// Imagem → imagem melhor para o Tesseract: cinza, invertida quando o fundo é escuro (telas e PDFs do AstroPay são
// escuros) e num tamanho que não pesa na memória do iPhone. A decisão e as contas são puras (testadas); só
// `prepareForOcr` usa canvas.

/** Teto de pixels: um print do iPhone (1179×2556 ≈ 3 MP) passa inteiro; o canvas RGBA fica em ~16 MB. */
const MAX_PIXELS = 4_000_000;

/** Luminância (0…255) dos pixels amostrados: mais de 60% escuros → fundo escuro. */
export function isDarkBackground(lum: ArrayLike<number>): boolean {
  if (!lum.length) return false;
  let dark = 0;
  for (let i = 0; i < lum.length; i++) if (lum[i] < 110) dark++;
  return dark / lum.length > 0.6;
}

/** Tamanho final: o original, ou menor (mesma proporção) se passar de MAX_PIXELS. Nunca aumenta. */
export function fitSize(w: number, h: number, maxPixels = MAX_PIXELS): { w: number; h: number } {
  const k = Math.min(1, Math.sqrt(maxPixels / (w * h)));
  return k === 1 ? { w, h } : { w: Math.floor(w * k), h: Math.floor(h * k) };
}

/** RGBA no lugar → cinza (luminância), invertido se `invert`; alfa vira opaco. */
export function toGrayInverted(px: Uint8ClampedArray, invert: boolean): void {
  for (let i = 0; i < px.length; i += 4) {
    const y = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
    const v = invert ? 255 - y : y;
    px[i] = px[i + 1] = px[i + 2] = v;
    px[i + 3] = 255;
  }
}

function sampleLuminance(px: Uint8ClampedArray): number[] {
  const out: number[] = [];
  const step = Math.max(4, Math.floor(px.length / 4 / 20_000) * 4); // ~20 mil pixels bastam
  for (let i = 0; i < px.length; i += step) out.push(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
  return out;
}

/**
 * Imagem pronta para o OCR (PNG). Qualquer falha (imagem que o navegador não decodifica, canvas sem contexto ou sem
 * memória, toBlob vazio) devolve a original: o preparo ajuda, mas nunca impede a leitura.
 */
export async function prepareForOcr(img: Blob): Promise<Blob> {
  let bmp: ImageBitmap | undefined;
  let canvas: HTMLCanvasElement | undefined;
  try {
    bmp = await createImageBitmap(img);
    const { w, h } = fitSize(bmp.width, bmp.height);
    const c = (canvas = document.createElement('canvas'));
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return img;
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    bmp = undefined;
    const data = ctx.getImageData(0, 0, w, h);
    toGrayInverted(data.data, isDarkBackground(sampleLuminance(data.data)));
    ctx.putImageData(data, 0, 0);
    const out = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
    return out ?? img;
  } catch {
    return img;
  } finally {
    bmp?.close();
    if (canvas) canvas.width = canvas.height = 0; // devolve a memória do canvas já
  }
}
