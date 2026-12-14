// O aceite do download do leitor (~10 MB) fica no aparelho, fora do banco (não é segredo); "Apagar tudo" o esquece.
const OCR_OK = 'gastos.ocr-ok';

interface KeyValue { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
const ls = (): KeyValue | undefined => (globalThis as { localStorage?: KeyValue }).localStorage;

export function ocrAccepted(): boolean {
  try { return ls()?.getItem(OCR_OK) === '1'; } catch { return false; }
}

export function acceptOcr(): void {
  try { ls()?.setItem(OCR_OK, '1'); } catch { /* sem armazenamento: o aviso volta da próxima vez */ }
}

export function forgetOcr(): void {
  try { ls()?.removeItem(OCR_OK); } catch { /* bloqueado: nada guardado */ }
}
