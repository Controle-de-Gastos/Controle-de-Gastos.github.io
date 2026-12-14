// Privacidade (dentro de Ajustes): o que o app acessou na rede, a promessa de privacidade, versão, Face ID e "Trocar PIN".
import { useEffect, useRef, useState } from 'preact/hooks';
import { readHeader, type Db } from '../../data/db';
import { unlock } from '../../data/vault';
import { changePin } from '../../data/rekey';
import { useBusy } from '../busy';
import {
  confirmFaceIdRegistration, faceIdAvailable, faceIdPrfUsing, prepareFaceIdRegistration, readFaceIdRecord, registerFaceIdWith,
  removeFaceId, type FaceIdRecord, type FaceIdRegistration,
} from '../../data/passkey';
import { formatWait } from '../../data/lockout';
import { netLog, netLogLine } from '../../core/netlog';
import { PinDots, PinPad, PIN_LENGTH, PIN_WARNING } from '../PinPad';
import { useLockout, usePinEntry } from '../pinEntry';

export const PRIVACY_TEXT = [
  'Seus dados ficam só neste iPhone, cifrados. O app não envia seus dados a ninguém.',
  'O app usa a internet só para três coisas: buscar a cotação do dia; baixar o leitor de comprovantes uma vez, na primeira leitura, deste mesmo site; e ver se há versão nova do app, também neste site.',
  'No modo avião, tudo o que você já usou continua funcionando.',
];
const FACE_UNAVAILABLE = 'Face ID indisponível neste aparelho. O app abre com o PIN.';
export const FACE_EXISTS = 'Este aparelho já tem um Face ID do app. Para trocar, toque em Recadastrar Face ID.';

interface Props {
  db: Db;
  /** Token da sessão destravada; capturado quando a troca de PIN começa. */
  lockToken(): number;
  /** O PIN mudou: os dados agora abrem com `key`. Reabra só se o app não travou desde `token`. */
  onRekeyed(key: CryptoKey, token: number): void | Promise<void>;
}

function buildDate(): string {
  const d = new Date(__BUILD_DATE__);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pt-BR');
}

const column = { display: 'flex', flexDirection: 'column', gap: '10px', alignItems: 'flex-start' } as const;

