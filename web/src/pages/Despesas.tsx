// Relatório de despesas por período: manutenção (lançada e aprovada sem lançamento) e compra de equipamentos.
import { useMemo, useState } from 'react';
import { api } from '../api';
import { Ic } from '../icones';
import { Carregando, Kpi, Opcoes, TIPO_CUSTO, Tabela, data, irPara, mesAno, moeda, useApp, useCarregar } from '../ui';
import { csvLocal, relatorioLista, type ColunaRel } from '../relatorio';
import { imprimirResumoDespesas } from '../imprimirDespesas';

const ORIGEM: Record<string, string> = { MANUTENCAO: 'Manutenção (lançada)', ORCADO: 'Manutenção aprovada (orçado)', COMPRA: 'Compra de equipamento' };
const TIPO: Record<string, string> = { ...TIPO_CUSTO, EQUIPAMENTO: 'Equipamento' };
const ORDENS = [
  { valor: 'data:desc', rotulo: 'Data (mais recente primeiro)' }, { valor: 'data:asc', rotulo: 'Data (mais antiga primeiro)' },
  { valor: 'valor:desc', rotulo: 'Valor (maior primeiro)' }, { valor: 'valor:asc', rotulo: 'Valor (menor primeiro)' },
];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const mes = (desloc: number) => { const h = new Date(); return [iso(new Date(h.getFullYear(), h.getMonth() + desloc, 1)), iso(new Date(h.getFullYear(), h.getMonth() + desloc + 1, 0))]; };

/** Soma por chave, do maior para o menor. */
const somar = (linhas: any[], chave: (l: any) => string) =>
  Object.entries(linhas.reduce((s: Record<string, number>, l) => { const k = chave(l); s[k] = (s[k] || 0) + Number(l.valor); return s; }, {}))
    .map(([nome, valor]) => ({ nome, valor })).sort((a, b) => b.valor - a.valor);

