// Saídas BRL sem classe (PIX, transferência AstroPay, conta): nunca somem em silêncio. Lista, contagem por período,
// "aplicar a todas iguais" só com nome do destinatário e mesmo tipo, e a escolha do usuário fica 'manual'.
import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import type { Txn } from '../src/core/model';
import {
  classifyOutflows, counterpartyOf, draftChoice, isPendingOutflow, pendingOutflows, sameCounterparty, unclassifiedIn,
} from '../src/core/outflows';
import { applyRules } from '../src/core/rules';
import { spentVariable } from '../src/core/budget';
import { createVault } from '../src/data/vault';
import { openDb } from '../src/data/db';
import { saveOutflowClasses } from '../src/data/outflows';

let n = 0;
const t = (o: Partial<Txn>): Txn => ({
  id: `pixOut|${n++}`, source: 'statement', kind: 'pixOut', at: '2026-12-11T10:00', amount: -45610, currency: 'BRL', brl: -45610,
  brlSource: 'exact', merchantRaw: 'Pix transfer', budgetClass: 'unclassified', linkedIds: [], flags: [], status: 'approved', ...o,
});
const NOW = '2026-12-13T10:00';

describe('saídas sem classe', () => {
  const a = t({ at: '2026-12-11T10:00' });
  const b = t({ kind: 'p2pOut', merchantRaw: 'AstroPay transfer', at: '2026-12-12T09:00', amount: -10000, brl: -10000 });
  const bill = t({ kind: 'bill', merchantRaw: 'Bill payment', at: '2026-12-08T14:33', amount: -8605, brl: -8605 });
  const classified = t({ budgetClass: 'variable' });
  const income = t({ kind: 'incomePix', amount: 180000, brl: 180000, budgetClass: 'income' });
  const returned = t({ status: 'returned' });
  const all = [a, b, bill, classified, income, returned];

  it('lista só saídas aprovadas sem classe, da mais nova para a mais antiga', () => {
    expect(all.filter(isPendingOutflow).map((x) => x.id)).toEqual([a.id, b.id, bill.id]);
    expect(pendingOutflows(all).map((x) => x.id)).toEqual([b.id, a.id, bill.id]);
  });

  it('conta por período (quantidade e R$), para os totais não ficarem baixos em silêncio', () => {
    expect(unclassifiedIn(all, '2026-12-10', '2026-12-31')).toEqual({ count: 2, total: 55610 });
    expect(unclassifiedIn(all, '2026-12-01', '2026-12-09')).toEqual({ count: 1, total: 8605 });
    expect(unclassifiedIn(all, '2026-11-01', '2026-11-30')).toEqual({ count: 0, total: 0 });
  });

  it('variável passa a contar no orçamento; a escolha fica manual e não cria regra sozinha', () => {
    const res = classifyOutflows(all, [], [a.id], { budgetClass: 'variable', category: 'Mercado' }, { now: NOW });
    const got = res.txns.find((x) => x.id === a.id)!;
    expect(got).toMatchObject({ budgetClass: 'variable', category: 'Mercado' });
    expect(got.flags).toContain('manual');
    expect(res.rules).toEqual([]);
    // antes só a já classificada contava; agora a saída escolhida soma
    expect(spentVariable(all, '2026-12-10', '2026-12-31', {})).toBe(45610);
    expect(spentVariable(res.txns, '2026-12-10', '2026-12-31', {})).toBe(91220);
  });

  it('conta fixa liga a conta; guardar e fora do orçamento não contam', () => {
    const fixed = classifyOutflows(all, [], [bill.id], { budgetClass: 'fixed', fixedBillId: 'das' }, { now: NOW }).txns.find((x) => x.id === bill.id)!;
    expect(fixed).toMatchObject({ budgetClass: 'fixed', fixedBillId: 'das' });
    const sv = classifyOutflows(all, [], [b.id], { budgetClass: 'savings' }, { now: NOW }).txns.find((x) => x.id === b.id)!;
    expect(sv.budgetClass).toBe('savings');
    const out = classifyOutflows([{ ...bill, fixedBillId: 'velha' }], [], [bill.id], { budgetClass: 'ignore' }, { now: NOW }).txns[0];
    expect(out.budgetClass).toBe('ignore');
    expect(out.fixedBillId).toBeUndefined();
  });

  it('linha que sumiu (apagada ou unida) não volta', () => {
    const res = classifyOutflows([a], [], [a.id, 'sumiu'], { budgetClass: 'savings' }, { now: NOW });
    expect(res.txns.map((x) => x.id)).toEqual([a.id]);
  });

  it('"aplicar a todas iguais" só com nome do destinatário e o mesmo tipo', () => {
    const p1 = t({ merchant: 'PESSOA A', at: '2026-11-16T10:00' });
    const p2 = t({ merchant: 'PESSOA A', at: '2026-12-16T10:00' });
    const otherKind = t({ kind: 'p2pOut', merchant: 'PESSOA A' });
    const otherName = t({ merchant: 'PESSOA B' });
    const done = t({ merchant: 'PESSOA A', budgetClass: 'fixed' });
    const list = [p1, p2, otherKind, otherName, done, a, b];
    expect(counterpartyOf(p1)).toBe('PESSOA A');
    expect(counterpartyOf(a)).toBe(''); // o extrato só diz "Pix transfer"
    expect(counterpartyOf(t({ kind: 'card', merchant: 'Uber' }))).toBe('');
    expect(sameCounterparty(list, p1).sort()).toEqual([p1.id, p2.id].sort());
    expect(sameCounterparty(list, a)).toEqual([a.id]); // sem nome: só ela
  });

  it('"lembrar para {nome}" cria a regra (nome + tipo) que classifica as próximas', () => {
    const p1 = t({ merchant: 'PESSOA A' });
    const res = classifyOutflows([p1], [], [p1.id], { budgetClass: 'variable', category: 'Outros' }, { remember: true, now: NOW });
    expect(res.rules).toHaveLength(1);
    expect(res.rules[0].match).toMatchObject({ kind: 'pixOut' });
    const next = t({ merchant: 'PESSOA A', at: '2027-01-16T10:00' });
    expect(applyRules([next], res.rules)[0]).toMatchObject({ budgetClass: 'variable', category: 'Outros' });
    expect(applyRules([t({ merchant: 'PESSOA B' })], res.rules)[0].budgetClass).toBe('unclassified');
    // sem nome não há o que lembrar
    expect(classifyOutflows([a], [], [a.id], { budgetClass: 'savings' }, { remember: true, now: NOW }).rules).toEqual([]);
  });

  it('rascunho da tela → escolha completa (ou null enquanto falta algo)', () => {
    expect(draftChoice({})).toBeNull();
    expect(draftChoice({ cls: 'variable' })).toBeNull();
    expect(draftChoice({ cls: 'variable', category: 'Mercado' })).toEqual({ budgetClass: 'variable', category: 'Mercado' });
    expect(draftChoice({ cls: 'fixed' })).toBeNull();
    expect(draftChoice({ cls: 'fixed', billId: 'das' })).toEqual({ budgetClass: 'fixed', fixedBillId: 'das' });
    expect(draftChoice({ cls: 'savings' })).toEqual({ budgetClass: 'savings' });
    expect(draftChoice({ cls: 'ignore' })).toEqual({ budgetClass: 'ignore' });
  });
});

