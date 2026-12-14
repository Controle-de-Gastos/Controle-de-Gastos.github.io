// OCR no aparelho (Tesseract.js, português + espanhol), carregado só na primeira leitura de comprovante.
// Motor, worker e idiomas são servidos pelo próprio app (public/ocr/, copiados pelo vite.config): nada de CDN.
import type { Worker } from 'tesseract.js';
import { prepareForOcr } from './prep';

const DIR = `${import.meta.env.BASE_URL}ocr`;
/** Uma linha com valor e moeda ("-16.213,45 CLP", "BRL 456.70"): sem ela, a leitura perdeu o principal. */
const HAS_AMOUNT = /\d[\d.,]*\s*(BRL|CLP|USD)\b|\b(BRL|CLP|USD)\s*\d/i;
// Segmentação: a automática (3) lê melhor as telas do app (mantém o sinal do valor); nos PDFs ela às vezes perde o
// valor grande do topo, que a de coluna única (4) pega. O padrão do Tesseract.js (6, bloco único) perde os dois.
const AUTO = '3';
const COLUMN = '4';

let worker: Promise<Worker> | null = null;
let onProgressNow: ((p: number) => void) | null = null;

function getWorker(): Promise<Worker> {
  if (!worker) {
    const w = import('tesseract.js').then(async ({ createWorker, OEM }) => {
      const tw = await createWorker(['por', 'spa'], OEM.LSTM_ONLY, {
        workerPath: `${DIR}/worker.min.js`,
        corePath: DIR, // o worker escolhe tesseract-core-simd-lstm ou tesseract-core-lstm
        langPath: DIR,
        // sem cópia no IndexedDB do Tesseract: os idiomas ficam só no cache do service worker (offline depois do 1º uso)
        cacheMethod: 'none',
        workerBlobURL: false,
        logger: (m) => { if (m.status === 'recognizing text') onProgressNow?.(m.progress); },
      });
      return tw;
    });
    w.catch(() => { if (worker === w) worker = null; }); // falhou (ex.: offline na primeira vez): tenta de novo depois
    worker = w;
  }
  return worker;
}

async function read(w: Worker, image: File | Blob, psm: string): Promise<string> {
  await w.setParameters({ tessedit_pageseg_mode: psm as never });
  return (await w.recognize(image)).data.text;
}

/** Texto reconhecido de uma imagem (ou página de PDF já renderizada). `onProgress`: 0…1 da leitura. */
export async function recognize(file: File | Blob, onProgress: (p: number) => void): Promise<string> {
  const w = await getWorker();
  // cinza e invertida (fundo escuro): nos prints e PDFs do AstroPay o número do topo sai certo mais vezes
  const image = await prepareForOcr(file);
  onProgressNow = (p) => onProgress(p * 0.9);
  try {
    const text = await read(w, image, AUTO);
    if (HAS_AMOUNT.test(text)) return text;
    onProgressNow = (p) => onProgress(0.9 + p * 0.05);
    const again = await read(w, image, COLUMN);
    if (HAS_AMOUNT.test(again)) return again;
    if (image === file) return text;
    onProgressNow = (p) => onProgress(0.95 + p * 0.05);
    const original = await read(w, file, AUTO); // último recurso: a imagem como veio
    return HAS_AMOUNT.test(original) ? original : text;
  } finally {
    onProgressNow = null;
  }
}

/** Libera o worker (memória) quando a folha fecha ou o app trava. */
export async function releaseOcr(): Promise<void> {
  const w = worker;
  worker = null;
  onProgressNow = null;
  if (w) await (await w.catch(() => null))?.terminate();
}