export function Privacidade({ db, lockToken, onRekeyed }: Props) {
  const name = db.name;
  const log = netLog().slice().reverse();
  const [faceReg, setFaceReg] = useState(false);
  const [faceAvail, setFaceAvail] = useState(false);
  const [faceMsg, setFaceMsg] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  useBusy(changing); // trocando o PIN: o aviso de versão nova espera

  const [faceBusy, setFaceBusy] = useState(false);
  const [faceConfirm, setFaceConfirm] = useState(false); // Safari: o PRF só sai num segundo toque
  // Preparado antes do toque: no iPhone o WebAuthn precisa ser o primeiro passo assíncrono do toque.
  const prep = useRef<FaceIdRegistration | null>(null);
  const pending = useRef<{ credId: string } | null>(null);

  const refreshFace = () =>
    Promise.all([prepareFaceIdRegistration(name).catch(() => null), faceIdAvailable().catch(() => false)]).then(([p, a]) => {
      prep.current = p;
      setFaceReg(!!p?.existing);
      setFaceAvail(a && !!p);
    });
  useEffect(() => { void refreshFace(); }, [name, db]); // eslint-disable-line react-hooks/exhaustive-deps

  const faceDone = (ok: boolean, msg = FACE_UNAVAILABLE) => {
    setFaceBusy(false);
    setFaceConfirm(false);
    setFaceMsg(ok ? null : msg);
    void refreshFace();
  };
  /** Toque em "Usar Face ID para abrir" ou "Recadastrar Face ID": o create é o primeiro passo. */
  const registerFace = (replace: boolean) => {
    const p = prep.current;
    if (!p || faceBusy) return;
    setFaceBusy(true);
    setFaceMsg('Confirme com o Face ID…');
    registerFaceIdWith(p, db, { replace })
      .catch(() => ({ status: 'unsupported' as const }))
      .then((r) => {
        if (r.status === 'needsConfirm') {
          pending.current = r;
          setFaceBusy(false);
          setFaceReg(false); // no recadastro o registro antigo já saiu: falta confirmar o novo
          setFaceConfirm(true);
          setFaceMsg('Falta um passo: confirme o Face ID mais uma vez.');
        } else faceDone(r.status === 'ok', r.status === 'exists' ? FACE_EXISTS : FACE_UNAVAILABLE);
      });
  };
  /** Segundo toque (Safari): o get é o primeiro passo. */
  const confirmFace = () => {
    const p = prep.current, pend = pending.current;
    if (!p || !pend || faceBusy) return;
    setFaceBusy(true);
    confirmFaceIdRegistration(p, pend, db).catch(() => false).then(faceDone);
  };
  const turnOffFace = async () => {
    if (faceBusy) return;
    setFaceBusy(true);
    try {
      await removeFaceId(name);
      setFaceMsg(null);
    } catch {
      setFaceMsg('Não deu para desligar o Face ID. Tente de novo.');
    }
    setFaceBusy(false);
    void refreshFace();
  };

  return (
    <div class="screen">
      <h1>Privacidade</h1>
      {PRIVACY_TEXT.map((line) => <p key={line}>{line}</p>)}

      <h2>O que o app acessou na rede</h2>
      <div class="card">
        {log.length === 0 ? (
          <div class="note">Nenhum acesso até agora.</div>
        ) : (
          <ul class="list tab-num">{log.map((e, i) => <li key={`${e.at}-${i}`}>{netLogLine(e)}</li>)}</ul>
        )}
      </div>

      <h2>Bloqueio</h2>
      <div class="card">
        {changing ? (
          <ChangePin db={db} faceReg={faceReg} lockToken={lockToken} onCancel={() => setChanging(false)}
            onDone={async (key, faceKept, token) => {
              setChanging(false);
              setFaceReg(faceKept);
              setFaceMsg(faceReg && !faceKept ? 'PIN trocado. O Face ID foi desligado; ligue de novo se quiser.' : 'PIN trocado.');
              await onRekeyed(key, token);
            }} />
        ) : (
          <div style={column}>
            {faceMsg && <div class="note" role="status">{faceMsg}</div>}
            {faceConfirm ? (
              <button type="button" class="btn-quiet glass" onClick={confirmFace} disabled={faceBusy}>Confirmar Face ID</button>
            ) : faceReg ? (
              <>
                <div class="note">O app abre com o Face ID.</div>
                {faceAvail && <button type="button" class="btn-quiet glass" onClick={() => registerFace(true)} disabled={faceBusy}>Recadastrar Face ID</button>}
                <button type="button" class="btn-quiet glass" onClick={turnOffFace} disabled={faceBusy}>Desligar Face ID</button>
              </>
            ) : faceAvail ? (
              <button type="button" class="btn-quiet glass" onClick={() => registerFace(false)} disabled={faceBusy}>Usar Face ID para abrir</button>
            ) : null}
            {/* trocar o PIN reembrulha o registro do Face ID: não durante um cadastro ou uma remoção */}
            <button type="button" class="btn-quiet glass" disabled={faceBusy} onClick={() => { if (faceBusy) return; setFaceMsg(null); setChanging(true); }}>Trocar PIN</button>
          </div>
        )}
      </div>

      <h2>Versão</h2>
      <div class="card note tab-num">Versão {__APP_VERSION__} · {buildDate()}</div>
    </div>
  );
}

type Step = 'current' | 'new' | 'confirm' | 'face' | 'faceRetry' | 'working';

