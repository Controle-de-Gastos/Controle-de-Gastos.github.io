import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// pdf.js de mentira: cada página "desenha" na hora, a não ser as listadas em `hang`
const state = { pages: 3, hang: new Set<number>(), docHangs: false, destroyed: 0, cancelled: 0 };
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: state.docHangs ? new Promise(() => {}) : Promise.resolve({
      numPages: state.pages,
      getPage: async (i: number) => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 200 * scale }),
        render: () => ({ promise: state.hang.has(i) ? new Promise(() => {}) : Promise.resolve(), cancel: () => { state.cancelled++; } }),
        cleanup: () => {},
      }),
      destroy: async () => { state.destroyed++; },
    }),
    destroy: async () => { state.destroyed++; },
  }),
}));

import { pdfToImages } from '../src/ocr/pdf';

const file = () => new File(['%PDF'], 'c.pdf', { type: 'application/pdf' });

beforeEach(() => {
  Object.assign(state, { pages: 3, hang: new Set<number>(), docHangs: false, destroyed: 0, cancelled: 0 });
  vi.stubGlobal('document', {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect: () => {} }), toBlob: (cb: BlobCallback) => cb(new Blob(['png'])) }),
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('pdfToImages com prazos', () => {
  it('todas as páginas desenham: uma imagem por página', async () => {
    expect(await pdfToImages(file(), 50)).toHaveLength(3);
    expect(state.destroyed).toBe(1);
  });

  it('página depois da primeira trava: fica com as que já saíram', async () => {
    state.hang.add(2);
    const p = pdfToImages(file(), 50);
    expect(await p).toHaveLength(1);
    expect(state.cancelled).toBe(1);
  });

  it('primeira página trava: erro (cai no "Não deu para ler o arquivo")', async () => {
    state.hang.add(1);
    const p = pdfToImages(file(), 50).catch((e: Error) => e);
    expect(await p).toBeInstanceOf(Error);
  });

  it('o PDF nem abre: erro depois do prazo, sem ficar pendurado', async () => {
    state.docHangs = true;
    const p = pdfToImages(file(), 50).catch((e: Error) => e);
    expect(await p).toBeInstanceOf(Error);
    expect(state.destroyed).toBe(1);
  });

  it('toBlob que nunca responde também tem prazo', async () => {
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect: () => {} }), toBlob: () => {} }) });
    const p = pdfToImages(file(), 50).catch((e: Error) => e);
    expect(await p).toBeInstanceOf(Error);
  });
});
