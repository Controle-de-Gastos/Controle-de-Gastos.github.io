// Tela do iPhone (app instalado) e teclado.
// 1) Falha do iOS no app instalado: a janela (o bloco que posiciona os elementos `position: fixed`) às vezes termina
//    antes do fim real da tela, e a barra de abas fica ~50 pt acima do fundo com uma faixa vazia embaixo. Medimos a
//    diferença entre a tela e a janela e a expomos em `--vb-gap` (px): as camadas presas embaixo descem esse tanto,
//    nunca mais que 16 px + área segura de baixo (a barra de abas no máximo encosta no fim da janela: fica inteira
//    na tela mesmo se a faixa de baixo não for desenhada). Só no app instalado do iPhone/iPad.
// 2) Teclado: depois que um campo perde o foco (ou some com a folha), o iOS pode deixar a parte visível deslocada e os
//    toques deixam de bater com os botões. Cada foco num campo vindo de fora de um campo abre uma "sessão de teclado"
//    (a rolagem de então e se o campo está numa camada fixa). Quando a sessão acaba: campo em camada fixa (folha,
//    bloqueio) → a página volta para onde estava; campo no meio da página → só realinha, se ficou deslocada. Nunca com
//    zoom de pinça nem no repuxo da rolagem. Trocar de aba ou de subtela esquece a sessão.
// Tudo que decide é puro (testes); `installViewport` só mede e aplica.

export interface ViewportProbe {
  /** App instalado na tela de início do iPhone/iPad (`navigator.standalone`). */
  iosApp: boolean;
  screenW: number; screenH: number;
  innerW: number; innerH: number;
  /** Parte visível (visualViewport): altura e deslocamento do topo. */
  vvH: number; vvTop: number;
  /** Áreas seguras, px (env(safe-area-inset-top/bottom)). */
  safeTop: number; safeBottom: number;
  /** Um campo de texto está com o foco (teclado aberto ou abrindo). */
  typing: boolean;
  /** A tela está girando (orientationchange ainda não assentou): as medidas são de transição. */
  rotating: boolean;
}

const MAX_GAP = 140; // mais que isso não é a falha: é outra janela (tela dividida, etc.)
const KEYBOARD = 80; // parte visível mais curta que isso em relação à janela: teclado aberto
/** A barra de abas fica 16 px + área segura acima do fim da janela: o ajuste nunca passa disso. */
const BAR_BOTTOM = 16;

/** Tela (lado no sentido da orientação) e a diferença para a janela, sem regra nenhuma. */
function measured(p: ViewportProbe): { w: number; raw: number } {
  const portrait = p.innerW <= p.innerH;
  const long = Math.max(p.screenW, p.screenH), shortSide = Math.min(p.screenW, p.screenH);
  return { w: portrait ? shortSide : long, raw: (portrait ? long : shortSide) - p.innerH };
}

/** A diferença medida entre a tela e a janela (px, arredondada; NaN vira 0), para a linha de diagnóstico. */
export function rawGap(p: ViewportProbe): number {
  const r = Math.round(measured(p).raw);
  return Number.isFinite(r) ? r : 0;
}

/**
 * Quanto as camadas presas embaixo descem (px, 0 … 16 + área segura de baixo); null quando não dá para decidir agora
 * (teclado aberto, tela girando): fica o ajuste anterior, sem pulo. As comparações são escritas para que NaN caia
 * sempre no "não mexe".
 */
export function bottomGap(p: ViewportProbe): number | null {
  if (!p.iosApp) return 0;
  if (p.rotating || p.typing || p.innerH - p.vvH > KEYBOARD) return null;
  // Sem área segura em cima, a janela começa abaixo da barra de status (a faixa do sistema está em cima);
  // sem área segura embaixo, não há indicador de início nem folga para descer.
  if (!(p.safeTop >= 1) || !(p.safeBottom >= 1 && Number.isFinite(p.safeBottom))) return 0;
  const { w, raw } = measured(p);
  if (!(Math.abs(p.innerW - w) <= 1)) return 0; // janela de outra largura (tela dividida)
  if (!(raw >= 2 && raw <= MAX_GAP)) return 0; // arredondamento de subpixel não é a falha; muito grande, outra janela
  const gap = Math.min(Math.round(raw), Math.floor(BAR_BOTTOM + p.safeBottom));
  return Number.isFinite(gap) && gap > 0 ? gap : 0;
}

