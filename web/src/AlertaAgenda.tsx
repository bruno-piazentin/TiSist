// Alerta da agenda do dia (barra do topo, ao lado de "Conectado"): mostra quantas tarefas de hoje
// (e atrasadas) ainda estão sem confirmação; ao clicar, abre a agenda do dia para confirmar ou não cada uma.
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { Ic } from './icones';
import { imprimirAgendaDia } from './imprimirAgenda';
import { Modal, Pill, useApp } from './ui';
import { SITUACAO_AGENDA, TIPO_AGENDA, dataLonga, horario, isoLocal } from './pages/Agenda';

const CINCO_MIN = 5 * 60 * 1000;
// Nesta janela o "cancelado" é a tarefa marcada como não realizada
const SITUACAO_DIA = { ...SITUACAO_AGENDA, CONCLUIDO: { rotulo: 'Confirmada', cor: 'verde' }, CANCELADO: { rotulo: 'Não realizada', cor: 'cinza' } };
const dataCurta = (iso: string) => iso.split('-').reverse().slice(0, 2).join('/');

export function AlertaAgenda({ caminho }: { caminho: string }) {
  const { online } = useApp();
  const [itens, setItens] = useState<any[] | null>(null);
  const [aberto, setAberto] = useState(false);
  const [hoje, setHoje] = useState(() => isoLocal(new Date()));

  const carregar = useCallback(async () => {
    const d = isoLocal(new Date());
    setHoje(d);
    try { setItens(await api('GET', `/api/agenda/dia?data=${d}`)); } catch { /* sem conexão: mantém a última lista */ }
  }, []);
  useEffect(() => { if (online) carregar(); }, [carregar, caminho, online]);
  useEffect(() => { const t = setInterval(carregar, CINCO_MIN); return () => clearInterval(t); }, [carregar]);

  if (!itens) return null;
  const pendentes = itens.filter(a => a.situacao === 'AGENDADO').length;
  const rotulo = pendentes ? `Agenda do dia: ${pendentes} tarefa(s) a confirmar` : 'Agenda do dia: nada pendente';
  return <>
    <button type="button" className={'alerta-agenda' + (pendentes ? ' pendente' : '')} onClick={() => { setAberto(true); carregar(); }}
      aria-label={rotulo} title={rotulo} aria-haspopup="dialog">
      <Ic.sino tamanho={18} />
      {pendentes > 0 && <span className="alerta-agenda-n" aria-hidden="true">{pendentes > 99 ? '99+' : pendentes}</span>}
    </button>
    {/* Portal: a barra do topo usa backdrop-filter, que prenderia o modal dentro dela */}
    {aberto && createPortal(<AgendaDoDia itens={itens} hoje={hoje} onMudou={carregar} onFechar={() => setAberto(false)} />, document.body)}
  </>;
}

function AgendaDoDia({ itens, hoje, onMudou, onFechar }: { itens: any[]; hoje: string; onMudou: () => Promise<void>; onFechar: () => void }) {
  const { pode, avisar, navegar, online, usuario } = useApp();
  const [enviando, setEnviando] = useState<string | null>(null);
  const podeGerir = pode('agenda.gerir');
  const atrasados = itens.filter(a => a.data < hoje);
  const doDia = itens.filter(a => a.data === hoje);

  const mudar = async (a: any, situacao: string) => {
    setEnviando(a.id);
    try {
      await api('POST', `/api/agenda/${a.id}/situacao`, { situacao });
      avisar(situacao === 'CONCLUIDO' ? `"${a.titulo}" confirmada` : situacao === 'CANCELADO' ? `"${a.titulo}" marcada como não realizada` : `"${a.titulo}" voltou para agendada`);
      await onMudou();
    } catch (e: any) { avisar(e.message, 'erro'); } finally { setEnviando(null); }
  };

  const item = (a: any, atrasado = false) => {
    const ocupado = enviando === a.id;
    return (
      <li key={a.id} className={'ad-item' + (a.situacao !== 'AGENDADO' ? ' resolvido' : '') + (a.situacao === 'CANCELADO' ? ' cancelado' : '')}>
        <div className="la-hora">{atrasado && <span className="ad-data">{dataCurta(a.data)}</span>}{horario(a)}</div>
        <div className="la-corpo">
          <strong>{a.titulo}</strong>
          <div className="la-meta">
            <Pill mapa={TIPO_AGENDA} valor={a.tipo} />
            {a.situacao !== 'AGENDADO' && <Pill mapa={SITUACAO_DIA} valor={a.situacao} />}
          </div>
          <div className="muted small">
            {[a.loja_codigo && `${a.loja_codigo} – ${a.loja_nome}`, a.responsavel && `Resp.: ${a.responsavel}`, a.fornecedor,
              a.chamado_numero && `Chamado nº ${a.chamado_numero}`].filter(Boolean).join(' · ')}
          </div>
          {podeGerir && (a.situacao === 'AGENDADO'
            ? <div className="ad-acoes">
                <button className="btn sucesso pequeno" disabled={ocupado || !online} onClick={() => mudar(a, 'CONCLUIDO')}><Ic.aprovacoes tamanho={16} />Confirmar</button>
                <button className="btn perigo pequeno" disabled={ocupado || !online} onClick={() => mudar(a, 'CANCELADO')}>Não realizada</button>
              </div>
            : <div className="ad-acoes"><button className="btn pequeno" disabled={ocupado || !online} onClick={() => mudar(a, 'AGENDADO')}>Desfazer</button></div>)}
        </div>
      </li>
    );
  };

  return (
    <Modal titulo="Agenda do dia" onFechar={onFechar} rodape={<>
      <button className="btn" style={{ marginRight: 'auto' }} onClick={() => { onFechar(); navegar('/agenda'); }}><Ic.agenda tamanho={16} />Abrir agenda completa</button>
      <button className="btn" onClick={() => imprimirAgendaDia({ data: hoje, itens, usuario: usuario.nome })}><Ic.impressora tamanho={16} />Imprimir</button>
      <button className="btn primario" onClick={onFechar}>Fechar</button></>}>
      {!online && <div className="aviso atencao">Sem conexão: a confirmação fica disponível quando a conexão voltar.</div>}
      {atrasados.length > 0 && <section className="ad-secao">
        <h3 className="ad-titulo atraso"><Ic.alerta tamanho={16} />Pendentes de dias anteriores ({atrasados.length})</h3>
        <ul className="ad-lista">{atrasados.map(a => item(a, true))}</ul>
      </section>}
      <section className="ad-secao">
        <h3 className="ad-titulo">{dataLonga(hoje)}</h3>
        {doDia.length === 0
          ? <div className="muted" style={{ padding: '4px 0 8px' }}>Nenhuma tarefa agendada para hoje.</div>
          : <ul className="ad-lista">{doDia.map(a => item(a))}</ul>}
      </section>
      {!podeGerir && <p className="muted small" style={{ marginBottom: 0 }}>Somente a equipe de TI confirma as tarefas da agenda.</p>}
    </Modal>
  );
}