describe('gravar a classe (applyChanges na vez da gravação)', () => {
  it('relê as linhas na vez dela: o que outra gravação mudou fica, a linha apagada não volta', async () => {
    const { key } = await createVault('123456');
    const db = await openDb(key, `gastos-outflows-${n++}`);
    const x = t({}), y = t({ merchant: 'PESSOA A' });
    await db.putMany('txns', [x, y]);
    // outra gravação na fila antes: apaga x e muda o valor de y
    const other = db.applyChanges({ txns: { remove: [x.id], put: [{ ...y, brl: -12345 }] } });
    const mine = saveOutflowClasses(db, [x.id, y.id], { budgetClass: 'savings' }, { remember: true, now: NOW });
    await Promise.all([other, mine]);
    const rows = await db.getAll<Txn>('txns');
    expect(rows.map((r) => r.id)).toEqual([y.id]);
    expect(rows[0]).toMatchObject({ budgetClass: 'savings', brl: -12345 });
    expect(rows[0].flags).toContain('manual');
    expect(await db.getAll('rules')).toHaveLength(1);
    db.close();
  });
});

describe('Importar › Saídas sem classe', () => {
  it('lista as saídas sem classe que esta importação trouxe e aplica as escolhas na hora de gravar', async () => {
    const { newPendingOutflows, applyOutflowChoices } = await import('../src/core/importFlow');
    const { defaultSettings } = await import('../src/core/settings');
    const old = t({ at: '2026-11-11T10:00' });
    const p1 = t({ merchant: 'PESSOA A', at: '2026-12-11T10:00' });
    const p2 = t({ merchant: 'PESSOA A', at: '2026-12-12T10:00' });
    const plain = t({ at: '2026-12-13T08:00' });
    const later = t({ at: '2026-12-13T09:00' });
    const state = { txns: [old, p1, p2, plain, later], rules: [], settings: defaultSettings(), coverage: [] };
    expect(newPendingOutflows([old], state).map((x) => x.id)).toEqual([later.id, plain.id, p2.id, p1.id]);
    const next = applyOutflowChoices(state, {
      [p1.id]: { cls: 'variable', category: 'Outros', all: true, remember: true },
      [plain.id]: { cls: 'ignore' },
      [later.id]: { cls: 'variable' }, // sem categoria: fica para depois
    }, NOW);
    const by = new Map(next.txns.map((x) => [x.id, x]));
    expect(by.get(p1.id)).toMatchObject({ budgetClass: 'variable', category: 'Outros' });
    expect(by.get(p2.id)).toMatchObject({ budgetClass: 'variable', category: 'Outros' }); // iguais (mesmo nome e tipo)
    expect(by.get(plain.id)!.budgetClass).toBe('ignore');
    expect(by.get(later.id)!.budgetClass).toBe('unclassified');
    expect(by.get(old.id)).toBe(old);
    expect(next.rules).toHaveLength(1);
  });
});
