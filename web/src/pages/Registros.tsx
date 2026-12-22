// Registros de operação: consultar o que um registro fez e cancelar tudo o que ele fez (Gestor de TI e Coordenador).
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { Campo, Carregando, Link, Modal, Tabela, dataHora, irPara, useAcao, useApp, useCarregar } from '../ui';
import { DescricaoEvento, TITULO_EVENTO } from './Equipamentos';

function BuscaRegistro({ inicial = '' }: { inicial?: string }) {
  const [numero, setNumero] = useState(inicial);
  const ir = (ev: FormEvent) => { ev.preventDefault(); if (numero.trim()) irPara('/registros/' + encodeURIComponent(numero.trim())); };
  return (
    <form className="busca-agenda" onSubmit={ir} role="search" style={{ marginBottom: 16 }}>
      <input value={numero} onChange={ev => setNumero(ev.target.value)} placeholder="Número do registro, ex.: 2026-000123" aria-label="Número do registro" />
      <button className="btn primario" type="submit" disabled={!numero.trim()}>Consultar</button>
    </form>
  );
}

export function Registros({ numero }: { numero?: string }) {
  return numero ? <RegistroDetalhe numero={numero} key={numero} /> : <ListaRegistros />;
}

function ListaRegistros() {
  const r = useCarregar(() => api<any[]>('GET', '/api/registros'), []);
  return (
    <>
      <div className="topo"><div><h1>Registros</h1>
        <div className="muted small" style={{ marginTop: 4 }}>Cada ação gravada recebe um número de registro. Consulte um registro para ver o que ele fez e, se preciso, cancelar.</div></div></div>
      <BuscaRegistro />
      <div className="card">
        <h2>Últimos registros</h2>
        <Carregando {...r}>{() => (
          <Tabela linhas={r.dados!} chave="numero" onClick={l => irPara('/registros/' + l.numero)} vazio="Nenhum registro ainda"
            colunas={[
              { t: 'Registro', c: l => <span className="mono">{l.numero}</span> },
              { t: 'Data', c: l => dataHora(l.criado_em) },
              { t: 'Usuário', c: l => l.usuario || 'sistema' },
              { t: 'Ação', c: l => TITULO_EVENTO[l.primeiro_tipo] || l.primeiro_tipo },
              { t: 'Equipamento', c: l => l.equipamento || '—' },
              { t: 'Situação', c: l => l.cancelado_por_numero ? <span className="pill p-vermelho">cancelado</span>
                                    : l.cancela_numero ? <span className="pill p-cinza">cancela {l.cancela_numero}</span> : '' },
            ]} />
        )}</Carregando>
      </div>
    </>
  );
}

function RegistroDetalhe({ numero }: { numero: string }) {
  const [modal, setModal] = useState(false);
  const r = useCarregar(() => api<any>('GET', '/api/registros/' + encodeURIComponent(numero)), [numero]);
  return (
    <>
      <div className="migalha"><Link para="/registros">Registros</Link> / {numero}</div>
      <BuscaRegistro inicial={numero} />
      <Carregando {...r}>{() => {
        const g = r.dados!;
        return (
          <>
            <div className="topo">
              <div><h1>Registro <span className="mono">{g.numero}</span></h1>
                <div className="muted small" style={{ marginTop: 4 }}>{dataHora(g.criado_em)} · {g.usuario || 'sistema'}</div></div>
              {g.pode_cancelar && !g.bloqueio && <div className="acoes"><button className="btn perigo" onClick={() => setModal(true)}>Cancelar registro</button></div>}
            </div>
            {g.cancela_numero && <div className="aviso info">Este registro é o cancelamento do registro <Link para={'/registros/' + g.cancela_numero}>{g.cancela_numero}</Link>. Motivo: {g.motivo}</div>}
            {g.cancelado && <div className="aviso atencao">Cancelado pelo registro <Link para={'/registros/' + g.cancelado.numero}>{g.cancelado.numero}</Link> em {dataHora(g.cancelado.criado_em)} por {g.cancelado.usuario}. Motivo: {g.cancelado.motivo}</div>}
            {g.pode_cancelar && g.bloqueio && <div className="aviso atencao">Este registro não pode ser cancelado agora: {g.bloqueio}</div>}
            <div className="card">
              <h2>O que este registro fez</h2>
              <ul className="timeline">
                {g.eventos.map((ev: any) => (
                  <li key={ev.id}>
                    <div className="quando">{dataHora(ev.ocorrido_em)}{ev.equipamento_id && <> · <Link para={'/equipamentos/' + ev.equipamento_id}>{ev.equipamento}</Link> <span className="mono muted">{ev.numero_serie}</span></>}</div>
                    <div className="titulo">{TITULO_EVENTO[ev.tipo] || ev.tipo}</div>
                    <DescricaoEvento ev={ev} />
                  </li>
                ))}
              </ul>
            </div>
            {modal && <CancelarRegistro g={g} onFechar={() => setModal(false)} onOk={r.recarregar} />}
          </>
        );
      }}</Carregando>
    </>
  );
}

