// Desenho da física da gota (splashPhysics) num SVG no palco de 300 × 630. Os atributos são escritos
// direto nos elementos a cada quadro, sem re-renderizar o Preact.
// Nada de filtro SVG (desfoque, sombra) em quem se mexe: o iPhone refazia o desfoque a cada quadro. Brilhos e sombras
// são gradientes radiais (já "desfocados" no desenho): a sombra da gota vai junto no transform dela; a da esfera e as
// luzes do mar só trocam posição e tamanho.
import {
  DESIGN_H, DESIGN_W, DROP_PATH, causticAt, dropLiquidPath, dropTransform, meniscusPath, neckPath, sphereRadii, surfaceY,
  wavePath, type SplashState,
} from './splashPhysics';

/** O palco da água e da gota; os atributos são escritos por `draw` a cada quadro. */
export function SplashSvg({ el }: { el: (name: string) => (e: Element | null) => void }) {
  const v = (n: string) => ({ 'stop-color': `var(--${n})` }) as Record<string, string>;
  return (
    <svg class="lk-svg" viewBox={`0 0 ${DESIGN_W} ${DESIGN_H}`} aria-hidden="true">
      <defs>
        <linearGradient id="lk-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style={v('lt')} /><stop offset=".1" style={v('lm')} /><stop offset="1" style={v('ld')} /></linearGradient>
        <linearGradient id="lk-deep" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style={v('lm')} /><stop offset="1" style={v('ld')} /></linearGradient>
        <linearGradient id="lk-dl" x1="0" y1="-52" x2="0" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" /><stop offset=".3" style={v('lt')} /><stop offset=".72" style={v('lm')} /><stop offset="1" style={v('ld')} /></linearGradient>
        <radialGradient id="lk-sph" cx=".4" cy=".34" r=".7"><stop offset="0" stop-color="#fff" /><stop offset=".18" style={v('lt')} /><stop offset=".6" style={v('lm')} /><stop offset="1" style={v('ld')} /></radialGradient>
        <radialGradient id="lk-pt" cx=".4" cy=".35" r=".7"><stop offset="0" stop-color="#fff" /><stop offset=".45" style={v('lt')} /><stop offset="1" style={v('lm')} /></radialGradient>
        <clipPath id="lk-dc"><path d={DROP_PATH} /></clipPath>
        <clipPath id="lk-sc"><path ref={el('clip')} /></clipPath>
        {/* luz do mar (antes: elipse branca com desfoque 8) e sombra violeta (antes: feDropShadow 12, opacidade .5) */}
        <radialGradient id="lk-cau"><stop offset="0" stop-color="#fff" /><stop offset=".45" stop-color="#fff" stop-opacity=".55" /><stop offset="1" stop-color="#fff" stop-opacity="0" /></radialGradient>
        <radialGradient id="lk-shg"><stop offset="0" stop-color="#8C7BFF" stop-opacity=".42" /><stop offset=".5" stop-color="#8C7BFF" stop-opacity=".2" /><stop offset="1" stop-color="#8C7BFF" stop-opacity="0" /></radialGradient>
      </defs>
      <g class="lk-fade" ref={el('seag')}>
        <path ref={el('l3')} fill="url(#lk-deep)" opacity=".28" />
        <path ref={el('l2')} fill="url(#lk-deep)" opacity=".5" />
      </g>
      <g class="lk-fade" ref={el('jet')}>
        <path ref={el('neck')} fill="url(#lk-sph)" />
        <g ref={el('sph')} style={{ display: 'none' }}>
          <ellipse ref={el('shade')} fill="url(#lk-shg)" />
          <ellipse ref={el('body')} fill="url(#lk-sph)" />
          <ellipse ref={el('hl')} fill="#fff" opacity=".28" />
          <ellipse ref={el('rim')} fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1" />
        </g>
      </g>
      <g class="lk-fade" ref={el('seaf')}>
        <path ref={el('l1')} fill="url(#lk-sea)" />
        <g clip-path="url(#lk-sc)">
          <g opacity=".5">
            <ellipse ref={el('c0')} rx="62" ry="26" fill="url(#lk-cau)" opacity=".35" />
            <ellipse ref={el('c1')} rx="48" ry="23" fill="url(#lk-cau)" opacity=".3" />
            <ellipse ref={el('c2')} rx="70" ry="25" fill="url(#lk-cau)" opacity=".25" />
          </g>
          <g ref={el('bub')} />
        </g>
        {/* a linha da superfície com um halo largo e fraco no lugar do desfoque */}
        <path ref={el('menGlow')} fill="none" style={{ stroke: 'var(--lt)' }} stroke-width="5" stroke-linecap="round" opacity=".22" />
        <path ref={el('men')} fill="none" style={{ stroke: 'var(--lt)' }} stroke-width="1.6" opacity=".75" />
        <g ref={el('rings')} />
      </g>
      <g ref={el('drop')}>
        <ellipse ref={el('dshade')} cx="0" cy="2" rx="42" ry="58" fill="url(#lk-shg)" />
        <g>
          <path d={DROP_PATH} fill="rgba(255,255,255,.07)" />
          <g clip-path="url(#lk-dc)"><path ref={el('dliq')} fill="url(#lk-dl)" /></g>
          <ellipse cx="-9" cy="-2" rx="5" ry="9" fill="#fff" opacity=".42" transform="rotate(18 -9 -2)" />
          <path d={DROP_PATH} fill="none" stroke="rgba(255,255,255,.5)" stroke-width="1.2" />
        </g>
      </g>
      <g ref={el('parts')} />
    </svg>
  );
}

