// PDF → imagens (uma por página) para o OCR: o PDF de comprovante do AstroPay traz o texto como imagem.
// pdf.js (build legacy: funciona no Safari < 17.4) é carregado sob demanda; o worker dele, da mesma build, é servido
// pelo próprio app (public/pdf/).
const MAX_PAGES = 4;
const TARGET_WIDTH = 2000; // px: letra grande o bastante para o OCR
/** Prazo de uma página: sem ele, um desenho que não termina deixa a folha em "Lendo…" para sempre. */
const PAGE_TIMEOUT = 30_000;

/** `p`, ou erro depois de `ms` (e `onTimeout`, para cancelar o trabalho que ficou pendurado). */
export function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((ok, fail) => {
    const timer = setTimeout(() => {
      onTimeout();
      fail(new Error('A página do PDF demorou demais para abrir.'));
    }, ms);
    p.then((v) => { clearTimeout(timer); ok(v); }, (e) => { clearTimeout(timer); fail(e); });
  });
}

/**
 * Uma imagem PNG por página (até MAX_PAGES). Cada passo (abrir o PDF, pegar a página, desenhar, gerar o PNG) tem
 * prazo de `timeoutMs`; se uma página depois da primeira falhar, ficam as que já saíram. Rejeita se nenhuma saiu.
 */
export async function pdfToImages(file: File, timeoutMs = PAGE_TIMEOUT): Promise<Blob[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf/pdf.worker.min.mjs`;
  const loading = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false, // a CSP não permite eval
  });
  const doc = await withTimeout(loading.promise, timeoutMs, () => { void loading.destroy(); });
  try {
    const out: Blob[] = [];
    for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
      try {
        out.push(await renderPage(doc, i, timeoutMs));
      } catch (e) {
        if (out.length) break; // a capa já saiu: melhor ler o que há do que nada
        throw e;
      }
    }
    return out;
  } finally {
    await doc.destroy();
  }
}

type PdfDoc = Awaited<ReturnType<typeof import('pdfjs-dist/legacy/build/pdf.mjs')['getDocument']>['promise']>;

async function renderPage(doc: PdfDoc, i: number, timeoutMs: number): Promise<Blob> {
  const page = await withTimeout(doc.getPage(i), timeoutMs, () => {});
  const scale = Math.min(4, TARGET_WIDTH / page.getViewport({ scale: 1 }).width);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  try {
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // intent 'print': o desenho de tela ('display') espera requestAnimationFrame, que não vem com a página em
    // segundo plano (ou o pane escondido) e a promessa nunca resolve
    const task = page.render({ canvasContext: ctx, viewport, intent: 'print' });
    await withTimeout(task.promise, timeoutMs, () => task.cancel());
    const png = new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('Não deu para converter a página do PDF.'))), 'image/png'));
    return await withTimeout(png, timeoutMs, () => {});
  } finally {
    page.cleanup();
    canvas.width = canvas.height = 0; // devolve a memória do canvas já
  }
}
