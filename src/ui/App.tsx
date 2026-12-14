// App: bloqueio por cima, tela Hoje (e as outras abas) por baixo.
// Segurança (vinda da Task 12b): a chave e os dados só ficam na memória enquanto o app está destravado;
// travar fecha o banco, apaga os dados da memória e volta ao bloqueio; uma abertura que termina depois de
// uma trava é descartada; trava sozinho após 5 min em segundo plano.
// Transição: ao destravar, o banco abre e a Hoje monta escondida sob o bloqueio; a física da gota (Lock)
// avisa cada marco (reveal) e a Hoje entra em sequência, com a bolha assumindo o lugar da esfera.
// Registrar (falado/comprovante): a folha ConfirmEntry abre por cima da Hoje; ao salvar, grava, a bolha balança
// e aparece a mensagem de ritmo. Travar fecha a folha e descarta o rascunho (o banco fecha).
// Estimativa em R$: ao abrir e depois de cada mudança (fora da tela Importar), as compras em CLP/USD sem BRL exato
// são reestimadas e gravadas; os dias que ainda não têm taxa buscam a cotação de mercado, um por vez, sem travar nada.
// Importar: a tela confere os extratos na memória e só grava (uma transação) no toque em "Importar" e em cada
// resposta da confirmação em grupo; travar desmonta a tela e descarta o que não foi gravado.
// Estatísticas, Histórico (tocar num ciclo abre as estatísticas dele) e Ajustes (com subtelas; Privacidade é uma delas).
// Ajustes grava pelo mesmo caminho da importação (uma transação, só o que mudou). Restaurar um backup recarrega tudo;
// "Apagar tudo" fecha e apaga o banco inteiro, zera as esperas de PIN e volta ao bloqueio, que cria um PIN novo.
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { deleteDatabase, openDb, type Db } from '../data/db';
import { loadLastBackup } from '../data/backup';
import { clearLockout } from '../data/lockout';
import { changedTxns, loadRates, mergeRate, saveEntry, saveEstimates, saveRates } from '../data/entries';
import { saveOutflowClasses } from '../data/outflows';
import { classifyOutflows, type OutflowChoice } from '../core/outflows';
import { ClassifyOutflows } from './sheets/ClassifyOutflows';
import { BillPaid } from './sheets/BillPaid';
import { requestPersistOnce } from './storagePersist';
import { nowInSaoPaulo, useToday } from './today';
import { clearNetLog } from '../core/netlog';
import { acceptOcr, forgetOcr, ocrAccepted } from './ocrConsent';
import { estimateMissing, marketDaysNeeded, spreadDaysNeeded } from '../core/estimate';
import { loadImportState, saveImport } from '../data/imports';
import type { Coverage, Txn } from '../core/model';
import type { Rule } from '../core/rules';
import type { ImportState } from '../core/importFlow';
import { fetchMarketRateResult, type FxCurrency, type KnownRate } from '../core/fx';
import { cycleStartOf, dayStatus } from '../core/budget';
import { ConfirmEntry, type EntryStart, type SaveOutcome } from './sheets/ConfirmEntry';
import { savedToast } from './entryForm';
import { defaultSettings, type Settings } from '../core/settings';
import { Lock } from './screens/Lock';
import { Hoje } from './screens/Hoje';
import { Importar } from './screens/Importar';
import { Stats, type StatsAt } from './screens/Stats';
import { Historico } from './screens/Historico';
import { Ajustes, type AjustesSub } from './screens/Ajustes';
import { backupLockoutKey } from './screens/AjustesBackup';
import { TabBar, type Tab } from './TabBar';
import { useAutoLock } from './autoLock';
import { afterRekey, createLockSession, type LockSession } from './session';
import { backupReminder, hojeView, type BillDue } from './hojeView';
import { holdBusy, useBusy } from './busy';
import { endKeyboardSession, isTextField, keyboardOnReveal, resetViewportMemory } from './viewport';
import type { OrbRect, Reveal, RevealStep } from './reveal';

