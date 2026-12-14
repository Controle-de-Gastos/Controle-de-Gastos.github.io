import { describe, it, expect } from 'vitest';
import {
  backupFileName, billRows, canWipe, cycleDayOptions, cycleLength, cycleSummary, fixedDayOptions, ruleChoice, scheduledRule, historyLines, merchantGroups, moneyInput, parseMoney, parsePercent, ruleLine, suggestionText, WIPE_WORD,
} from '../src/ui/ajustesView';
import { applyChange, defaultSettings, endBill, setBillAmount, type FixedBill, type Settings } from '../src/core/settings';
import { addFixedBill } from '../src/core/importFlow';
import { applyCycleRule, cycles } from '../src/core/budget';
import type { Rule } from '../src/core/rules';
import type { Txn } from '../src/core/model';

let n = 0;
const base = (o: Partial<Txn>): Txn => ({
  id: `a${n++}`, source: 'statement', kind: 'card', at: '2026-12-01T12:00', amount: -1000, currency: 'BRL', brl: -1000,
  budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...o,
});
const salary = (day: string) => base({ kind: 'incomePix', at: `${day}T09:00`, amount: 180000, brl: 180000, budgetClass: 'income' });
const cel: FixedBill = { id: 'cel', name: 'Celular', amount: 4990, dueDay: 15, payKind: 'pixOut', variable: false, fromCycle: '2026-12-04' };
const TXNS = [salary('2026-11-10'), salary('2026-12-10')];
const CS = cycles(TXNS, defaultSettings(), '2026-12-13');

describe('billRows', () => {
  it('o agregado aparece como "Outras contas fixas (restante)"; o total é o fixedTotal do ciclo', () => {
    const v = billRows(defaultSettings(), '2026-12-10', []);
    expect(v.rows).toEqual([{ id: 'fixas', name: 'Outras contas fixas (restante)', amount: 'R$ 777,28', detail: 'Soma das contas ainda não cadastradas', aggregate: true }]);
    expect(v.total).toBe('R$ 777,28');
  });

  it('conta real: diminui o restante (mesmo cálculo da confirmação em grupo) e o total não muda', () => {
    const s = addFixedBill(defaultSettings(), cel, CS);
    const v = billRows(s, '2026-12-10', TXNS);
    expect(v.rows.map((r) => [r.name, r.amount])).toEqual([
      ['Celular', 'R$ 49,90'],
      ['Outras contas fixas (restante)', 'R$ 727,38'],
    ]);
    expect(v.rows[0].detail).toBe('Dia 15 · PIX');
    expect(v.total).toBe('R$ 777,28');
    // o ciclo anterior continua com o agregado cheio
    expect(billRows(s, '2026-11-10', TXNS).rows.map((r) => r.amount)).toEqual(['R$ 777,28']);
  });

  it('conta variável mostra que é média', () => {
    const s: Settings = { ...defaultSettings(), bills: [{ ...cel, fromCycle: '0000-01-01', variable: true, payKind: 'bill', name: 'Luz' }] };
    expect(billRows(s, '2026-12-10', []).rows[0].detail).toBe('Dia 15 · Pagamento de conta · média dos últimos 3');
  });
});

describe('historyLines', () => {
  it('salário, guardar, conta nova, mudança de valor e conta encerrada, da mais nova para a mais antiga', () => {
    let s = addFixedBill(defaultSettings(), cel, CS);
    s = applyChange(s, { salary: 195000 }, '2027-01-04');
    s = applyChange(s, { savings: { type: 'pct', value: 10 } }, '2027-02-04');
    s = setBillAmount(s, 'cel', 5990, '2027-01-04');
    s = endBill(s, 'cel', '2027-03-03');
    expect(historyLines(s)).toEqual([
      'Celular: encerrada a partir de mar/2027',
      'Guardar: R$ 360,00 → 10% em fev/2027',
      'Salário: R$ 1.800,00 → R$ 1.950,00 em jan/2027',
      'Celular: R$ 49,90 → R$ 59,90 em jan/2027',
      'Celular: nova conta de R$ 49,90 em dez/2026',
      'Outras contas fixas (restante): R$ 777,28 → R$ 727,38 em dez/2026',
    ]);
  });

  it('sem mudanças, lista vazia', () => {
    expect(historyLines(defaultSettings())).toEqual([]);
  });
});

