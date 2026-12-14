import { describe, it, expect } from 'vitest';
import { currentWait, emptyPin, pressDigit, pressDelete, finishPin } from '../src/ui/pinEntry';

const type = (digits: string) => {
  let b = emptyPin;
  let complete: string | null = null;
  for (const d of digits) {
    const r = pressDigit(b, d);
    b = r.next;
    complete = r.complete ?? complete;
  }
  return { b, complete };
};

describe('entrada do PIN', () => {
  it('o 6º dígito entrega o PIN uma única vez e trava a entrada', () => {
    const { b, complete } = type('123456');
    expect(complete).toBe('123456');
    expect(b.busy).toBe(true);
    const again = pressDigit(b, '7');
    expect(again.next).toBe(b);
    expect(again.complete).toBeNull();
  });

  it('enquanto confere, Apagar não muda nada (não vira envio de 5 dígitos)', () => {
    const { b } = type('123456');
    expect(pressDelete(b)).toBe(b);
    expect(b.digits).toBe('123456');
  });

  it('antes do 6º dígito, Apagar remove o último e nada é entregue', () => {
    const { b, complete } = type('12345');
    expect(complete).toBeNull();
    expect(pressDelete(b).digits).toBe('1234');
    expect(pressDelete(emptyPin)).toBe(emptyPin);
  });

  it('só aceita um dígito de 0 a 9', () => {
    expect(pressDigit(emptyPin, 'a').next).toBe(emptyPin);
    expect(pressDigit(emptyPin, '12').next).toBe(emptyPin);
  });

  it('terminada a conferência, volta a aceitar do zero', () => {
    const { b } = type('123456');
    const z = finishPin(b);
    expect(z).toEqual(emptyPin);
    expect(pressDigit(z, '9').next.digits).toBe('9');
  });
});

describe('espera lida na hora (outra aba)', () => {
  it('a espera gravada por outra aba vale aqui, mesmo com o estado desta tela parado em 0', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const vault = 'outra-aba-teste:backup';
    expect(currentWait(vault, 0, storage)).toBe(0);
    // a outra aba errou 5 vezes agora (gravou direto no armazenamento compartilhado)
    storage.setItem(`gastos.lockout:${vault}`, JSON.stringify({ fails: 5, until: Date.now() + 30_000 }));
    expect(currentWait(vault, 0, storage)).toBeGreaterThan(29_000);
  });
});
