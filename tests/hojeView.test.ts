import { describe, it, expect } from 'vitest';
import { backupReminder, hojeView as hojeResult, moneyParts, type HojeView } from '../src/ui/hojeView';
import { defaultSettings, type Settings } from '../src/core/settings';
import type { Txn } from '../src/core/model';

/** Nos testes o cálculo sempre dá certo: devolve a visão ou falha o teste. */
function hojeView(...args: Parameters<typeof hojeResult>): HojeView {
  const r = hojeResult(...args);
  if ('error' in r) throw new Error(r.error);
  return r;
}

const TODAY = '2026-12-13'; // domingo; ciclo padrão de 10 dez (quinta) a 9 jan

function spend(day: string, minor: number, id = `v-${day}-${minor}`, extra: Partial<Txn> = {}): Txn {
  return {
    id, source: 'voice', kind: 'card', at: `${day}T12:00`, amount: -minor, currency: 'BRL', brl: -minor,
    budgetClass: 'variable', linkedIds: [], flags: [], status: 'approved', ...extra,
  };
}
const withBill = (dueDay: number): Settings => {
  const s = defaultSettings();
  return { ...s, bills: [...s.bills, { id: 'cel', name: 'Celular', amount: 4990, dueDay, payKind: 'bill', variable: false, fromCycle: '0000-01-01' }] };
};

