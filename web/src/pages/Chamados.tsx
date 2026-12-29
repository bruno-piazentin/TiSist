// Chamados: fila priorizada, detalhe com diagnóstico, orçamentos (cotações), movimentações e custos.
import { useState } from 'react';
import { api, baixarCsv } from '../api';
import {
  Campo, Carregando, Link, Modal, Opcoes, Pill, PRIORIDADE, SITUACAO_CHAMADO, STATUS, STATUS_ORC, TIPO_CUSTO, Tabela,
  Voltar, dataHora, moeda, num, useAcao, useApp, useCarregar, useForm,
} from '../ui';
import { DecidirOrcamento } from './Aprovacoes';
import { LancarCusto } from './Custos';
import { NovoChamado } from './NovoChamado';
import { CampoTempo, minutosDoCampo } from '../CampoTempo';
import { mostrarHoras, mostrarMinutos } from '../tempo';
import { imprimirChamado } from '../imprimirChamado';
import { Ic } from '../icones';
import { AnexosChamado, SugestoesImagem, type Sugestao } from './AnexosChamado';

/** Onde o chamado é atendido (escolhido na abertura). */
export const LOCAL_ATENDIMENTO: Record<string, { rotulo: string; cor: string }> = {
  LOCAL: { rotulo: 'Mantido no local', cor: 'cinza' },
  LAB_TI: { rotulo: 'Laboratório TI', cor: 'azul' },
  EXTERNA: { rotulo: 'Manutenção externa', cor: 'roxo' },
  TRANSITO: { rotulo: 'Enviado em trânsito', cor: 'ambar' },
};

export function Chamados() {
  const { ref, navegar, avisar, pode } = useApp();
  // Filtros iniciais pelo endereço (ex.: cards do painel: /chamados?situacao=ENCERRADO&loja=...)
  const [f, setF] = useState(() => {
    const qs = new URLSearchParams(location.search);
    return { situacao: qs.get('situacao') || 'abertos', loja: qs.get('loja') || '', prioridade: qs.get('prioridade') || '', tipo: qs.get('tipo') || '',
             categoria_servico: qs.get('categoria_servico') || '', atendente: qs.get('atendente') || '', q: '' };
  });
  const [novo, setNovo] = useState(false);
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as any).toString();
  const r = useCarregar(() => api('GET', '/api/chamados?' + params), [params]);
  return (
    <>
      <div className="topo">
        <div><div className="migalha">Operação</div><h1>Chamados</h1></div>
        <div className="acoes">
          <button className="btn" onClick={() => baixarCsv('/api/chamados?' + params, 'chamados').catch(e => avisar(e.message, 'erro'))}>Exportar CSV</button>
          {pode('chamado.abrir') && <button className="btn primario" onClick={() => setNovo(true)}>Abrir chamado</button>}
        </div>
      </div>
      <div className="filtros">
        <input type="search" aria-label="Pesquisar chamados" placeholder="Nº, equipamento, série ou relato…" value={f.q} onChange={e => setF({ ...f, q: e.target.value })} />
        <select aria-label="Situação" value={f.situacao} onChange={e => setF({ ...f, situacao: e.target.value })}>
          <option value="abertos">Em aberto</option><option value="todos">Todos</option>
          {Object.entries(SITUACAO_CHAMADO).map(([k, s]) => <option key={k} value={k}>{s.rotulo}</option>)}
          <option value="EXCLUIDO">Excluídos (serviço)</option>
        </select>
        <Opcoes itens={ref.lojas} valor={f.loja} onChange={v => setF({ ...f, loja: v })} vazio="Todas as lojas" rotulo={l => `${l.codigo} – ${l.nome_fantasia}`} />
        <select aria-label="Tipo de chamado" value={f.tipo} onChange={e => setF({ ...f, tipo: e.target.value })}>
          <option value="">Equipamento e serviço</option><option value="EQUIPAMENTO">Só de equipamento</option><option value="SERVICO">Só de serviço</option>
        </select>
        {f.tipo === 'SERVICO' && <Opcoes itens={ref.categoriasServico ?? []} valor={f.categoria_servico} onChange={v => setF({ ...f, categoria_servico: v })} vazio="Todas as categorias" rotulo={x => x.nome} />}
        {pode('chamado.tratar') && <select aria-label="Atendente" value={f.atendente} onChange={e => setF({ ...f, atendente: e.target.value })}>
          <option value="">Todos os atendentes</option><option value="eu">Comigo</option><option value="sem">Sem atendente</option>
        </select>}
        <select aria-label="Prioridade" value={f.prioridade} onChange={e => setF({ ...f, prioridade: e.target.value })}><option value="">Todas as prioridades</option>{Object.entries(PRIORIDADE).map(([k, p]) => <option key={k} value={k}>{p.rotulo}</option>)}</select>
      </div>
      <div className="card">
        <Carregando {...r}>{() => <Tabela linhas={r.dados} onClick={l => navegar('/chamados/' + l.id)} vazio="Nenhum chamado" colunas={[
          { t: 'Nº', c: l => <strong>{l.numero}</strong> },
          { t: 'Prioridade', c: l => <Pill mapa={PRIORIDADE} valor={l.prioridade} /> },
          { t: 'Equipamento / serviço', c: l => l.tipo === 'SERVICO'
              ? <><span className="pill p-azul" style={{ marginRight: 6 }}>Serviço</span>{l.categoria_servico}<div className="muted small">{l.equipamento ? <>{l.equipamento} · </> : ''}{l.loja_codigo}</div></>
              : <>{l.equipamento}<div className="muted small"><span className="mono">{l.modelo}</span> · {l.loja_codigo}</div></> },
          { t: 'Relato', c: l => <span className="small">{l.relato.length > 70 ? l.relato.slice(0, 70) + '…' : l.relato}</span>, movel: false },
          { t: 'Aberto', c: l => dataHora(l.aberto_em), movel: false },
          { t: 'Atendente', c: l => l.tecnico || <span className="muted">—</span>, movel: false },
          { t: 'Situação', c: l => <><Pill mapa={SITUACAO_CHAMADO} valor={l.situacao} />{l.reincidente && <span className="pill p-vermelho" style={{ marginLeft: 4 }}>reincidente</span>}{l.em_garantia && <span className="pill p-verde" style={{ marginLeft: 4 }}>garantia</span>}{(l.local_atendimento === 'LAB_TI' || l.local_atendimento === 'EXTERNA') && <span style={{ marginLeft: 4 }}><Pill mapa={LOCAL_ATENDIMENTO} valor={l.local_atendimento} /></span>}</> },
          { t: 'Sem movimento', num: true, c: l => l.situacao === 'ENCERRADO' || l.situacao === 'CANCELADO' ? '—' : `${num(l.dias_sem_movimento)} d`, movel: false },
        ]} />}</Carregando>
      </div>
      {novo && <NovoChamado onFechar={() => setNovo(false)} onOk={r.recarregar} />}
    </>
  );
}