function CancelarRegistro({ g, onFechar, onOk }: { g: any; onFechar: () => void; onOk: () => void }) {
  const { avisar } = useApp();
  const [motivo, setMotivo] = useState('');
  const acao = useAcao();
  const p = g.previa || {};
  const qtd = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;
  const itens = [
    p.movimentacoes ? `${qtd(p.movimentacoes, 'movimentação desfeita', 'movimentações desfeitas')}: o equipamento volta ao status, local e loja de antes` : null,
    p.custos ? qtd(p.custos, 'custo estornado', 'custos estornados') : null,
    p.orcamentos ? `${qtd(p.orcamentos, 'orçamento', 'orçamentos')}: registrado por este registro fica cancelado; aprovação, reprovação ou nova versão é desfeita` : null,
    p.baixas ? `${qtd(p.baixas, 'pedido de baixa ou descarte', 'pedidos de baixa ou descarte')}: o pedido fica cancelado, ou a decisão é desfeita e ele volta para aprovação` : null,
    p.chamados ? qtd(p.chamados, 'chamado cancelado', 'chamados cancelados') : null,
    p.cadastros_cancelados ? `${qtd(p.cadastros_cancelados, 'equipamento fica', 'equipamentos ficam')} com "Cadastro cancelado": sai das listas e a série e o patrimônio ficam livres` : null,
    p.equipamentos > (p.cadastros_cancelados || 0) ? `${qtd(p.equipamentos - (p.cadastros_cancelados || 0), 'equipamento', 'equipamentos')}: os dados de cadastro alterados (nota fiscal, valor, garantia etc.) voltam a como estavam` : null,
  ].filter(Boolean) as string[];
  const enviar = async () => {
    const r = await acao.executar(() => api<any>('POST', `/api/registros/${encodeURIComponent(g.numero)}/cancelar`, { motivo }));
    if (r) { avisar(`Registro ${g.numero} cancelado. Registro do cancelamento: ${r.registro}`); onOk(); onFechar(); }
  };
  return (
    <Modal titulo={`Cancelar o registro ${g.numero}`} onFechar={onFechar} rodape={<><button className="btn" onClick={onFechar}>Voltar</button>
      <button className="btn perigo" disabled={motivo.trim().length < 5 || acao.enviando} onClick={enviar}>Confirmar cancelamento</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <div className="aviso atencao">Tudo o que este registro fez será desfeito de uma vez. O histórico continua com tudo registrado.</div>
      <h3 style={{ marginTop: 12 }}>Ao confirmar</h3>
      <ul>{itens.map(t => <li key={t}>{t}</li>)}</ul>
      <div style={{ marginTop: 12 }}><Campo rotulo="Motivo do cancelamento" obrigatorio largo>
        <textarea value={motivo} onChange={ev => setMotivo(ev.target.value)} placeholder="Ex.: chamado aberto no equipamento errado" autoFocus /></Campo></div>
    </Modal>
  );
}
