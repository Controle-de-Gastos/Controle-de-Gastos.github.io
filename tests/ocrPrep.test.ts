import { describe, it, expect, vi, afterEach } from 'vitest';
import { fitSize, isDarkBackground, prepareForOcr, toGrayInverted } from '../src/ocr/prep';

const fill = (n: number, v: number) => new Array<number>(n).fill(v);

describe('preparo da imagem para o OCR', () => {
  it('fundo escuro (telas e PDFs do AstroPay) → inverter; fundo claro → não', () => {
    expect(isDarkBackground([...fill(80, 20), ...fill(20, 240)])).toBe(true);    // texto claro em fundo escuro
    expect(isDarkBackground([...fill(80, 245), ...fill(20, 10)])).toBe(false);   // texto escuro em fundo claro
    expect(isDarkBackground([...fill(50, 30), ...fill(50, 220)])).toBe(false);   // meio a meio: deixa como está
    expect(isDarkBackground([])).toBe(false);
  });

  it('tamanho: print do iPhone fica como está; imagem grande demais encolhe mantendo a proporção', () => {
    expect(fitSize(1179, 2556)).toEqual({ w: 1179, h: 2556 });
    const big = fitSize(4000, 8000);
    expect(big.w * big.h).toBeLessThanOrEqual(4_000_000);
    expect(big.w / big.h).toBeCloseTo(0.5, 2);
    expect(fitSize(300, 600)).toEqual({ w: 300, h: 600 });   // não aumenta
  });

  it('RGBA → cinza (e invertido), no lugar', () => {
    const px = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 128]);
    toGrayInverted(px, false);
    expect([...px.slice(0, 4)]).toEqual([255, 255, 255, 255]);
    expect([...px.slice(4, 8)]).toEqual([0, 0, 0, 255]);
    expect(px[8]).toBe(px[9]);
    toGrayInverted(px, true);
    expect([...px.slice(0, 4)]).toEqual([0, 0, 0, 255]);
    expect([...px.slice(4, 8)]).toEqual([255, 255, 255, 255]);
  });
});

describe('prepareForOcr: qualquer falha do canvas devolve a imagem original', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  function stub(canvas: Partial<HTMLCanvasElement>) {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', async () => ({ width: 10, height: 20, close }));
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, ...canvas }) });
    return close;
  }
  const ctx = {
    drawImage: () => {},
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
  };

  it('sem contexto 2d', async () => {
    const close = stub({ getContext: (() => null) as never });
    const img = new Blob(['x']);
    expect(await prepareForOcr(img)).toBe(img);
    expect(close).toHaveBeenCalledOnce();
  });

  it('toBlob sem imagem', async () => {
    const close = stub({ getContext: (() => ctx) as never, toBlob: ((cb: BlobCallback) => cb(null)) as never });
    const img = new Blob(['x']);
    expect(await prepareForOcr(img)).toBe(img);
    expect(close).toHaveBeenCalledOnce();
  });

  it('getImageData lança (ex.: memória)', async () => {
    const close = stub({ getContext: (() => ({ ...ctx, getImageData: () => { throw new Error('mem'); } })) as never });
    const img = new Blob(['x']);
    expect(await prepareForOcr(img)).toBe(img);
    expect(close).toHaveBeenCalledOnce();
  });

  it('tudo certo: devolve a imagem preparada', async () => {
    const out = new Blob(['y']);
    stub({ getContext: (() => ctx) as never, toBlob: ((cb: BlobCallback) => cb(out)) as never });
    expect(await prepareForOcr(new Blob(['x']))).toBe(out);
  });
});