/** Trocar PIN: PIN atual → PIN novo duas vezes → (Face ID para continuar valendo) → recifra tudo de uma vez. */
function ChangePin({ db, faceReg, lockToken, onCancel, onDone }: {
  db: Db; faceReg: boolean; lockToken(): number; onCancel(): void;
  onDone(key: CryptoKey, faceKept: boolean, token: number): void | Promise<void>;
}) {
  const [step, setStep] = useState<Step>('current');
  const [error, setError] = useState<string | null>(null);
  const stepRef = useRef(step);
  stepRef.current = step;
  const newPin = useRef('');
  const faceRecord = useRef<FaceIdRecord | null>(null); // lido ao entrar na etapa do Face ID, antes do toque
  const running = useRef(false); // "Confirmar"/"Continuar sem Face ID" não rodam duas vezes
  const [faceBusy, setFaceBusy] = useState(false);
  const lockout = useLockout(db.name);

  const finish = async (prf: ArrayBuffer | undefined) => {
    const token = lockToken(); // se o app travar durante a recifragem, não reabre
    setStep('working');
    try {
      const { key } = await changePin(db, newPin.current, prf);
      newPin.current = '';
      await onDone(key, !!prf, token);
    } catch {
      newPin.current = '';
      setError('Não foi possível trocar o PIN. Nada foi alterado.');
      setStep('current');
    } finally {
      running.current = false;
      setFaceBusy(false);
    }
  };

  /** Toque em "Confirmar com Face ID"/"Tentar de novo": o get é o primeiro passo. */
  const confirmWithFace = () => {
    const rec = faceRecord.current;
    if (running.current) return;
    if (!rec) { setStep('faceRetry'); return; }
    running.current = true;
    setFaceBusy(true);
    faceIdPrfUsing(rec)
      .catch(() => null)
      .then((prf) => {
        if (prf) return finish(prf);
        running.current = false;
        setFaceBusy(false);
        setStep('faceRetry');
      });
  };
  const withoutFace = () => {
    if (running.current) return;
    running.current = true;
    setFaceBusy(true);
    void finish(undefined);
  };

  /** O 6º dígito chega aqui uma vez só; a entrada fica travada até terminar (inclui os ~1 s do PBKDF2). */
  const submit = async (typed: string) => {
    const st = stepRef.current;
    if (st === 'current') {
      let ok = false;
      try {
        const header = await readHeader(db);
        ok = !!header && !!(await unlock(typed, header));
      } catch {
        setError('Não deu para conferir o PIN. Tente de novo.');
        return;
      }
      if (ok) { lockout.reset(); setError(null); setStep('new'); return; }
      lockout.fail();
      setError('PIN incorreto');
    } else if (st === 'new') {
      newPin.current = typed;
      setError(null);
      setStep('confirm');
    } else if (st === 'confirm') {
      if (typed !== newPin.current) {
        newPin.current = '';
        setError('Os PINs não conferem');
        setStep('new');
      } else if (faceReg) {
        faceRecord.current = (await readFaceIdRecord(db.name).catch(() => undefined)) ?? null;
        if (faceRecord.current) setStep('face');
        else await finish(undefined);
      } else await finish(undefined);
    }
  };

  const waiting = lockout.waitMs > 0;
  const entering = step === 'current' || step === 'new' || step === 'confirm';
  const entry = usePinEntry({ blocked: waiting || !entering, onChange: () => setError(null), onComplete: submit });

  if (step === 'working') return <div class="note" role="status">Recifrando os dados…</div>;
  if (step === 'face' || step === 'faceRetry') {
    return (
      <div style={column}>
        <div class="note">
          {step === 'face' ? 'Para continuar abrindo com o Face ID, confirme com ele.' : 'Não deu certo com o Face ID.'}
        </div>
        <button type="button" class="btn-primary" onClick={confirmWithFace} disabled={faceBusy}>
          {step === 'face' ? 'Confirmar com Face ID' : 'Tentar de novo'}
        </button>
        <button type="button" class="btn-quiet" onClick={withoutFace} disabled={faceBusy}>Continuar sem Face ID</button>
      </div>
    );
  }
  const title = waiting ? 'Muitas tentativas'
    : error ?? (entry.busy && step === 'current' ? 'Conferindo…'
      : step === 'current' ? 'Digite o PIN atual' : step === 'new' ? 'Crie um PIN de 6 dígitos' : 'Digite o PIN novo de novo');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', alignItems: 'center', padding: '6px 0' }}>
      <div class={error || waiting ? 'alert' : ''} role="status" style={{ fontSize: '15px', fontWeight: 500 }}>{title}</div>
      {waiting && <div class="note">Tente de novo em {formatWait(lockout.waitMs)}</div>}
      {step !== 'current' && <div class="note" style={{ textAlign: 'center' }}>{PIN_WARNING}</div>}
      <PinDots count={entry.busy ? PIN_LENGTH : entry.count} />
      <PinPad onDigit={entry.digit} onDelete={entry.del} disabled={waiting || entry.busy} />
      <button type="button" class="btn-quiet" onClick={onCancel} disabled={entry.busy}>Cancelar</button>
    </div>
  );
}
