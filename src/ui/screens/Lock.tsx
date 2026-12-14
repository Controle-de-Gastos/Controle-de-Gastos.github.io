// Tela de bloqueio: criar PIN, PIN, Face ID e a gota que cai na água (spec §3.3b, maquete bloqueio-v4.html).
// O PIN só vive num ref enquanto é digitado; nunca é gravado nem registrado. Ao destravar, `onUnlocked(key)` abre
// os dados (a tela Hoje monta por baixo); só então a gota cai, respinga e a esfera sobe até a bolha do dia.
// Cada marco da física vira um `onReveal` (cor, troca da esfera pela bolha, fim); um toque pula para o fim.
// Todo caminho assíncrono tem `catch`: em erro a tela mostra o motivo e volta a um estado em que dá para agir.
import { useEffect, useRef, useState } from 'preact/hooks';
import { createVault, unlock, type VaultHeader } from '../../data/vault';
import { openLocked } from '../../data/lockedDb';
import {
  confirmFaceIdRegistration, faceIdAvailable, loadFaceIdUnlock, prepareFaceIdRegistration, registerFaceIdWith, unlockWithFaceIdUsing,
  type FaceIdRegistration, type FaceIdUnlockData,
} from '../../data/passkey';
import { formatWait } from '../../data/lockout';
import { PinDots, PinPad, PIN_LENGTH, PIN_WARNING } from '../PinPad';
import { useLockout, usePinEntry } from '../pinEntry';
import {
  FACE_SPLASH, PIN_SPLASH, createSplash, finish, isMoving, release, setFill, setOrbTarget, setTilt, sphereRadii, step, wrongPin,
  type SplashState,
} from '../splashPhysics';
import { SplashSvg, drawSplash } from '../SplashStage';
import { askMotionPermissionOnce, useReducedMotion } from '../motion';
import type { OrbRect, RevealStep } from '../reveal';
import { fitStage, orbInStage, stageToScreen, type Fit } from '../stageFit';
import { onViewportChange, viewportGap } from '../viewport';
import './Lock.css';

export const OPEN_ERROR = 'Não deu para abrir o cofre neste aparelho. Feche e abra o app de novo.';
const CREATE_ERROR = 'Não deu para criar o cofre. Tente de novo.';
const CHECK_ERROR = 'Não deu para conferir o PIN. Tente de novo.';
const FACE_UNAVAILABLE = 'Face ID indisponível neste aparelho. O app abre com o PIN.';
const FACE_EXISTS_LOCK = 'Este aparelho já tem um Face ID do app. Depois de entrar, use Ajustes › Privacidade › Recadastrar Face ID.';
const OPEN_TIMEOUT_MS = 8000; // IndexedDB bloqueado ou travado: vira erro com "Tentar de novo"

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

type Stage = 'loading' | 'error' | 'create' | 'confirm' | 'creating' | 'offerFace' | 'pin' | 'checking' | 'face' | 'released';
type Layout = 'pin' | 'face';

interface Props {
  /** Recebe a chave do cofre e abre os dados; a gota só cai depois. Se a promessa falhar, o bloqueio mostra o erro
   *  e deixa tentar de novo. */
  onUnlocked(key: CryptoKey): void | Promise<void>;
  /** Marcos da transição até a tela Hoje ('done': o bloqueio pode sair). */
  onReveal?(step: RevealStep, from?: OrbRect): void;
  /** Classe da paleta do ritmo: a cor passa de violeta para ela quando a esfera sobe. */
  palette?: string;
  /** Onde a bolha real da tela Hoje está (px): a gota cai sobre ela e a esfera vira a bolha no mesmo lugar. */
  orb?: OrbRect;
  dbName?: string;
}

/** Tamanho da tela, atualizado ao girar/redimensionar (com o ajuste do app instalado: o bloqueio vai até o fim real). */
function useViewport(): { w: number; h: number } {
  const calc = () => ({ w: innerWidth, h: innerHeight + viewportGap() });
  const [v, setV] = useState(calc);
  useEffect(() => {
    const on = () => setV((o) => { const n = calc(); return n.w === o.w && n.h === o.h ? o : n; });
    addEventListener('resize', on);
    const off = onViewportChange(on);
    return () => { removeEventListener('resize', on); off(); };
  }, []);
  return v;
}
const fitTransform = (f: Fit) => `translate(${f.x.toFixed(1)}px, ${f.y.toFixed(1)}px) scale(${f.k.toFixed(4)})`;

