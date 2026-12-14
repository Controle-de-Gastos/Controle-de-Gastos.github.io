import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readReceiptFiles, type ReadDeps } from '../src/ui/readReceipts';

const read = (name: string) => readFileSync(join(__dirname, 'fixtures', 'receipts', name), 'utf8');
const img = (name: string) => new File([name], name, { type: 'image/png' });
const pdf = (name: string) => new File([name], name, { type: 'application/pdf' });

/** OCR de mentira: o "conteúdo" da imagem é o nome da fixture (ou um texto qualquer). */
function deps(over: Partial<ReadDeps> = {}): ReadDeps & { progress: number[][] } {
  const progress: number[][] = [];
  return {
    progress,
    pdfToImages: async (f) => [new Blob([await f.text()])],
    recognize: async (b, onP) => { onP(1); const k = await b.text(); return k.endsWith('.txt') ? read(k) : k; },
    onProgress: (done, total, p) => progress.push([done, total, p]),
    live: () => true,
    ...over,
  };
}

describe('readReceiptFiles', () => {
  it('lê cada arquivo e diz quais não viraram comprovante (posição na escolha)', async () => {
    const files = [img('iphone-card-nosign.txt'), img('lorem ipsum'), pdf('pix-pdf-columns-a.txt'), img('iphone-card-refeel.txt')];
    const res = (await readReceiptFiles(files, deps()))!;
    expect(res.drafts.map((d) => d.amount)).toEqual([-1437972, -17873, -153750]);
    expect(res.unread).toEqual([1]);
    expect(res.broken).toEqual([]);
  });

  it('PDF que não abre (ou passa do tempo) conta como não lido e não derruba os outros', async () => {
    const files = [pdf('ruim.pdf'), img('iphone-card-pagoya.txt')];
    const res = (await readReceiptFiles(files, deps({ pdfToImages: async () => { throw new Error('tempo'); } })))!;
    expect(res.drafts).toHaveLength(1);
    expect(res.unread).toEqual([0]);
    expect(res.broken).toEqual([0]);
  });

  it('PDF de várias páginas: o arquivo conta como lido se alguma página virou comprovante', async () => {
    const two = deps({ pdfToImages: async () => [new Blob(['capa sem nada']), new Blob(['bill-pdf-es.txt'])] });
    const res = (await readReceiptFiles([pdf('x.pdf')], two))!;
    expect(res.drafts).toHaveLength(1);
    expect(res.unread).toEqual([]);
    expect(two.progress.at(-1)).toEqual([1, 2, 1]);   // progresso por página
  });

  it('a folha fechou no meio: para e não devolve nada', async () => {
    let n = 0;
    const res = await readReceiptFiles([img('iphone-card-nosign.txt'), img('iphone-card-refeel.txt')], deps({ live: () => n++ < 1 }));
    expect(res).toBeNull();
  });
});
