// Cópia local do backup na tela: alerta na barra do topo (como o da agenda) e a configuração em Parâmetros → Backup.
// Ao entrar, se este computador tem pasta configurada e o backup mais recente do servidor ainda não está nela,
// abre o aviso. Fechado o aviso, o ícone continua destacado até a cópia ser feita.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Ic } from './icones';
import { Campo, Modal, dataHora, useApp, type Usuario } from './ui';
import {
  apagarConfig, copiar, dataDoBackup, escolherPasta, lerConfig, permissao, salvarConfig, suportado, verificar,
  type ConfigCopiaLocal, type SituacaoCopia,
} from './copiaLocal';

const QUINZE_MIN = 15 * 60 * 1000;
const EVENTO = 'sisti:copia-local';
/** Avisa o alerta e a tela de Parâmetros que a configuração ou a pasta mudou. */
export const avisarMudanca = () => window.dispatchEvent(new Event(EVENTO));

export const podeCopiarBackup = (u: Usuario) => u.perfil === 'ADMIN' || !!u.parametro_grupos?.includes('BACKUP');
const precisaAtencao = (s: SituacaoCopia | null) => !!s && ['atrasada', 'permissao', 'pasta-sumiu'].includes(s.tipo);

/** Situação da cópia local deste computador, atualizada ao entrar, a cada 15 min, ao voltar à janela e a cada mudança. */
function useSituacao(ativo: boolean) {
  const [cfg, setCfg] = useState<ConfigCopiaLocal | undefined>();
  const [sit, setSit] = useState<SituacaoCopia | null>(null);
  const atualizar = useCallback(async () => {
    if (!ativo || !suportado()) return;
    const c = await lerConfig();
    setCfg(c);
    setSit(await verificar(c));
  }, [ativo]);
  useEffect(() => {
    atualizar();
    const t = setInterval(atualizar, QUINZE_MIN);
    const foco = () => { if (document.visibilityState === 'visible') atualizar(); };
    window.addEventListener(EVENTO, atualizar);
    document.addEventListener('visibilitychange', foco);
    return () => { clearInterval(t); window.removeEventListener(EVENTO, atualizar); document.removeEventListener('visibilitychange', foco); };
  }, [atualizar]);
  return { cfg, sit, atualizar };
}

/** Faz a cópia (pedindo a permissão da pasta, se o navegador pedir). Precisa ser chamado num clique. */
function useCopiar(cfg: ConfigCopiaLocal | undefined, aoTerminar: () => void) {
  const { avisar } = useApp();
  const [prog, setProg] = useState<{ feito: number; total: number } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const executar = async () => {
    if (!cfg || prog) return;
    setErro(null);
    try {
      if (await permissao(cfg.pasta, true) !== 'granted') { setErro('O navegador não liberou a pasta. Clique de novo e escolha "Permitir".'); return; }
      const sit = await verificar(cfg);
      if (sit.tipo === 'em-dia') { avisar('A cópia local já está em dia'); aoTerminar(); return; }
      if (sit.tipo === 'pasta-sumiu') { setErro('A pasta não foi encontrada neste computador (apagada, renomeada ou num disco desligado). Escolha a pasta de novo em Parâmetros → Backup.'); return; }
      if (sit.tipo !== 'atrasada') { setErro(sit.tipo === 'sem-backup' ? 'O servidor ainda não tem backup pronto.' : sit.tipo === 'erro' ? sit.mensagem : 'Não foi possível conferir a pasta.'); return; }
      setProg({ feito: 0, total: sit.ultimo.tamanho });
      const r = await copiar(cfg, sit.ultimo, (feito, total) => setProg({ feito, total }));
      avisar(`Backup de ${dataDoBackup(sit.ultimo.nome)} copiado e conferido na pasta ${cfg.pasta.name}` +
        (r.apagados.length ? ` (${r.apagados.length} backup(s) antigo(s) removido(s) da pasta)` : ''));
      aoTerminar();
    } catch (e: any) {
      setErro(e?.name === 'QuotaExceededError' ? 'Sem espaço no disco deste computador para o backup.' : (e?.message || String(e)));
    } finally { setProg(null); }
  };
  return { executar, prog, erro, copiando: !!prog };
}

