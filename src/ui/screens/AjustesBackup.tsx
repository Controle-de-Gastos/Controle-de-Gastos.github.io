// Ajustes › Backup: exportar em dois toques — "Preparar backup" monta `backup-gastos-AAAA-MM-DD.json` (cifrado, dia de
// São Paulo) e "Compartilhar backup" abre a folha do iPhone direto no toque (o gesto não se perde na cifra). A data do
// lembrete da Hoje só é guardada se o arquivo foi mesmo compartilhado ou baixado (no navegador comum: com o app na tela
// de início o download não funciona, e o app diz isso em vez de fingir). Senha do backup opcional (mínimo 12 caracteres,
// nunca guardada, sem recuperação): com ela o arquivo não abre testando PINs. Importar lê o cabeçalho e pede a senha
// (campo de texto) ou o PIN DAQUELE backup, com a mesma espera depois de erros do bloqueio (contada à parte, falha
// fechada; PIN e senha errados contam juntos), e troca todos os dados deste aparelho pelos do arquivo.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Db } from '../../data/db';
import { backupExportedAt, backupProtection, exportBackup, importBackup, recordBackup } from '../../data/backup';
import { formatWait } from '../../data/lockout';
import { PinDots, PinPad, PIN_LENGTH } from '../PinPad';
import { useLockout, usePinEntry } from '../pinEntry';
import { dayInSaoPaulo } from '../today';
import { backupFileName } from '../ajustesView';
import { brDate } from '../fmt';
import { backupCounts, backupFile, backupFileError, isStandalone, passphraseError, restoreWithSecret, shareBackup, type ShareNav } from '../backupRestore';
import { useBusy } from '../busy';

interface Props {
  db: Db;
  lastBackup?: string;
  /** O backup foi baixado (ou restaurado) no dia dado. */
  onSaved(day: string): void;
  /** Os dados foram trocados pelos do backup: recarregar tudo. */
  onRestored(): Promise<void>;
}

/** Espera de PIN errado dos backups: separada da do bloqueio do app, mas do mesmo jeito (por cofre, até 1 h). */
export const backupLockoutKey = (dbName: string) => `${dbName}:backup`;


function download(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Campo de senha do backup: nada de sugestão, correção ou preenchimento automático (a senha nunca é guardada). */
function SecretInput({ label, value, shown, onInput, onEnter, disabled }: { label: string; value: string; shown: boolean; onInput(v: string): void; onEnter?(): void; disabled?: boolean }) {
  return (
    <label class="ce-field">
      <span>{label}</span>
      <input
        type={(shown ? 'text' : 'password') as 'text' /* os tipos do Preact separam text de password */} value={value} disabled={disabled}
        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck={false}
        onInput={(e) => onInput(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } }}
      />
    </label>
  );
}

type Step =
  | { k: 'idle'; msg?: string; err?: string }
  | { k: 'confirm'; json: string; day: string }
  | { k: 'pin'; json: string; day: string }
  | { k: 'passphrase'; json: string; day: string }
  | { k: 'working' };