export function ChamadoDetalhe({ id }: { id: string }) {
  const { pode, usuario, avisar } = useApp();
  const r = useCarregar(() => api('GET', '/api/chamados/' + id), [id]);
  const [modal, setModal] = useState<'' | 'diag' | 'orc' | 'encerrar' | 'cancelar' | 'custo' | 'transferir'>('');
  const [decidir, setDecidir] = useState<string | null>(null);
  const [editarOrc, setEditarOrc] = useState<string | null>(null);
  return (
    <Carregando {...r}>{() => {
      const c = r.dados;
      const aberto = !['ENCERRADO', 'CANCELADO'].includes(c.situacao);
      const aprovado = c.orcamentos.find((o: any) => o.status === 'APROVADO');
      if (c.tipo === 'SERVICO') return <ServicoDetalhe c={c} recarregar={r.recarregar} />;
      return (
        <>
          <Voltar padrao="/chamados" />
          <div className="topo">
            <div>
              <div className="migalha"><Link para="/chamados">Chamados</Link> / {c.loja_codigo}</div>
              <h1>Chamado nº {c.numero}</h1>
              <div className="muted small" style={{ marginTop: 4 }}><Link para={'/equipamentos/' + c.equipamento_id}>{c.equipamento}</Link> · <span className="mono">{c.numero_serie}</span> · {c.modelo}</div>
            </div>
            <div className="acoes">
              <Pill mapa={SITUACAO_CHAMADO} valor={c.situacao} /> <Pill mapa={PRIORIDADE} valor={c.prioridade} />
          <button className="btn" onClick={() => imprimirChamado(c, usuario.nome).catch(e => avisar(e.message, 'erro'))} title="Imprimir ou salvar em PDF a ficha deste chamado"><Ic.impressora tamanho={16} />Imprimir</button>
              {aberto && pode('chamado.tratar') && <button className="btn" onClick={() => setModal('transferir')}>{c.tecnico_id ? 'Transferir' : 'Atribuir atendente'}</button>}
              {aberto && pode('chamado.tratar') && <button className="btn" onClick={() => setModal('diag')}>Diagnóstico</button>}
              {aberto && pode('orcamento.registrar') && !aprovado && <button className="btn primario" onClick={() => setModal('orc')}>Registrar orçamento</button>}
              {aberto && pode('chamado.tratar') && <button className="btn sucesso" onClick={() => setModal('encerrar')}>Encerrar</button>}
              {aberto && pode('chamado.tratar') && !aprovado && <button className="btn perigo" onClick={() => setModal('cancelar')}>Cancelar</button>}
              {pode('custo.lancar') && <button className="btn" onClick={() => setModal('custo')}>Lançar custo</button>}
            </div>
          </div>
          {c.em_garantia && <div className="aviso ok">Equipamento em garantia: acionar o fabricante antes de orçar com fornecedor local.</div>}
          {c.reincidente && <div className="aviso erro" role="alert">Chamado reincidente: falha da mesma categoria neste equipamento dentro da janela configurada.</div>}

          <div className="grade g3" style={{ marginBottom: 16 }}>
            <div className="card span2"><h2>Problema e diagnóstico</h2><dl className="dl">
              <dt>Relato</dt><dd>{c.relato}</dd><dt>Atendimento</dt><dd>{c.local_atendimento ? <Pill mapa={LOCAL_ATENDIMENTO} valor={c.local_atendimento} /> : '—'}</dd><dt>Categoria relatada</dt><dd>{c.categoria_relatada || '—'}</dd><dt>Categoria confirmada</dt><dd>{c.categoria_confirmada || '—'}</dd>
              <dt>Diagnóstico</dt><dd>{c.diagnostico || '—'}</dd><dt>Causa raiz</dt><dd>{c.causa_raiz || '—'}</dd>
              <dt>Fornecedor</dt><dd>{c.fornecedor || '—'}</dd><dt>Solicitante</dt><dd>{c.solicitante}</dd><dt>Atendente</dt><dd>{c.tecnico || '—'}<HistoricoAtendentes id={c.id} versao={c.tecnico_id} /></dd>
            </dl></div>
            <div className="card"><h2>Datas</h2><dl className="dl">
              {[['Abertura', c.aberto_em], ['Orçamento', c.orcamento_em], ['Aprovação', c.aprovado_em], ['Envio', c.enviado_em], ['Recebido fornecedor', c.recebido_fornecedor_em],
                ['Fim do reparo', c.reparo_fim_em], ['Retorno à loja', c.retorno_loja_em], ['Encerramento', c.encerrado_em]].flatMap(([t, d]) => [<dt key={t}>{t}</dt>, <dd key={t + 'v'}>{dataHora(d)}</dd>])}
              <dt>Equipamento</dt><dd><Pill mapa={STATUS} valor={c.status_equipamento} /></dd>
            </dl></div>
          </div>

          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-topo"><h2>Orçamentos e cotações</h2><span className="muted small">{c.orcamentos.filter((o: any) => o.status !== 'SUBSTITUIDO').length} cotação(ões)</span></div>
            <Tabela linhas={c.orcamentos} vazio="Nenhum orçamento registrado" colunas={[
              { t: 'Nº / versão', c: o => <strong>{o.numero} v{o.versao}</strong> }, { t: 'Fornecedor', c: o => o.fornecedor },
              { t: 'Peças', num: true, c: o => moeda(o.valor_pecas), movel: false }, { t: 'Mão de obra', num: true, c: o => moeda(o.valor_mao_obra), movel: false },
              { t: 'Frete + desl.', num: true, c: o => moeda(Number(o.valor_frete) + Number(o.valor_deslocamento)), movel: false },
              { t: 'Total', num: true, c: o => <strong>{moeda(o.valor_total)}</strong> }, { t: 'Status', c: o => <Pill mapa={STATUS_ORC} valor={o.status} /> },
              { t: 'Decisão', c: o => o.aprovador ? <span className="small">{o.aprovador}: {o.justificativa_decisao}</span> : ['RECEBIDO', 'EM_ANALISE'].includes(o.status) && pode('orcamento.aprovar') ? <button className="btn pequeno primario" onClick={() => setDecidir(o.id)}>Analisar</button> : '—' },
              { t: '', c: o => aberto && pode('orcamento.registrar') && ['RECEBIDO', 'EM_ANALISE', 'APROVADO'].includes(o.status)
                  ? <button className="btn pequeno" title="Gera uma nova versão; a atual fica guardada como substituída" onClick={() => setEditarOrc(o.id)}>Editar</button> : null },
            ]} />
          </div>

          <div className="grade g2">
            <div className="card"><h2>Movimentações</h2>
              <ul className="timeline">{c.movimentacoes.map((m: any) => (
                <li key={m.id}><div className="quando">{dataHora(m.ocorrido_em)} · {m.usuario}</div>
                  <span className="transicao"><Pill mapa={STATUS} valor={m.status_anterior} /> → <Pill mapa={STATUS} valor={m.status_novo} /></span>
                  <div className="small" style={{ marginTop: 3 }}>{m.motivo}{m.documento_transporte && ` · doc. ${m.documento_transporte}`}</div></li>
              ))}</ul>
              {!c.movimentacoes.length && <div className="muted">Nenhuma movimentação.</div>}
            </div>
            <div className="card"><h2>Custos realizados</h2>
              <Tabela linhas={c.custos} vazio="Nenhum custo lançado" colunas={[{ t: 'Tipo', c: x => TIPO_CUSTO[x.tipo] }, { t: 'Competência', c: x => String(x.competencia).slice(0, 7) }, { t: 'Valor', num: true, c: x => moeda(x.valor) }]} />
              {aprovado && <div className="small" style={{ marginTop: 10 }}>Orçado: <strong>{moeda(aprovado.valor_total)}</strong> · Realizado: <strong>{moeda(c.custos.reduce((s: number, x: any) => s + Number(x.valor), 0))}</strong></div>}
            </div>
          </div>

          {modal === 'diag' && <Diagnostico c={c} onFechar={() => setModal('')} onOk={r.recarregar} />}
          {modal === 'transferir' && <TransferirChamado c={c} onFechar={() => setModal('')} onOk={r.recarregar} />}
          {modal === 'orc' && <NovoOrcamento c={c} onFechar={() => setModal('')} onOk={r.recarregar} />}
          {modal === 'encerrar' && <Encerrar c={c} onFechar={() => setModal('')} onOk={r.recarregar} />}
          {modal === 'cancelar' && <Cancelar c={c} onFechar={() => setModal('')} onOk={r.recarregar} />}
          {modal === 'custo' && <LancarCusto inicial={{ equipamento_id: c.equipamento_id, chamado_id: c.id, fornecedor_id: c.fornecedor_id }} rotuloEquip={c.equipamento} onFechar={() => setModal('')} onOk={r.recarregar} />}
          {editarOrc && <EditarOrcamento id={editarOrc} c={c} onFechar={() => setEditarOrc(null)} onOk={r.recarregar} />}
          {decidir && <DecidirOrcamento id={decidir} onFechar={() => setDecidir(null)} onOk={r.recarregar} />}
        </>
      );
    }}</Carregando>
  );
}