describe('ruleLine', () => {
  const bills = [{ ...cel, id: 'b1', name: 'Aluguel' }];
  const r = (match: Rule['match'], set: Rule['set']): Rule => ({ id: 'x', match, set, createdAt: 'x' });
  it('descreve o critério e o ajuste', () => {
    expect(ruleLine(r({ merchant: 'Uber Eats' }, { category: 'Delivery' }), bills)).toBe('Uber Eats → Delivery');
    expect(ruleLine(r({ kind: 'pixOut', amountAround: 45000, dayAround: 16 }, { budgetClass: 'fixed', fixedBillId: 'b1' }), bills))
      .toBe('PIX de cerca de R$ 450 perto do dia 16 → Conta fixa (Aluguel)');
    expect(ruleLine(r({ kind: 'p2pOut', amountAround: 45000, dayAround: 16 }, { budgetClass: 'variable' }), bills))
      .toBe('Transferência AstroPay de cerca de R$ 450 perto do dia 16 → Variável');
    expect(ruleLine(r({ merchant: 'Uber', kind: 'card' }, { category: 'Transporte', budgetClass: 'ignore' }), bills))
      .toBe('Uber (compra no cartão) → Transporte, Fora do orçamento');
  });
});

describe('suggestionText', () => {
  it('salário e valor de conta', () => {
    const s: Settings = { ...defaultSettings(), bills: [...defaultSettings().bills, cel] };
    expect(suggestionText({ type: 'salaryChanged', amount: 195000, cycle: '2027-01-08' }, s)).toBe('Seu salário veio R$ 1.950,00 no ciclo de 8 jan. Atualizar?');
    expect(suggestionText({ type: 'billAmountChanged', billId: 'cel', amount: 5990 }, s)).toBe('Celular veio R$ 59,90 em vez de R$ 49,90. Atualizar o valor da conta?');
  });
});

describe('merchantGroups', () => {
  it('estabelecimentos dos gastos variáveis por categoria, com contagem', () => {
    const txns = [
      base({ merchant: 'Temu', category: 'Compras online' }), base({ merchant: 'Temu', category: 'Compras online' }),
      base({ merchant: 'Uber', category: 'Transporte' }), base({ merchantRaw: 'PADARIA SOL 12' }),
      base({ kind: 'incomePix', amount: 1000, merchant: 'Ninguém', budgetClass: 'income' }),
    ];
    expect(merchantGroups(txns)).toEqual([
      { category: 'Compras online', merchants: [{ name: 'Temu', count: 2 }] },
      { category: 'Sem categoria', merchants: [{ name: 'Padaria Sol', count: 1 }] },
      { category: 'Transporte', merchants: [{ name: 'Uber', count: 1 }] },
    ]);
  });
});

describe('backup e apagar tudo', () => {
  it('nome do arquivo', () => {
    expect(backupFileName('2026-12-13')).toBe('backup-gastos-2026-12-13.json');
  });
  it('confirmação digitada', () => {
    expect(WIPE_WORD).toBe('APAGAR');
    expect(canWipe('APAGAR')).toBe(true);
    expect(canWipe(' APAGAR ')).toBe(true);
    expect(canWipe('apagar')).toBe(false);
    expect(canWipe('APAGA')).toBe(false);
  });
});

describe('entrada de valores', () => {
  it('parseMoney: reais com vírgula, milhar e "R$"; inválido ou negativo vira null', () => {
    expect(parseMoney('1.800,00')).toBe(180000);
    expect(parseMoney('R$ 1.950')).toBe(195000);
    expect(parseMoney('49,9')).toBe(4990);
    expect(parseMoney('0')).toBe(0);
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('-5')).toBeNull();
    expect(parseMoney('abc')).toBeNull();
  });
  it('parsePercent: 0 a 100, com vírgula', () => {
    expect(parsePercent('20')).toBe(20);
    expect(parsePercent('12,5')).toBe(12.5);
    expect(parsePercent('101')).toBeNull();
    expect(parsePercent('')).toBeNull();
  });
  it('moneyInput mostra o valor para editar', () => {
    expect(moneyInput(180000)).toBe('1.800,00');
  });
});

describe('historyLines: dia padrão do ciclo (revisão 1)', () => {
  it('mudança do dia padrão aparece no histórico', () => {
    const s = applyChange(defaultSettings(), { cycleDay: 5 }, '2027-01-04');
    expect(historyLines(s)).toEqual(['Dia padrão do ciclo: 10 → 5 em jan/2027']);
  });
});

describe('dia padrão do ciclo', () => {
  it('só os dias 4 a 12 (a janela do salário); um dia antigo fora dela continua aparecendo', () => {
    expect(cycleDayOptions(10)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(cycleDayOptions(28)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 28]);
  });
});

