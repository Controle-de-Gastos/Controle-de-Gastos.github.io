// Bolha do dia (maquete noite-v4c.html): o líquido de orbPhysics desenhado num SVG 220 × 220, com recorte,
// gradientes na cor do ritmo (variáveis --lt/--lm/--ld da paleta), profundidade, reflexo e aro.
// Reage a toque (onda + bolhinhas), à inclinação do iPhone e a mudanças do nível (desce balançando).
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { createLiquid, type Liquid } from './orbPhysics';
import { askMotionPermissionOnce, tiltFromGamma, useReducedMotion } from './motion';
import { glowScale } from './orbText';

const FRAME_MS = 1000 / 60;
const ENTER_ABOVE = 0.08; // na troca do bloqueio, o nível começa um pouco acima e assenta balançando
let uid = 0;

interface Props {
  /** Restante do ciclo, 0…1. */
  fraction: number;
  /** Visível e animando. Até a primeira vez, o líquido nem é criado. */
  active: boolean;
  /** Ao ficar ativa pela primeira vez, entra pela transição do bloqueio (nível acima, assentando). */
  enter?: boolean;
  label: string;
  /** Muda a cada gasto registrado: o líquido balança de lado (também com reduzir movimento: é reação). */
  splash?: number;
  children?: ComponentChildren;
}

/** Balanço lateral: um lado desce e o outro sobe (como na maquete ao registrar um gasto). */
function slosh(l: Liquid, k: number) {
  l.splash(48, 5.5 * k, 50);
  l.splash(172, -5.5 * k, 50);
}

