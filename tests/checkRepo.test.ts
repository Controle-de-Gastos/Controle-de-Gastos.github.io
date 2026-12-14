// scripts/check-repo.mjs: antes do push, o git não pode ter extrato, PDF, imagem ou backup fora de tests/fixtures/
// (ícones em public/icons/ podem), nem arquivo com algum termo da lista local amostras-privadas/.denylist.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';

const SCRIPT = fileURLToPath(new URL('../scripts/check-repo.mjs', import.meta.url));
const dirs: string[] = [];

/** Repositório git temporário com os arquivos dados no índice (git add). */
function repo(files: Record<string, string | Uint8Array>, denylist?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'gastos-check-'));
  dirs.push(dir);
  spawnSync('git', ['init', '-q'], { cwd: dir });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  if (Object.keys(files).length) spawnSync('git', ['add', '-f', '--', ...Object.keys(files)], { cwd: dir });
  if (denylist !== undefined) {
    mkdirSync(join(dir, 'amostras-privadas'), { recursive: true });
    writeFileSync(join(dir, 'amostras-privadas', '.denylist'), denylist); // fora do índice, como no projeto
  }
  return dir;
}

function check(dir: string) {
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('check-repo', () => {
  it('passa com código, fixtures e ícones', () => {
    const r = check(repo({
      'src/a.ts': 'export const a = 1;\n',
      'tests/fixtures/statement-2026-11.xlsx': 'zip',
      'tests/fixtures/backup-teste.json': '{}',
      'tests/fixtures/recibo.png': 'png',
      'public/icons/icon-192.png': 'png',
      'public/icons/icon.svg': '<svg/>',
      'package.json': '{}',
    }));
    expect(r.out).toContain('sem lista local');
    expect(r.code).toBe(0);
  });

  it.each([
    'extrato.xlsx',
    'docs/comprovante.pdf',
    'fotos/RECIBO.JPG',
    'src/ui/tela.png',
    'amostras/recibo.heic',
    'public/fundo.webp',
    'backup-2026-12-13.json',
    'docs/backup-antigo.json',
    'public/icons/comprovante.pdf',
    'public/icons/foto.jpg',
    'docs/meu recibo.Pdf',
    'fotos/IMG 0001.HEIC',
  ])('falha com %s fora de tests/fixtures/', (path) => {
    const r = check(repo({ 'src/a.ts': 'ok', [path]: 'x' }));
    expect(r.code).toBe(1);
    expect(r.out).toContain(path);
  });

  it('falha quando um arquivo versionado contém um termo da lista local, sem mostrar o termo', () => {
    const dir = repo(
      { 'src/a.ts': 'ok', 'docs/nota.md': 'pagamento para Fulano De Tal em 10/11\n' },
      '# nomes reais (um por linha)\n\nFULANO DE TAL\n  \n',
    );
    const r = check(dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain('docs/nota.md');
    expect(r.out).not.toMatch(/fulano/i);
  });

  it('também confere os nomes dos arquivos com a lista local', () => {
    const r = check(repo({ 'docs/fulano-de-tal.md': 'nada' }, 'fulano-de-tal\n'));
    expect(r.code).toBe(1);
    expect(r.out).toContain('docs/');
  });

  it('passa com a lista local quando nenhum arquivo contém os termos', () => {
    const r = check(repo({ 'src/a.ts': 'TITULAR TESTE' }, 'FULANO DE TAL\n'));
    expect(r.out).toContain('1 termo');
    expect(r.code).toBe(0);
  });

  it('procura os termos dentro de .xlsx (texto das células em sharedStrings e partes XML)', () => {
    const xlsx = zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types/>'),
      'xl/sharedStrings.xml': strToU8('<sst><si><t>Pix transfer</t></si><si><r><t>Pagamento a FUL</t></r><r><t>ANO DE TAL</t></r></si></sst>'),
    });
    const r = check(repo({ 'tests/fixtures/extrato.xlsx': xlsx }, 'fulano de tal\n'));
    expect(r.code).toBe(1);
    expect(r.out).toContain('tests/fixtures/extrato.xlsx');
    expect(r.out).not.toMatch(/fulano/i);
  });

  it('acha nomes de documento do .xlsx (ex.: autor em docProps) e ignora .xlsx limpo', () => {
    const dirty = zipSync({ 'docProps/core.xml': strToU8('<cp:coreProperties><dc:creator>Fulano de Tal</dc:creator></cp:coreProperties>') });
    const clean = zipSync({ 'xl/sharedStrings.xml': strToU8('<sst><si><t>TITULAR TESTE</t></si></sst>') });
    expect(check(repo({ 'tests/fixtures/a.xlsx': dirty }, 'FULANO DE TAL\n')).code).toBe(1);
    expect(check(repo({ 'tests/fixtures/b.xlsx': clean }, 'FULANO DE TAL\n')).code).toBe(0);
  });

  it('compara sem acentos e sem caixa', () => {
    expect(check(repo({ 'docs/a.md': 'Pagamento para JOÃO DA SILVA' }, 'joao da silva\n')).code).toBe(1);
    expect(check(repo({ 'docs/a.md': 'Pagamento para Joao da Silva' }, 'João da Silva\n')).code).toBe(1);
  });

  it('confere o que está no índice do git, não a cópia de trabalho', () => {
    const dir = repo({ 'docs/a.md': 'para Fulano de Tal' }, 'fulano de tal\n');
    writeFileSync(join(dir, 'docs/a.md'), 'limpo'); // mudou no disco, mas o índice (o que vai no commit) ainda tem o termo
    expect(check(dir).code).toBe(1);
    const ok = repo({ 'docs/b.md': 'limpo' }, 'fulano de tal\n');
    writeFileSync(join(ok, 'docs/b.md'), 'para Fulano de Tal'); // só no disco: não vai no commit
    expect(check(ok).code).toBe(0);
  });

  it('o termo vale como palavra: dentro de um hash (letras/números dos dois lados) não conta', () => {
    const lock = '{"integrity": "sha512-Q9xKzbrW7Tq0LpYz3Rm+Vd2Hf1Nc8Gj/A=="}\n';
    const r = check(repo({ 'package-lock.json': lock }, 'zbrw\n'));
    expect(r.code).toBe(0);
    expect(r.out).not.toMatch(/zbrw/i);
  });

  it('o termo como palavra (sem acento e sem caixa) é achado', () => {
    expect(check(repo({ 'docs/a.md': 'pago a Zbrw em 10/11' }, 'zbrw\n')).code).toBe(1);
    expect(check(repo({ 'docs/a.md': 'pago a ZBRW.' }, 'zbrw\n')).code).toBe(1);
    expect(check(repo({ 'docs/a.md': 'pago a Zbrwx' }, 'zbrw\n')).code).toBe(0);
    expect(check(repo({ 'docs/a.md': 'Pagamento para JOÃO DA SILVA2' }, 'joao da silva\n')).code).toBe(0);
  });

  it('caminho com espaço é conferido', () => {
    const r = check(repo({ 'docs/minhas notas.md': 'Fulano de Tal' }, 'fulano de tal\n'));
    expect(r.code).toBe(1);
    expect(r.out).toContain('docs/minhas notas.md');
  });
});