/** Detalhe do chamado de serviço: o que foi pedido, o que foi feito, quem e quando. Não tem orçamento nem movimentação. */
function ServicoDetalhe({ c, recarregar }: { c: any; recarregar: () => void }) {
  const { pode, usuario, avisar } = useApp();
  const [modal, setModal] = useState<'' | 'encerrar' | 'cancelar' | 'custo' | 'editar' | 'excluir' | 'transferir'>('');
  const aberto = !['ENCERRADO', 'CANCELADO'].includes(c.situacao);
  const excluido = !!c.excluido_em;
  const podeEditar = !excluido && c.situacao !== 'CANCELADO' && pode('chamado.abrir') && (pode('chamado.tratar') || (c.solicitante_id === usuario?.id && c.situacao === 'ABERTO'));
  const podeExcluirChamado = !excluido && ['ADMIN', 'GESTOR_TI', 'COORDENADOR'].includes(usuario?.perfil ?? '');
  // Chamado aberto com imagem: solução de chamados anteriores com a mesma imagem
  const sug = useCarregar<Sugestao[]>(() => aberto ? api('GET', `/api/chamados/${c.id}/sugestoes-imagem`) : Promise.resolve([]), [c.id, aberto]);
  const [solucaoSugerida, setSolucaoSugerida] = useState('');
  return (
    <>
      <Voltar padrao="/chamados" />
      <div className="topo">
        <div>
          <div className="migalha"><Link para="/chamados">Chamados</Link> / {c.loja_codigo}</div>
          <h1>Chamado nº {c.numero}</h1>
          <div className="muted small" style={{ marginTop: 4 }}>
            <span className="pill p-azul" style={{ marginRight: 6 }}>Serviço</span>{c.categoria_servico} · {c.loja_codigo} – {c.loja}
            {c.equipamento_id && <> · <Link para={'/equipamentos/' + c.equipamento_id}>{c.equipamento}</Link></>}
          </div>
        </div>
        <div className="acoes">
          <Pill mapa={SITUACAO_CHAMADO} valor={c.situacao} /> <Pill mapa={PRIORIDADE} valor={c.prioridade} />
          <button className="btn" onClick={() => imprimirChamado(c, usuario.nome).catch(e => avisar(e.message, 'erro'))} title="Imprimir ou salvar em PDF a ficha deste chamado"><Ic.impressora tamanho={16} />Imprimir</button>
          {podeEditar && <button className="btn" onClick={() => setModal('editar')}>Editar</button>}
          {aberto && !excluido && pode('chamado.tratar') && <button className="btn" onClick={() => setModal('transferir')}>{c.tecnico_id ? 'Transferir' : 'Atribuir atendente'}</button>}
          {aberto && pode('chamado.tratar') && <button className="btn sucesso" onClick={() => setModal('encerrar')}>Encerrar</button>}
          {aberto && pode('chamado.tratar') && <button className="btn perigo" onClick={() => setModal('cancelar')}>Cancelar</button>}
          {c.equipamento_id && !excluido && pode('custo.lancar') && <button className="btn" onClick={() => setModal('custo')}>Lançar custo</button>}
          {podeExcluirChamado && <button className="btn perigo" onClick={() => setModal('excluir')}>Excluir</button>}
        </div>
      </div>
      {excluido && <div className="aviso erro" role="status" style={{ marginBottom: 16 }}>Chamado excluído em {dataHora(c.excluido_em)} por {c.excluido_por_nome || '—'}. Motivo: {c.motivo_exclusao}</div>}
      <div className="grade g3" style={{ marginBottom: 16 }}>
        <div className="card span2"><h2>Serviço</h2><dl className="dl">
          <dt>Categoria</dt><dd>{c.categoria_servico}</dd>
          <dt>O que foi pedido</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{c.relato}</dd>
          <dt>O que foi feito</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{c.solucao || (aberto ? <span className="muted">ainda não executado</span> : '—')}</dd>
          {c.situacao === 'CANCELADO' && <><dt>Motivo do cancelamento</dt><dd>{c.causa_raiz || '—'}</dd></>}
          <dt>Solicitante</dt><dd>{c.solicitante}</dd><dt>{aberto ? 'Atendente' : 'Executado por'}</dt><dd>{c.tecnico || '—'}<HistoricoAtendentes id={c.id} versao={c.tecnico_id} /></dd>
        </dl></div>
        <div className="card"><h2>Datas</h2><dl className="dl">
          <dt>Abertura</dt><dd>{dataHora(c.aberto_em)}</dd>
          <dt>{c.situacao === 'CANCELADO' ? 'Cancelamento' : 'Encerramento'}</dt><dd>{dataHora(c.encerrado_em)}</dd>
          {c.situacao === 'ENCERRADO' && <><dt>Tempo de conclusão</dt><dd>{new Date(c.encerrado_em).getTime() > new Date(c.aberto_em).getTime()
            ? mostrarHoras((new Date(c.encerrado_em).getTime() - new Date(c.aberto_em).getTime()) / 3_600_000) : <span className="muted" title="Registrado já executado: sem duração">registrado já executado</span>}</dd></>}
          {c.situacao === 'ENCERRADO' && <><dt>Tempo gasto</dt><dd>{mostrarMinutos(c.tempo_gasto_min)}</dd></>}
          {c.registro && <><dt>Registro</dt><dd><Link para={'/registros/' + c.registro}>{c.registro}</Link></dd></>}
        </dl></div>
      </div>
      {aberto && (sug.dados?.length ?? 0) > 0 && <div style={{ marginBottom: 16 }}><SugestoesImagem sugestoes={sug.dados!} procurando={false}
        onUsar={pode('chamado.tratar') ? (x => { setSolucaoSugerida(x.solucao); setModal('encerrar'); }) : undefined} /></div>}
      <AnexosChamado onMudou={sug.recarregar} chamadoId={c.id} podeAnexar={!excluido && pode('chamado.abrir') && (aberto || pode('chamado.tratar') || c.solicitante_id === usuario?.id)} />
      {c.custos.length > 0 && <div className="card"><h2>Custos realizados</h2>
        <Tabela linhas={c.custos} colunas={[{ t: 'Tipo', c: x => TIPO_CUSTO[x.tipo] }, { t: 'Competência', c: x => String(x.competencia).slice(0, 7) }, { t: 'Valor', num: true, c: x => moeda(x.valor) }]} />
      </div>}
      {modal === 'transferir' && <TransferirChamado c={c} onFechar={() => setModal('')} onOk={recarregar} />}
      {modal === 'editar' && <EditarServico c={c} onFechar={() => setModal('')} onOk={recarregar} />}
      {modal === 'excluir' && <ExcluirServico c={c} onFechar={() => setModal('')} />}
      {modal === 'encerrar' && <EncerrarServico c={c} sugerida={solucaoSugerida} onFechar={() => { setModal(''); setSolucaoSugerida(''); }} onOk={recarregar} />}
      {modal === 'cancelar' && <Cancelar c={c} onFechar={() => setModal('')} onOk={recarregar} />}
      {modal === 'custo' && <LancarCusto inicial={{ equipamento_id: c.equipamento_id, chamado_id: c.id }} rotuloEquip={c.equipamento} onFechar={() => setModal('')} onOk={recarregar} />}
    </>
  );
}