export function Orb({ fraction, active, enter = false, label, splash = 0, children }: Props) {
  const reduce = useReducedMotion();
  const ids = useRef<string | null>(null);
  if (!ids.current) ids.current = `orb${uid++}`;
  const id = ids.current;
  const liq = useRef<Liquid | null>(null);
  const shown = useRef<number | null>(null); // fração já aplicada
  const splashed = useRef(splash); // último gasto já balançado
  const svg = useRef<SVGSVGElement | null>(null);
  const el = useRef<Record<'front' | 'back' | 'men' | 'bubs', SVGElement | null>>({ front: null, back: null, men: null, bubs: null });
  const raf = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;

  /** Laço: passos fixos de 60 Hz (as constantes são por quadro), desenho direto nos atributos. Para quando o
   *  líquido fica parado (só com reduzir movimento) e volta no próximo toque, mudança de nível ou inclinação. */
  const kick = () => {
    if (raf.current || !activeRef.current || !liq.current) return;
    let last = performance.now(), acc = 0, still = 0;
    const frame = (now: number) => {
      const l = liq.current;
      if (!l || !activeRef.current) { raf.current = 0; return; }
      acc = Math.min(acc + (now - last), FRAME_MS * 4);
      last = now;
      while (acc >= FRAME_MS) {
        l.step(FRAME_MS, now / 1000);
        acc -= FRAME_MS;
      }
      draw(l);
      still = l.resting() ? still + 1 : 0;
      if (still > 10) { raf.current = 0; return; }
      raf.current = requestAnimationFrame(frame);
    };
    raf.current = requestAnimationFrame(frame);
  };
  const draw = (l: Liquid) => {
    const p = l.paths(), e = el.current;
    e.front?.setAttribute('d', p.front);
    e.back?.setAttribute('d', p.back);
    e.men?.setAttribute('d', p.meniscus);
    if (e.bubs) {
      e.bubs.innerHTML =
        l.bubbles().map((b) => `<circle cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" r="${b.r.toFixed(2)}" fill-opacity=".5"/>`).join('') +
        l.pops().map((q) =>
          `<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="${(q.r + (1 - q.life) * 5).toFixed(2)}" fill="none" stroke="#fff" stroke-opacity="${(q.life * 0.6).toFixed(2)}" stroke-width=".8"/>`,
        ).join('');
    }
  };

  // Cria o líquido na primeira vez que fica ativa; depois, cada mudança de nível desce/sobe balançando.
  useEffect(() => {
    if (!active) return;
    if (!liq.current) {
      liq.current = createLiquid({ level: enter ? Math.min(1, fraction + ENTER_ABOVE) : fraction });
      liq.current.reducedMotion = reduce;
      liq.current.setLevel(fraction);
      if (enter) slosh(liq.current, 0.6);
      shown.current = fraction;
      draw(liq.current);
    } else if (shown.current !== fraction) {
      liq.current.setLevel(fraction);
      slosh(liq.current, 1);
      shown.current = fraction;
    } else if (splashed.current !== splash) {
      slosh(liq.current, 1); // gasto que não mexe no nível (ex.: fora do orçamento) também balança
    }
    splashed.current = splash;
    kick();
  }, [active, fraction, splash]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!liq.current) return;
    liq.current.reducedMotion = reduce;
    if (reduce) liq.current.setTilt(0); // sem giroscópio com reduzir movimento
    kick();
  }, [reduce]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { cancelAnimationFrame(raf.current); raf.current = 0; }, []);

  // Giroscópio: inclina a superfície (a permissão do iOS é pedida no primeiro toque). Desligado com reduzir movimento.
  useEffect(() => {
    if (!active || reduce) return;
    const on = (e: DeviceOrientationEvent) => {
      if (e.gamma == null || !liq.current) return;
      liq.current.setTilt(tiltFromGamma(e.gamma));
      kick();
    };
    addEventListener('deviceorientation', on);
    return () => removeEventListener('deviceorientation', on);
  }, [active, reduce]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerDown = (e: PointerEvent) => {
    const l = liq.current, r = svg.current?.getBoundingClientRect();
    if (!l || !r || r.width === 0) return;
    const x = ((e.clientX - r.left) / r.width) * 220;
    l.splash(x, -7, 16);
    l.burst(x);
    kick();
  };

  const ref = (k: keyof typeof el.current) => (n: SVGElement | null) => { el.current[k] = n; };
  return (
    <div class="orb" style={{ '--glow-s': glowScale(fraction).toFixed(3) }} onPointerDown={onPointerDown} onClick={askMotionPermissionOnce}>
      <svg ref={svg} viewBox="0 0 220 220" role="img" aria-label={label}>
        <defs>
          <clipPath id={`${id}c`}><circle cx="110" cy="110" r="100" /></clipPath>
          <linearGradient id={`${id}l`} x1="0" y1="0" x2="0" y2="1" gradientUnits="userSpaceOnUse" gradientTransform="scale(220)">
            <stop class="lt" offset="0" /><stop class="lm" offset=".45" /><stop class="ld" offset="1" />
          </linearGradient>
          <radialGradient id={`${id}d`} cx=".5" cy=".45" r=".55"><stop offset=".62" stop-color="#000" stop-opacity="0" /><stop offset="1" stop-color="#000" stop-opacity=".42" /></radialGradient>
          <radialGradient id={`${id}s`} cx=".3" cy=".22" r=".32"><stop offset="0" stop-color="#fff" stop-opacity=".75" /><stop offset=".5" stop-color="#fff" stop-opacity=".12" /><stop offset="1" stop-color="#fff" stop-opacity="0" /></radialGradient>
          <linearGradient id={`${id}r`} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".55" /><stop offset=".45" stop-color="#fff" stop-opacity=".05" /><stop offset="1" stop-color="#fff" stop-opacity=".35" /></linearGradient>
        </defs>
        <circle cx="110" cy="110" r="100" fill="rgba(255,255,255,.045)" />
        <g clip-path={`url(#${id}c)`}>
          <path ref={ref('back')} class="orb-back" />
          <path ref={ref('front')} fill={`url(#${id}l)`} />
          <path ref={ref('men')} fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="1.6" stroke-linecap="round" />
          <g ref={ref('bubs')} fill="#fff" />
          <circle cx="110" cy="110" r="100" fill={`url(#${id}d)`} />
        </g>
        <ellipse cx="76" cy="56" rx="38" ry="24" fill={`url(#${id}s)`} transform="rotate(-28 76 56)" />
        <path d="M168 150 A 70 70 0 0 1 132 182" fill="none" stroke="#fff" stroke-opacity=".28" stroke-width="3" stroke-linecap="round" />
        <circle cx="110" cy="110" r="100" fill="none" stroke={`url(#${id}r)`} stroke-width="1.4" />
      </svg>
      {children}
    </div>
  );
}
