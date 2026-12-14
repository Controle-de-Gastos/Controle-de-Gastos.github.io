import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { loggedFetch, netLog, netLogLine } from '../src/core/netlog';
import { fetchMarketRate } from '../src/core/fx';

const URL_JSDELIVR = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@2026-12-13/v1/currencies/brl.json';

function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    dump: () => JSON.stringify([...m.entries()]),
  };
}

let storage: ReturnType<typeof fakeStorage>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  storage = fakeStorage();
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ brl: { clp: 176.1, usd: 0.1842 } })));
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('netlog', () => {
  it('loggedFetch busca a URL completa mas registra só o host e a hora', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T13:02:00.000Z'));
    const res = await loggedFetch(URL_JSDELIVR);
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(URL_JSDELIVR);
    expect(netLog()).toEqual([{ at: '2026-12-13T13:02:00.000Z', host: 'cdn.jsdelivr.net' }]);
    expect(storage.dump()).not.toContain('currency-api@');
    expect(storage.dump()).not.toContain('brl.json');
  });

  it('registra também a tentativa que falhou e repassa o erro', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await expect(loggedFetch('https://2026-12-13.currency-api.pages.dev/v1/currencies/brl.json')).rejects.toThrow('offline');
    expect(netLog().map((e) => e.host)).toEqual(['2026-12-13.currency-api.pages.dev']);
  });

  it('guarda só os últimos 50, do mais antigo para o mais novo', async () => {
    for (let i = 0; i < 60; i++) await loggedFetch(`https://h${i}.example/x?q=${i}`);
    const log = netLog();
    expect(log).toHaveLength(50);
    expect(log[0].host).toBe('h10.example');
    expect(log[49].host).toBe('h59.example');
    expect(JSON.stringify(log)).not.toContain('q=');
  });

  it('registro corrompido no armazenamento vira lista vazia', () => {
    storage.setItem('gastos.netlog', '{nao é json');
    expect(netLog()).toEqual([]);
  });

  it('fetchMarketRate usa loggedFetch por padrão', async () => {
    expect(await fetchMarketRate('2026-12-13', 'CLP')).toBe(176.1);
    expect(netLog().map((e) => e.host)).toEqual(['cdn.jsdelivr.net']);
  });

  it('linha da tela Privacidade: dia/mês hora · host, marcando a cotação', () => {
    const at = new Date(2026, 11, 13, 10, 2).toISOString(); // hora local do aparelho
    expect(netLogLine({ at, host: 'cdn.jsdelivr.net' })).toBe('13/12 10:02 · cdn.jsdelivr.net (cotação)');
    expect(netLogLine({ at, host: '2026-12-13.currency-api.pages.dev' })).toBe('13/12 10:02 · 2026-12-13.currency-api.pages.dev (cotação)');
    expect(netLogLine({ at, host: 'outro.example' })).toBe('13/12 10:02 · outro.example');
  });
});
