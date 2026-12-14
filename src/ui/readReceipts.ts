// Arquivos escolhidos na folha "Comprovante" → rascunhos: PDF → páginas → OCR; imagem → OCR. Sem DOM nem OCR de
// verdade aqui (vêm em `deps`), para testar a contagem de lidos/não lidos.
import { parseReceipt, type ReceiptDraft } from '../core/receipt';

export interface ReadDeps {
  /** PDF → uma imagem por página; rejeita se o PDF não abre ou uma página passa do tempo. */
  pdfToImages(f: File): Promise<Blob[]>;
  recognize(img: Blob, onProgress: (p: number) => void): Promise<string>;
  /** Imagem `done` de `total` (páginas de todos os arquivos), `p` 0…1 dessa imagem. */
  onProgress(done: number, total: number, p: number): void;
  /** A folha ainda está aberta. */
  live(): boolean;
}

export interface ReadResult {
  drafts: ReceiptDraft[];
  /** Posições (a partir de 0) dos arquivos que não viraram comprovante, inclusive os que não abriram. */
  unread: number[];
  /** Posições dos arquivos que não abriram (PDF corrompido ou que travou). */
  broken: number[];
}

export const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);

/** Lê todos os arquivos; `null` se a folha fechou no meio. Um PDF que não abre não derruba os outros. */
export async function readReceiptFiles(files: File[], deps: ReadDeps): Promise<ReadResult | null> {
  const images: Blob[] = [];
  const fileOf: number[] = []; // de que arquivo veio cada imagem (um PDF vira várias)
  const broken: number[] = [];
  deps.onProgress(0, files.length, 0);
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    try {
      const pages = isPdf(f) ? await deps.pdfToImages(f) : [f];
      for (const img of pages) { images.push(img); fileOf.push(fi); }
    } catch {
      broken.push(fi);
    }
    if (!deps.live()) return null;
  }
  const drafts: ReceiptDraft[] = [];
  const readFiles = new Set<number>();
  for (let i = 0; i < images.length; i++) {
    deps.onProgress(i, images.length, 0);
    const text = await deps.recognize(images[i], (p) => { if (deps.live()) deps.onProgress(i, images.length, p); });
    if (!deps.live()) return null;
    const d = parseReceipt(text);
    if (d) { drafts.push(d); readFiles.add(fileOf[i]); }
  }
  images.length = 0;
  const unread = files.map((_, i) => i).filter((i) => !readFiles.has(i));
  return { drafts, unread, broken };
}
