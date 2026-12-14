// PDF → imagens (uma por página) para o OCR: o PDF de comprovante do AstroPay traz o texto como imagem.
// pdf.js (build legacy: funciona no Safari < 17.4) é carregado sob demanda; o worker dele, da mesma build, é servido
// pelo próprio app (public/pdf/).
const MAX_PAGES = 4;
const TARGET_WIDTH = 2000; // px: letra grande o bastante para o OCR

export async function pdfToImages(file: File): Promise<Blob[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdf/pdf.worker.min.mjs`;
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false, // a CSP não permite eval
  }).promise;
  try {
    const out: Blob[] = [];
    for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
      const page = await doc.getPage(i);
      const scale = Math.min(4, TARGET_WIDTH / page.getViewport({ scale: 1 }).width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      out.push(await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('Não deu para converter a página do PDF.'))), 'image/png')));
      page.cleanup();
      canvas.width = canvas.height = 0; // devolve a memória do canvas já
    }
    return out;
  } finally {
    await doc.destroy();
  }
}