/** datetime-local (hora local) a partir de uma data ISO. */
const paraLocal = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

function EditarServico({ c, onFechar, onOk }: any) {
  const { ref, avisar } = useApp();
  const encerrado = c.situacao === 'ENCERRADO';
  const dataEditavel = encerrado && c.encerrado_em && new Date(c.encerrado_em).getTime() === new Date(c.aberto_em).getTime();
  const { v, set, setV } = useForm<any>({ loja_id: c.loja_id, categoria_servico_id: c.categoria_servico_id, prioridade: c.prioridade,
                                    relato: c.relato, solucao: c.solucao || '', quando: paraLocal(c.aberto_em),
                                    tempo: c.tempo_gasto_min ? mostrarMinutos(c.tempo_gasto_min).replace(' ', '') : '' });
  const acao = useAcao();
  const lojas = ref.lojas.filter((l: any) => l.ativo !== false || l.id === c.loja_id);
  const falta = v.relato.trim().length < 5 ? 'Descreva o que foi pedido' : encerrado && v.solucao.trim().length < 3 ? 'Descreva o que foi feito'
    : encerrado && minutosDoCampo(v.tempo) === undefined ? 'Confira o tempo gasto' : '';
  const salvar = async () => {
    const r = await acao.executar(() => api('PUT', `/api/chamados/${c.id}/servico`, {
      loja_id: v.loja_id, categoria_servico_id: v.categoria_servico_id, prioridade: v.prioridade, relato: v.relato.trim(),
      solucao: encerrado ? v.solucao.trim() : null, ...(dataEditavel && v.quando ? { aberto_em: new Date(v.quando).toISOString() } : {}),
      tempo_gasto_min: encerrado ? minutosDoCampo(v.tempo) ?? null : null,
    }));
    if (r) { avisar(r.alterado === false ? 'Nada foi alterado' : 'Chamado atualizado'); onOk(); onFechar(); }
  };
  return (
    <Modal titulo={`Editar chamado nº ${c.numero}`} onFechar={onFechar} rodape={<>
      <span className="muted small" style={{ marginRight: 'auto' }}>{falta}</span>
      <button className="btn" onClick={onFechar}>Cancelar</button>
      <button className="btn primario" disabled={!!falta || acao.enviando} onClick={salvar}>Salvar</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <div className="campos">
        <Campo rotulo="Loja" obrigatorio>{c.equipamento_id
          ? <input value={`${c.loja_codigo} – ${c.loja}`} disabled title="Com equipamento, a loja é a do equipamento" />
          : <Opcoes itens={lojas} valor={v.loja_id} onChange={set('loja_id')} rotulo={l => `${l.codigo} – ${l.nome_fantasia}`} vazio={false} />}</Campo>
        <Campo rotulo="Categoria do serviço" obrigatorio><Opcoes itens={(ref.categoriasServico ?? []).filter((x: any) => x.ativo !== false || x.id === c.categoria_servico_id)} valor={v.categoria_servico_id} onChange={set('categoria_servico_id')} rotulo={x => x.nome} vazio={false} /></Campo>
        <Campo rotulo="Prioridade"><select value={v.prioridade} onChange={set('prioridade')}>{Object.entries(PRIORIDADE).map(([k, p]) => <option key={k} value={k}>{p.rotulo}</option>)}</select></Campo>
        {dataEditavel && <Campo rotulo="Data e hora do serviço"><input type="datetime-local" value={v.quando} onChange={set('quando')} /></Campo>}
        <Campo rotulo="O que foi pedido" obrigatorio largo><textarea value={v.relato} onChange={set('relato')} /></Campo>
        {encerrado && <Campo rotulo="O que foi feito" obrigatorio largo><textarea value={v.solucao} onChange={set('solucao')} /></Campo>}
        {encerrado && <Campo rotulo="Tempo gasto"><CampoTempo valor={v.tempo} onChange={t => setV({ ...v, tempo: t })} /></Campo>}
      </div>
    </Modal>
  );
}

function ExcluirServico({ c, onFechar }: any) {
  const { avisar, navegar } = useApp();
  const { v, set } = useForm<any>({ motivo: '' });
  const acao = useAcao();
  const salvar = async () => {
    if (await acao.executar(() => api('POST', `/api/chamados/${c.id}/excluir`, { motivo: v.motivo.trim() }))) {
      avisar(`Chamado nº ${c.numero} excluído`); onFechar(); navegar('/chamados');
    }
  };
  return (
    <Modal titulo={`Excluir chamado nº ${c.numero}`} onFechar={onFechar} rodape={<><button className="btn" onClick={onFechar}>Voltar</button>
      <button className="btn perigo" disabled={acao.enviando || v.motivo.trim().length < 5} onClick={salvar}>Excluir chamado</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <p className="muted small" style={{ marginTop: 0 }}>O chamado sai da lista e das contagens. Ele não é apagado: fica guardado com quem excluiu, quando e o motivo, e pode ser consultado no filtro <strong>Excluídos</strong>.</p>
      <Campo rotulo="Motivo (lançado em duplicidade, aberto por engano…)" obrigatorio largo><textarea value={v.motivo} onChange={set('motivo')} autoFocus /></Campo>
    </Modal>
  );
}

function EncerrarServico({ c, sugerida, onFechar, onOk }: any) {
  const { ref, avisar } = useApp();
  const { v, set, setV } = useForm<any>({ solucao: sugerida || c.solucao || '', categoria_servico_id: c.categoria_servico_id || '', tempo: '' });
  const acao = useAcao();
  const salvar = async () => {
    if (await acao.executar(() => api('POST', `/api/chamados/${c.id}/encerrar`, { solucao: v.solucao, categoria_servico_id: v.categoria_servico_id || null, tempo_gasto_min: minutosDoCampo(v.tempo) ?? null }))) {
      avisar('Chamado de serviço encerrado'); onOk(); onFechar();
    }
  };
  return (
    <Modal titulo="Encerrar chamado de serviço" onFechar={onFechar} rodape={<><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn sucesso" disabled={acao.enviando || v.solucao.trim().length < 3 || minutosDoCampo(v.tempo) === undefined} onClick={salvar}>Encerrar</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <div className="campos">
        <Campo rotulo="Categoria do serviço" largo><Opcoes itens={ref.categoriasServico ?? []} valor={v.categoria_servico_id} onChange={set('categoria_servico_id')} rotulo={x => x.nome} vazio={false} /></Campo>
        <Campo rotulo="O que foi feito" obrigatorio largo><textarea value={v.solucao} onChange={set('solucao')} autoFocus /></Campo>
        <Campo rotulo="Tempo gasto"><CampoTempo valor={v.tempo} onChange={t => setV({ ...v, tempo: t })} /></Campo>
      </div>
    </Modal>
  );
}

function Diagnostico({ c, onFechar, onOk }: any) {
  const { ref, avisar } = useApp();
  const { v, set } = useForm<any>({ diagnostico: c.diagnostico || '', causa_raiz: c.causa_raiz || '', categoria_falha_id: c.categoria_falha_id || c.categoria_falha_relatada_id || '', fornecedor_id: c.fornecedor_id || '', prioridade: c.prioridade });
  const acao = useAcao();
  const salvar = async () => {
    if (await acao.executar(() => api('PUT', '/api/chamados/' + c.id, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x === '' ? null : x]))))) { avisar('Diagnóstico registrado'); onOk(); onFechar(); }
  };
  return (
    <Modal titulo="Diagnóstico técnico" onFechar={onFechar} rodape={<><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn primario" disabled={acao.enviando} onClick={salvar}>Salvar</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <div className="campos">
        <Campo rotulo="Categoria confirmada"><Opcoes itens={ref.categorias} valor={v.categoria_falha_id} onChange={set('categoria_falha_id')} rotulo={x => x.nome} /></Campo>
        <Campo rotulo="Fornecedor responsável"><Opcoes itens={ref.fornecedores.filter((f: any) => f.homologado)} valor={v.fornecedor_id} onChange={set('fornecedor_id')} rotulo={f => f.razao_social} /></Campo>
        <Campo rotulo="Prioridade"><select value={v.prioridade} onChange={set('prioridade')}>{Object.entries(PRIORIDADE).map(([k, p]) => <option key={k} value={k}>{p.rotulo}</option>)}</select></Campo>
        <Campo rotulo="Diagnóstico" largo><textarea value={v.diagnostico} onChange={set('diagnostico')} /></Campo>
        <Campo rotulo="Causa raiz" largo><input value={v.causa_raiz} onChange={set('causa_raiz')} /></Campo>
      </div>
    </Modal>
  );
}

const ITEM_VAZIO = { tipo: 'PECA', descricao: '', quantidade: '1', valor_unitario: '' };
/** Edição de orçamento: carrega a versão atual e grava uma nova versão (a atual fica SUBSTITUIDO). */
function EditarOrcamento({ id, c, onFechar, onOk }: any) {
  const r = useCarregar(() => api('GET', '/api/orcamentos/' + id), [id]);
  return <Carregando {...r}>{() => <NovoOrcamento c={c} base={r.dados} onFechar={onFechar} onOk={onOk} />}</Carregando>;
}

function NovoOrcamento({ c, base, onFechar, onOk }: any) {
  const { ref, avisar } = useApp();
  const { v, set } = useForm<any>(base
    ? { fornecedor_id: base.fornecedor_id, validade: base.validade ? String(base.validade).slice(0, 10) : '',
        condicoes_pagamento: base.condicoes_pagamento || '', fornecedor_unico_justificativa: base.fornecedor_unico_justificativa || '' }
    : { fornecedor_id: c.fornecedor_id || '', validade: '', condicoes_pagamento: '', fornecedor_unico_justificativa: '' });
  const [itens, setItens] = useState<any[]>(base
    ? base.itens.map((i: any) => ({ tipo: i.tipo, servico_id: i.servico_id, descricao: i.descricao, quantidade: String(Number(i.quantidade)), valor_unitario: String(Number(i.valor_unitario)) }))
    : [{ ...ITEM_VAZIO }, { ...ITEM_VAZIO, tipo: 'MAO_DE_OBRA' }]);
  const acao = useAcao();
  const total = itens.reduce((s, i) => s + (Number(i.quantidade) || 0) * (Number(i.valor_unitario) || 0), 0);
  const setItem = (k: number, campo: string, valor: string) => setItens(l => l.map((i, j) => (j === k ? { ...i, [campo]: valor } : i)));
  const salvar = async () => {
    const validos = itens.filter(i => i.descricao && Number(i.valor_unitario) >= 0 && i.valor_unitario !== '');
    const dados = { chamado_id: c.id, ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x === '' ? null : x])), itens: validos };
    const r = await acao.executar(() => base ? api('POST', `/api/orcamentos/${base.id}/nova-versao`, dados) : api('POST', '/api/orcamentos', dados));
    if (r) { avisar(`Orçamento nº ${r.numero} v${r.versao} ${base ? 'alterado' : 'registrado'} (${moeda(r.valor_total)})${r.registro ? ` · registro ${r.registro}` : ''}`); onOk(); onFechar(); }
  };
  return (
    <Modal largo titulo={base ? `Editar orçamento nº ${base.numero} (gera a versão ${base.versao + 1})` : 'Registrar orçamento'} onFechar={onFechar} rodape={<><strong style={{ marginRight: 'auto' }}>Total: {moeda(total)}</strong><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn primario" disabled={acao.enviando || !v.fornecedor_id} onClick={salvar}>{base ? 'Salvar nova versão' : 'Registrar'}</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      {base?.status === 'APROVADO' && <div className="aviso atencao">Este orçamento já foi aprovado. A nova versão volta para aprovação.</div>}
      <div className="campos">
        {base ? <Campo rotulo="Fornecedor"><input disabled value={base.fornecedor} /></Campo> : <Campo rotulo="Fornecedor (homologado)" obrigatorio><Opcoes itens={ref.fornecedores.filter((f: any) => f.homologado && !f.tipos.includes('TRANSPORTADORA'))} valor={v.fornecedor_id} onChange={set('fornecedor_id')} rotulo={f => f.razao_social} /></Campo>}
        <Campo rotulo="Validade"><input type="date" value={v.validade} onChange={set('validade')} /></Campo>
        <Campo rotulo="Condições de pagamento"><input value={v.condicoes_pagamento} onChange={set('condicoes_pagamento')} placeholder="Ex.: 28 dias" /></Campo>
      </div>
      <h3 style={{ marginTop: 16 }}>Itens (peças, mão de obra, frete e deslocamento separados)</h3>
      <div style={{ display: 'grid', gap: 6 }}>
        {itens.map((i, k) => (
          <div key={k} style={{ display: 'grid', gridTemplateColumns: '150px 1fr 80px 120px 32px', gap: 6 }}>
            <select aria-label="Tipo do item" value={i.tipo} onChange={e => setItem(k, 'tipo', e.target.value)}>{Object.entries(TIPO_CUSTO).map(([t, r]) => <option key={t} value={t}>{r}</option>)}</select>
            <input placeholder="Descrição" value={i.descricao} onChange={e => setItem(k, 'descricao', e.target.value)} />
            <input type="number" min="0" step="0.5" title="Quantidade" value={i.quantidade} onChange={e => setItem(k, 'quantidade', e.target.value)} />
            <input type="number" min="0" step="0.01" placeholder="Valor unit." value={i.valor_unitario} onChange={e => setItem(k, 'valor_unitario', e.target.value)} />
            <button className="btn pequeno" title="Remover" onClick={() => setItens(l => l.filter((_, j) => j !== k))}>×</button>
          </div>
        ))}
      </div>
      <button className="btn pequeno" style={{ marginTop: 8 }} onClick={() => setItens(l => [...l, { ...ITEM_VAZIO }])}>+ Item</button>
      <div style={{ marginTop: 14 }}><Campo rotulo="Justificativa de fornecedor único (quando não houver outras cotações)"><input value={v.fornecedor_unico_justificativa} onChange={set('fornecedor_unico_justificativa')} /></Campo></div>
    </Modal>
  );
}