function Progresso({ prog }: { prog: { feito: number; total: number } }) {
  const pct = prog.total ? Math.min(100, Math.round(prog.feito / prog.total * 100)) : 0;
  return <div className="copia-progresso" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Cópia do backup">
    <div style={{ width: pct + '%' }} /><span>{pct}%</span>
  </div>;
}

function textoSituacao(s: SituacaoCopia | null, cfg?: ConfigCopiaLocal) {
  const pasta = cfg ? `"${cfg.pasta.name}"` : '';
  switch (s?.tipo) {
    case 'em-dia': return `Cópia local em dia: backup de ${dataDoBackup(s.ultimo.nome, s.ultimo.modificado)} na pasta ${pasta}.`;
    case 'atrasada': if (s.localMaisNovo === s.ultimo.nome) return `A cópia do backup de ${dataDoBackup(s.ultimo.nome, s.ultimo.modificado)} na pasta ${pasta} não foi concluída (falta a conferência). Copie de novo.`;
      return `O backup de ${dataDoBackup(s.ultimo.nome, s.ultimo.modificado)} ainda não foi copiado para a pasta ${pasta} deste computador.` +
      (s.localMaisNovo ? ` O mais recente na pasta é de ${dataDoBackup(s.localMaisNovo)}.` : ' A pasta ainda não tem nenhum backup.');
    case 'permissao': return `O navegador precisa que você libere de novo a pasta ${pasta} para conferir e copiar o backup.`;
    case 'pasta-sumiu': return `A pasta ${pasta} não foi encontrada neste computador: foi apagada, renomeada ou está num disco desligado.`;
    case 'sem-backup': return 'O servidor ainda não tem backup pronto para copiar.';
    case 'erro': return `Não foi possível conferir a cópia local: ${s.mensagem}`;
    default: return '';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Alerta na barra do topo
// ---------------------------------------------------------------------------------------------------------------
export function AlertaCopiaLocal() {
  const { usuario } = useApp();
  const ativo = podeCopiarBackup(usuario);
  const { cfg, sit, atualizar } = useSituacao(ativo);
  const [aberto, setAberto] = useState(false);
  const avisadoNaSessao = useRef(false);

  // Abre o aviso sozinho uma vez por sessão (por backup); depois fica só o ícone destacado
  useEffect(() => {
    if (!precisaAtencao(sit) || avisadoNaSessao.current) return;
    const chave = sit!.tipo === 'atrasada' ? sit!.ultimo.nome : sit!.tipo;
    if (sessionStorage.getItem('sisti.copiaLocal.avisado') === chave) return;
    sessionStorage.setItem('sisti.copiaLocal.avisado', chave);
    avisadoNaSessao.current = true;
    setAberto(true);
  }, [sit]);

  if (!ativo || !cfg || !sit || sit.tipo === 'sem-config') return null;
  if (sit.tipo === 'erro' && /permiss|403/i.test(sit.mensagem)) return null;
  const atencao = precisaAtencao(sit);
  const rotulo = atencao ? 'Backup local pendente' : 'Cópia local do backup';
  return <>
    <button type="button" className={'alerta-agenda' + (atencao ? ' pendente' : '')} onClick={() => { setAberto(true); atualizar(); }}
      aria-label={`${rotulo}: ${textoSituacao(sit, cfg)}`} title={textoSituacao(sit, cfg)} aria-haspopup="dialog">
      <Ic.baixar tamanho={18} />
      {atencao && <span className="alerta-agenda-n" aria-hidden="true">!</span>}
    </button>
    {aberto && createPortal(<JanelaCopia cfg={cfg} sit={sit} onAtualizar={atualizar} onFechar={() => setAberto(false)} />, document.body)}
  </>;
}

function JanelaCopia({ cfg, sit, onAtualizar, onFechar }: { cfg: ConfigCopiaLocal; sit: SituacaoCopia; onAtualizar: () => Promise<void>; onFechar: () => void }) {
  const { navegar, online } = useApp();
  const c = useCopiar(cfg, () => { onAtualizar(); avisarMudanca(); });
  const atencao = precisaAtencao(sit);
  return (
    <Modal titulo={atencao ? 'Backup local pendente' : 'Cópia local do backup'} onFechar={() => { if (!c.copiando) onFechar(); }} rodape={<>
      <button className="btn" style={{ marginRight: 'auto' }} disabled={c.copiando} onClick={() => { onFechar(); navegar('/parametros'); }}>Configurar</button>
      <button className="btn" disabled={c.copiando} onClick={onFechar}>Fechar</button>
      {sit.tipo !== 'pasta-sumiu' && sit.tipo !== 'em-dia' &&
        <button className="btn primario" disabled={c.copiando || !online} onClick={c.executar}>
          {c.copiando ? 'Copiando…' : sit.tipo === 'permissao' ? 'Liberar a pasta e copiar' : 'Copiar agora'}</button>}</>}>
      <div className={'aviso ' + (atencao ? 'atencao' : sit.tipo === 'em-dia' ? 'ok' : 'info')} role="status">{textoSituacao(sit, cfg)}</div>
      {c.erro && <div className="aviso erro" role="alert">{c.erro}</div>}
      {c.prog && <Progresso prog={c.prog} />}
      <p className="muted small" style={{ marginBottom: 0 }}>
        Computador: <strong>{cfg.maquina}</strong> · pasta <span className="mono">{cfg.pasta.name}</span> · {cfg.manter === 1 ? 'mantém só o backup mais recente' : `mantém os ${cfg.manter} backups mais recentes`}.
        {atencao && ' Se fechar este aviso, o ícone continua destacado na barra do topo até a cópia ser feita.'}
        {' '}O backup automático do servidor não depende desta cópia.
      </p>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Configuração em Parâmetros → Backup
// ---------------------------------------------------------------------------------------------------------------
export function PainelCopiaLocal({ copias }: { copias: any[] }) {
  const { usuario, avisar, online } = useApp();
  const { cfg, sit, atualizar } = useSituacao(true);
  const [maquina, setMaquina] = useState('');
  const [manter, setManter] = useState(7);
  const [erro, setErro] = useState<string | null>(null);
  useEffect(() => { if (cfg) { setMaquina(cfg.maquina); setManter(cfg.manter); } }, [cfg]);
  const c = useCopiar(cfg, () => { atualizar(); avisarMudanca(); });

  if (!podeCopiarBackup(usuario)) return null;
  const nomeOk = /^[\p{L}\p{N} ._()-]{1,60}$/u.test(maquina.trim());
  const mudou = !!cfg && (maquina.trim() !== cfg.maquina || manter !== cfg.manter);

  const escolher = async () => {
    setErro(null);
    if (!nomeOk) { setErro('Informe o nome deste computador (letras, números, espaço, ponto, hífen e parênteses).'); return; }
    try {
      const pasta = await escolherPasta();
      if (!pasta) return;
      if (await permissao(pasta, true) !== 'granted') { setErro('O navegador não liberou a gravação na pasta.'); return; }
      await salvarConfig({ pasta, maquina: maquina.trim(), manter, desde: cfg?.desde ?? new Date().toISOString() });
      avisar(`Pasta "${pasta.name}" escolhida para a cópia local neste computador`);
      await atualizar(); avisarMudanca();
    } catch (e: any) { setErro(e?.message || String(e)); }
  };
  const salvar = async () => {
    if (!cfg || !nomeOk) return;
    await salvarConfig({ ...cfg, maquina: maquina.trim(), manter });
    avisar('Configuração da cópia local salva'); await atualizar(); avisarMudanca();
  };
  const desligar = async () => {
    if (!confirm('Deixar de copiar o backup para a pasta deste computador? Os arquivos já copiados continuam na pasta.')) return;
    await apagarConfig(); avisar('Cópia local desligada neste computador'); await atualizar(); avisarMudanca();
  };

  return <>
    <h3 style={{ marginTop: 18 }}>Cópia neste computador</h3>
    <p className="muted small" style={{ marginTop: 0 }}>
      Uma pasta deste computador (ex.: <span className="mono">C:\BackupSisTI</span>) recebe o backup mais recente do servidor, conferido pelo sha256.
      Ao entrar no SisTI, se o backup mais recente ainda não estiver na pasta, aparece um aviso; fechado o aviso, o ícone fica destacado na barra do topo até a cópia ser feita.
      A cópia é feita pelo navegador, então só acontece com o SisTI aberto neste computador. O backup automático do servidor continua igual.
    </p>
    {!suportado()
      ? <div className="aviso atencao">Este navegador não permite escolher uma pasta do computador. Use o Google Chrome ou o Microsoft Edge no computador (não funciona no Firefox nem no celular){!window.isSecureContext ? ', com o SisTI aberto pelo endereço https' : ''}.</div>
      : <>
        {erro && <div className="aviso erro" role="alert">{erro}</div>}
        {c.erro && <div className="aviso erro" role="alert">{c.erro}</div>}
        {cfg && sit && <div className={'aviso ' + (precisaAtencao(sit) ? 'atencao' : sit.tipo === 'em-dia' ? 'ok' : 'info')} role="status">{textoSituacao(sit, cfg)}</div>}
        {c.prog && <Progresso prog={c.prog} />}
        <fieldset disabled={c.copiando} className="campos" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <Campo rotulo="Nome deste computador" obrigatorio>
            <input value={maquina} maxLength={60} placeholder="ex.: Desktop TI" onChange={e => setMaquina(e.target.value)} />
            <span className="muted small">Identifica esta máquina no registro das cópias.</span>
          </Campo>
          <Campo rotulo="Manter na pasta">
            <select value={manter} onChange={e => setManter(Number(e.target.value))}>
              {[1, 3, 7, 15, 30].map(n => <option key={n} value={n}>{n === 1 ? 'só o backup mais recente' : `os ${n} backups mais recentes`}</option>)}
            </select>
          </Campo>
          {cfg && <Campo rotulo="Pasta"><div style={{ paddingTop: 8 }}><span className="mono">{cfg.pasta.name}</span>
            <div className="muted small">Configurada em {dataHora(cfg.desde)}. Por segurança, o navegador mostra só o nome da pasta, não o caminho completo.</div></div></Campo>}
        </fieldset>
        <div className="param-rodape">
          <span className="muted small">{mudou ? 'Alterações não salvas' : ''}</span>
          <div className="param-botoes">
            {cfg && <button className="btn perigo" disabled={c.copiando} onClick={desligar}>Deixar de copiar aqui</button>}
            <button className="btn" disabled={c.copiando} onClick={escolher}>{cfg ? 'Escolher outra pasta' : 'Escolher pasta neste computador'}</button>
            {mudou && <button className="btn" disabled={c.copiando || !nomeOk} onClick={salvar}>Salvar</button>}
            {cfg && <button className="btn primario" disabled={c.copiando || !online || sit?.tipo === 'em-dia'} onClick={c.executar}>
              {c.copiando ? 'Copiando…' : 'Copiar agora'}</button>}
          </div>
        </div>
      </>}
    {copias.length > 0 && <>
      <h4 style={{ margin: '14px 0 6px' }}>Cópias locais registradas</h4>
      <ul className="lista-simples small">
        {copias.map((x: any) => <li key={x.maquina}><strong>{x.maquina}</strong>: {dataDoBackup(x.arquivo)} copiado em {dataHora(x.ocorrido_em)}
          {x.pasta ? <> · pasta <span className="mono">{x.pasta}</span></> : ''}{x.usuario ? ` · ${x.usuario}` : ''}</li>)}
      </ul>
    </>}
  </>;
}