export function AjustesBackup({ db, lastBackup, onSaved, onRestored }: Props) {
  const [step, setStep] = useState<Step>({ k: 'idle' });
  useBusy(step.k !== 'idle'); // restaurando um backup: o aviso de versão nova espera
  const [exporting, setExporting] = useState<{ k: 'preparing'; protecting: boolean } | { k: 'ready'; file: File; day: string; protected: boolean } | { k: 'sharing' } | null>(null);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [checking, setChecking] = useState(false); // senha do backup sendo conferida
  const [exportErr, setExportErr] = useState<string | null>(null); // mostrado junto do campo da senha
  /** A senha só vive no estado da tela enquanto é digitada e usada. */
  const clearPass = () => { setPass(''); setPass2(''); setShowPass(false); };
  useBusy(exporting !== null); // preparando/compartilhando: o aviso de versão nova espera
  const [pinErr, setPinErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const lockout = useLockout(backupLockoutKey(db.name));
  const stepRef = useRef(step);
  stepRef.current = step;

  /** Primeiro toque: decifra e cifra de novo o que for preciso e monta o arquivo (sem compartilhar ainda). */
  const prepare = async () => {
    const bad = passphraseError(pass, pass2);
    setStep({ k: 'idle' });
    setExportErr(bad);
    if (bad) return;
    const protecting = pass !== '';
    setExporting({ k: 'preparing', protecting });
    try {
      const json = await exportBackup(db, protecting ? pass : undefined);
      const day = dayInSaoPaulo(new Date());
      if (!alive.current) return;
      clearPass(); // a senha não fica na tela depois de usada
      setExporting({ k: 'ready', file: backupFile(json, backupFileName(day)), day, protected: protecting });
    } catch {
      if (alive.current) { clearPass(); setExporting(null); setExportErr('Não deu para gerar o backup. Tente de novo.'); }
    }
  };

  /** Segundo toque: a folha de compartilhar é a primeira coisa (o iPhone exige o gesto). A data só conta se deu certo. */
  const share = () => {
    if (exporting?.k !== 'ready') return;
    const { file, day, protected: prot } = exporting;
    const how = shareBackup(file, (globalThis as { navigator?: ShareNav }).navigator, isStandalone(), download);
    setExporting({ k: 'sharing' });
    void how.then(async (o) => {
      if (!backupCounts(o)) {
        if (!alive.current) return;
        setExporting(o === 'cancelled' ? { k: 'ready', file, day, protected: prot } : null);
        setStep({ k: 'idle', ...(o === 'cancelled'
          ? { msg: 'Compartilhamento cancelado: o backup ainda não foi salvo.' }
          : { err: o === 'unsupported'
            ? 'Este iPhone não abriu a folha de compartilhar, e com o app na tela de início o arquivo não pode ser baixado. Nada foi salvo. Tente abrir o app no Safari e exportar de lá.'
            : 'Não deu para compartilhar o backup. Nada foi salvo; tente de novo.' }) });
        return;
      }
      try {
        await recordBackup(db, day);
        onSaved(day);
      } catch { /* a data do lembrete não é essencial */ }
      if (!alive.current) return;
      setExporting(null);
      setStep({ k: 'idle', msg: `Backup ${file.name} ${o === 'shared' ? 'compartilhado' : 'baixado'}. Guarde o arquivo fora do iPhone (Arquivos, iCloud, computador).` });
    });
  };

  const onFile = async (e: Event) => {
    const el = e.currentTarget as HTMLInputElement;
    const f = el.files?.[0];
    el.value = '';
    if (!f) return;
    setExportErr(null);
    try {
      const json = await f.text();
      const bad = backupFileError(json); // ilegível, cortado ou de outro app: nem pede o PIN
      if (bad) { setStep({ k: 'idle', err: `${bad}. Nada foi alterado.` }); return; }
      setStep({ k: 'confirm', json, day: dayInSaoPaulo(new Date(backupExportedAt(json)!)) });
    } catch {
      setStep({ k: 'idle', err: 'Não deu para ler o arquivo.' });
    }
  };

  /** O 6º dígito (ou "Abrir backup") chega aqui uma vez; PIN ou senha errados contam na espera, outros erros não. */
  const submit = async (secret: string) => {
    const st = stepRef.current;
    if (st.k !== 'pin' && st.k !== 'passphrase') return;
    const r = await restoreWithSecret(secret, {
      waitMs: lockout.refresh, fail: lockout.fail, reset: lockout.reset, // a espera é relida na hora: vale a de outra aba
      restore: (p) => importBackup(db, st.json, p),
    });
    if (r.k === 'locked') return;
    if (r.k === 'wrong') { setPinErr(st.k === 'pin' ? 'PIN incorreto' : 'Senha do backup incorreta.'); return; }
    if (r.k === 'error') { setStep({ k: 'idle', err: r.message }); return; }
    setStep({ k: 'working' });
    try {
      await recordBackup(db, st.day);
      onSaved(st.day);
    } catch { /* a data do lembrete não é essencial */ }
    try {
      await onRestored();
    } catch {
      // os dados já foram trocados no banco; só a tela não releu
      if (alive.current) setStep({ k: 'idle', err: 'Os dados foram restaurados, mas não deu para mostrá-los. Feche e abra o app.' });
      return;
    }
    if (alive.current) setStep({ k: 'idle', msg: `Dados do backup de ${brDate(st.day)} restaurados. O PIN para abrir o app continua o mesmo.` });
  };

  const waiting = lockout.waitMs > 0;
  const entry = usePinEntry({ blocked: waiting || step.k !== 'pin', onChange: () => setPinErr(null), onComplete: submit });

  /** Confere a senha do backup (≈ 1–3 s de derivação, fora da linha principal); errada: limpa o campo. */
  const submitPass = async () => {
    if (checking || waiting || pass === '') return;
    setChecking(true);
    try {
      await submit(pass);
    } finally {
      if (alive.current) { setChecking(false); setPass(''); } // errada: digita de novo
    }
  };

  if (step.k === 'working') return <div class="card note" role="status">Restaurando…</div>;
  if (step.k === 'confirm') {
    return (
      <div class="card aj-col">
        <p><b>Backup de {brDate(step.day)}.</b> Restaurar troca <b>todos</b> os dados deste aparelho (lançamentos, regras e ajustes) pelos do arquivo. Os dados de agora somem.</p>
        <div class="aj-row-btns">
          <button type="button" class="btn-quiet glass" onClick={() => setStep({ k: 'idle' })}>Cancelar</button>
          <button type="button" class="btn-primary" onClick={() => {
            setPinErr(null); clearPass();
            setStep({ k: backupProtection(step.json) === 'passphrase' ? 'passphrase' : 'pin', json: step.json, day: step.day });
          }}>Continuar</button>
        </div>
      </div>
    );
  }
  if (step.k === 'pin') {
    const title = waiting ? 'Muitas tentativas' : pinErr ?? (entry.busy ? 'Conferindo…' : 'Digite o PIN deste backup');
    return (
      <div class="card aj-pin">
        <div class={pinErr || waiting ? 'alert' : ''} role="status" style={{ fontSize: '15px', fontWeight: 500 }}>{title}</div>
        {waiting && <div class="note">Tente de novo em {formatWait(lockout.waitMs)}</div>}
        <div class="note">O PIN que abria o app quando o backup foi feito.</div>
        <PinDots count={entry.busy ? PIN_LENGTH : entry.count} />
        <PinPad onDigit={entry.digit} onDelete={entry.del} disabled={waiting || entry.busy} />
        <button type="button" class="btn-quiet" disabled={entry.busy} onClick={() => setStep({ k: 'idle' })}>Cancelar</button>
      </div>
    );
  }
  if (step.k === 'passphrase') {
    const title = waiting ? 'Muitas tentativas' : pinErr ?? (checking ? 'Conferindo…' : 'Digite a senha deste backup');
    return (
      <div class="card aj-col">
        <div class={pinErr || waiting ? 'alert' : ''} role="status" style={{ fontSize: '15px', fontWeight: 500 }}>{title}</div>
        {waiting && <div class="note">Tente de novo em {formatWait(lockout.waitMs)}</div>}
        <p class="note">Este backup foi protegido com uma senha do backup (não é o PIN).</p>
        <SecretInput label="Senha do backup" value={pass} shown={showPass} disabled={checking || waiting} onEnter={submitPass}
          onInput={(v) => { setPass(v); setPinErr(null); }} />
        <button type="button" class="btn-quiet" aria-pressed={showPass} onClick={() => setShowPass(!showPass)}>{showPass ? 'Ocultar senha' : 'Mostrar senha'}</button>
        <div class="aj-row-btns">
          <button type="button" class="btn-quiet glass" disabled={checking} onClick={() => { clearPass(); setStep({ k: 'idle' }); }}>Cancelar</button>
          <button type="button" class="btn-primary" disabled={checking || waiting || pass === ''} onClick={submitPass}>{checking ? 'Conferindo…' : 'Abrir backup'}</button>
        </div>
      </div>
    );
  }
  return (
    <>
      <div class="card aj-col">
        <p>O arquivo sai cifrado: sem o PIN (ou a senha do backup, se você puser uma), ninguém lê. Guarde-o fora do iPhone.</p>
        <p class="note">{lastBackup ? `Último backup: ${brDate(lastBackup)}.` : 'Você ainda não fez backup.'}</p>
        {exporting?.k === 'ready' || exporting?.k === 'sharing' ? (
          <>
            <p class="note">Arquivo pronto: {exporting.k === 'ready' ? `${exporting.file.name}${exporting.protected ? ', protegido com a senha do backup' : ''}` : '…'}</p>
            <button type="button" class="btn-primary" disabled={exporting.k === 'sharing'} onClick={share}>{exporting.k === 'sharing' ? 'Compartilhando…' : 'Compartilhar backup'}</button>
            <button type="button" class="btn-quiet" disabled={exporting.k === 'sharing'} onClick={() => setExporting(null)}>Cancelar</button>
          </>
        ) : (
          <>
            <SecretInput label="Senha do backup (opcional, mínimo 12 caracteres)" value={pass} shown={showPass} disabled={exporting !== null}
              onInput={(v) => { setPass(v); setExportErr(null); if (!v) setPass2(''); }} />
            {pass !== '' && <SecretInput label="Repita a senha" value={pass2} shown={showPass} disabled={exporting !== null}
              onInput={(v) => { setPass2(v); setExportErr(null); }} onEnter={prepare} />}
            {exportErr && <p class="alert" role="alert">{exportErr}</p>}
            <button type="button" class="btn-quiet" aria-pressed={showPass} disabled={exporting !== null} onClick={() => setShowPass(!showPass)}>{showPass ? 'Ocultar senha' : 'Mostrar senha'}</button>
            <p class="note">Com uma senha longa, quem pegar o arquivo não consegue abrir testando PINs. Sem ela, o arquivo é protegido só pelo PIN.</p>
            <p class="note">Se esquecer essa senha, o backup não abre.</p>
            <button type="button" class="btn-primary" disabled={exporting !== null} onClick={prepare}>
              {exporting?.k === 'preparing' ? (exporting.protecting ? 'Protegendo…' : 'Preparando…') : 'Preparar backup'}
            </button>
          </>
        )}
      </div>
      <h2>Restaurar</h2>
      <div class="card aj-col">
        <p>Escolha um arquivo <b>backup-gastos-….json</b>. O app pede o PIN ou a senha daquele backup.</p>
        <button type="button" class="btn-quiet glass" onClick={() => input.current?.click()}>Importar backup</button>
      </div>
      {step.msg && <p class="note aj-msg" role="status">{step.msg}</p>}
      {step.err && <p class="alert aj-msg" role="alert">{step.err}</p>}
      <input ref={input} type="file" accept="application/json,.json" hidden onChange={onFile} />
    </>
  );
}
