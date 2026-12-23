// Seção "Backup" da tela Parâmetros: situação do serviço de backup, "Fazer backup agora", escolha da pasta da
// segunda cópia (redundância) e as últimas execuções. Quem executa é o serviço de backup do servidor.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Campo, Carregando, Tabela, dataHora, useAcao, useApp, useCarregar } from '../ui';
import { PainelCopiaLocal } from '../CopiaLocalUi';

const SEM_COPIA = '';

export const tamanho = (b: unknown) => {
  const n = Number(b);
  if (b === null || b === undefined || !Number.isFinite(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString('pt-BR', { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${u[i]}`;
};

function origemTexto(e: any) {
  const o = String(e.origem || '');
  if (o === 'diario') return 'Automático (diário)';
  if (o === 'inicio') return 'Ao iniciar o serviço';
  if (o === 'tela') return `Pela tela${e.pedido_por_nome ? ` (${e.pedido_por_nome})` : ''}`;
  if (o === 'manual') return 'Comando sisti backup';
  if (o === 'antes-restaurar') return 'Antes de restaurar';
  if (o.startsWith('antes-')) return `Antes de atualizar para ${o.slice(6)}`;
  return o;
}

const SITUACAO: Record<string, { rotulo: string; cor: string }> = {
  OK: { rotulo: 'Feito', cor: 'verde' }, PARCIAL: { rotulo: 'Só na pasta principal', cor: 'ambar' }, ERRO: { rotulo: 'Falhou', cor: 'vermelho' },
  EXECUTANDO: { rotulo: 'Em andamento', cor: 'azul' }, PENDENTE: { rotulo: 'Aguardando o serviço', cor: 'cinza' },
};

/** Motivo para a pasta não servir à segunda cópia (vazio = serve). */
function motivoPasta(p: any) {
  if (p.mesmo_disco_principal) return 'mesmo disco do backup principal';
  if (!p.montado) return 'não é um disco ou compartilhamento montado';
  if (!p.gravavel) return 'sem permissão de gravação';
  return '';
}

export function SecaoBackup() {
  const { avisar } = useApp();
  const r = useCarregar(() => api<any>('GET', '/api/backup'), []);
  const acao = useAcao();
  const [base, setBase] = useState<string | null>(null);      // pasta escolhida (null = ainda a gravada)
  const [sub, setSub] = useState('');
  const pedido = useRef<number | null>(null);

  const d = r.dados;
  // Enquanto houver pedido em andamento, atualiza a cada 3 s
  useEffect(() => {
    if (!d?.andamento?.length) return;
    const t = setTimeout(r.recarregar, 3000);
    return () => clearTimeout(t);
  }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  // Aviso quando o backup pedido nesta tela termina
  useEffect(() => {
    if (!pedido.current || !d) return;
    const e = d.execucoes.find((x: any) => x.id === pedido.current);
    if (!e || ['PENDENTE', 'EXECUTANDO'].includes(e.situacao)) return;
    pedido.current = null;
    if (e.situacao === 'OK') avisar(`Backup feito: ${e.arquivo}${e.copia_ok ? ' (também na segunda pasta)' : ''}`);
    else if (e.situacao === 'PARCIAL') avisar(`Backup feito só na pasta principal: ${e.mensagem}`, 'erro');
    else avisar(`O backup falhou: ${e.mensagem || 'veja o log do serviço de backup'}`, 'erro');
  }, [d, avisar]);

  const fazerBackup = async () => {
    const x = await acao.executar(() => api<any>('POST', '/api/backup/executar'));
    if (x) { pedido.current = Number(x.id); avisar('Backup pedido. Ele aparece abaixo quando terminar.', 'info'); r.recarregar(); }
  };
  const verificarPastas = async () => {
    if (await acao.executar(() => api('POST', '/api/backup/verificar-pastas'))) r.recarregar();
  };
  const salvarPasta = async (valor: string) => {
    const x = await acao.executar(() => api('PUT', '/api/configuracoes/BACKUP', { valores: { backup_copia_pasta: valor } }));
    if (x) {
      avisar(valor ? 'Pasta da segunda cópia salva. Ela é usada a partir do próximo backup.' : 'Segunda cópia desligada');
      setBase(null); setSub(''); r.recarregar();
    }
  };

  return (
    <section className="card param-grupo">
      <div className="param-cab">
        <div><h2>Backup</h2><p className="muted small">Backup do banco de dados: o diário automático, um backup na hora e uma segunda cópia em outro disco, para não depender de um lugar só.</p></div>
        {d && <span className={'pill ' + (d.pode_alterar ? 'p-verde' : 'p-cinza')}>{d.pode_alterar ? 'você pode alterar' : 'somente leitura'}</span>}
      </div>
      <Carregando {...r}>{() => {
        const s = d.servico;
        const atual: string = d.copia.pasta ?? '';
        const pastas: any[] = s?.pastas ?? [];
        const escolhida = base ?? atual;
        const valorNovo = escolhida ? escolhida + (sub.trim() ? '/' + sub.trim().replace(/^\/+|\/+$/g, '') : '') : '';
        const mudou = base !== null && valorNovo !== atual;
        const ultimaCopia = d.execucoes.find((e: any) => ['OK', 'PARCIAL'].includes(e.situacao) && e.copia_pasta);
        const backupAndamento = d.andamento.find((a: any) => a.tipo === 'BACKUP');
        const verificando = d.andamento.some((a: any) => a.tipo === 'VERIFICAR_PASTAS');
        const pastaInfo = pastas.find(p => p.caminho === escolhida);
        return <>
          {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
          {!s ? <div className="aviso atencao">O serviço de backup ainda não deu sinal nesta versão. No servidor, rode <span className="mono">sisti iniciar</span> e atualize esta tela.</div>
            : !s.no_ar ? <div className="aviso erro" role="alert">Serviço de backup sem sinal desde {dataHora(s.visto_em)}: os backups automáticos podem estar parados. No servidor: <span className="mono">sisti logs backup</span> e <span className="mono">sisti iniciar</span>.</div>
            : <div className="aviso ok">Serviço de backup no ar. Backup diário às {s.hora}, guardado por {s.dias} dias{s.meses ? `, e uma cópia por mês durante ${s.meses} meses` : ''}.
                {d.ultimo_bom ? <> Último backup bom: {dataHora(d.ultimo_bom.concluido_em)} ({d.ultimo_bom.arquivo}).</> : ''}</div>}

          {d.pode_alterar && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
              <button className="btn primario" disabled={acao.enviando || !!backupAndamento} onClick={fazerBackup}>
                {backupAndamento ? (backupAndamento.situacao === 'EXECUTANDO' ? 'Fazendo o backup…' : 'Aguardando o serviço…') : 'Fazer backup agora'}
              </button>
              <span className="muted small" role="status">
                {backupAndamento ? `Pedido às ${dataHora(backupAndamento.pedido_em)}. ${s?.no_ar ? 'Leva de segundos a poucos minutos.' : 'O serviço de backup está sem sinal: o pedido espera ele voltar.'}`
                  : 'Grava na pasta principal e na segunda cópia, como o backup diário.'}
              </span>
            </div>
          )}

          <h3>Onde os backups são gravados</h3>
          <dl className="param-servidor">
            <div><dt>Pasta principal</dt><dd><span className="mono">{d.servidor.principal}</span>
              {s?.principal_livre != null && <> · livre {tamanho(s.principal_livre)} de {tamanho(s.principal_total)}</>}
              <div className="muted small">Definida na instalação (BACKUP_PASTA, no .env.producao do servidor).</div></dd></div>
            <div><dt>Segunda cópia</dt><dd>{atual ? <span className="mono">{d.servidor.destinos}/{atual}</span> : <span className="muted">não configurada</span>}
              {atual && ultimaCopia && <div className="small">{ultimaCopia.copia_ok
                ? <span className="txt-verde">Última cópia conferida em {dataHora(ultimaCopia.concluido_em)}.</span>
                : <span className="txt-vermelho">Última tentativa sem cópia ({dataHora(ultimaCopia.concluido_em)}): {ultimaCopia.mensagem}</span>}</div>}
              {d.copia.atualizado_em && <div className="muted small">Alterada por {d.copia.atualizado_por || '—'} em {dataHora(d.copia.atualizado_em)}.</div>}</dd></div>
          </dl>

          {d.pode_alterar && (
            <fieldset disabled={acao.enviando} className="campos" style={{ border: 0, padding: 0, margin: '12px 0 0', minWidth: 0 }}>
              <Campo rotulo="Pasta da segunda cópia" largo>
                <select value={escolhida} onChange={e => setBase(e.target.value)}>
                  <option value={SEM_COPIA}>Sem segunda cópia</option>
                  {atual && !pastas.some(p => p.caminho === atual) && <option value={atual}>{d.servidor.destinos}/{atual} (atual)</option>}
                  {pastas.map(p => {
                    const motivo = motivoPasta(p);
                    return <option key={p.caminho} value={p.caminho} disabled={!!motivo && p.caminho !== atual}>
                      {d.servidor.destinos}/{p.caminho}{p.livre != null ? ` · livre ${tamanho(p.livre)}` : ''}{motivo ? ` · ${motivo}` : ''}
                    </option>;
                  })}
                </select>
                <span className="muted small">
                  Aparecem as pastas de <span className="mono">{d.servidor.destinos}</span> no servidor{s?.pastas_em ? ` (lista de ${dataHora(s.pastas_em)})` : ''}.
                  Só servem pastas de um disco ou compartilhamento montado à parte, diferente do backup principal.
                  {!pastas.some(p => !motivoPasta(p)) && <> Nenhuma serve ainda: monte o NAS ou o disco dentro de <span className="mono">{d.servidor.destinos}</span> (guia de recuperação do banco, seção 2) e clique em Atualizar lista.</>}
                </span>
              </Campo>
              {escolhida && (
                <Campo rotulo="Subpasta (criada se não existir)">
                  <input value={sub} maxLength={80} placeholder="opcional, ex.: sisti" onChange={e => { setSub(e.target.value); if (base === null) setBase(atual); }} />
                </Campo>
              )}
            </fieldset>
          )}
          {d.pode_alterar && (
            <div className="param-rodape">
              <span className="muted small">{pastaInfo && motivoPasta(pastaInfo) ? `Atenção: ${motivoPasta(pastaInfo)}.` : mudou ? `Nova pasta: ${valorNovo ? d.servidor.destinos + '/' + valorNovo : 'sem segunda cópia'}` : ''}</span>
              <div className="param-botoes">
                <button className="btn" disabled={acao.enviando || verificando} onClick={verificarPastas}>{verificando ? 'Atualizando a lista…' : 'Atualizar lista de pastas'}</button>
                {mudou && <button className="btn" disabled={acao.enviando} onClick={() => { setBase(null); setSub(''); }}>Desfazer</button>}
                <button className="btn primario" disabled={!mudou || acao.enviando} onClick={() => salvarPasta(valorNovo)}>Salvar</button>
              </div>
            </div>
          )}

          <PainelCopiaLocal copias={d.copias_locais ?? []} />

          <h3 style={{ marginTop: 18 }}>Últimos backups</h3>
          <Tabela linhas={d.execucoes} vazio="Nenhum backup registrado ainda (o registro começa nesta versão)" colunas={[
            { t: 'Quando', c: e => dataHora(e.concluido_em || e.iniciado_em || e.pedido_em) },
            { t: 'Origem', c: e => origemTexto(e) },
            { t: 'Situação', c: e => <span className={`pill p-${(SITUACAO[e.situacao] || SITUACAO.PENDENTE).cor}`}>{(SITUACAO[e.situacao] || { rotulo: e.situacao }).rotulo}</span> },
            { t: 'Arquivo', c: e => e.arquivo ? <><span className="mono small">{e.arquivo}</span><div className="muted small">{tamanho(e.tamanho_bytes)}</div></> : '—' },
            { t: 'Segunda cópia', c: e => e.copia_ok === true ? <span className="txt-verde small">conferida</span> : e.copia_ok === false ? <span className="txt-vermelho small">não feita</span> : <span className="muted small">—</span> },
            { t: 'Observação', c: e => e.mensagem ? <span className="small">{e.mensagem}</span> : '' },
          ]} />
        </>;
      }}</Carregando>
    </section>
  );
}
