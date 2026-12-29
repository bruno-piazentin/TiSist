// Impressão (ou PDF) da ficha de um chamado, de equipamento ou de serviço: documento próprio, impresso num iframe oculto.
import { api } from './api';
import { imprimirDocumento } from './imprimirAgenda';
import { mostrarHoras, mostrarMinutos } from './tempo';
import { PRIORIDADE, SITUACAO_CHAMADO, STATUS, STATUS_ORC, TIPO_CUSTO, dataHora, moeda } from './ui';

const LOCAL: Record<string, string> = { LOCAL: 'Mantido no local', LAB_TI: 'Laboratório TI', EXTERNA: 'Manutenção externa', TRANSITO: 'Enviado em trânsito' };
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const txt = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : esc(v).replace(/\n/g, '<br>'));
const rot = (mapa: Record<string, { rotulo: string }>, v: string) => esc(mapa[v]?.rotulo ?? v ?? '—');
const kb = (b: number) => (b >= 1048576 ? (b / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

type Par = [string, string] | false | null | undefined | 0 | '';
function campos(pares: Par[]) {
  const l = pares.filter((p): p is [string, string] => Array.isArray(p));
  return `<table class="campos"><tbody>${l.map(([t, v]) => `<tr><th>${esc(t)}</th><td>${v}</td></tr>`).join('')}</tbody></table>`;
}
function tabela(cab: string[], linhas: string[][]) {
  return `<table class="lista"><thead><tr>${cab.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
    <tbody>${linhas.map(l => `<tr>${l.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

export function htmlChamado(c: any, extras: { anexos: any[]; transferencias: any[]; usuario?: string }) {
  const servico = c.tipo === 'SERVICO';
  const aberto = !['ENCERRADO', 'CANCELADO'].includes(c.situacao);
  const agora = new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const duracao = c.situacao === 'ENCERRADO' && c.encerrado_em
    ? new Date(c.encerrado_em).getTime() - new Date(c.aberto_em).getTime() : 0;

  const ident = campos([
    ['Loja', `${esc(c.loja_codigo)} – ${esc(c.loja)}`],
    servico && ['Categoria', txt(c.categoria_servico)],
    !servico && ['Equipamento', `${txt(c.equipamento)}${c.numero_serie ? ` · série <b>${esc(c.numero_serie)}</b>` : ''}${c.modelo ? ` · ${esc(c.modelo)}` : ''}`],
    !servico && ['Status do equipamento', rot(STATUS, c.status_equipamento)],
    servico && c.equipamento && ['Equipamento', `${txt(c.equipamento)}${c.numero_serie ? ` · série ${esc(c.numero_serie)}` : ''}`],
    ['Solicitante', txt(c.solicitante)],
    ['Atendente', txt(c.tecnico)],
    c.local_atendimento && ['Atendimento', esc(LOCAL[c.local_atendimento] ?? c.local_atendimento)],
    c.fornecedor && ['Fornecedor', txt(c.fornecedor)],
    c.em_garantia && ['Garantia', 'Equipamento em garantia'],
    c.reincidente && ['Reincidência', 'Chamado reincidente'],
  ]);

  const datas = campos([
    ['Abertura', esc(dataHora(c.aberto_em))],
    !servico && c.orcamento_em && ['Orçamento', esc(dataHora(c.orcamento_em))],
    !servico && c.aprovado_em && ['Aprovação', esc(dataHora(c.aprovado_em))],
    !servico && c.enviado_em && ['Envio', esc(dataHora(c.enviado_em))],
    !servico && c.retorno_loja_em && ['Retorno à loja', esc(dataHora(c.retorno_loja_em))],
    ['Encerramento', c.situacao === 'CANCELADO' ? 'Cancelado em ' + esc(dataHora(c.encerrado_em)) : esc(dataHora(c.encerrado_em))],
    servico && c.situacao === 'ENCERRADO' && ['Tempo de conclusão', duracao > 0 ? esc(mostrarHoras(duracao / 3_600_000)) : 'registrado já executado'],
    servico && c.tempo_gasto_min && ['Tempo gasto', esc(mostrarMinutos(c.tempo_gasto_min))],
    c.registro && ['Registro', esc(c.registro)],
  ]);

  const problema = campos([
    [servico ? 'O que foi pedido' : 'Relato', txt(c.relato)],
    !servico && ['Categoria relatada', txt(c.categoria_relatada)],
    !servico && ['Categoria confirmada', txt(c.categoria_confirmada)],
    !servico && ['Diagnóstico', txt(c.diagnostico)],
    !servico && ['Causa raiz', txt(c.causa_raiz)],
    servico && ['O que foi feito', c.solucao ? txt(c.solucao) : aberto ? '<div class="pautado"></div><div class="pautado"></div><div class="pautado"></div>' : '—'],
    c.excluido_em && ['Excluído', `${esc(dataHora(c.excluido_em))}${c.excluido_por_nome ? ' por ' + esc(c.excluido_por_nome) : ''}${c.motivo_exclusao ? ' · ' + esc(c.motivo_exclusao) : ''}`],
  ]);

  const orc = (c.orcamentos ?? []).filter((o: any) => o.status !== 'SUBSTITUIDO');
  const mov = c.movimentacoes ?? [];
  const cus = c.custos ?? [];
  const blocos = [
    orc.length && `<h2>Orçamentos</h2>${tabela(['Nº', 'Fornecedor', 'Total', 'Status', 'Aprovação'],
      orc.map((o: any) => [`${esc(o.numero)} v${esc(o.versao)}`, txt(o.fornecedor), esc(moeda(o.valor_total)), rot(STATUS_ORC, o.status), o.aprovador ? `${esc(o.aprovador)}` : '—']))}`,
    mov.length && `<h2>Movimentações</h2>${tabela(['Quando', 'Status', 'Motivo', 'Por'],
      mov.map((m: any) => [esc(dataHora(m.ocorrido_em)), `${rot(STATUS, m.status_anterior)} → ${rot(STATUS, m.status_novo)}`,
        `${txt(m.motivo)}${m.documento_transporte ? ` · doc. ${esc(m.documento_transporte)}` : ''}`, txt(m.usuario)]))}`,
    cus.length && `<h2>Custos</h2>${tabela(['Tipo', 'Competência', 'Valor'],
      cus.map((x: any) => [esc(TIPO_CUSTO[x.tipo] ?? x.tipo), esc(String(x.competencia).slice(0, 7)), esc(moeda(x.valor))]))}
      <p class="total">Total: <b>${esc(moeda(cus.reduce((s: number, x: any) => s + Number(x.valor), 0)))}</b></p>`,
    extras.transferencias.length && `<h2>Atendentes</h2>${tabela(['Quando', 'De', 'Para', 'Por', 'Motivo'],
      extras.transferencias.map((t: any) => [esc(dataHora(t.ocorrido_em)), t.payload.de ? txt(t.payload.de.nome) : '—', txt(t.payload.para?.nome), txt(t.usuario), txt(t.payload.motivo)]))}`,
    extras.anexos.length && `<h2>Anexos (${extras.anexos.length})</h2>${tabela(['Arquivo', 'Tamanho', 'Enviado em', 'Por'],
      extras.anexos.map((a: any) => [txt(a.nome), esc(kb(Number(a.tamanho))), esc(dataHora(a.registrado_em)), txt(a.usuario)]))}`,
  ].filter(Boolean).join('');

  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>Chamado nº ${esc(c.numero)} – SisTI</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font: 10.5pt/1.4 "Segoe UI", Arial, sans-serif; color: #111; margin: 0; }
  header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0f4c4a; padding-bottom: 6px; margin-bottom: 10px; }
  h1 { font-size: 17pt; margin: 0; color: #0f4c4a; }
  .etiquetas { margin-top: 3px; font-size: 9.5pt; }
  .etiquetas span { display: inline-block; border: 1px solid #888; border-radius: 3px; padding: 0 6px; margin-right: 4px; }
  .sub { font-size: 9pt; color: #555; text-align: right; }
  h2 { font-size: 11.5pt; margin: 14px 0 5px; color: #0f4c4a; border-bottom: 1px solid #cfd8d6; padding-bottom: 2px; }
  .duas { display: grid; grid-template-columns: 1.5fr 1fr; gap: 14px; }
  table { width: 100%; border-collapse: collapse; }
  .campos th { width: 150px; text-align: left; font-weight: 600; color: #444; padding: 3px 8px 3px 0; vertical-align: top; }
  .duas > div:last-child .campos th { width: 120px; }
  .campos td { padding: 3px 0; vertical-align: top; }
  .lista th, .lista td { border: 1px solid #bbb; padding: 4px 6px; text-align: left; vertical-align: top; font-size: 9.5pt; }
  .lista th { background: #eef2f1; font-size: 8.5pt; text-transform: uppercase; letter-spacing: .02em; }
  tr { page-break-inside: avoid; }
  .pautado { border-bottom: 1px solid #999; height: 22px; }
  .total { text-align: right; margin: 4px 0 0; }
  footer { margin-top: 34px; display: flex; gap: 40px; font-size: 9.5pt; page-break-inside: avoid; }
  footer div { flex: 1; border-top: 1px solid #333; padding-top: 3px; text-align: center; }
</style></head><body>
<header>
  <div><h1>Chamado nº ${esc(c.numero)}</h1>
    <div class="etiquetas"><span>${servico ? 'Serviço' : 'Equipamento'}</span><span>${rot(SITUACAO_CHAMADO, c.situacao)}</span><span>Prioridade ${rot(PRIORIDADE, c.prioridade)}</span>${c.excluido_em ? '<span>Excluído</span>' : ''}</div></div>
  <div class="sub">SisTI – Manutenção de TI<br>Impresso em ${esc(agora)}${extras.usuario ? ` por ${esc(extras.usuario)}` : ''}</div>
</header>
<div class="duas"><div><h2>Identificação</h2>${ident}</div><div><h2>Datas</h2>${datas}</div></div>
<h2>${servico ? 'Serviço' : 'Problema e diagnóstico'}</h2>${problema}
${blocos}
<footer><div>Atendente (TI)</div><div>Responsável pela loja</div></footer>
</body></html>`;
}

/** Busca anexos e transferências e imprime a ficha. Partes que falharem (sem acesso, offline) saem vazias. */
export async function imprimirChamado(c: any, usuario?: string) {
  const [anexos, transferencias] = await Promise.all([
    api<any[]>('GET', `/api/chamados/${c.id}/anexos`).catch(() => []),
    api<any[]>('GET', `/api/chamados/${c.id}/transferencias`).catch(() => []),
  ]);
  imprimirDocumento(htmlChamado(c, { anexos: anexos ?? [], transferencias: transferencias ?? [], usuario }));
}