export function Despesas() {
  const { ref, usuario } = useApp();
  const [periodo, setPeriodo] = useState(() => mes(0));
  const [f, setF] = useState({ loja: '', origem: '', tipo: '', fornecedor: '', departamento: '', ordem: 'data:desc' });
  const set = (k: keyof typeof f) => (v: string) => setF(s => ({ ...s, [k]: v }));
  const [ordem, dir] = f.ordem.split(':');
  const q = new URLSearchParams({ de: periodo[0], ate: periodo[1], loja: f.loja, origem: f.origem, tipo: f.tipo,
                                  fornecedor: f.fornecedor, departamento: f.departamento, ordem, dir }).toString();
  const periodoOk = periodo[0] && periodo[1] && periodo[0] <= periodo[1];
  const r = useCarregar(() => (periodoOk ? api('GET', '/api/despesas?' + q) : Promise.resolve({ linhas: [], limite_atingido: false })), [q]);
  const linhas: any[] = useMemo(() => (r.dados?.linhas || []).map((l: any, i: number) => ({ ...l, _k: i })), [r.dados]);
  const total = linhas.reduce((s, l) => s + Number(l.valor), 0);
  const porOrigem = useMemo(() => Object.fromEntries(somar(linhas, l => l.origem).map(x => [x.nome, x.valor])), [linhas]);
  const porTipo = useMemo(() => somar(linhas, l => TIPO[l.tipo] || l.tipo), [linhas]);
  const porLoja = useMemo(() => somar(linhas, l => `${l.loja_codigo} – ${l.loja}`), [linhas]);

  // Mesmas colunas no PDF e no CSV, na ordem da tela
  const colunas: ColunaRel[] = [
    { t: 'Data', v: l => data(l.data) }, { t: 'Competência', v: l => mesAno(String(l.competencia).slice(0, 7)) },
    { t: 'Loja', v: l => l.loja_codigo }, { t: 'Origem', v: l => ORIGEM[l.origem] }, { t: 'Tipo', v: l => TIPO[l.tipo] || l.tipo },
    { t: 'Equipamento', v: l => l.equipamento ? `${l.equipamento}${l.numero_serie ? ' (' + l.numero_serie + ')' : ''}` : '' },
    { t: 'Descrição', v: l => l.descricao || '' }, { t: 'Fornecedor', v: l => l.fornecedor || '' },
    { t: 'Chamado', v: l => l.chamado_numero || '' }, { t: 'Documento / NF', v: l => l.documento || '' },
    { t: 'Departamento', v: l => l.departamento || '' },
  ];
  const nomeRef = (lista: any[], id: string, campo: string) => lista.find(x => x.id === id)?.[campo];
  const subtitulo = [
    `${data(periodo[0])} a ${data(periodo[1])}`,
    f.loja && 'Loja ' + nomeRef(ref.lojas, f.loja, 'codigo'), f.origem && ORIGEM[f.origem], f.tipo && TIPO[f.tipo],
    f.fornecedor && nomeRef(ref.fornecedores, f.fornecedor, 'razao_social'), f.departamento && nomeRef(ref.departamentos, f.departamento, 'nome'),
    `Total ${moeda(total)}`, usuario.nome,
  ].filter(Boolean).join(' · ');
  const gerarPdf = () => relatorioLista('Despesas por período', subtitulo, [...colunas, { t: 'Valor', v: l => moeda(l.valor) }], linhas);
  const filtrosTexto = [
    f.loja && 'Loja ' + nomeRef(ref.lojas, f.loja, 'codigo'), f.origem && ORIGEM[f.origem], f.tipo && TIPO[f.tipo],
    f.fornecedor && nomeRef(ref.fornecedores, f.fornecedor, 'razao_social'), f.departamento && nomeRef(ref.departamentos, f.departamento, 'nome'),
  ].filter(Boolean) as string[];
  const imprimirResumo = () => imprimirResumoDespesas({
    periodo: `${data(periodo[0])} a ${data(periodo[1])}`, filtros: filtrosTexto, total, qtd: linhas.length,
    porOrigem: Object.entries(ORIGEM).map(([k, nome]) => ({ nome, valor: porOrigem[k] || 0 })), porTipo, porLoja, usuario: usuario.nome,
  });
  const gerarCsv = () => csvLocal(`despesas-${periodo[0]}-a-${periodo[1]}`,
    [...colunas, { t: 'Valor', v: l => String(l.valor).replace('.', ',') }], linhas);

  return (
    <>
      <div className="topo">
        <div><div className="migalha">Relatórios</div><h1>Despesas por período</h1></div>
        <div className="acoes">
          <button className="btn" disabled={!linhas.length} onClick={imprimirResumo} title="Totais por tipo e por loja, sem a lista de despesas"><Ic.impressora tamanho={16} /> Imprimir resumo</button>
          <button className="btn" disabled={!linhas.length} onClick={gerarPdf}>Relatório (PDF)</button>
          <button className="btn" disabled={!linhas.length} onClick={gerarCsv}>Exportar CSV</button>
        </div>
      </div>
      <div className="filtros">
        <label className="small">De <input type="date" value={periodo[0]} onChange={e => setPeriodo(p => [e.target.value, p[1]])} /></label>
        <label className="small">até <input type="date" value={periodo[1]} onChange={e => setPeriodo(p => [p[0], e.target.value])} /></label>
        <button className="btn pequeno" onClick={() => setPeriodo(mes(0))}>Este mês</button>
        <button className="btn pequeno" onClick={() => setPeriodo(mes(-1))}>Mês anterior</button>
        <button className="btn pequeno" onClick={() => { const a = new Date().getFullYear(); setPeriodo([`${a}-01-01`, `${a}-12-31`]); }}>Este ano</button>
      </div>
      <div className="filtros">
        <Opcoes itens={ref.lojas} valor={f.loja} onChange={set('loja')} vazio="Todas as lojas" rotulo={l => `${l.codigo} – ${l.nome_fantasia}`} />
        <Opcoes itens={Object.entries(ORIGEM).map(([id, nome]) => ({ id, nome }))} valor={f.origem} onChange={set('origem')} vazio="Todas as origens" rotulo={o => o.nome} />
        <Opcoes itens={Object.entries(TIPO).map(([id, nome]) => ({ id, nome }))} valor={f.tipo} onChange={set('tipo')} vazio="Todos os tipos" rotulo={o => o.nome} />
        <Opcoes itens={ref.fornecedores} valor={f.fornecedor} onChange={set('fornecedor')} vazio="Todos os fornecedores" rotulo={x => x.razao_social} />
        <Opcoes itens={ref.departamentos} valor={f.departamento} onChange={set('departamento')} vazio="Todos os departamentos" rotulo={x => x.nome} />
        <select aria-label="Ordenar por" value={f.ordem} onChange={e => set('ordem')(e.target.value)}>
          {ORDENS.map(o => <option key={o.valor} value={o.valor}>Ordenar: {o.rotulo}</option>)}
        </select>
      </div>
      {!periodoOk && <div className="aviso erro" role="alert">Informe o período: a data inicial deve ser anterior ou igual à final.</div>}

      <Carregando {...r}>{() => <>
        {r.dados.limite_atingido && <div className="aviso atencao">Mostrando as primeiras 5.000 despesas. Reduza o período ou use os filtros para ver todas.</div>}
        <div className="grade g4" style={{ marginBottom: 16 }}>
          <Kpi rotulo="Total no período" valor={moeda(total)} sub={`${linhas.length} despesa(s)`} />
          {Object.entries(ORIGEM).map(([k, nome]) => <Kpi key={k} rotulo={nome} valor={moeda(porOrigem[k] || 0)} />)}
        </div>
        <div className="grade g3">
          <div className="card span2">
            <div className="card-topo"><h2>Despesas</h2><strong>{moeda(total)}</strong></div>
            <Tabela linhas={linhas} chave="_k" vazio="Nenhuma despesa no período com esses filtros"
              onClick={l => irPara(l.chamado_id ? '/chamados/' + l.chamado_id : l.equipamento_id ? '/equipamentos/' + l.equipamento_id : '/despesas')}
              colunas={[
                { t: 'Data', c: l => <>{data(l.data)}<div className="muted small">comp. {mesAno(String(l.competencia).slice(0, 7))}</div></> },
                { t: 'Loja', c: l => l.loja_codigo },
                { t: 'Origem / tipo', c: l => <>{ORIGEM[l.origem]}<div className="muted small">{TIPO[l.tipo] || l.tipo}{l.descricao ? ' · ' + l.descricao : ''}</div></> },
                { t: 'Equipamento', movel: false, c: l => l.equipamento ? <>{l.equipamento}<div className="muted small">{l.chamado_numero ? 'chamado ' + l.chamado_numero : l.numero_serie}</div></> : '—' },
                { t: 'Fornecedor', movel: false, c: l => l.fornecedor || '—' },
                { t: 'Valor', num: true, c: l => <span style={{ color: Number(l.valor) < 0 ? 'var(--vermelho)' : undefined }}>{moeda(l.valor)}</span> },
              ]} />
          </div>
          <div className="card">
            <h2>Por tipo</h2>
            <Tabela linhas={porTipo} chave="nome" vazio="—" colunas={[{ t: 'Tipo', c: x => x.nome }, { t: 'Valor', num: true, c: x => moeda(x.valor) }]} />
            <h2 style={{ marginTop: 20 }}>Por loja</h2>
            <Tabela linhas={porLoja} chave="nome" vazio="—" colunas={[{ t: 'Loja', c: x => x.nome }, { t: 'Valor', num: true, c: x => moeda(x.valor) }]} />
          </div>
        </div>
        <p className="muted small" style={{ marginTop: 12 }}>
          Manutenção lançada entra pela competência (mês): um período parcial traz o mês inteiro. Manutenção aprovada entra pelo valor orçado,
          na data da aprovação, até o custo real ser lançado. Compra de equipamento entra pela data de aquisição do cadastro.
        </p>
      </>}</Carregando>
    </>
  );
}
