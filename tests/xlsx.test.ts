import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readXlsx } from '../src/core/xlsx';
import { strToU8, zipSync } from 'fflate';

const bytes = () => new Uint8Array(readFileSync(new URL('./fixtures/statement-2026-11.xlsx', import.meta.url)));

describe('readXlsx', () => {
  it('lê abas, cabeçalho e valores numéricos', () => {
    const s = readXlsx(bytes());
    expect(s.map((x) => x.name)).toEqual(['Movimentações', 'Resumo']);
    expect(s[0].rows[6]).toEqual(['Data e hora', 'Tipo', 'Detalhe', 'Direção', 'Valor', 'Moeda', 'Status', 'Referência']);
    expect(s[0].rows[8][4]).toBe(-25101.22);
  });
  it('titular anonimizado', () => {
    const s = readXlsx(bytes());
    expect(JSON.stringify(s[0].rows.slice(0, 5))).toContain('TITULAR TESTE');
  });
});

describe('readXlsx — ramos sintéticos', () => {
  const wb = (sheetXml: string, sharedXml?: string) => {
    const enc = (s: string) => strToU8(s);
    const files: Record<string, Uint8Array> = {
      'xl/workbook.xml': enc('<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': enc('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/worksheets/sheet1.xml': enc(`<worksheet><sheetData>${sheetXml}</sheetData></worksheet>`),
    };
    if (sharedXml) files['xl/sharedStrings.xml'] = enc(`<sst>${sharedXml}</sst>`);
    return readXlsx(zipSync(files));
  };

  it('célula inlineStr', () => {
    const s = wb('<row r="1"><c r="A1" t="inlineStr"><is><t>olá &amp; mundo</t></is></c></row>');
    expect(s[0].rows[0]).toEqual(['olá & mundo']);
  });

  it('linha esparsa preenche nulls entre as células', () => {
    const s = wb('<row r="1"><c r="A1"><v>1</v></c><c r="D1"><v>4</v></c></row>');
    expect(s[0].rows[0]).toEqual([1, null, null, 4]);
  });

  it('shared string com rich text runs', () => {
    const s = wb(
      '<row r="1"><c r="A1" t="s"><v>0</v></c></row>',
      '<si><r><t>Ola </t></r><r><rPr><b/></rPr><t xml:space="preserve">mundo</t></r></si>',
    );
    expect(s[0].rows[0]).toEqual(['Ola mundo']);
  });
});