describe('como o ciclo abre (Ajustes)', () => {
  // pelo salário: 10 nov e 10 dez; hoje 13 dez
  const TODAY = '2026-12-13';
  const current = CS[CS.length - 1];

  it('dia fixo: só 1 a 28 (29 a 31 não existem em todo mês)', () => {
    expect(fixedDayOptions()).toEqual(Array.from({ length: 28 }, (_, i) => i + 1));
  });

  it('tamanho do ciclo: 28 a 31 dias é o normal; fora disso, diz', () => {
    expect(cycleLength(31)).toBe('31 dias');
    expect(cycleLength(28)).toBe('28 dias');
    expect(cycleLength(20)).toBe('20 dias: ciclo mais curto que o normal; o orçamento do mês é o mesmo');
  });

  it('troca marcada para depois (revisão 1)', () => {
    expect(scheduledRule(defaultSettings(), current.start, [])).toBeNull();
    const c = ruleChoice(TXNS, defaultSettings(), TODAY, current, { mode: 'fixed', day: 15 }, 'next');
    expect(scheduledRule(c.settings, current.start, [])).toBe('A partir de 15 fev: sempre no dia 15 (o próximo ciclo fica com 36 dias)');
    const d = ruleChoice(TXNS, defaultSettings(), TODAY, current, { mode: 'fixed', day: 1 }, 'this');
    expect(scheduledRule(d.settings, current.start, [])).toBe('A partir de 1 jan: sempre no dia 1 (este ciclo fica com 22 dias)');
  });

  it('resumo do ciclo atual', () => {
    expect(cycleSummary(current)).toBe('Ciclo atual: 10 dez a 9 jan');
  });

  it('"a partir deste ciclo" (dia fixo): o atual mantém o início e diz até quando vai', () => {
    const c = ruleChoice(TXNS, defaultSettings(), TODAY, current, { mode: 'fixed', day: 1 }, 'this');
    expect(c.text).toBe('Este ciclo vai de 10 dez a 31 dez (22 dias: ciclo mais curto que o normal; o orçamento do mês é o mesmo). Depois, o ciclo abre sempre no dia 1.');
    expect(cycles(TXNS, c.settings, TODAY).map((x) => x.start)).toEqual(['2026-11-10', '2026-12-10']);
  });

  it('"a partir deste ciclo" quando a abertura do mês seguinte já passou: o atual vai até a do outro mês (revisão 1)', () => {
    const c = ruleChoice(TXNS, defaultSettings(), '2027-01-03', current, { mode: 'fixed', day: 2 }, 'this');
    expect(c.text).toBe('Este ciclo vai de 10 dez a 1 fev (54 dias: ciclo mais longo que o normal; o orçamento do mês é o mesmo). Depois, o ciclo abre sempre no dia 2. Contas fixas que vencem duas vezes nesse ciclo vão contar a segunda vez como gasto do dia a dia. Se preferir, escolha \'Só do próximo\' ou um dia mais próximo do atual.');
  });

  it('"só do próximo": este fica como está; a regra vale do ciclo de fevereiro em diante', () => {
    const c = ruleChoice(TXNS, defaultSettings(), TODAY, current, { mode: 'fixed', day: 15 }, 'next');
    expect(c.text).toBe('Este ciclo fica como está. O próximo vai de 10 jan a 14 fev (previsto, 36 dias: ciclo mais longo que o normal; o orçamento do mês é o mesmo). Depois, o ciclo abre sempre no dia 15. Contas fixas que vencem duas vezes nesse ciclo vão contar a segunda vez como gasto do dia a dia. Se preferir, escolha um dia mais próximo do atual.');
  });

  it('voltar para o salário "a partir deste ciclo": o fim é previsto', () => {
    const s = applyCycleRule(defaultSettings(), { mode: 'fixed', day: 1 }, '0000-01-01');
    const cs = cycles(TXNS, s, TODAY);
    const c = ruleChoice(TXNS, s, TODAY, cs[cs.length - 1], { mode: 'salary', day: 10 }, 'this');
    expect(c.text).toBe('Este ciclo vai de 1 dez a 9 jan (previsto, 40 dias: ciclo mais longo que o normal; o orçamento do mês é o mesmo). Depois, o ciclo abre pelo PIX do salário. Contas fixas que vencem duas vezes nesse ciclo vão contar a segunda vez como gasto do dia a dia. Se preferir, escolha um dia mais próximo do atual.');
  });

  it('histórico: troca de modo e de dia fixo', () => {
    const a = applyCycleRule(defaultSettings(), { mode: 'fixed', day: 1 }, '2027-01-01');
    const b = applyCycleRule(a, { mode: 'fixed', day: 5 }, '2027-02-04');
    const c = applyCycleRule(b, { mode: 'salary', day: 10 }, '2027-03-04');
    expect(historyLines(c)).toEqual([
      'Ciclo: volta a abrir pelo PIX do salário em mar/2027',
      'Ciclo: abre sempre no dia 5 em fev/2027',
      'Ciclo: passa a abrir sempre no dia 1 em jan/2027',
    ]);
  });
});