describe('hojeView', () => {
  it('primeira abertura, sem lançamentos: ciclo pelo dia 10, orçamento cheio e convite', () => {
    const v = hojeView(TODAY, [], defaultSettings());
    expect(v.empty).toBe(true);
    expect(v.dayLabel).toBe('Dia 4 de 31');
    expect(v.cycleLabel).toBe('Ciclo de 10 dez a 9 jan');
    expect(v.remaining).toBe(66272);
    expect(v.budget).toBe(66272);
    expect(v.fraction).toBe(1);
    expect(v.allowance).toBe(Math.round(66272 / 28));
    expect(v.restLine).toBe('restam R$ 662,72 de 662,72');
    expect(v.rhythm).toBe('green');
    expect(v.chip).toBe('Em dia');
    expect(v.rhythmLine).toEqual({ strong: 'R$ 85,51 abaixo', rest: ' do ritmo do ciclo' });
    expect(v.week.days.map((d) => d.label)).toEqual(['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom']);
    expect(v.week.days.map((d) => d.kind)).toEqual(['off', 'off', 'off', 'ok', 'ok', 'ok', 'today']);
    expect(v.week.text).toBe('R$ 85,51 livres até domingo');
    expect(v.week.over).toBe(false);
    expect(v.invite).toBe('Importe um extrato ou registre um gasto para começar.');
  });

  it('gastos acima do esperado: âmbar, "acima do ritmo", bolinhas pelo gasto do dia', () => {
    const txns = [spend('2026-12-10', 600), spend('2026-12-11', 2100), spend('2026-12-12', 6600)];
    const v = hojeView(TODAY, txns, defaultSettings());
    expect(v.empty).toBe(false);
    expect(v.invite).toBeNull();
    expect(v.rhythm).toBe('amber');
    expect(v.chip).toBe('Atenção');
    expect(v.rhythmLine).toEqual({ strong: 'R$ 7,49 acima', rest: ' do ritmo do ciclo' });
    expect(v.allowance).toBe(2035);
    expect(v.restLine).toBe('restam R$ 569,72 de 662,72');
    expect(v.fraction).toBeCloseTo(56972 / 66272, 6);
    const [qui, sex, sab, dom] = v.week.days.slice(3);
    const daily = 8551 / 4; // semana de 10 a 13 dez: 662,72 × 4 ÷ 31 = 85,51 em 4 dias
    expect(qui).toMatchObject({ kind: 'ok', value: '6' });
    expect(qui.size).toBeCloseTo(12 + (600 / daily) * 14, 6);
    expect(sex).toMatchObject({ kind: 'ok', value: '21' });
    expect(sab).toMatchObject({ kind: 'over', value: '66', size: 40 });
    expect(dom).toMatchObject({ kind: 'today', now: true, value: '' });
    expect(v.week.text).toBe('R$ 7,49 acima da semana');
    expect(v.week.over).toBe(true);
  });

  it('gasto de hoje vira bolinha do tamanho do gasto; dias depois de hoje são pontinhos', () => {
    const v = hojeView('2026-12-11', [spend('2026-12-11', 3000)], defaultSettings());
    const days = v.week.days;
    expect(days[3]).toMatchObject({ kind: 'ok' });
    expect(days[4]).toMatchObject({ kind: 'over', now: true, value: '30' });
    expect(days.slice(5).map((d) => d.kind)).toEqual(['fut', 'fut']);
    expect(days[5].size).toBe(6);
    expect(v.dayLabel).toBe('Dia 2 de 31');
  });

  it('orçamento estourado: vermelho, nada a gastar hoje e nível no fundo', () => {
    const v = hojeView(TODAY, [spend('2026-12-12', 67272)], defaultSettings());
    expect(v.rhythm).toBe('red');
    expect(v.chip).toBe('Acima do ritmo');
    expect(v.allowance).toBe(0);
    expect(v.fraction).toBe(0);
    expect(v.restLine).toBe('R$ 10,00 acima de 662,72');
  });

  it('no ritmo exato', () => {
    const v = hojeView(TODAY, [spend('2026-12-11', Math.round((66272 * 4) / 31))], defaultSettings());
    expect(v.rhythmLine).toEqual({ strong: 'No ritmo', rest: ' do ciclo' });
  });

  it('lembretes: conta que vence amanhã e conta vencida; a agregada nunca aparece', () => {
    expect(hojeView(TODAY, [], withBill(14)).reminders).toEqual([{ strong: 'Celular vence amanhã', rest: ', R$ 49,90' }]);
    expect(hojeView(TODAY, [], withBill(13)).reminders).toEqual([{ strong: 'Celular vence hoje', rest: ', R$ 49,90' }]);
    expect(hojeView(TODAY, [], withBill(16)).reminders).toEqual([{ strong: 'Celular vence quarta', rest: ', R$ 49,90' }]);
    expect(hojeView(TODAY, [], withBill(12)).reminders).toEqual([{ strong: 'Celular venceu ontem', rest: ', R$ 49,90' }]);
    expect(hojeView(TODAY, [], withBill(9)).reminders).toEqual([{ strong: 'Celular venceu quarta', rest: ', R$ 49,90' }]);
    expect(hojeView(TODAY, [], withBill(6)).reminders).toEqual([{ strong: 'Celular venceu dia 6', rest: ', R$ 49,90' }]);
    expect(hojeView(TODAY, [], defaultSettings()).reminders).toEqual([]);
  });

  it('conta paga não vira lembrete', () => {
    const paid: Txn = { ...spend('2026-12-12', 4990, 'p1'), kind: 'bill', budgetClass: 'fixed', fixedBillId: 'cel' };
    expect(hojeView(TODAY, [paid], withBill(14)).reminders).toEqual([]);
  });
});