function Encerrar({ c, onFechar, onOk }: any) {
  const { ref, avisar } = useApp();
  const { v, set } = useForm<any>({ categoria_falha_id: c.categoria_falha_id || c.categoria_falha_relatada_id || '', causa_raiz: c.causa_raiz || '', diagnostico: c.diagnostico || '' });
  const acao = useAcao();
  const salvar = async () => { if (await acao.executar(() => api('POST', `/api/chamados/${c.id}/encerrar`, v))) { avisar('Chamado encerrado'); onOk(); onFechar(); } };
  return (
    <Modal titulo="Encerrar chamado" onFechar={onFechar} rodape={<><button className="btn" onClick={onFechar}>Cancelar</button><button className="btn sucesso" disabled={acao.enviando} onClick={salvar}>Encerrar</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      {c.status_equipamento !== 'ATIVO' && <div className="aviso atencao">O equipamento ainda está em “{STATUS[c.status_equipamento]?.rotulo}”. Registre o retorno com teste antes de encerrar.</div>}
      <div className="campos">
        <Campo rotulo="Categoria de falha confirmada" obrigatorio largo><Opcoes itens={ref.categorias} valor={v.categoria_falha_id} onChange={set('categoria_falha_id')} rotulo={x => x.nome} /></Campo>
        <Campo rotulo="Causa raiz" obrigatorio largo><input value={v.causa_raiz} onChange={set('causa_raiz')} /></Campo>
        <Campo rotulo="Diagnóstico final" largo><textarea value={v.diagnostico} onChange={set('diagnostico')} /></Campo>
      </div>
      <p className="muted small">A categoria confirmada alimenta os indicadores de reincidência por equipamento e por modelo.</p>
    </Modal>
  );
}

function Cancelar({ c, onFechar, onOk }: any) {
  const { avisar } = useApp();
  const { v, set } = useForm<any>({ motivo: '', teste_ok: false });
  const acao = useAcao();
  const servico = c.tipo === 'SERVICO';
  const salvar = async () => {
    if (await acao.executar(() => api('POST', `/api/chamados/${c.id}/cancelar`, servico ? { motivo: v.motivo } : v))) {
      avisar(servico ? 'Chamado de serviço cancelado' : 'Chamado cancelado e equipamento de volta a Ativo'); onOk(); onFechar();
    }
  };
  return (
    <Modal titulo="Cancelar chamado" onFechar={onFechar} rodape={<><button className="btn" onClick={onFechar}>Voltar</button><button className="btn perigo" disabled={acao.enviando} onClick={salvar}>Cancelar chamado</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <Campo rotulo={servico ? 'Motivo (pedido duplicado, não será feito…)' : 'Motivo (resolvido sem custo, chamado indevido…)'} obrigatorio><textarea value={v.motivo} onChange={set('motivo')} /></Campo>
      {!servico && <label className="check" style={{ marginTop: 12 }}><input type="checkbox" checked={v.teste_ok} onChange={set('teste_ok')} /> Equipamento testado e funcionando</label>}
    </Modal>
  );
}

/** Transfere o chamado para outro atendente da equipe de TI (ou atribui, se ainda não tem). */
function TransferirChamado({ c, onFechar, onOk }: { c: any; onFechar: () => void; onOk: () => void }) {
  const { avisar } = useApp();
  const r = useCarregar(() => api('GET', `/api/chamados/${c.id}/atendentes`), [c.id]);
  const [para, setPara] = useState('');
  const [motivo, setMotivo] = useState('');
  const acao = useAcao();
  const salvar = async () => {
    const res: any = await acao.executar(() => api('POST', `/api/chamados/${c.id}/transferir`, { tecnico_id: para, motivo: motivo.trim() || null }));
    if (res) { avisar(`Chamado nº ${c.numero} ${c.tecnico_id ? 'transferido' : 'atribuído'} para ${res.tecnico}`); onOk(); onFechar(); }
  };
  const PERFIL: Record<string, string> = { TECNICO: 'Técnico', COORDENADOR: 'Coordenador', GESTOR_TI: 'Gestor de TI' };
  return (
    <Modal titulo={`${c.tecnico_id ? 'Transferir' : 'Atribuir'} chamado nº ${c.numero}`} onFechar={onFechar}
           rodape={<><button className="btn" onClick={onFechar}>Voltar</button>
                    <button className="btn primario" disabled={acao.enviando || !para} onClick={salvar}>{c.tecnico_id ? 'Transferir' : 'Atribuir'}</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <p className="muted small" style={{ marginTop: 0 }}>Atendente atual: <strong>{c.tecnico || 'nenhum'}</strong></p>
      <Carregando {...r}>{() => {
        const lista = (r.dados as any[]).filter(x => x.id !== c.tecnico_id);
        return (
          <div className="form">
            <Campo rotulo="Novo atendente" obrigatorio largo>
              <select value={para} onChange={e => setPara(e.target.value)} autoFocus>
                <option value="">Escolha…</option>
                {lista.map(x => <option key={x.id} value={x.id}>{x.nome} ({PERFIL[x.perfil] ?? x.perfil})</option>)}
              </select>
            </Campo>
            {lista.length === 0 && <div className="aviso atencao">Ninguém mais da equipe de TI tem acesso à loja deste chamado.</div>}
            <Campo rotulo="Motivo (opcional)" largo><input value={motivo} maxLength={300} onChange={e => setMotivo(e.target.value)} placeholder="Ex.: férias, especialidade, troca de turno" /></Campo>
          </div>
        );
      }}</Carregando>
    </Modal>
  );
}

/** Lista curta das transferências do chamado, abaixo do atendente atual. */
function HistoricoAtendentes({ id, versao }: { id: string; versao: string | null }) {
  const r = useCarregar(() => api('GET', `/api/chamados/${id}/transferencias`), [id, versao]);
  const lista = (r.dados as any[] | undefined) ?? [];
  if (!lista.length) return null;
  return (
    <ul className="muted small" style={{ margin: '4px 0 0', paddingLeft: 16 }}>
      {lista.map((t, i) => (
        <li key={i}>{dataHora(t.ocorrido_em)}: {t.payload.de ? <>{t.payload.de.nome} → </> : 'atribuído a '}{t.payload.para.nome}
          {t.usuario && <> (por {t.usuario})</>}{t.payload.motivo && <> · {t.payload.motivo}</>}</li>
      ))}
    </ul>
  );
}
