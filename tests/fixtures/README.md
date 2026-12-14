# Fixtures de teste

Extratos AstroPay **anonimizados**: o titular virou `TITULAR TESTE`; valores, datas, referências e nomes de estabelecimentos são os originais. O extrato traz só `Pix transfer` / `AstroPay transfer` no detalhe das transferências, então não há nomes de contrapartes. Gerados por `npx tsx scripts/anonymize-fixtures.ts` a partir de `amostras-privadas/` (fora do git), que também confere que nenhum nome real sobrou em nenhuma parte XML do arquivo.

| Arquivo | Idioma | O que cobre |
|---|---|---|
| `statement-2026-11.xlsx` | pt | Poupança (cashback), compras em CLP **com** taxa embutida (`25101.22` = 24.489 × 1,025, truncado), estorno sem taxa (compra 28.880,40, estorno 28.176), estornos de transferência (`Devolvido`), recusa duplicada `DL*UberRides` / `DL *UberRides` no mesmo minuto, salário de R$ 1.800,00 em 10/11, conta (`Bill payment` 86,05). Totais BRL: entradas 2.023,36, saídas −2.021,23; CLP: 28.176 / −123.237,79. |
| `statement-2026-02.xlsx` | pt | Compras em **USD** (PayPal, Epic Games), compras de cartão em **BRL**, três linhas `Câmbio` (`USD → BRL`), `Card reversal` em USD e `Card refund` em CLP, recusas de PIX repetidas (3 × 86,05), salário em 06/02 e uma entrada ≥ 1.500 que não é salário. |
| `statement-2026-09-es.xlsx` | **es** | Aba `Movimientos`/`Resumen`, colunas `Fecha y hora…Referencia`, direções `Ingreso`/`Egreso`, status `Aprobado`/`Rechazado`, tipos `Ahorro`, `Transferencia`, `Compra con tarjeta`, `Pago de servicios`, `Cambio de moneda`, totais `Total ingresos`/`Total egresos`/`Neto`. |

Não versionar extratos reais: `*.xlsx` é ignorado pelo git, exceto `tests/fixtures/*.xlsx`.