/** Onde a esfera está na tela agora (para a bolha real nascer no mesmo lugar). */
function sphereRect(s: SplashState, f: Fit): OrbRect | undefined {
  if (!s.sphere) return undefined;
  const { rx, ry } = sphereRadii(s.sphere);
  return stageToScreen(f, s.sphere.y, (rx + ry) / 2);
}

function greeting(now: Date): string {
  const h = now.getHours();
  return h >= 5 && h < 12 ? 'Bom dia' : h >= 12 && h < 18 ? 'Boa tarde' : 'Boa noite';
}

const seed = () => (Math.random() * 2 ** 31) | 0;
const optsFor = (layout: Layout, calm: boolean) => ({ ...(layout === 'face' ? FACE_SPLASH : PIN_SPLASH), calm });

export function Lock({ onUnlocked, onReveal, palette = 'pal-violet', orb, dbName = 'gastos' }: Props) {
  const reduce = useReducedMotion();
  const vp = useViewport();
  // Sem a bolha (antes de destravar), o palco fica centralizado; com ela, o centro do palco fica sobre a bolha.
  const fit = fitStage(vp.w, vp.h, orb?.cx);
  const [stage, setStage] = useState<Stage>('loading');
  const [layout, setLayout] = useState<Layout>('pin');
  const [error, setError] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [faceReg, setFaceReg] = useState(false);
  const [card, setCard] = useState<'idle' | 'scanning' | 'done'>('idle');
  const [offerNote, setOfferNote] = useState<string | null>(null);
  const [offerFailed, setOfferFailed] = useState(false);
  const [offerConfirm, setOfferConfirm] = useState(false); // Safari: o PRF só sai num segundo toque
  const [offerBusy, setOfferBusy] = useState(false);
  const [going, setGoing] = useState(false);
  const [fading, setFading] = useState(false);
  const [opened, setOpened] = useState(false); // a esfera subiu: cor do ritmo e o bloqueio fica transparente
  const [attempt, setAttempt] = useState(0); // "Tentar de novo" depois de um erro

  // Refs: os callbacks assíncronos leem sempre o valor atual, nunca o de uma renderização velha.
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const reduceRef = useRef(reduce);
  reduceRef.current = reduce;
  const onUnlockedRef = useRef(onUnlocked);
  onUnlockedRef.current = onUnlocked;
  const onRevealRef = useRef(onReveal);
  onRevealRef.current = onReveal;
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const ambient = useRef(false);
  ambient.current = layout === 'face' && !reduce && !going;

  const firstPin = useRef('');
  const header = useRef<VaultHeader | null>(null);
  const newKey = useRef<CryptoKey | null>(null); // cofre recém-criado, à espera da oferta do Face ID
  const unlockedKey = useRef<CryptoKey | null>(null);
  const revealed = useRef({ open: false, orb: false, done: false });
  // Lidos antes do toque: no iPhone o WebAuthn precisa ser o primeiro passo assíncrono do toque.
  const faceData = useRef<FaceIdUnlockData | null>(null);
  const regPrep = useRef<FaceIdRegistration | null>(null);
  const pendingReg = useRef<{ credId: string } | null>(null);
  const faceAttempt = useRef(0);
  const faceAbort = useRef<AbortController | null>(null);
  const sim = useRef<SplashState | null>(null);
  if (!sim.current) sim.current = createSplash(optsFor('pin', reduce), seed());
  const els = useRef<Record<string, Element | null>>({});
  const el = (name: string) => (e: Element | null) => { els.current[name] = e; };
  const raf = useRef(0);

  const lockout = useLockout(dbName);

  // Laço de animação: dois passos de física por quadro, desenho direto no SVG; para quando nada se mexe
  // (o mar só "respira" com a tela do Face ID à vista) e volta no próximo `updateSim`.
  const kick = () => {
    if (raf.current) return;
    let last = performance.now();
    const frame = (now: number) => {
      const dt = Math.min(0.033, (now - last) / 1000);
      last = now;
      sim.current = step(step(sim.current!, dt / 2), dt / 2);
      drawSplash(sim.current, els.current);
      report(sim.current);
      if (!ambient.current && !isMoving(sim.current)) { raf.current = 0; return; }
      raf.current = requestAnimationFrame(frame);
    };
    raf.current = requestAnimationFrame(frame);
  };
  const updateSim = (f: (s: SplashState) => SplashState) => {
    sim.current = f(sim.current!);
    kick();
  };
  useEffect(() => {
    drawSplash(sim.current!, els.current);
    kick();
  }, [layout, reduce, going]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { cancelAnimationFrame(raf.current); raf.current = 0; }, []);

  // A esfera sobe até a bolha real (medida pela tela Hoje), convertida para o palco pela mesma escala.
  useEffect(() => {
    if (!orb) return;
    const t = orbInStage(fit, orb);
    sim.current = setOrbTarget(sim.current!, t.cy, t.r);
  }, [orb?.cx, orb?.cy, orb?.r, fit.k, fit.x, fit.y]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Repassa os marcos da física: cor (0,22 s), esfera → bolha (0,62 s) e fim. */
  function report(s: SplashState) {
    const r = revealed.current;
    if (!unlockedKey.current || !alive.current) return;
    if (s.opened && !r.open) { r.open = true; setOpened(true); onRevealRef.current?.('open'); }
    if (s.swapped && !r.orb) { r.orb = true; onRevealRef.current?.('orb', sphereRect(s, fitRef.current)); }
    if (s.phase === 'done' && !r.done) { r.done = true; onRevealRef.current?.('done'); }
  }
  /** Pula para o fim: a tela Hoje aparece já pronta e o bloqueio sai. */
  function skipToEnd() {
    revealed.current = { open: true, orb: true, done: true };
    setOpened(true);
    onRevealRef.current?.('skip');
    onRevealRef.current?.('done');
  }

  const switchLayout = (l: Layout) => {
    layoutRef.current = l;
    setLayout(l);
    sim.current = createSplash(optsFor(l, reduceRef.current), seed());
    kick();
  };

  /** Algo deu errado fora do PIN: mostra o motivo e oferece tentar de novo (recarrega o estado do cofre). */
  const showFatal = (msg: string) => {
    unlockedKey.current = null;
    revealed.current = { open: false, orb: false, done: false };
    newKey.current = null;
    setGoing(false);
    setFading(false);
    setOpened(false);
    setCard('idle');
    setFatal(msg);
    setStage('error');
    if (layoutRef.current !== 'pin') switchLayout('pin');
    else updateSim((s) => createSplash(s.opt, seed()));
  };

  /** Destravou: o teclado desce e os dados abrem (a Hoje monta por baixo); então a água sobe e a gota cai
   *  (ou o bloqueio só esmaece em 300 ms, com "reduzir movimento"). */
  const releaseWith = (key: CryptoKey, delay: number) => {
    if (unlockedKey.current) return;
    unlockedKey.current = key;
    faceAttempt.current++; // uma tentativa de Face ID pendente deixa de valer
    faceAbort.current?.abort();
    faceAbort.current = null;
    lockout.reset();
    setError(null);
    setStage('released');
    setGoing(true);
    updateSim((s) => setFill(s, PIN_LENGTH));
    const t0 = performance.now();
    Promise.resolve()
      .then(() => onUnlockedRef.current(key))
      .then(
        () => {
          if (!alive.current || unlockedKey.current !== key) return;
          if (reduceRef.current) {
            revealed.current = { open: true, orb: true, done: false };
            onRevealRef.current?.('skip');
            setFading(true);
            setTimeout(() => {
              if (!alive.current || revealed.current.done) return;
              revealed.current.done = true;
              onRevealRef.current?.('done');
            }, 300);
            return;
          }
          const waited = (performance.now() - t0) / 1000; // o tempo de abrir os dados conta como parte da espera
          updateSim((s) => release(s, Math.max(0.05, delay - waited)));
        },
        () => { if (alive.current && unlockedKey.current === key) showFatal(OPEN_ERROR); },
      );
  };

  /** Sem nenhum await antes do WebAuthn. Um toque do usuário cancela a tentativa pendente (ex.: a automática da
   *  abertura, que o Safari pode deixar parada sem gesto) e começa outra. */
  const tryFace = (userTap: boolean) => {
    const data = faceData.current;
    if (!data || unlockedKey.current) return;
    if (faceAbort.current) {
      if (!userTap) return;
      faceAbort.current.abort();
    }
    const ctrl = new AbortController();
    faceAbort.current = ctrl;
    const id = ++faceAttempt.current;
    setCard('scanning');
    unlockWithFaceIdUsing(data, ctrl.signal)
      .catch(() => null)
      .then((key) => {
        if (id !== faceAttempt.current) return; // outra tentativa tomou o lugar
        faceAbort.current = null;
        if (!key || unlockedKey.current) { setCard('idle'); return; }
        setCard('done');
        setTimeout(() => releaseWith(key, 0.05), 260);
      });
  };

  // Primeira abertura (sem cofre) ou aberturas seguintes (Face ID automático se registrado).
  useEffect(() => {
    let alive = true;
    setFatal(null);
    setStage('loading');
    (async () => {
      try {
        const h = await withTimeout((async () => {
          const db = await openLocked(dbName);
          try { return await db.header(); } finally { db.close(); }
        })(), OPEN_TIMEOUT_MS);
        if (!alive) return;
        if (!h) { setStage('create'); return; }
        header.current = h;
        const face = await withTimeout(loadFaceIdUnlock(dbName), OPEN_TIMEOUT_MS).catch(() => null);
        if (!alive) return;
        faceData.current = face;
        setFaceReg(!!face);
        if (face) {
          switchLayout('face');
          setStage('face');
          tryFace(false); // sem toque o Safari pode recusar ou deixar parado; o toque no cartão começa outra
        } else setStage('pin');
      } catch {
        if (alive) showFatal(OPEN_ERROR);
      }
    })();
    return () => { alive = false; };
  }, [dbName, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  /** O 6º dígito chega aqui uma vez só; a entrada fica travada até esta função terminar. */
  const submit = async (typed: string) => {
    const st = stageRef.current;
    if (unlockedKey.current) return;
    if (st === 'create') {
      firstPin.current = typed;
      updateSim((s) => setFill(s, 0));
      setError(null);
      setStage('confirm');
      return;
    }
    if (st === 'confirm') {
      if (typed !== firstPin.current) {
        firstPin.current = '';
        updateSim(wrongPin);
        setError('Os PINs não conferem');
        setStage('create');
        return;
      }
      firstPin.current = '';
      setStage('creating');
      try {
        const v = await createVault(typed);
        const db = await openLocked(dbName);
        try { await db.saveHeader(v.header); } finally { db.close(); }
        header.current = v.header;
        lockout.reset(); // cofre novo: começa sem erros
        let prep: FaceIdRegistration | null = null;
        if (await faceIdAvailable().catch(() => false)) prep = await prepareFaceIdRegistration(dbName).catch(() => null);
        if (prep) { regPrep.current = prep; newKey.current = v.key; setStage('offerFace'); }
        else releaseWith(v.key, 0.42);
      } catch {
        updateSim((s) => setFill(s, 0));
        setError(CREATE_ERROR);
        setStage('create');
      }
      return;
    }
    if (st === 'pin' && header.current) {
      setStage('checking');
      let key: CryptoKey | null;
      try {
        key = await unlock(typed, header.current);
      } catch {
        if (unlockedKey.current) return;
        updateSim((s) => setFill(s, 0));
        setError(CHECK_ERROR);
        setStage('pin');
        return;
      }
      if (unlockedKey.current) return; // o Face ID abriu enquanto o PIN era conferido
      if (key) { releaseWith(key, 0.42); return; }
      lockout.fail();
      updateSim(wrongPin);
      setError('PIN incorreto');
      setStage('pin');
    }
  };

  const waiting = lockout.waitMs > 0;
  const entry = usePinEntry({
    blocked: waiting || !(stage === 'create' || stage === 'confirm' || stage === 'pin'),
    onChange: (n) => { setError(null); updateSim((s) => setFill(s, n)); },
    onComplete: submit,
  });

  const offerUnavailable = (note = FACE_UNAVAILABLE) => {
    setOfferBusy(false);
    setOfferFailed(true);
    setOfferNote(note);
  };
  /** Toque em "Usar Face ID para abrir": o create é o primeiro passo. */
  const acceptFace = () => {
    const key = newKey.current, prep = regPrep.current;
    if (!key || !prep || offerBusy) return;
    setOfferBusy(true);
    setOfferNote('Confirme com o Face ID…');
    registerFaceIdWith(prep, key)
      .catch(() => ({ status: 'unsupported' as const }))
      .then((r) => {
        if (r.status === 'ok') { newKey.current = null; releaseWith(key, 0.42); return; }
        if (r.status === 'needsConfirm') {
          pendingReg.current = r;
          setOfferBusy(false);
          setOfferConfirm(true);
          setOfferNote('Falta um passo: confirme o Face ID mais uma vez.');
          return;
        }
        offerUnavailable(r.status === 'exists' ? FACE_EXISTS_LOCK : FACE_UNAVAILABLE);
      });
  };
  /** Segundo toque (Safari): o get é o primeiro passo. */
  const confirmFace = () => {
    const key = newKey.current, prep = regPrep.current, pending = pendingReg.current;
    if (!key || !prep || !pending || offerBusy) return;
    setOfferBusy(true);
    confirmFaceIdRegistration(prep, pending, key)
      .catch(() => false)
      .then((ok) => {
        if (ok) { newKey.current = null; releaseWith(key, 0.42); }
        else offerUnavailable();
      });
  };
  const skipFace = () => {
    const key = newKey.current;
    newKey.current = null;
    if (key) releaseWith(key, 0.42);
  };

  // Toque durante a transição pula para o fim.
  // iOS: a permissão do giroscópio é pedida num toque fora dos botões, para não disputar o toque com o Face ID.
  const onClick = (e: MouseEvent) => {
    if (layoutRef.current !== 'face') return;
    if ((e.target as Element | null)?.closest('button')) return;
    askMotionPermissionOnce();
  };

  const onPointerDown = () => {
    const p = sim.current!.phase;
    if (unlockedKey.current && !revealed.current.done && (p === 'wait' || p === 'fall' || p === 'splash')) {
      updateSim(finish);
      skipToEnd();
    }
  };

  // Reserva para navegadores sem `overflow: clip`: o palco nunca pode ficar rolado (a gota sairia do lugar).
  const unscroll = (e: Event) => {
    const el = e.currentTarget as HTMLElement;
    if (el.scrollLeft || el.scrollTop) { el.scrollLeft = 0; el.scrollTop = 0; }
  };

  // Giroscópio: inclina o mar no Face ID; parado se não houver.
  useEffect(() => {
    if (layout !== 'face' || reduce) return;
    const on = (e: DeviceOrientationEvent) => {
      if (e.gamma != null) sim.current = setTilt(sim.current!, (-e.gamma / 40) * 0.2);
    };
    addEventListener('deviceorientation', on);
    return () => removeEventListener('deviceorientation', on);
  }, [layout, reduce]);

  const now = new Date();
  const busy = entry.busy || stage === 'checking' || stage === 'creating';
  const title =
    stage === 'error' ? (fatal ?? OPEN_ERROR)
    : stage === 'create' ? (error ?? 'Crie um PIN de 6 dígitos')
    : stage === 'confirm' ? 'Digite o PIN de novo'
    : stage === 'creating' ? 'Criando o cofre…'
    : stage === 'checking' || stage === 'released' ? 'Abrindo…'
    : stage === 'offerFace' ? 'PIN criado'
    : waiting ? 'Muitas tentativas'
    : (error ?? (busy ? 'Abrindo…' : 'Digite seu PIN'));
  const titleErr = stage === 'error' || ((stage === 'create' || stage === 'pin') && (!!error || waiting));
  const note =
    stage === 'create' || stage === 'confirm' || stage === 'creating' ? PIN_WARNING
    : stage === 'pin' && waiting ? `Tente de novo em ${formatWait(lockout.waitMs)}`
    : null;
  // "Face ID" fica à mão mesmo durante a espera de PINs errados.
  const faceOnPad = faceReg && (stage === 'pin' || stage === 'checking') ? { label: 'Face ID', onPress: () => tryFace(true) } : undefined;
  const dots = stage === 'released' || busy ? PIN_LENGTH : entry.count;

  return (
    <div
      class={`lk-root ${opened ? `${palette} opened` : 'pal-violet'}${going ? ' going' : ''}${fading ? ' fade' : ''}`}
      onPointerDown={onPointerDown}
      onClick={onClick}
      onScroll={unscroll}
    >
      <div class="lk-stage" style={{ transform: fitTransform(fit) }}>
        <div class="lk-halo" />
        {layout === 'pin' && <div class="lk-floor" />}
        {layout === 'face' && <Stars still={reduce} go={going} />}

        {layout === 'pin' && stage !== 'loading' && (
          <div class={`lk-ui${going ? ' go' : ''}`}>
            {note && <div class="lk-note">{note}</div>}
            <div class={`lk-title${titleErr ? ' err' : ''}`} role="status">{title}</div>
            {stage === 'error' ? (
              <div class="lk-offer">
                <button type="button" class="btn-primary" onClick={() => setAttempt((a) => a + 1)}>Tentar de novo</button>
              </div>
            ) : stage === 'offerFace' ? (
              <div class="lk-offer">
                {offerNote && <div class="note">{offerNote}</div>}
                {offerFailed ? (
                  <button type="button" class="btn-primary" onClick={skipFace}>Continuar</button>
                ) : offerConfirm ? (
                  <>
                    <button type="button" class="btn-primary" onClick={confirmFace} disabled={offerBusy}>Confirmar Face ID</button>
                    <button type="button" class="btn-quiet" onClick={skipFace} disabled={offerBusy}>Agora não</button>
                  </>
                ) : (
                  <>
                    <button type="button" class="btn-primary" onClick={acceptFace} disabled={offerBusy}>Usar Face ID para abrir</button>
                    <button type="button" class="btn-quiet" onClick={skipFace} disabled={offerBusy}>Agora não</button>
                  </>
                )}
              </div>
            ) : (
              <>
                <div class="lk-dots"><PinDots count={dots} /></div>
                <div class="lk-pad">
                  <PinPad onDigit={entry.digit} onDelete={entry.del} left={faceOnPad} disabled={waiting || busy} />
                </div>
              </>
            )}
          </div>
        )}

        {layout === 'face' && (
          <div class={`lk-ui${going ? ' go' : ''}`}>
            <div class="lk-greet">
              <div class="a">{new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(now)}</div>
              <div class="b">{greeting(now)}</div>
              {/* Aqui ficaria o chip "Dia N de M do ciclo" da maquete: fica de fora porque nada legível aparece antes de destravar. */}
            </div>
          </div>
        )}

        <SplashSvg el={el} />

        {layout === 'face' && (
          <div class={`lk-face${going ? ' go' : ''}`}>
            <button
              type="button"
              class={`lk-card glass ${card}`}
              onClick={() => tryFace(true)}
            >
              <div class="fi">
                <svg class="ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="2.5" /><circle class="pg" cx="32" cy="32" r="28" fill="none" stroke="#E3DEFF" stroke-width="2.5" stroke-linecap="round" /></svg>
                <svg class="faceic" viewBox="0 0 64 64" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><g transform="translate(12 12) scale(.83)"><path d="M6 15V10a4 4 0 0 1 4-4h5M33 6h5a4 4 0 0 1 4 4v5M42 33v5a4 4 0 0 1-4 4h-5M15 42h-5a4 4 0 0 1-4-4v-5" /><path d="M17 18v3M31 18v3M24 18v8h-2M18 32c3.5 3 8.5 3 12 0" /></g></svg>
                <svg class="ok" viewBox="0 0 64 64" fill="none" stroke="#9AF2CB" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m21 33 8 8 15-17" /></svg>
              </div>
              <span>{card === 'scanning' ? 'Reconhecendo…' : card === 'done' ? 'Pronto' : 'Olhe para o iPhone ou toque aqui'}</span>
            </button>
            <button type="button" class="lk-usepin glass" onClick={() => { switchLayout('pin'); setStage('pin'); }}>Usar PIN</button>
          </div>
        )}
      </div>
    </div>
  );
}

function Stars({ still, go }: { still: boolean; go: boolean }) {
  const stars = Array.from({ length: 26 }, (_, i) => ({ x: (i * 97) % 300, y: ((i * 53) % 300) + 8, r: (i % 3) * 0.35 + 0.5, i }));
  return (
    <svg class={`lk-stars${go ? ' go' : ''}`} viewBox="0 0 300 315" aria-hidden="true">
      {stars.map((s) => (
        <circle key={s.i} cx={s.x} cy={s.y} r={s.r} fill="#fff" opacity=".2">
          {!still && <animate attributeName="opacity" values=".08;.5;.08" dur={`${3 + (s.i % 4)}s`} begin={`${s.i * 0.3}s`} repeatCount="indefinite" />}
        </circle>
      ))}
    </svg>
  );
}