const f1 = (n: number) => n.toFixed(1);
const set = (e: Element | null | undefined, attrs: Record<string, string | number>) => {
  if (e) for (const k in attrs) e.setAttribute(k, String(attrs[k]));
};
const opacity = (e: Element | null | undefined, v: number) => {
  if (e) (e as SVGElement).style.opacity = String(v);
};

/** Desenha o estado da física no SVG (atributos e uns poucos elementos gerados só com números). */
export function drawSplash(s: SplashState, e: Record<string, Element | null>): void {
  const seaOn = s.sea.L < 700;
  opacity(e.seag, s.faded || !seaOn ? 0 : 1);
  opacity(e.seaf, s.faded || !seaOn ? 0 : 1);
  if (seaOn) {
    const top = wavePath(s, 0, 1, 1);
    set(e.l1, { d: top });
    set(e.clip, { d: top });
    set(e.l2, { d: wavePath(s, -9, 2.6, 0.8) });
    set(e.l3, { d: wavePath(s, -20, 4.1, 0.6) });
    const men = meniscusPath(s);
    set(e.men, { d: men });
    set(e.menGlow, { d: men });
    for (let k = 0; k < 3; k++) {
      const c = causticAt(s, k);
      set(e[`c${k}`], { cx: f1(c.cx), cy: f1(c.cy) });
    }
  }

  opacity(e.drop, s.drop.on ? 1 : 0);
  if (s.drop.on) {
    set(e.drop, { transform: dropTransform(s) });
    set(e.dliq, { d: dropLiquidPath(s) });
    // a sombra vinha do líquido da gota (feDropShadow dy 10, desfoque 12): gota vazia, sombra fraca, mais baixa e menor.
    // cy/ry ajustados comparando os dois desenhos no mesmo quadro (compare-drop-shadow.js): metade da diferença de antes.
    opacity(e.dshade, 0.25 + 0.75 * s.fillShow);
    set(e.dshade, { cy: f1(14 - 12 * s.fillShow), ry: f1(46 + 12 * s.fillShow) });
  }

  opacity(e.jet, s.swapped ? 0 : 1); // aos 0,62 s a bolha real da tela Hoje assume o lugar da esfera
  set(e.neck, { d: s.neck ? neckPath(s.neck) : '' });
  const sp = s.sphere;
  if (e.sph) (e.sph as SVGElement).style.display = sp ? '' : 'none';
  if (sp) {
    const { rx, ry } = sphereRadii(sp);
    const shape = { cx: 150, cy: f1(sp.y), rx: f1(rx), ry: f1(ry) };
    set(e.body, shape);
    set(e.rim, shape);
    // sombra violeta: um pouco abaixo e maior que a esfera, como o feDropShadow (dy 10, desfoque 12) fazia
    set(e.shade, { cx: 150, cy: f1(sp.y + 10), rx: f1(rx + 26), ry: f1(ry + 26) });
    const hx = f1(150 - rx * 0.36), hy = f1(sp.y - ry * 0.5);
    set(e.hl, { cx: hx, cy: hy, rx: f1(rx * 0.36), ry: f1(ry * 0.17), transform: `rotate(-28 ${hx} ${hy})` });
  }

  if (e.bub) {
    e.bub.innerHTML = s.bubbles
      .map((b) => `<circle cx="${f1(b.x)}" cy="${f1(b.y)}" r="${f1(b.r)}" fill="rgba(255,255,255,.18)" stroke="rgba(255,255,255,.55)" stroke-width=".7"/>`)
      .join('');
  }
  if (e.rings) {
    e.rings.innerHTML =
      s.rings.map((r) => {
        const tt = s.clock - r.t0;
        if (tt < 0) return '';
        const rx = 6 + r.sp * tt;
        return `<ellipse cx="150" cy="${f1(surfaceY(s, 150 + rx))}" rx="${f1(rx)}" ry="${f1(rx * 0.16)}" fill="none" stroke="rgba(255,255,255,${(r.a * Math.exp(-tt * 2.2)).toFixed(2)})" stroke-width="1.2"/>`;
      }).join('') +
      s.pops.map((p) => {
        const r = p.r + (1 - p.life) * 8;
        return `<ellipse cx="${f1(p.x)}" cy="${f1(p.y)}" rx="${f1(r)}" ry="${f1(r * 0.3)}" fill="none" stroke="rgba(255,255,255,${(p.life * 0.7).toFixed(2)})" stroke-width=".8"/>`;
      }).join('');
  }
  if (e.parts) {
    e.parts.innerHTML = s.parts.map((p) => {
      const v = Math.hypot(p.vx, p.vy), ang = (Math.atan2(p.vy, p.vx) * 180) / Math.PI, st = 1 + Math.min(1.2, v / 600);
      return `<ellipse cx="${f1(p.x)}" cy="${f1(p.y)}" rx="${(p.r * st).toFixed(2)}" ry="${(p.r / Math.sqrt(st)).toFixed(2)}" transform="rotate(${ang.toFixed(0)} ${f1(p.x)} ${f1(p.y)})" fill="url(#lk-pt)"/>`;
    }).join('');
  }
}
