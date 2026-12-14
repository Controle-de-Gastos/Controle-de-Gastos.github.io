import { useEffect } from 'preact/hooks';
import { PIN_LENGTH } from './pinEntry';

export { PIN_LENGTH };
export const PIN_WARNING = 'Se esquecer o PIN, os dados deste aparelho não podem ser recuperados. Faça backups.';

export function PinDots({ count }: { count: number }) {
  return (
    <div class="pin-dots" aria-label={`${count} de ${PIN_LENGTH} dígitos`}>
      {Array.from({ length: PIN_LENGTH }, (_, i) => <i key={i} class={i < count ? 'on' : ''} />)}
    </div>
  );
}

interface PadProps {
  onDigit(d: string): void;
  onDelete(): void;
  /** Tecla de baixo à esquerda (ex.: "Face ID"); vazia se ausente. */
  left?: { label: string; onPress(): void };
  /** Desliga dígitos e Apagar; a tecla da esquerda (Face ID) continua valendo. */
  disabled?: boolean;
}

/** Teclado numérico do PIN; também aceita o teclado físico (dígitos e Backspace). */
export function PinPad({ onDigit, onDelete, left, disabled }: PadProps) {
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) onDigit(e.key);
      else if (e.key === 'Backspace') onDelete();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onDigit, onDelete, disabled]);

  const digit = (d: string) => (
    <button type="button" class="key glass" key={d} disabled={disabled} onClick={() => onDigit(d)}>{d}</button>
  );
  return (
    <div class="pin-pad">
      {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(digit)}
      {left ? <button type="button" class="key tx" onClick={left.onPress}>{left.label}</button> : <span />}
      {digit('0')}
      <button type="button" class="key tx" disabled={disabled} onClick={onDelete}>Apagar</button>
    </div>
  );
}