describe('hojeView: semana, últimos gastos e contas acima do previsto', () => {
  it('a diária das bolinhas é a da semana (com a sobra/excesso que passa adiante), não a média do ciclo', () => {
    // 10 dez gastou 66,00: a semana de 14 a 20 fica com (662,72 − 66,00) × 7 ÷ 27 = 154,71 → 22,10 por dia
    const v = hojeView('2026-12-15', [spend('2026-12-10', 6600), spend('2026-12-14', 2200)], defaultSettings());
    const seg = v.week.days[0];
    expect(seg.kind).toBe('ok'); // 22,00 ≤ 22,10 (pela média do ciclo, 21,38, seria vermelha)
    expect(seg.size).toBeCloseTo(12 + (2200 / (15471 / 7)) * 14, 6);
  });

  it('rótulo da bolinha: reais inteiros com milhar; menos de R$ 1 vira "<1"', () => {
    const v = hojeView(TODAY, [spend('2026-12-11', 50), spend('2026-12-12', 123456)], defaultSettings());
    expect(v.week.days[4].value).toBe('<1');
    expect(v.week.days[5].value).toBe('1.235');
  });

  it('últimos gastos: as 5 saídas mais recentes, com valor, descrição, origem e a classe quando não é variável', () => {
    const txns: Txn[] = [
      spend('2026-12-10', 600, 'a', { merchant: 'Padaria', source: 'statement' }),
      spend('2026-12-11', 2100, 'b', { merchant: 'Mercado', source: 'receipt' }),
      spend('2026-12-12', 3090, 'c', { merchant: 'Uber', currency: 'CLP', amount: -520000, brl: -3090, brlSource: 'estimate' }),
      spend('2026-12-12', 1500, 'd', { merchantRaw: 'LOJA X', at: '2026-12-12T18:00' }),
      { ...spend('2026-12-12', 45000, 'e', { merchant: 'Luz', at: '2026-12-12T09:00' }), kind: 'bill', budgetClass: 'fixed', source: 'receipt' },
      { ...spend('2026-12-12', 9999, 'f'), budgetClass: 'ignore' },
      { ...spend('2026-12-13', 45610, 'g', { merchantRaw: 'PIX PESSOA' }), source: 'statement', kind: 'pixOut', budgetClass: 'unclassified' },
      { ...spend('2026-12-12', 180000, 'h'), amount: 180000, brl: 180000, kind: 'incomePix', budgetClass: 'income' },
    ];
    const v = hojeView(TODAY, txns, defaultSettings());
    expect(v.recent).toEqual([
      { id: 'g', what: 'PIX PESSOA', value: 'R$ 456,10', detail: null, source: 'statement', tag: 'sem classe' },
      { id: 'd', what: 'LOJA X', value: 'R$ 15,00', detail: null, source: 'voice', tag: null },
      { id: 'c', what: 'Uber', value: '~R$ 30,90', detail: '5.200 CLP', source: 'voice', tag: null },
      { id: 'e', what: 'Luz', value: 'R$ 450,00', detail: null, source: 'receipt', tag: 'conta fixa' },
      { id: 'b', what: 'Mercado', value: 'R$ 21,00', detail: null, source: 'receipt', tag: null },
    ]);
    expect(hojeView(TODAY, [], defaultSettings()).recent).toEqual([]);
  });

  it('últimos gastos: no mesmo minuto, o registrado por último vem primeiro', () => {
    const txns = [spend('2026-12-13', 100, 'p1'), spend('2026-12-13', 200, 'p2'), spend('2026-12-13', 300, 'p3')];
    expect(hojeView(TODAY, txns, defaultSettings()).recent.map((r) => r.id)).toEqual(['p3', 'p2', 'p1']);
  });

  it('últimos gastos: fora ficam renda, "fora do orçamento", devolvidas, entradas e o que é depois de hoje', () => {
    const txns: Txn[] = [
      { ...spend('2026-12-12', 900, 'ign'), budgetClass: 'ignore' },
      { ...spend('2026-12-12', 900, 'ret'), status: 'returned' },
      { ...spend('2026-12-12', 900, 'in'), amount: 900, brl: 900 },
      spend('2026-12-14', 900, 'fut'),
      { ...spend('2026-12-11', 5000, 'sav'), budgetClass: 'savings' },
    ];
    expect(hojeView(TODAY, txns, defaultSettings()).recent.map((r) => [r.id, r.tag])).toEqual([['sav', 'guardar']]);
  });

  it('conta fixa paga acima do previsto aparece nos lembretes por 3 dias depois do pagamento', () => {
    const paid = (day: string, minor: number): Txn => ({ ...spend(day, minor, `p-${day}`), kind: 'bill', budgetClass: 'fixed', fixedBillId: 'cel' });
    const s = withBill(20);
    expect(hojeView(TODAY, [paid('2026-12-11', 5990)], s).reminders).toEqual([{ strong: 'Celular', rest: ': R$ 10,00 acima do previsto' }]);
    expect(hojeView('2026-12-14', [paid('2026-12-11', 5990)], s).reminders).toEqual([{ strong: 'Celular', rest: ': R$ 10,00 acima do previsto' }]);
    expect(hojeView('2026-12-15', [paid('2026-12-11', 5990)], s).reminders).toEqual([]);
    expect(hojeView(TODAY, [paid('2026-12-11', 4990)], s).reminders).toEqual([]); // no previsto
  });

  it('acima do previsto conta só pagamentos classificados como conta fixa (como o orçamento)', () => {
    const s = withBill(20);
    const fixed: Txn = { ...spend('2026-12-11', 4990, 'f1'), kind: 'bill', budgetClass: 'fixed', fixedBillId: 'cel' };
    const nowVariable: Txn = { ...spend('2026-12-12', 3000, 'f2'), kind: 'bill', budgetClass: 'variable', fixedBillId: 'cel' };
    expect(hojeView(TODAY, [fixed, nowVariable], s).reminders).toEqual([]);
  });
});

