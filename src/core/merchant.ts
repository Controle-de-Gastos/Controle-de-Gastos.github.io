export const CATEGORIES = ['Mercado', 'Comida fora', 'Delivery', 'Transporte', 'Compras online', 'Lazer', 'Saúde', 'Viagem', 'Outros'] as const;

// Apelidos: o primeiro que casar (sobre o texto em maiúsculas, sem prefixo de processador) define o nome.
const ALIASES: [RegExp, string][] = [
  [/\bUBER\s*\*?\s*EATS/, 'Uber Eats'],
  [/\bUBER/, 'Uber'],
  [/^PEDIDOSYA/, 'PedidosYa'],
  [/\bRAPPI/, 'Rappi'],
  [/^TEMU/, 'Temu'],
  [/^MERCADO\s*LIBRE/, 'Mercado Libre'],
  [/^EPIC\s*GAMES/, 'Epic Games'],
  [/^PAYPAL/, 'PayPal'],
  [/^PATREON/, 'Patreon'],
  [/^MCDONALD/, "McDonald's"],
  [/^STA\.?\s+ISABEL/, 'Santa Isabel'],
  [/^(HIP\s+)?LIDER/, 'Lider'],
  [/^EKONO/, 'Ekono'],
  [/^JUMBO/, 'Jumbo'],
  [/^MOVIRED/, 'Movired'],
  [/^RED\s+MOVILIDAD/, 'Red Movilidad'],
  [/^RIPLEY/, 'Ripley'],
  [/^PARQUE\s+ARAUCO/, 'Parque Arauco'],
];

// Prefixos de processadores de pagamento: MERPAGO*, MERCADOPAGO*, MP *, DL*, SumUp *
const PROCESSOR_PREFIX = /^(MERPAGO|MERCADOPAGO|MP|DL|SUMUP)\s*\*\s*/i;

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, c: string) => sep + c.toUpperCase());

export function normalizeMerchant(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  s = s.replace(PROCESSOR_PREFIX, '');
  s = s.replace(/^DL\s+(?=RAPPI)/i, '');
  const up = s.toUpperCase();
  for (const [re, name] of ALIASES) if (re.test(up)) return name;
  s = s.replace(/^\d+\s*-\s*/, ''); // código numérico inicial: "40681- "
  s = s.replace(/^www\./i, '');
  s = s.replace(/\.(com|cl|org|net)(\.[a-z]{2})?$/i, ''); // sufixo de domínio
  s = s.replace(/(\s+\d+(-\d+)*)+$/, ''); // número de loja no fim: "107-69"
  s = s.replace(/\s+/g, ' ').trim();
  return titleCase(s);
}

const CATEGORY_RULES: [RegExp, (typeof CATEGORIES)[number]][] = [
  [/^(uber eats|pedidosya|rappi)$/, 'Delivery'],
  [/^(uber|movired|red movilidad|estacion tobalaba)$/, 'Transporte'],
  [/^(santa isabel|lider|ekono|jumbo|unimarc|tottus)$/, 'Mercado'],
  [/^(mcdonald's|express grill|casa roja foods spa)$|fast food/, 'Comida fora'],
  [/^(temu|mercado libre|makeship)$/, 'Compras online'],
  [/^(epic games|patreon|kobo)/, 'Lazer'],
  [/cruz ?verde|preunic|ahumada|salcobrand|farmacia/, 'Saúde'],
  [/aeropuerto|^latam|^sky airline/, 'Viagem'],
];

export function defaultCategory(merchant: string): string | undefined {
  const n = normalizeMerchant(merchant).toLowerCase();
  return CATEGORY_RULES.find(([re]) => re.test(n))?.[1];
}

/**
 * Texto para reconhecer quem recebe um pagamento (conta fixa): sem acento, minúsculas, só letras e números separados
 * por um espaço, sem o tipo de empresa no fim (S.A., Ltda., ME…): "Nú Pagamentos S.A." e "NU PAGAMENTOS SA" → "nu pagamentos".
 */
export function payeeKey(raw: string): string {
  const k = raw.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return k.replace(COMPANY_SUFFIX, '').trim() || k;
}
const COMPANY_SUFFIX = /(?:\s(?:s a|sa|ltda|me|mei|epp|eireli|s s|ss))+$/;