/** Uma sessão de teclado: a rolagem quando começou e se o campo está numa camada fixa (folha, bloqueio). */
export interface KeyboardSession { savedY: number; fixed: boolean }

/**
 * Foco recebido. Num campo, vindo de algo que não é campo: sessão nova (uma sessão velha, de um campo que sumiu sem
 * 'focusout' no iOS, não vale mais). De campo para campo: a mesma sessão. Fora de campo: nada muda.
 */
export function focusSession(cur: KeyboardSession | null, f: { target: boolean; related: boolean; fixed: boolean; scrollY: number }): KeyboardSession | null {
  if (!f.target) return cur;
  if (f.related && cur) return cur;
  return { savedY: f.scrollY, fixed: f.fixed };
}

/**
 * Para onde rolar quando uma sessão de teclado acaba (null: nada). Só com zoom 1 e fora do repuxo da rolagem.
 * Campo numa camada fixa: a página volta para onde estava. Campo no meio da página: nunca pula de volta; só rola de
 * novo no mesmo lugar (realinha) se a parte visível ficou deslocada.
 */
export function restoreTarget(p: {
  session: KeyboardSession | null; typing: boolean; scrollY: number; vvTop: number; vvScale: number; maxY: number;
}): number | null {
  const s = p.session;
  if (!s || p.typing) return null;
  if (!(Math.abs(p.vvScale - 1) < 0.01)) return null; // zoom de pinça: não briga
  if (!(p.scrollY >= 0 && p.scrollY <= p.maxY + 1)) return null; // repuxo da rolagem
  const aligned = Math.abs(p.vvTop) < 1;
  if (!s.fixed) return aligned ? null : p.scrollY;
  const target = Math.max(0, Math.min(p.maxY, s.savedY));
  return Math.abs(p.scrollY - target) < 1 && aligned ? null : target;
}

const NOT_TEXT = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color', 'image', 'hidden']);

