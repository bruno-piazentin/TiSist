// Resumo de despesas por período para apresentação: totais por origem, por tipo e por loja, sem a lista de despesas.
import { imprimirDocumento } from './imprimirAgenda';
import { moeda } from './ui';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const pct = (v: number, total: number) => (total ? (v / total * 100).toFixed(1).replace('.', ',') + '%' : '—');

export interface ResumoDespesas {
  periodo: string;                       // "01/12/2026 a 31/12/2026"
  filtros: string[];                     // filtros aplicados na tela, já em texto
  total: number;
  qtd: number;
  porOrigem: { nome: string; valor: number }[];
  porTipo: { nome: string; valor: number }[];
  porLoja: { nome: string; valor: number }[];
  usuario?: string;
}

function tabela(titulo: string, coluna: string, linhas: { nome: string; valor: number }[], total: number) {
  const maior = Math.max(...linhas.map(l => Math.abs(l.valor)), 0);
  const corpo = linhas.length
    ? linhas.map(l => `<tr><td>${esc(l.nome)}</td>
        <td class="barra"><span style="width:${maior ? Math.max(0, l.valor) / maior * 100 : 0}%"></span></td>
        <td class="num">${esc(moeda(l.valor))}</td><td class="num">${pct(l.valor, total)}</td></tr>`).join('')
    : '<tr><td colspan="4" class="vazio">Nenhuma despesa</td></tr>';
  return `<section><h2>${esc(titulo)}</h2><table>
    <thead><tr><th>${esc(coluna)}</th><th></th><th class="num">Valor</th><th class="num">%</th></tr></thead>
    <tbody>${corpo}</tbody>
    <tfoot><tr><td>Total</td><td></td><td class="num">${esc(moeda(total))}</td><td class="num">${total ? '100%' : '—'}</td></tr></tfoot>
  </table></section>`;
}

export function htmlResumoDespesas(r: ResumoDespesas) {
  const agora = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const cards = [{ nome: 'Total no período', valor: r.total, sub: `${r.qtd} despesa(s)` },
    ...r.porOrigem.map(o => ({ ...o, sub: pct(o.valor, r.total) + ' do total' }))];
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Resumo de despesas – ${esc(r.periodo)}</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font: 10.5pt/1.4 "Segoe UI", Arial, sans-serif; color: #111; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0f4c4a; padding-bottom: 6px; margin-bottom: 12px; }
  h1 { font-size: 17pt; margin: 0; color: #0f4c4a; }
  .periodo { font-size: 11pt; margin-top: 2px; }
  .filtros { font-size: 9pt; color: #555; margin-top: 2px; }
  .sub { font-size: 9pt; color: #555; text-align: right; }
  .cards { display: grid; grid-template-columns: repeat(${cards.length}, 1fr); gap: 8px; margin-bottom: 14px; }
  .card { border: 1px solid #cfd8d6; border-radius: 4px; padding: 7px 9px; }
  .card:first-child { border-color: #0f4c4a; background: #eef5f4; }
  .card .r { font-size: 8.5pt; color: #555; text-transform: uppercase; letter-spacing: .02em; }
  .card .v { font-size: 14pt; font-weight: 700; margin: 2px 0 0; }
  .card .s { font-size: 8.5pt; color: #666; }
  section { margin-bottom: 16px; page-break-inside: avoid; }
  h2 { font-size: 12pt; margin: 0 0 5px; color: #0f4c4a; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 4px 6px; border-bottom: 1px solid #e0e4e3; text-align: left; }
  th { font-size: 8.5pt; text-transform: uppercase; letter-spacing: .02em; color: #444; border-bottom: 1px solid #999; }
  .num { text-align: right; white-space: nowrap; width: 1%; }
  td.num { font-variant-numeric: tabular-nums; }
  .barra { width: 32%; }
  .barra span { display: block; height: 9px; background: #2f8f86; border-radius: 2px; }
  tfoot td { font-weight: 700; border-top: 1.5px solid #333; border-bottom: 0; }
  .vazio { color: #777; text-align: center; }
  tr { page-break-inside: avoid; }
  .nota { font-size: 8.5pt; color: #666; margin-top: 10px; }
</style></head><body>
<header>
  <div><h1>Resumo de despesas de TI</h1><div class="periodo">${esc(r.periodo)}</div>
    ${r.filtros.length ? `<div class="filtros">Filtros: ${r.filtros.map(esc).join(' · ')}</div>` : ''}</div>
  <div class="sub">SisTI – Manutenção de TI<br>Impresso em ${esc(agora)}${r.usuario ? ` por ${esc(r.usuario)}` : ''}</div>
</header>
<div class="cards">${cards.map(c => `<div class="card"><div class="r">${esc(c.nome)}</div><div class="v">${esc(moeda(c.valor))}</div><div class="s">${esc(c.sub)}</div></div>`).join('')}</div>
${tabela('Por tipo', 'Tipo', r.porTipo, r.total)}
${tabela('Por loja', 'Loja', r.porLoja, r.total)}
<p class="nota">Manutenção lançada entra pela competência (mês). Manutenção aprovada entra pelo valor orçado, na data da aprovação, até o custo real ser lançado.
Compra de equipamento entra pela data de aquisição.</p>
</body></html>`;
}

export const imprimirResumoDespesas = (r: ResumoDespesas) => imprimirDocumento(htmlResumoDespesas(r));
