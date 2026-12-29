// Impressão (ou PDF) da agenda de um dia: monta um documento próprio num iframe oculto e chama a impressão do navegador.
// Usado na tela Agenda (painel do dia) e na janela "Agenda do dia" do sino.

const TIPO: Record<string, string> = {
  VISITA_TECNICA: 'Visita técnica', PREVENTIVA: 'Preventiva', INSTALACAO: 'Instalação',
  COLETA_ENTREGA: 'Coleta/entrega', REUNIAO: 'Reunião', OUTRO: 'Outro',
};
const SITUACAO: Record<string, string> = { AGENDADO: 'Agendado', CONCLUIDO: 'Concluído', CANCELADO: 'Cancelado' };

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const dataBr = (iso: string) => iso.split('-').reverse().join('/');
const horario = (a: any) => a.hora_inicio ? a.hora_inicio + (a.hora_fim ? ' – ' + a.hora_fim : '') : 'Dia todo';
const dataLonga = (iso: string) => { const t = new Date(iso + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1); };

export interface OpcoesImpressao {
  /** Dia principal (AAAA-MM-DD). */
  data: string;
  /** Agendamentos a imprimir; os de datas anteriores saem num bloco "Pendentes de dias anteriores". */
  itens: any[];
  /** Filtros aplicados na tela, para constar no cabeçalho (ex.: "Loja: L01"). */
  filtros?: string[];
  /** Quem está imprimindo. */
  usuario?: string;
}

function linha(a: any, comData: boolean) {
  const det = [
    a.loja_codigo && `<div><b>Loja:</b> ${esc(a.loja_codigo)} – ${esc(a.loja_nome)}</div>`,
    a.responsavel && `<div><b>Responsável:</b> ${esc(a.responsavel)}</div>`,
    a.fornecedor && `<div><b>Fornecedor:</b> ${esc(a.fornecedor)}</div>`,
    a.chamado_numero && `<div><b>Chamado:</b> nº ${esc(a.chamado_numero)}</div>`,
    a.descricao && `<div class="desc">${esc(a.descricao).replace(/\n/g, '<br>')}</div>`,
  ].filter(Boolean).join('');
  const cancelado = a.situacao === 'CANCELADO';
  return `<tr class="${cancelado ? 'cancelado' : ''}">
    <td class="hora">${comData ? `<div class="dt">${dataBr(a.data)}</div>` : ''}${esc(horario(a))}</td>
    <td><div class="tit">${esc(a.titulo)}</div><div class="tipo">${esc(TIPO[a.tipo] ?? a.tipo)}</div>${det}</td>
    <td class="sit">${esc(SITUACAO[a.situacao] ?? a.situacao)}</td>
    <td class="conf">${a.situacao === 'AGENDADO' ? '<span class="cx"></span> Sim &nbsp; <span class="cx"></span> Não' : ''}</td>
    <td class="ass"></td>
  </tr>`;
}

function tabela(itens: any[], comData: boolean) {
  return `<table><thead><tr><th class="hora">Horário</th><th>Tarefa</th><th class="sit">Situação</th><th class="conf">Realizada?</th><th class="ass">Visto</th></tr></thead>
    <tbody>${itens.map(a => linha(a, comData)).join('')}</tbody></table>`;
}

export function htmlAgendaDia({ data, itens, filtros = [], usuario }: OpcoesImpressao) {
  const atrasados = itens.filter(a => a.data < data);
  const doDia = itens.filter(a => a.data === data);
  const contagem = (l: any[], s: string) => l.filter(a => a.situacao === s).length;
  const agora = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Agenda ${dataBr(data)} – SisTI</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font: 11pt/1.35 "Segoe UI", Arial, sans-serif; color: #111; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0f4c4a; padding-bottom: 6px; margin-bottom: 10px; }
  h1 { font-size: 16pt; margin: 0; color: #0f4c4a; }
  h2 { font-size: 12pt; margin: 14px 0 6px; }
  .sub { font-size: 9pt; color: #555; text-align: right; }
  .resumo { font-size: 9.5pt; color: #333; margin: 0 0 6px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #bbb; padding: 5px 6px; vertical-align: top; text-align: left; }
  th { background: #eef2f1; font-size: 9pt; text-transform: uppercase; letter-spacing: .02em; }
  tr { page-break-inside: avoid; }
  .hora { width: 82px; white-space: nowrap; font-weight: 600; }
  .dt { color: #8a5c0c; }
  .tit { font-weight: 700; }
  .tipo { font-size: 9pt; color: #555; margin-bottom: 2px; }
  td div { font-size: 9.5pt; }
  .desc { margin-top: 3px; color: #333; font-style: italic; }
  .sit { width: 92px; font-size: 9.5pt; }
  .conf { width: 98px; font-size: 9.5pt; white-space: nowrap; }
  .ass { width: 110px; }
  .cx { display: inline-block; width: 11px; height: 11px; border: 1px solid #333; vertical-align: -1px; }
  .cancelado .tit { text-decoration: line-through; color: #666; }
  .vazio { color: #666; font-style: italic; padding: 6px 0; }
  .atraso { color: #8a5c0c; }
  footer { margin-top: 22px; display: flex; gap: 40px; font-size: 9.5pt; }
  footer div { flex: 1; border-top: 1px solid #333; padding-top: 3px; text-align: center; }
</style></head><body>
<header>
  <div><h1>Agenda do dia</h1><div>${esc(dataLonga(data))}</div></div>
  <div class="sub">SisTI – Manutenção de TI<br>Impresso em ${esc(agora)}${usuario ? ` por ${esc(usuario)}` : ''}${filtros.length ? `<br>${filtros.map(esc).join(' · ')}` : ''}</div>
</header>
${atrasados.length ? `<h2 class="atraso">Pendentes de dias anteriores (${atrasados.length})</h2>${tabela(atrasados, true)}` : ''}
<h2>Tarefas do dia (${doDia.length})</h2>
<p class="resumo">Agendadas: ${contagem(doDia, 'AGENDADO')} · Concluídas: ${contagem(doDia, 'CONCLUIDO')} · Canceladas/não realizadas: ${contagem(doDia, 'CANCELADO')}</p>
${doDia.length ? tabela(doDia, false) : '<div class="vazio">Nenhuma tarefa agendada para este dia.</div>'}
<footer><div>Responsável pela execução</div><div>Conferido por</div></footer>
</body></html>`;
}

export function imprimirAgendaDia(op: OpcoesImpressao) {
  imprimirDocumento(htmlAgendaDia(op));
}

/** Imprime (ou salva em PDF) um documento HTML completo, num iframe oculto, sem sair da tela atual. */
export function imprimirDocumento(html: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open(); doc.write(html); doc.close();
  const janela = frame.contentWindow!;
  const remover = () => setTimeout(() => frame.remove(), 500);
  janela.addEventListener('afterprint', remover);
  setTimeout(() => { janela.focus(); janela.print(); setTimeout(() => frame.isConnected && frame.remove(), 60000); }, 50);
}