interface Data { txns: Txn[]; settings: Settings; rates: KnownRate[]; rules: Rule[]; coverage: Coverage[]; lastBackup?: string }
type Screen = Tab;

async function loadData(db: Db): Promise<Data> {
  const [txns, settings, rates, imported, lastBackup] = await Promise.all([
    db.getAll<Txn>('txns'), db.get<Settings>('settings', 'main'), loadRates(db), loadImportState(db), loadLastBackup(db),
  ]);
  return { txns, settings: settings ?? defaultSettings(), rates, ...imported, lastBackup }; // primeira abertura: sem ajustes gravados
}

/** Telas em que nada grava por fora: Importar e Ajustes conferem sobre o estado delas, e Ajustes troca o PIN e
 *  restaura backup (o Db velho não pode receber gravação no meio). */
const QUIET: ReadonlySet<Screen> = new Set<Screen>(['importar', 'ajustes']);
/** Cotações de mercado buscadas por vez antes de gravar e reestimar. */
const RATE_BATCH = 10;
const TOAST_MS = 5000;

export function App() {
  const [db, setDb] = useState<Db | null>(null);
  const [data, setData] = useState<Data | null>(null);
  const [lockShown, setLockShown] = useState(true);
  const [lockGen, setLockGen] = useState(0); // cada trava monta um bloqueio novo
  const [reveal, setReveal] = useState<Reveal>({ step: 'hidden' });
  const [screen, setScreen] = useState<Screen>('hoje');
  const [statsAt, setStatsAt] = useState<StatsAt | undefined>(undefined); // período aberto pelo Histórico
  const [histFocus, setHistFocus] = useState<'entries' | undefined>(undefined); // "Ver todos" da Hoje: Histórico na lista
  const [ajustesSub, setAjustesSub] = useState<AjustesSub | null>(null);
  const [dismissedAsks, setDismissedAsks] = useState<string[]>([]); // "Agora não" em Ajustes vale até travar
  const [orbAt, setOrbAt] = useState<OrbRect | undefined>(undefined); // onde a bolha da Hoje está, para a gota cair nela
  const [entry, setEntry] = useState<EntryStart | null>(null);
  const [classifying, setClassifying] = useState(false); // folha "Saídas sem classe"
  const [billDue, setBillDue] = useState<BillDue | null>(null); // folha da conta (lembrete da Hoje)
  const [splash, setSplash] = useState(0);
  const [toast, setToast] = useState<{ text: string; n: number } | null>(null);
  const [ocrOk, setOcrOk] = useState(ocrAccepted);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const focusProxy = useRef<HTMLInputElement | null>(null);
  const askedRates = useRef(new Set<string>()); // uma tentativa por dia e moeda enquanto o app está aberto
  const fetchingRates = useRef<number | null>(null); // token da sessão cujo lote de cotações está em andamento
  const offline = useRef(false); // sem rede: a busca para até o evento 'online' ou a próxima abertura
  const [rateTick, setRateTick] = useState(0);
  const screenRef = useRef<Screen>('hoje');
  const today = useToday();
  const dbRef = useRef<Db | null>(null);
  dbRef.current = db;
  const dataRef = useRef<Data | null>(null);
  dataRef.current = data;
  screenRef.current = screen;
  const sessionRef = useRef<LockSession | null>(null);
  if (!sessionRef.current) sessionRef.current = createLockSession();
  const session = sessionRef.current; // muda a cada trava: uma abertura que termina depois da trava é descartada

  /** Um campo numa camada fixa sumiu (folha fechou, cofre abriu): tira o foco e encerra a sessão de teclado. */
  const dropKeyboard = () => {
    const a = document.activeElement as HTMLElement | null;
    if (a && a !== document.body && isTextField(a as HTMLInputElement)) a.blur();
    endKeyboardSession();
  };

  const lock = useCallback(() => {
    session.lock();
    dbRef.current?.close();
    dbRef.current = null;
    setDb(null); // a chave só fica na memória enquanto o app está destravado
    setData(null);
    setReveal({ step: 'hidden' });
    setScreen('hoje');
    setStatsAt(undefined);
    setAjustesSub(null);
    setDismissedAsks([]);
    setEntry(null); // a folha fecha e o rascunho some com o resto
    setClassifying(false);
    setBillDue(null);
    setToast(null);
    setOrbAt(undefined);
    setLockShown(true);
    setLockGen((g) => g + 1);
    resetViewportMemory();
  }, [session]);
  useAutoLock(!!db, lock);
  // a conta da folha sumiu (removida em outro lugar, backup restaurado): a folha fecha
  useEffect(() => {
    if (billDue && data && !data.settings.bills.some((b) => b.id === billDue.billId)) setBillDue(null);
  }, [billDue, data?.settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const sheetOpen = !!entry || classifying || !!billDue;
  useBusy(sheetOpen); // folha de registro ou de classificar aberta: o aviso de versão nova espera (busy.ts)
  // Folha fechou: o campo dela some com o teclado aberto (sem 'focusout' no iOS). Tira o foco e encerra a sessão de
  // teclado (a página volta para onde estava e realinha de novo depois da animação), para os toques baterem.
  const sheetWasOpen = useRef(false);
  useEffect(() => {
    const was = sheetWasOpen.current;
    sheetWasOpen.current = sheetOpen;
    if (was && !sheetOpen) dropKeyboard();
  }, [sheetOpen]);
  const lockRef = useRef(lock);
  lockRef.current = lock;

  /** Abre o banco e lê os dados; se o app travou nesse meio-tempo, fecha e não destrava. Erros sobem para quem chamou. */
  const open = async (key: CryptoKey) => {
    const t = session.token;
    const d = await openDb(key, undefined, { onVersionChange: () => lockRef.current() }); // outra aba vai apagar tudo: trava
    let loaded: Data;
    try {
      loaded = await loadData(d);
    } catch (e) {
      d.close();
      throw e;
    }
    if (!session.isCurrent(t)) { d.close(); return; }
    dbRef.current = d;
    offline.current = false; // abrir de novo tenta a rede outra vez
    setDb(d);
    setData(loaded);
    void requestPersistOnce(); // cofre criado ou destravado: pede para o navegador não apagar os dados (uma vez por sessão)
  };

  const onReveal = useCallback((step: RevealStep, from?: OrbRect) => {
    if (step === 'open') setReveal({ step: 'open' });
    else if (step === 'orb') setReveal({ step: 'orb', from });
    else if (step === 'skip') setReveal({ step: 'shown' });
    else {
      // fim: a Hoje fica no estado final (voltar à aba não repete a entrada nem a contagem)
      setReveal({ step: 'shown' });
      setLockShown(false);
    }
    // destravou (com ou sem a animação): o campo do PIN some com o teclado; no fim, a sessão é esquecida
    const k = keyboardOnReveal(step);
    if (k === 'drop') dropKeyboard();
    else if (k === 'reset') resetViewportMemory();
  }, []);

  const view = useMemo(() => (data ? hojeView(today, data.txns, data.settings) : null), [data, today]);
  // vínculo de conta no registro: o valor de uma conta com histórico é o do ciclo do lançamento
  const entryCycleStart = useMemo(() => (data ? cycleStartOf(data.txns, data.settings) : undefined), [data?.txns, data?.settings]); // eslint-disable-line react-hooks/exhaustive-deps
  const palette = `pal-${view && !('error' in view) ? view.rhythm : 'violet'}`;
  const onOrbLayout = useCallback((r: OrbRect) => {
    setOrbAt((o) => (o && Math.abs(o.cx - r.cx) < 0.5 && Math.abs(o.cy - r.cy) < 0.5 && Math.abs(o.r - r.r) < 0.5 ? o : r));
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(t);
  }, [toast]);
  const showToast = useCallback((text: string) => setToast((t) => ({ text, n: (t?.n ?? 0) + 1 })), []);

  const onFalar = () => {
    focusProxy.current?.focus({ preventScroll: true }); // ainda dentro do toque: o teclado abre e passa para o campo da folha
    setEntry({ mode: 'voice' });
  };
  const pickFiles = () => {
    acceptOcr();
    setOcrOk(true);
    fileInput.current?.click();
  };
  // só abre a folha: o seletor de arquivos vem do botão dela ("Escolher comprovantes", ou "Continuar" no aviso do
  // download), dentro daquele toque; abrir já aqui punha o menu do iPhone por cima da folha
  const onComprovante = () => setEntry({ mode: 'receipt' });
  const onFiles = (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = ''; // o navegador não guarda referência aos arquivos depois da leitura
    if (files.length) setEntry({ mode: 'receipt', files });
  };

  /** Grava o registro; se o app travou no meio, não mexe em nada da tela. Comprovante repetido não grava nada. */
  const onSave = async (txn: Txn, rate?: KnownRate, rule?: Rule): Promise<SaveOutcome> => {
    const token = session.token;
    const d = dbRef.current, cur = dataRef.current;
    if (!d || !cur) throw new Error('travado');
    const res = await saveEntry(d, cur.txns, txn, rate, { known: cur.rates, coverage: cur.coverage, rules: cur.rules, rule });
    if (res.duplicate) return 'duplicate';
    if (!session.isCurrent(token)) return 'saved';
    // lido depois da gravação: uma cotação que chegou nesse meio-tempo continua valendo
    const latest = dataRef.current ?? cur;
    const next: Data = { ...latest, txns: res.txns, rules: res.rules, rates: rate ? mergeRate(latest.rates, rate) : latest.rates };
    dataRef.current = next;
    setData(next);
    setSplash((n) => n + 1);
    try {
      showToast(savedToast(res.saved!, dayStatus(today, res.txns, latest.settings)));
    } catch {
      showToast('Registrado.');
    }
    return 'saved';
  };

  /** Saídas sem classe (folha da Hoje): grava a escolha relendo as linhas na vez da gravação e aplica o mesmo na tela. */
  const onClassify = async (ids: string[], choice: OutflowChoice, remember: boolean) => {
    const token = session.token;
    const d = dbRef.current;
    if (!d || !dataRef.current) throw new Error('travado');
    const now = nowInSaoPaulo(new Date());
    await saveOutflowClasses(d, ids, choice, { remember, now });
    const cur = dataRef.current;
    if (!session.isCurrent(token) || !cur) return;
    const res = classifyOutflows(cur.txns, cur.rules, ids, choice, { remember, now });
    const next: Data = { ...cur, txns: res.txns, rules: res.rules };
    dataRef.current = next;
    setData(next);
  };

  /** Grava uma importação (ou uma resposta da confirmação em grupo) de uma vez; se o app travou no meio, não mexe na tela. */
  const onImportCommit = async (before: ImportState, after: ImportState) => {
    const token = session.token;
    const d = dbRef.current, cur = dataRef.current;
    if (!d || !cur) throw new Error('travado');
    // a conferência foi feita sobre `before`: se os dados mudaram desde então, não grava por cima
    if (cur.txns !== before.txns || cur.rules !== before.rules || cur.settings !== before.settings || cur.coverage !== before.coverage) {
      throw new Error('os dados mudaram');
    }
    await saveImport(d, before, after);
    if (!session.isCurrent(token)) return;
    const next: Data = { ...cur, txns: after.txns, rules: after.rules, settings: after.settings, coverage: after.coverage };
    dataRef.current = next;
    setData(next);
  };
  const importState = useMemo<ImportState | null>(
    () => (data ? { txns: data.txns, rules: data.rules, settings: data.settings, coverage: data.coverage } : null),
    [data?.txns, data?.rules, data?.settings, data?.coverage], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /**
   * Cotação de mercado do dia (a única chamada de rede). Uma tentativa por dia e moeda enquanto o app está aberto,
   * a não ser sem rede: aí o dia não conta como tentado e a busca para (sem encher o registro de acessos).
   */
  const fetchOne = async (day: string, currency: FxCurrency): Promise<KnownRate | 'network' | null> => {
    const k = `${day}|${currency}`;
    if (askedRates.current.has(k)) return null;
    if (offline.current || (typeof navigator !== 'undefined' && navigator.onLine === false)) { offline.current = true; return 'network'; }
    const res = await fetchMarketRateResult(day, currency);
    if ('error' in res && res.error === 'network') { offline.current = true; return 'network'; }
    askedRates.current.add(k);
    return 'rate' in res ? { day, currency, perBrl: res.rate, source: 'market' } : null;
  };
  /** Grava as taxas e as põe no estado (o efeito da estimativa reestima e grava os lançamentos). */
  const keepRates = async (rs: KnownRate[], token: number) => {
    const d = dbRef.current;
    if (!rs.length || !d || !session.isCurrent(token)) return;
    await saveRates(d, rs);
    if (!session.isCurrent(token) || !dataRef.current) return;
    const next = { ...dataRef.current, rates: rs.reduce(mergeRate, dataRef.current.rates) };
    dataRef.current = next;
    setData(next);
  };
  const onNeedRate = (day: string, currency: FxCurrency) => {
    const token = session.token;
    void (async () => {
      const r = await fetchOne(day, currency);
      if (r && r !== 'network') await keepRates([r], token);
    })().catch(() => undefined); // sem rede: fica a última taxa conhecida
  };
  useEffect(() => {
    const back = () => { offline.current = false; setRateTick((n) => n + 1); };
    addEventListener('online', back);
    return () => removeEventListener('online', back);
  }, []);

  // Estimativa em R$ (spec §3.2): reestima e grava o que as taxas conhecidas permitem. Não nas telas quietas.
  // A gravação relê as linhas na vez dela (saveEstimates): um registro gravado antes na fila (comprovante unido à linha
  // do extrato, falado unido e apagado) nunca é desfeito por esta lista, calculada sobre um estado mais antigo.
  useEffect(() => {
    if (!db || !data || QUIET.has(screen)) return;
    const changed = changedTxns(data.txns, estimateMissing(data.txns, data.rates));
    if (!changed.length) return;
    const token = session.token;
    void saveEstimates(db, changed.map((t) => t.id), data.rates).then((written) => {
      // se os lançamentos mudaram nesse meio-tempo, o efeito roda de novo sobre o estado novo
      if (!session.isCurrent(token) || dataRef.current?.txns !== data.txns || !written.length) return;
      const byId = new Map(written.map((t) => [t.id, t]));
      const upd = { ...dataRef.current, txns: data.txns.map((t) => byId.get(t.id) ?? t) };
      dataRef.current = upd;
      setData(upd);
    }).catch(() => undefined); // banco fechado ou em troca de PIN: nada gravado, o efeito volta depois
  }, [db, data?.txns, data?.rates, screen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dias com compra em CLP/USD ainda sem taxa: busca as cotações em lotes, um dia por vez, sem bloquear a tela;
  // cada lote é gravado de uma vez (uma reestimativa por lote). Para sem rede e nas telas quietas.
  useEffect(() => {
    const token = session.token;
    if (!db || !data || QUIET.has(screen) || offline.current || fetchingRates.current === token) return;
    // e os dias com taxa de comprovante sem a cotação do mesmo dia (uma vez cada), para medir o spread
    const seen = new Set<string>();
    const days = [...marketDaysNeeded(data.txns, data.rates), ...spreadDaysNeeded(data.rates)]
      .filter((x) => { const k = `${x.day}|${x.currency}`; return x.day <= today && !askedRates.current.has(k) && !seen.has(k) && !!seen.add(k); })
      .slice(0, RATE_BATCH);
    if (!days.length) return;
    fetchingRates.current = token;
    let more = true;
    void (async () => {
      const got: KnownRate[] = [];
      for (const x of days) {
        if (!session.isCurrent(token) || QUIET.has(screenRef.current)) { more = false; break; }
        const r = await fetchOne(x.day, x.currency);
        if (r === 'network') { more = false; break; }
        if (r) got.push(r);
      }
      await keepRates(got, token);
    })().catch(() => { more = false; }).finally(() => {
      if (fetchingRates.current === token) fetchingRates.current = null;
      if (more && session.isCurrent(token)) setRateTick((n) => n + 1); // próximo lote (o efeito acha a lista vazia e para)
    });
  }, [db, data?.txns, data?.rates, today, screen, rateTick]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Troca de subtela em Ajustes: a página é outra, a memória do teclado não vale mais. */
  const onAjustesSub = (s: AjustesSub | null) => {
    resetViewportMemory();
    setAjustesSub(s);
  };
  /** Troca de aba: Estatísticas abre no ciclo atual e Ajustes no menu. */
  const onTab = (t: Screen) => {
    resetViewportMemory();
    if (t === 'stats') setStatsAt(undefined);
    if (t === 'ajustes') setAjustesSub(null);
    setHistFocus(undefined);
    window.scrollTo(0, 0); // cada aba abre no topo (tocar na aba atual também volta ao topo)
    setScreen(t);
  };
  const openCycleStats = (start: string) => {
    resetViewportMemory();
    setStatsAt({ mode: 'cycle', from: start });
    window.scrollTo(0, 0);
    setScreen('stats');
  };
  const openEntries = () => {
    resetViewportMemory();
    setHistFocus('entries');
    window.scrollTo(0, 0);
    setScreen('historico');
  };
  const openBackup = () => {
    resetViewportMemory();
    setAjustesSub('backup');
    window.scrollTo(0, 0);
    setScreen('ajustes');
  };
  const onBackupSaved = (day: string) => {
    const cur = dataRef.current;
    if (!cur) return;
    const next = { ...cur, lastBackup: day };
    dataRef.current = next;
    setData(next);
  };
  /** Os dados do banco foram trocados pelos do backup: relê tudo (se o app não travou nesse meio-tempo). */
  const onRestored = async () => {
    const token = session.token;
    const d = dbRef.current;
    if (!d) return;
    const loaded = await loadData(d);
    if (!session.isCurrent(token)) return;
    dataRef.current = loaded;
    setData(loaded);
  };
  /**
   * Apagar tudo: fecha e apaga o banco (cofre, Face ID, dados); só depois de apagado zera as esperas de PIN, o registro
   * de rede e o aceite do leitor, e volta ao bloqueio (PIN novo). Se outra aba segurar o banco, nada é apagado: o erro
   * sobe para a tela e o banco reabre (quando a outra aba fechar, se ela ainda o segurar).
   */
  const onWipe = async () => {
    const d = dbRef.current;
    if (!d) throw new Error('travado');
    const token = session.token;
    const name = d.name;
    d.close();
    try {
      await deleteDatabase(name);
    } catch (e) {
      d.reopen().then(
        (again) => {
          if (!session.isCurrent(token)) { again.close(); return; }
          dbRef.current = again;
          setDb(again);
        },
        () => { if (session.isCurrent(token)) lock(); },
      );
      throw e;
    }
    clearLockout(name);
    clearLockout(backupLockoutKey(name));
    clearNetLog(); // o que fica fora do banco também some
    forgetOcr();
    setOcrOk(false);
    askedRates.current.clear();
    lock();
  };
  const onRekeyed = async (key: CryptoKey, token: number) => {
    const release = holdBusy(); // reabrindo com a chave nova: nada de recarregar no meio
    db?.close(); // a chave velha não abre mais nada
    try {
      // `token` veio do começo da troca: se travou durante a recifragem, fica travado
      await afterRekey(session, token, () => open(key));
    } catch {
      lock(); // não deu para reabrir: volta ao bloqueio, que abre com o PIN novo
    } finally {
      release();
    }
  };

  let body = null;
  if (db && data && view) {
    if (screen === 'hoje') {
      body = (
        <Hoje
          view={view}
          reveal={reveal}
          onFalar={onFalar}
          onComprovante={onComprovante}
          onOrbLayout={onOrbLayout}
          splash={splash}
          onClassify={() => setClassifying(true)}
          backup={backupReminder(today, data.lastBackup, data.txns.length > 0)}
          onBackup={openBackup}
          onAllEntries={openEntries}
          onBill={setBillDue}
        />
      );
    } else if (screen === 'ajustes') {
      body = (
        <Ajustes
          db={db}
          state={importState!}
          today={today}
          lastBackup={data.lastBackup}
          sub={ajustesSub}
          onSub={onAjustesSub}
          onCommit={onImportCommit}
          dismissed={dismissedAsks}
          onDismiss={(k) => setDismissedAsks((d) => [...d, k])}
          lockToken={() => session.token}
          onRekeyed={onRekeyed}
          onBackupSaved={onBackupSaved}
          onRestored={onRestored}
          onWipe={onWipe}
        />
      );
    } else if (screen === 'stats') {
      body = <Stats key={statsAt ? `${statsAt.mode}|${statsAt.from}` : 'now'} txns={data.txns} settings={data.settings} today={today} initial={statsAt} />;
    } else if (screen === 'historico') {
      body = <Historico txns={data.txns} settings={data.settings} coverage={data.coverage} today={today} onOpen={openCycleStats} focus={histFocus} />;
    } else if (screen === 'importar') {
      body = <Importar state={importState!} rates={data.rates} onCommit={onImportCommit} />;
    }
  }

  return (
    <>
      {body && (
        <div
          class={`app ${reveal.step === 'hidden' ? 'pal-violet' : palette} rv-${reveal.step}`}
          aria-hidden={lockShown ? 'true' : undefined}
          inert={lockShown}
        >
          {body}
          <TabBar tab={screen} onTab={onTab} class="rv-4" />
          <input ref={focusProxy} class="ce-proxy" aria-hidden="true" tabIndex={-1} />
          <input ref={fileInput} type="file" accept="image/*,application/pdf" multiple hidden onChange={onFiles} />
          {entry && data && (
            <ConfirmEntry
              start={entry}
              today={today}
              rates={data.rates}
              rules={data.rules}
              bills={data.settings.bills}
              cycleStart={entryCycleStart}
              txns={data.txns}
              needsConsent={!ocrOk}
              onPickFiles={pickFiles}
              onSave={onSave}
              onNeedRate={onNeedRate}
              onNotice={showToast}
              onClose={() => setEntry(null)}
            />
          )}
          {classifying && data && (
            <ClassifyOutflows txns={data.txns} settings={data.settings} onSave={onClassify} onClose={() => setClassifying(false)} />
          )}
          {billDue && data && importState && (
            <BillPaid
              txns={data.txns}
              settings={data.settings}
              due={billDue}
              today={today}
              // mesmo caminho de Ajustes/Importar: uma gravação, só o que mudou, e recusa se os dados mudaram no meio
              onSave={(next) => onImportCommit(importState, { ...importState, txns: next.txns, settings: next.settings })}
              onClose={() => setBillDue(null)}
            />
          )}
          {toast && <div key={toast.n} class="toast glass" role="status">{toast.text}</div>}
        </div>
      )}
      {lockShown && <Lock key={lockGen} onUnlocked={open} onReveal={onReveal} palette={palette} orb={screen === 'hoje' ? orbAt : undefined} />}
    </>
  );
}
