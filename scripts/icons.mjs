// Gera os PNGs de public/icons/ a partir de public/icons/icon.svg (a bolha verde sobre #090D22).
// Uso: node scripts/icons.mjs (depois de mudar o SVG; os PNGs gerados são versionados).
//   icon-192.png, icon-512.png       manifest, purpose "any"
//   icon-maskable-512.png            manifest, purpose "maskable": a bolha encolhida para a zona segura (círculo de 80%)
//   apple-touch-icon.png (180)       iOS (Adicionar à Tela de Início); o iOS arredonda os cantos sozinho
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const DIR = fileURLToPath(new URL('../public/icons/', import.meta.url));
const svg = readFileSync(`${DIR}icon.svg`, 'utf8');

const BG = '<rect width="512" height="512" fill="url(#bg)"/>';
if (!svg.includes(BG)) throw new Error(`icon.svg: fundo esperado (${BG}) não encontrado`);

/** O mesmo desenho, encolhido no centro, com o fundo em tela cheia (para o recorte do Android não comer a bolha). */
function shrunk(scale) {
  const off = (512 * (1 - scale)) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${BG}`
    + `<g transform="translate(${off} ${off}) scale(${scale})">${svg.replace(BG, '')}</g></svg>`;
}

function render(source, size, file) {
  const png = new Resvg(source, { fitTo: { mode: 'width', value: size }, background: '#090D22' }).render().asPng();
  writeFileSync(`${DIR}${file}`, png);
  console.log(`${file}: ${size}×${size}, ${png.length} bytes`);
}

render(svg, 192, 'icon-192.png');
render(svg, 512, 'icon-512.png');
render(shrunk(0.8), 512, 'icon-maskable-512.png');
render(svg, 180, 'apple-touch-icon.png');
