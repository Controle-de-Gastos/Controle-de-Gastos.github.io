import { describe, it, expect } from 'vitest';
import {
  bottomGap, diagLine, focusSession, isTextField, rawGap, restoreTarget, versionOf, type KeyboardSession, type ViewportProbe,
} from '../src/ui/viewport';

// iPhone 16 Pro Max instalado (430 × 932), com a falha do iOS: a janela termina 55 px antes do fim da tela.
const BASE: ViewportProbe = {
  iosApp: true, screenW: 430, screenH: 932, innerW: 430, innerH: 877, vvH: 877, vvTop: 0, safeTop: 59, safeBottom: 34, typing: false, rotating: false,
};

describe('bottomGap: quanto as camadas de baixo descem (app instalado no iPhone)', () => {
  it('janela mais curta que a tela, com área segura em cima e embaixo: a diferença, até 16 + área segura de baixo', () => {
    expect(bottomGap(BASE)).toBe(50); // mediu 55; a barra (16 + 34 − ajuste) nunca passa do fim da tela
    expect(bottomGap({ ...BASE, innerH: 902, vvH: 902 })).toBe(30);
  });
  it('janela do tamanho da tela: nada a compensar', () => {
    expect(bottomGap({ ...BASE, innerH: 932, vvH: 932 })).toBe(0);
    expect(bottomGap({ ...BASE, innerH: 931.5, vvH: 931.5 })).toBe(0);
  });
  it('fora do app instalado (Safari normal, Android, computador): nunca compensa', () => {
    expect(bottomGap({ ...BASE, iosApp: false })).toBe(0);
  });
  it('sem área segura em cima (a faixa do sistema fica em cima) ou embaixo (sem indicador de início): 0', () => {
    expect(bottomGap({ ...BASE, safeTop: 0 })).toBe(0);
    expect(bottomGap({ ...BASE, safeBottom: 0 })).toBe(0);
    expect(bottomGap({ ...BASE, safeBottom: 0.5 })).toBe(0);
  });
  it('janela de outra largura (iPad em tela dividida) ou diferença grande demais: não mexe', () => {
    expect(bottomGap({ ...BASE, innerW: 320 })).toBe(0);
    expect(bottomGap({ ...BASE, innerH: 700, vvH: 700 })).toBe(0);
  });
  it('deitado: compara com o lado curto da tela', () => {
    expect(bottomGap({ ...BASE, innerW: 932, innerH: 400, vvH: 400, safeTop: 0 })).toBe(0);
    expect(bottomGap({ ...BASE, innerW: 932, innerH: 410, vvH: 410, safeTop: 10, safeBottom: 21 })).toBe(20);
  });
  it('teclado aberto ou girando a tela: não decide (null mantém o ajuste anterior, sem pulo)', () => {
    expect(bottomGap({ ...BASE, typing: true })).toBeNull();
    expect(bottomGap({ ...BASE, vvH: 540 })).toBeNull();
    expect(bottomGap({ ...BASE, rotating: true })).toBeNull();
  });

  it('em qualquer combinação a barra fica inteira na tela: 0 ≤ ajuste ≤ 16 + área segura de baixo', () => {
    const vals = [-1000, -50, -1, 0, 0.4, 1, 16, 34, 47, 59, 375, 430, 812, 877, 932, 1e6, NaN, Infinity];
    let n = 0;
    const bad: unknown[] = [];
    for (const innerH of vals) for (const screenH of vals) for (const safeBottom of vals) for (const safeTop of [0, 59, NaN]) {
      for (const innerW of [430, 0, NaN]) {
        const g = bottomGap({ ...BASE, innerH, vvH: innerH, screenH, safeBottom, safeTop, innerW });
        if (g === null) continue;
        n++;
        const safe = Number.isFinite(safeBottom) && safeBottom > 0 ? safeBottom : 0;
        // ajuste finito, ≥ 0, e o fundo da barra (16 + área segura − ajuste) nunca abaixo do fim da tela
        if (!Number.isFinite(g) || g < 0 || 16 + safe - g < 0) bad.push({ innerH, screenH, safeBottom, safeTop, innerW, g });
      }
    }
    expect(bad).toEqual([]);
    expect(n).toBeGreaterThan(1000);
  });
});

describe('rawGap: a diferença medida (para o diagnóstico), sem regra nenhuma', () => {
  it('tela menos janela, no sentido da orientação', () => {
    expect(rawGap(BASE)).toBe(55);
    expect(rawGap({ ...BASE, iosApp: false, innerH: 800 })).toBe(132);
    expect(rawGap({ ...BASE, innerW: 932, innerH: 410 })).toBe(20);
    expect(rawGap({ ...BASE, innerH: NaN })).toBe(0);
  });
});

