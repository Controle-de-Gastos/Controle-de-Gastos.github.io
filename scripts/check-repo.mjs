// Conferência antes do push (npm run check:repo; também roda no workflow de publicação).
// Falha se o índice do git (`git ls-files`: versionados e preparados para o commit) tiver planilha/extrato, PDF, imagem
// ou backup-*.json fora de tests/fixtures/ (só .png/.svg em public/icons/ podem), ou algum arquivo cujo nome ou
// conteúdo tenha um termo da lista local amostras-privadas/.denylist (fora do git; um termo por linha, # comenta).
// O conteúdo vem do índice (o que vai no commit), não da cópia de trabalho; dentro de .xlsx/.xlsm o texto das partes XML
// (células em sharedStrings, nomes de aba, autor em docProps…) também é conferido. Comparação sem caixa e sem acentos,
// e o termo vale como palavra: não pode ter letra nem número colado antes ou depois (um pedaço de um hash base64 no
// package-lock.json não é um nome).
// Sem a lista, essa parte é pulada. A saída nunca mostra os termos, só o arquivo e o número da linha do termo.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';

const DENYLIST = 'amostras-privadas/.denylist';
const SHEET = /\.(xlsx|xlsm|xls|ods|csv)$/i;
const ZIPPED_SHEET = /\.(xlsx|xlsm)$/i;
const PDF = /\.pdf$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|svg|ico)$/i;
const ICON = /^public\/icons\/[^/]+\.(png|svg)$/i;
const BACKUP = /(^|\/)backup-[^/]*\.json$/i;

/** O que não pode estar no git, por arquivo (caminho com "/"). */
function kindProblem(path) {
  if (path.startsWith('tests/fixtures/')) return null;
  if (IMAGE.test(path)) return ICON.test(path) ? null : 'imagem';
  if (SHEET.test(path)) return 'planilha/extrato';
  if (PDF.test(path)) return 'PDF';
  if (BACKUP.test(path)) return 'backup';
  return null;
}

/** Sem caixa e sem acentos ("João" e "JOAO" são o mesmo termo). */
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** O termo sem letra nem número colado dos dois lados (o texto já vem sem caixa e sem acentos). */
const wordRe = (term) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, 'u');

function readDenylist() {
  if (!existsSync(DENYLIST)) return null;
  return readFileSync(DENYLIST, 'utf8')
    .split(/\r?\n/)
    .map((line, i) => ({ term: fold(line.trim()), line: i + 1 }))
    .filter((t) => t.term && !t.term.startsWith('#'))
    .map((t) => ({ ...t, re: wordRe(t.term) }));
}

const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENTITIES[e] ?? m);

/** Texto a conferir de um arquivo: o próprio conteúdo; num .xlsx, cada parte XML crua e só com o texto (trechos de uma
 *  célula com formatação mista vêm em pedaços <r><t>…</t></r> e são juntados). */
function searchableText(path, bytes) {
  const raw = bytes.toString('utf8');
  if (!ZIPPED_SHEET.test(path)) return raw;
  let parts;
  try {
    parts = unzipSync(new Uint8Array(bytes));
  } catch {
    return raw; // não é zip: confere como veio
  }
  return Object.values(parts).map((u8) => {
    const xml = Buffer.from(u8).toString('utf8');
    const text = xml.replace(/<\/(si|c|row|p)>/g, ' ').replace(/<[^>]*>/g, '');
    return `${decodeXml(xml)}\n${decodeXml(text)}`;
  }).join('\n');
}

/** Conteúdo dos blobs do índice, de uma vez (git cat-file --batch). */
function indexBlobs(shas) {
  if (!shas.length) return [];
  const out = execFileSync('git', ['cat-file', '--batch'], { input: `${shas.join('\n')}\n`, maxBuffer: 1024 * 1024 * 1024 });
  const blobs = [];
  let at = 0;
  for (let i = 0; i < shas.length; i++) {
    const nl = out.indexOf(0x0a, at);
    const header = out.subarray(at, nl).toString('utf8').split(' ');
    if (header[1] === 'missing') throw new Error(`blob ${shas[i]} não encontrado`);
    const size = Number(header[2]);
    blobs.push(out.subarray(nl + 1, nl + 1 + size));
    at = nl + 1 + size + 1; // conteúdo + "\n"
  }
  return blobs;
}

// git ls-files -s -z: "<modo> <sha> <estágio>\t<caminho>\0" (só blobs; submódulos não entram)
const entries = execFileSync('git', ['ls-files', '-s', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  .split('\0')
  .filter(Boolean)
  .map((line) => {
    const tab = line.indexOf('\t');
    const [mode, sha] = line.slice(0, tab).split(' ');
    return { mode, sha, path: line.slice(tab + 1) };
  });
const seen = new Set();
const files = entries.filter((e) => !seen.has(e.path) && seen.add(e.path)); // em conflito, cada caminho uma vez
const problems = [];
for (const { path } of files) {
  const k = kindProblem(path);
  if (k) problems.push(`${path}: ${k} fora de tests/fixtures/`);
}

const deny = readDenylist();
if (!deny) {
  console.log(`check:repo: sem lista local (${DENYLIST}); conferência de termos pulada.`);
} else {
  const blobsOf = files.filter((e) => e.mode !== '160000');
  const contents = indexBlobs(blobsOf.map((e) => e.sha));
  blobsOf.forEach(({ path }, i) => {
    const name = fold(path);
    const text = fold(searchableText(path, contents[i]));
    for (const t of deny) {
      if (t.re.test(name)) problems.push(`${path}: o nome tem o termo da linha ${t.line} de ${DENYLIST}`);
      else if (t.re.test(text)) problems.push(`${path}: contém o termo da linha ${t.line} de ${DENYLIST}`);
    }
  });
  console.log(`check:repo: ${deny.length} ${deny.length === 1 ? 'termo' : 'termos'} da lista local conferidos em ${files.length} arquivos.`);
}

if (problems.length) {
  console.error(`check:repo: ${problems.length} problema(s):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`check:repo: ok (${files.length} arquivos).`);
