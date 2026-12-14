// Registro de acessos à rede. `loggedFetch` é o ÚNICO fetch do app (tests/csp.test.ts confere).
// Guarda só a hora e o host — nunca a URL completa, a resposta ou qualquer dado do usuário.
export interface NetLogEntry { at: string; host: string }

const KEY = 'gastos.netlog';
const MAX = 50;

interface KeyValue { getItem(k: string): string | null; setItem(k: string, v: string): void }
const memory = new Map<string, string>();
const fallback: KeyValue = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, v) };

function storage(): KeyValue {
  try {
    return (globalThis as { localStorage?: KeyValue }).localStorage ?? fallback;
  } catch {
    return fallback; // localStorage bloqueado
  }
}

/** Últimos 50 acessos, do mais antigo para o mais novo. */
export function netLog(): NetLogEntry[] {
  try {
    const v: unknown = JSON.parse(storage().getItem(KEY) ?? '[]');
    if (!Array.isArray(v)) return [];
    return v.filter((e): e is NetLogEntry => typeof e?.at === 'string' && typeof e?.host === 'string');
  } catch {
    return [];
  }
}

function record(host: string): void {
  const next = [...netLog(), { at: new Date().toISOString(), host }].slice(-MAX);
  try {
    storage().setItem(KEY, JSON.stringify(next));
  } catch {
    // sem espaço ou bloqueado: o acesso segue, só não fica registrado
  }
}

/** "Apagar tudo": o registro de acessos também some (fica fora do banco). */
export function clearNetLog(): void {
  try {
    storage().setItem(KEY, '[]');
  } catch {
    // bloqueado: não havia o que apagar
  }
}

export async function loggedFetch(url: string): Promise<Response> {
  record(new URL(url).host); // a tentativa conta, mesmo que falhe
  return fetch(url);
}

const QUOTE_HOST = /^(cdn\.jsdelivr\.net|[a-z0-9-]+\.currency-api\.pages\.dev)$/;
const pad2 = (n: number) => String(n).padStart(2, '0');

/** "13/12 10:02 · cdn.jsdelivr.net (cotação)", na hora local do aparelho. */
export function netLogLine(e: NetLogEntry): string {
  const d = new Date(e.at);
  const when = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${when} · ${e.host}${QUOTE_HOST.test(e.host) ? ' (cotação)' : ''}`;
}
