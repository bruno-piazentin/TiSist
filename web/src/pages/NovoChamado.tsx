// Abrir chamado pela tela Chamados: de serviço (configuração de impressora, relatório, usuário, importação de
// vendas...) ou de equipamento (procura o equipamento e usa a mesma abertura da tela do equipamento).
import { useEffect, useState } from 'react';
import { acaoOffline, api } from '../api';
import { uuid } from '../offline';
import { Campo, Carregando, Link, Modal, Opcoes, PRIORIDADE, STATUS, Pill, Tabela, useAcao, useApp, useCarregar, useForm } from '../ui';
import { AbrirChamado } from './Equipamentos';
import { CampoTempo, minutosDoCampo } from '../CampoTempo';
import { SeletorAnexos, SugestoesImagem, enviarAnexos, useSugestoesImagem, type Sugestao } from './AnexosChamado';

/** "agora" no formato do campo datetime-local (hora local). */
function agoraLocal() {
  const d = new Date(); d.setSeconds(0, 0);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function NovoChamado({ onFechar, onOk }: { onFechar: () => void; onOk: () => void }) {
  const [tipo, setTipo] = useState<'' | 'servico' | 'equipamento'>('');
  const [equip, setEquip] = useState<string | null>(null);
  if (tipo === 'servico') return <ChamadoServico onFechar={onFechar} onOk={onOk} />;
  if (tipo === 'equipamento' && equip) return <AbrirEquipamento id={equip} onFechar={onFechar} onOk={onOk} />;
  if (tipo === 'equipamento') return <EscolherEquipamento onVoltar={() => setTipo('')} onFechar={onFechar} onEscolher={setEquip} />;
  return (
    <Modal titulo="Abrir chamado" onFechar={onFechar} rodape={<button className="btn" onClick={onFechar}>Cancelar</button>}>
      <p className="muted small" style={{ marginTop: 0 }}>Escolha o tipo de chamado.</p>
      <div className="escolha-chamado">
        <button type="button" className="escolha-opcao" onClick={() => setTipo('servico')}>
          <strong>Serviço</strong>
          <span>Configuração de impressora, ajuste de relatório, criação de usuário, importação de vendas e outros serviços, sem equipamento com defeito.</span>
        </button>
        <button type="button" className="escolha-opcao" onClick={() => setTipo('equipamento')}>
          <strong>Equipamento</strong>
          <span>Defeito, manutenção preventiva, instalação ou troca de um equipamento cadastrado.</span>
        </button>
      </div>
    </Modal>
  );
}

/** Procura o equipamento pelo nome, série, patrimônio ou modelo. */
function EscolherEquipamento({ onVoltar, onFechar, onEscolher }: { onVoltar: () => void; onFechar: () => void; onEscolher: (id: string) => void }) {
  const [busca, setBusca] = useState('');
  const [termo, setTermo] = useState('');
  useEffect(() => { const t = setTimeout(() => setTermo(busca.trim()), 350); return () => clearTimeout(t); }, [busca]);
  const r = useCarregar(() => termo.length >= 2 ? api<any[]>('GET', `/api/equipamentos?q=${encodeURIComponent(termo)}&limit=30`) : Promise.resolve([] as any[]), [termo]);
  return (
    <Modal largo titulo="Abrir chamado de equipamento" onFechar={onFechar} rodape={<><button className="btn" style={{ marginRight: 'auto' }} onClick={onVoltar}>Voltar</button><button className="btn" onClick={onFechar}>Cancelar</button></>}>
      <Campo rotulo="Procurar o equipamento" largo>
        <input type="search" value={busca} onChange={e => setBusca(e.target.value)} placeholder="Descrição, nº de série, patrimônio ou modelo" autoFocus />
      </Campo>
      <div style={{ marginTop: 12 }}>
        {termo.length < 2
          ? <div className="muted small">Digite ao menos 2 letras.</div>
          : <Carregando {...r}>{() => <Tabela linhas={r.dados!} onClick={l => onEscolher(l.id)} vazio="Nenhum equipamento encontrado" colunas={[
              { t: 'Equipamento', c: l => <><strong>{l.descricao}</strong><div className="muted small mono">{l.numero_serie}</div></> },
              { t: 'Modelo', c: l => <span className="mono">{l.modelo}</span>, movel: false },
              { t: 'Loja', c: l => l.loja_codigo },
              { t: 'Status', c: l => <Pill mapa={STATUS} valor={l.status} /> },
            ]} />}</Carregando>}
      </div>
    </Modal>
  );
}

function AbrirEquipamento({ id, onFechar, onOk }: { id: string; onFechar: () => void; onOk: () => void }) {
  const r = useCarregar(() => api('GET', '/api/equipamentos/' + id), [id]);
  if (r.erro || r.carregando) return (
    <Modal titulo="Abrir chamado" onFechar={onFechar}><Carregando {...r}>{() => null}</Carregando></Modal>
  );
  return <AbrirChamado e={r.dados} onFechar={onFechar} onOk={onOk} />;
}

/** Chamado de serviço: loja, categoria, o que foi pedido e, se já foi feito, o que foi feito e quando. */
function ChamadoServico({ onFechar, onOk }: { onFechar: () => void; onOk: () => void }) {
  const { ref, pode, avisar } = useApp();
  const lojas = ref.lojas.filter((l: any) => l.ativo !== false);
  const tecnico = pode('chamado.tratar');
  const { v, set, setV } = useForm<any>({
    loja_id: lojas.length === 1 ? lojas[0].id : '', categoria_servico_id: '', prioridade: 'MEDIA', relato: '',
    executado: tecnico, solucao: '', quando: agoraLocal(), tempo: '',
  });
  const acao = useAcao();
  const [feito, setFeito] = useState<any>(null);
  const [anexos, setAnexos] = useState<File[]>([]);
  const [enviandoAnexo, setEnviandoAnexo] = useState('');
  const sug = useSugestoesImagem(anexos);
  // Usar a solução de um chamado anterior com a mesma imagem: preenche o que foi feito (e a categoria, se vazia)
  const usarSolucao = (x: Sugestao) => {
    setV({ ...v, executado: tecnico ? true : v.executado, solucao: x.solucao,
           categoria_servico_id: v.categoria_servico_id || x.categoria_servico_id || '' });
    avisar(tecnico ? `Solução do chamado nº ${x.numero} copiada para "O que foi feito": confira antes de registrar` : `Solução do chamado nº ${x.numero}: ${x.solucao}`, 'info');
  };
  const falta = !v.loja_id ? 'Escolha a loja' : !v.categoria_servico_id ? 'Escolha a categoria do serviço'
    : v.relato.trim().length < 5 ? 'Descreva o que foi pedido' : v.executado && v.solucao.trim().length < 3 ? 'Descreva o que foi feito'
    : v.executado && minutosDoCampo(v.tempo) === undefined ? 'Confira o tempo gasto' : '';

  const enviar = async (outro: boolean) => {
    const quando = v.executado && v.quando ? new Date(v.quando).toISOString() : undefined;
    const cat = ref.categoriasServico.find((c: any) => c.id === v.categoria_servico_id);
    const r = await acao.executar(() => acaoOffline('ABRIR_CHAMADO', {
      id: uuid(), tipo: 'SERVICO', loja_id: v.loja_id, categoria_servico_id: v.categoria_servico_id, prioridade: v.prioridade,
      relato: v.relato.trim(), executado: v.executado, solucao: v.executado ? v.solucao.trim() : null, ...(quando ? { aberto_em: quando } : {}),
      tempo_gasto_min: v.executado ? minutosDoCampo(v.tempo) ?? null : null,
    }, `Serviço: ${cat?.nome ?? ''} – ${v.relato.slice(0, 60)}`));
    if (!r) return;
    onOk();
    // Anexos: enviados depois que o chamado existe (na fila offline não vão: anexe pelo chamado depois)
    let anexo = { enviados: 0, falhas: [] as string[] };
    if (anexos.length && !r.enfileirado) {
      anexo = await enviarAnexos(r.resultado.id, anexos, (n, t) => setEnviandoAnexo(`Enviando anexo ${Math.min(n + 1, t)} de ${t}…`));
      setEnviandoAnexo('');
    }
    if (r.enfileirado) { avisar(anexos.length ? 'Sem conexão: chamado guardado na fila offline, SEM os anexos. Anexe pelo chamado quando a conexão voltar.' : 'Sem conexão: chamado guardado na fila offline', 'info'); if (!outro) onFechar(); }
    else if (outro) avisar(`Chamado nº ${r.resultado.numero} ${v.executado ? 'registrado (encerrado)' : 'aberto'}${anexo.falhas.length ? '. Anexos não enviados: ' + anexo.falhas.join(' · ') : ''}`, anexo.falhas.length ? 'erro' : undefined);
    else { setFeito({ ...r.resultado, executado: v.executado, anexos: anexo }); return; }
    // "Registrar e abrir outro": mantém loja, categoria e data; limpa os textos e os anexos
    setV({ ...v, relato: '', solucao: '', tempo: '' }); setAnexos([]);
  };

  if (feito) return (
    <Modal titulo={`Chamado nº ${feito.numero} ${feito.executado ? 'registrado' : 'aberto'}`} onFechar={onFechar}
      rodape={<><Link para={'/chamados/' + feito.id} className="btn">Ver chamado</Link><button className="btn primario" onClick={onFechar}>Fechar</button></>}>
      <div className="aviso ok">{feito.executado ? 'Serviço registrado como executado (chamado encerrado).' : 'Chamado de serviço aberto. Encerre-o quando o serviço for feito.'}</div>
      {feito.anexos?.enviados > 0 && <div className="muted small" style={{ marginBottom: 6 }}>{feito.anexos.enviados === 1 ? '1 arquivo anexado.' : `${feito.anexos.enviados} arquivos anexados.`}</div>}
      {feito.anexos?.falhas.length > 0 && <div className="aviso atencao" role="alert">Não foi possível anexar: {feito.anexos.falhas.join(' · ')}. Anexe de novo pelo chamado.</div>}
      {feito.registro && <div className="muted small">Registro <Link para={'/registros/' + feito.registro}>{feito.registro}</Link> (use este número se precisar cancelar)</div>}
    </Modal>
  );

  return (
    <Modal titulo="Chamado de serviço" onFechar={onFechar} rodape={<>
      <span className="muted small" style={{ marginRight: 'auto' }}>{falta}</span>
      <button className="btn" onClick={onFechar}>Cancelar</button>
      <button className="btn" disabled={!!falta || acao.enviando || !!enviandoAnexo} onClick={() => enviar(true)}>Registrar e abrir outro</button>
      <button className="btn primario" disabled={!!falta || acao.enviando || !!enviandoAnexo} onClick={() => enviar(false)}>{enviandoAnexo || (v.executado ? 'Registrar serviço' : 'Abrir chamado')}</button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <div className="campos">
        <Campo rotulo="Loja" obrigatorio><Opcoes itens={lojas} valor={v.loja_id} onChange={set('loja_id')} rotulo={l => `${l.codigo} – ${l.nome_fantasia}`} /></Campo>
        <Campo rotulo="Categoria do serviço" obrigatorio>
          <Opcoes itens={ref.categoriasServico ?? []} valor={v.categoria_servico_id} onChange={set('categoria_servico_id')} rotulo={c => c.nome} />
        </Campo>
        <Campo rotulo="Prioridade"><select value={v.prioridade} onChange={set('prioridade')}>{Object.entries(PRIORIDADE).map(([k, p]) => <option key={k} value={k}>{p.rotulo}</option>)}</select></Campo>
        <Campo rotulo="O que foi pedido" obrigatorio largo>
          <textarea value={v.relato} onChange={set('relato')} placeholder="Ex.: criar o usuário do novo caixa da loja 005; importar as vendas de 20/12" autoFocus />
        </Campo>
      </div>
      {tecnico && <label className="check" style={{ marginTop: 12 }}><input type="checkbox" checked={v.executado} onChange={set('executado')} /> Serviço já executado (registra o chamado encerrado)</label>}
      {v.executado && (
        <div className="campos" style={{ marginTop: 10 }}>
          <Campo rotulo="O que foi feito" obrigatorio largo><textarea value={v.solucao} onChange={set('solucao')} placeholder="Ex.: usuário criado no PDV e no retaguarda, senha provisória entregue ao gerente" /></Campo>
          <Campo rotulo="Data e hora do serviço"><input type="datetime-local" value={v.quando} max={agoraLocal()} onChange={set('quando')} /></Campo>
          <Campo rotulo="Tempo gasto"><CampoTempo valor={v.tempo} onChange={t => setV({ ...v, tempo: t })} /></Campo>
        </div>
      )}
      <div className="campos" style={{ marginTop: 12 }}>
        <Campo rotulo="Anexos (prints, fotos e documentos do problema)" largo>
          <SeletorAnexos arquivos={anexos} onMudar={setAnexos} desabilitado={acao.enviando || !!enviandoAnexo} />
        </Campo>
      </div>
      <SugestoesImagem sugestoes={sug.sugestoes} procurando={sug.procurando} onUsar={tecnico ? usarSolucao : undefined} />
      {(ref.categoriasServico ?? []).length === 0 && <div className="aviso atencao" style={{ marginTop: 12 }}>Nenhuma categoria de serviço cadastrada: cadastre em Cadastros base → Categorias de serviço.</div>}
    </Modal>
  );
}
