// "Hoje" no fuso America/Sao_Paulo, o mesmo dos lançamentos (Global Constraints), não no do aparelho.
import { useEffect, useState } from 'preact/hooks';

const ZONE = 'America/Sao_Paulo';
const FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function parts(now: Date): Record<string, string> {
  const o: Record<string, string> = {};
  for (const p of FMT.formatToParts(now)) o[p.type] = p.value;
  return o;
}

/** "AAAA-MM-DD" em São Paulo. */
export function dayInSaoPaulo(now: Date): string {
  const p = parts(now);
  return `${p.year}-${p.month}-${p.day}`;
}

/** "AAAA-MM-DDTHH:mm" em São Paulo: o formato dos lançamentos. */
export function nowInSaoPaulo(now: Date): string {
  const p = parts(now);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Milissegundos até a próxima meia-noite de São Paulo, mais meio segundo de folga. */
export function msToNextDayInSaoPaulo(now: Date): number {
  const p = parts(now);
  const sec = Number(p.hour) * 3600 + Number(p.minute) * 60 + Number(p.second);
  return (86400 - sec) * 1000 - now.getMilliseconds() + 500;
}

/** Dia de hoje em São Paulo; vira à meia-noite de lá com o app aberto e é conferido ao voltar ao primeiro plano. */
export function useToday(): string {
  const [today, setToday] = useState(() => dayInSaoPaulo(new Date()));
  useEffect(() => {
    const refresh = () => setToday(dayInSaoPaulo(new Date()));
    const timer = setTimeout(refresh, msToNextDayInSaoPaulo(new Date()));
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [today]);
  return today;
}