describe('focusSession: memória do teclado', () => {
  const S = (savedY: number, fixed: boolean): KeyboardSession => ({ savedY, fixed });
  it('foco num campo vindo de fora de um campo abre uma sessão nova, com a rolagem de agora', () => {
    expect(focusSession(null, { target: true, related: false, fixed: true, scrollY: 120 })).toEqual(S(120, true));
    // uma sessão velha (campo que sumiu sem focusout, no iOS) não vale mais
    expect(focusSession(S(40, true), { target: true, related: false, fixed: false, scrollY: 300 })).toEqual(S(300, false));
  });
  it('foco passando de um campo para outro: mantém a sessão', () => {
    expect(focusSession(S(40, true), { target: true, related: true, fixed: true, scrollY: 300 })).toEqual(S(40, true));
  });
  it('foco num botão: nada muda', () => {
    expect(focusSession(S(40, true), { target: false, related: true, fixed: true, scrollY: 300 })).toEqual(S(40, true));
    expect(focusSession(null, { target: false, related: false, fixed: false, scrollY: 0 })).toBeNull();
  });
});

describe('restoreTarget: para onde rolar quando o teclado fecha', () => {
  const base = { typing: false, scrollY: 180, vvTop: 0, vvScale: 1, maxY: 600 };
  it('campo numa camada fixa (folha, bloqueio): volta para onde a página estava antes do teclado', () => {
    expect(restoreTarget({ ...base, session: { savedY: 40, fixed: true } })).toBe(40);
    expect(restoreTarget({ ...base, scrollY: 40, vvTop: 24, session: { savedY: 40, fixed: true } })).toBe(40);
    expect(restoreTarget({ ...base, scrollY: 40, session: { savedY: 40, fixed: true } })).toBeNull();
  });
  it('campo no meio da página (Ajustes, Importar): nunca pula de volta; só realinha se a parte visível ficou deslocada', () => {
    expect(restoreTarget({ ...base, session: { savedY: 40, fixed: false } })).toBeNull();
    expect(restoreTarget({ ...base, vvTop: 24, session: { savedY: 40, fixed: false } })).toBe(180);
  });
  it('sem sessão de teclado acabando: nada', () => {
    expect(restoreTarget({ ...base, vvTop: 24, session: null })).toBeNull();
  });
  it('ainda digitando, com zoom de pinça ou no repuxo da rolagem: nada', () => {
    const session = { savedY: 40, fixed: true };
    expect(restoreTarget({ ...base, typing: true, session })).toBeNull();
    expect(restoreTarget({ ...base, vvScale: 1.6, session })).toBeNull();
    expect(restoreTarget({ ...base, scrollY: -30, session })).toBeNull();
    expect(restoreTarget({ ...base, scrollY: 640, session })).toBeNull();
  });
  it('a página encolheu: não passa do fim', () => {
    expect(restoreTarget({ ...base, scrollY: 150, maxY: 200, session: { savedY: 500, fixed: true } })).toBe(200);
  });
});

describe('isTextField', () => {
  it('campos que abrem o teclado (ou o seletor) contam; botões e caixas de marcar, não', () => {
    expect(isTextField({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextField({ tagName: 'SELECT' })).toBe(true);
    expect(isTextField({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isTextField({ tagName: 'INPUT', type: 'datetime-local' })).toBe(true);
    expect(isTextField({ tagName: 'INPUT', type: 'password' })).toBe(true);
    expect(isTextField({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextField({ tagName: 'INPUT', type: 'file' })).toBe(false);
    expect(isTextField({ tagName: 'BUTTON' })).toBe(false);
    expect(isTextField({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isTextField(null)).toBe(false);
  });
});

describe('linha de diagnóstico (Ajustes)', () => {
  it('versão pela data do build, tela, janela, áreas seguras, a diferença medida e o ajuste aplicado', () => {
    expect(versionOf('2026-12-13T22:05:41.123Z')).toBe('2026.12.13.2205');
    expect(versionOf('não é data')).toBe('?');
    expect(diagLine('2026.12.13.2205', BASE, 50)).toBe('Versão 2026.12.13.2205 · tela 430×932 · janela 430×877 · segura 59/34 · app · medida 55 · ajuste 50');
    expect(diagLine('2026.12.13.2205', { ...BASE, iosApp: false, innerH: 800.4, vvH: 800 }, 0)).toBe('Versão 2026.12.13.2205 · tela 430×932 · janela 430×800 · segura 59/34 · navegador · medida 132 · ajuste 0');
  });
});