describe('hojeView: saídas sem classe', () => {
  const pix = (id: string): Txn => ({ ...spend('2026-12-11', 45610, id), source: 'statement', kind: 'pixOut', budgetClass: 'unclassified' });
  it('a linha "N saídas sem classe" aparece só quando há alguma', () => {
    expect(hojeView(TODAY, [spend('2026-12-11', 100)], defaultSettings()).unclassified).toBeNull();
    expect(hojeView(TODAY, [pix('a')], defaultSettings()).unclassified).toBe('1 saída sem classe');
    expect(hojeView(TODAY, [pix('a'), pix('b')], defaultSettings()).unclassified).toBe('2 saídas sem classe');
  });
});

describe('moneyParts', () => {
  it('separa inteiro (com milhar) e centavos', () => {
    expect(moneyParts(2035)).toEqual({ int: '20', frac: ',35' });
    expect(moneyParts(123456)).toEqual({ int: '1.234', frac: ',56' });
    expect(moneyParts(0)).toEqual({ int: '0', frac: ',00' });
  });
});

describe('backupReminder', () => {
  it('nunca fez backup e há dados: lembra; sem dados, não', () => {
    expect(backupReminder(TODAY, undefined, true)).toBe('Você ainda não fez backup.');
    expect(backupReminder(TODAY, undefined, false)).toBeNull();
  });
  it('mais de 30 dias desde o último backup', () => {
    expect(backupReminder(TODAY, '2026-11-13', true)).toBeNull(); // 30 dias
    expect(backupReminder(TODAY, '2026-11-12', true)).toBe('Último backup há 31 dias. Fazer backup agora?');
    expect(backupReminder(TODAY, '2026-11-12', false)).toBeNull();
  });
});

describe('lembrete de conta com histórico de valor', () => {
  it('mostra o valor que vale no vencimento', () => {
    const s = withBill(15);
    const cel = s.bills.find((b) => b.id === 'cel')!;
    const hist: Settings = { ...s, bills: s.bills.map((b) => (b === cel ? { ...b, amount: 5990, history: [{ fromCycle: '0000-01-01', amount: 4990 }, { fromCycle: '2027-01-04', amount: 5990 }] } : b)) };
    expect(hojeView(TODAY, [], hist).reminders).toEqual([{ strong: 'Celular vence terça', rest: ', R$ 49,90' }]);
  });
});

describe('lembrete de conta: valor do ciclo que contém o vencimento (revisão 1)', () => {
  it('vencimento antes do salário de jan ainda mostra o valor do ciclo de dez', () => {
    const s = withBill(6);
    const hist: Settings = { ...s, bills: s.bills.map((b) => (b.id === 'cel' ? { ...b, amount: 5990, history: [{ fromCycle: '0000-01-01', amount: 4990 }, { fromCycle: '2027-01-04', amount: 5990 }] } : b)) };
    const salary = (day: string): Txn => ({ id: `s-${day}`, source: 'statement', kind: 'incomePix', at: `${day}T09:00`, amount: 180000, currency: 'BRL', brl: 180000, budgetClass: 'income', linkedIds: [], flags: [], status: 'approved' });
    const r = hojeView('2027-01-05', [salary('2026-12-10')], hist).reminders;
    expect(r).toEqual([{ strong: 'Celular vence amanhã', rest: ', R$ 49,90' }]);
  });
});