/** Elemento que abre o teclado (ou o seletor do iOS) ao receber o foco. */
export function isTextField(el: { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined): boolean {
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NOT_TEXT.has((el.type ?? 'text').toLowerCase());
  return !!el.isContentEditable;
}

/** "2026.12.13.2205" a partir da data do build (UTC). */
export function versionOf(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  return m ? `${m[1]}.${m[2]}.${m[3]}.${m[4]}${m[5]}` : '?';
}

/** Linha de diagnóstico para Ajustes: só medidas da tela (a diferença medida e o ajuste aplicado), nenhum dado. */
export function diagLine(version: string, p: ViewportProbe, gap: number): string {
  const r = Math.round;
  return `Versão ${version} · tela ${r(p.screenW)}×${r(p.screenH)} · janela ${r(p.innerW)}×${r(p.innerH)} · segura ${r(p.safeTop)}/${r(p.safeBottom)} · ${p.iosApp ? 'app' : 'navegador'} · medida ${rawGap(p)} · ajuste ${r(gap)}`;
}

/* ---------- no navegador ---------- */

/** Camadas fixas: um campo dentro delas faz a página voltar para onde estava quando o teclado fecha. */
const FIXED_LAYERS = '.ce-back, .ce-sheet, .ce-proxy, .lk-root';
const SETTLE_MS = 450; // o teclado termina de fechar: última conferência, e a sessão acaba
const ROTATE_MS = 400;

let gapNow = 0;
let session: KeyboardSession | null = null;
let ending: ReturnType<typeof setTimeout> | null = null; // sessão acabando: realinha de novo quando o teclado assentar
let rotating = false;
let safeProbe: HTMLElement | null = null;
let safeCache: { top: number; bottom: number } | null = null;
const listeners = new Set<() => void>();

const isIosApp = () => (navigator as Navigator & { standalone?: boolean }).standalone === true;
const activeIsText = () => isTextField(document.activeElement as HTMLInputElement | null);

/** Áreas seguras (lidas uma vez; de novo só quando a tela gira). */
function safeAreas(): { top: number; bottom: number } {
  if (safeCache) return safeCache;
  if (!safeProbe) {
    safeProbe = document.createElement('div');
    safeProbe.setAttribute('aria-hidden', 'true');
    safeProbe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;'
      + 'padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)';
    document.body.appendChild(safeProbe);
  }
  const cs = getComputedStyle(safeProbe);
  safeCache = { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 };
  return safeCache;
}

/** As medidas de agora (também para a linha de diagnóstico). */
export function probe(): ViewportProbe {
  const vv = window.visualViewport;
  const safe = safeAreas();
  return {
    iosApp: isIosApp(),
    screenW: screen.width, screenH: screen.height,
    innerW: innerWidth, innerH: innerHeight,
    vvH: vv?.height ?? innerHeight, vvTop: vv?.offsetTop ?? 0,
    safeTop: safe.top, safeBottom: safe.bottom,
    typing: activeIsText(),
    rotating,
  };
}

/** O ajuste aplicado agora (px que as camadas presas embaixo descem). */
export const viewportGap = () => gapNow;

/** Avisa quando o ajuste muda (o bloqueio recalcula o palco). */
export function onViewportChange(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

function apply(g: number) {
  if (g === gapNow) return;
  gapNow = g;
  document.documentElement.style.setProperty('--vb-gap', `${g}px`);
  listeners.forEach((f) => f());
}

function measure() {
  if (!isIosApp()) { apply(0); return; } // fora do app instalado, nada a medir
  const g = bottomGap(probe());
  if (g !== null) apply(g);
}

/** Rola para realinhar, se a sessão de teclado pede. */
function restoreNow() {
  const vv = window.visualViewport;
  const maxY = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const y = restoreTarget({ session, typing: activeIsText(), scrollY, vvTop: vv?.offsetTop ?? 0, vvScale: vv?.scale ?? 1, maxY });
  if (y === null) return;
  if (Math.abs(scrollY - y) < 1) window.scrollTo(0, y > 0 ? y - 1 : y + 1); // mesma posição: força o realinhamento
  window.scrollTo(0, y);
}

/**
 * A sessão de teclado acabou (o campo perdeu o foco, ou sumiu com a folha que fechou): realinha agora e de novo
 * quando o teclado terminar de fechar; então esquece a sessão. Sem sessão, não faz nada.
 */
export function endKeyboardSession(): void {
  if (!session || activeIsText()) return;
  restoreNow();
  if (ending) clearTimeout(ending);
  ending = setTimeout(() => { ending = null; restoreNow(); session = null; }, SETTLE_MS);
}

/**
 * O que a entrada depois do PIN faz com o teclado: ao abrir (ou pular a animação, quando 'open' não vem) o campo do PIN
 * some, então larga o foco e encerra a sessão; no fim, esquece a sessão de vez.
 */
export function keyboardOnReveal(step: string): 'drop' | 'reset' | null {
  return step === 'open' || step === 'skip' ? 'drop' : step === 'done' ? 'reset' : null;
}

/** Esquece a sessão de teclado (troca de aba ou de subtela: o campo sumiu e a página é outra). */
export function resetViewportMemory(): void {
  session = null;
  if (ending) clearTimeout(ending);
  ending = null;
}

/** Liga as medidas e o realinhamento do teclado (uma vez, na entrada do app). */
export function installViewport(): void {
  measure();
  const later = () => setTimeout(measure, 250);
  addEventListener('resize', measure);
  addEventListener('orientationchange', () => {
    rotating = true; // até assentar, as medidas são de transição: o ajuste fica como estava
    safeCache = null;
    setTimeout(() => { rotating = false; measure(); }, ROTATE_MS);
  });
  addEventListener('pageshow', later);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') later(); });
  document.addEventListener('focusin', (e) => {
    const t = e.target as HTMLElement | null;
    if (!isTextField(t as HTMLInputElement | null)) return;
    const next = focusSession(session, {
      target: true,
      related: isTextField(e.relatedTarget as HTMLInputElement | null),
      fixed: !!t?.closest?.(FIXED_LAYERS),
      scrollY,
    });
    if (next !== session && ending) { clearTimeout(ending); ending = null; }
    session = next;
  });
  document.addEventListener('focusout', () => {
    // o foco pode estar só passando para outro campo: espera ele chegar
    setTimeout(() => { if (!activeIsText()) { endKeyboardSession(); measure(); } }, 80);
  });
  window.visualViewport?.addEventListener('resize', () => {
    const vv = window.visualViewport!;
    // só logo depois de uma sessão acabar (teclado terminando de fechar), nunca em zoom ou arrasto qualquer
    if (ending && !activeIsText() && innerHeight - vv.height <= KEYBOARD) restoreNow();
    measure();
  });
}
