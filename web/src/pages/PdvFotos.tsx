// Fotos do PDV: documentação do estado geral e das conexões. A foto é reduzida no aparelho antes do envio.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, baixarBlob } from '../api';
import { Ic } from '../icones';
import { Carregando, Modal, dataHora, useAcao, useApp, useCarregar } from '../ui';

export const CATEGORIA_FOTO: Record<string, string> = { ESTADO: 'Estado geral', CONEXOES: 'Conexões', OUTRO: 'Outro' };
const LADO_MAX = 1600;      // foto enviada
const LADO_MINI = 360;      // miniatura da lista

/** Redimensiona mantendo a proporção e devolve JPEG em data URL. */
export async function reduzir(arquivo: File, lado: number, qualidade: number) {
  let origem: ImageBitmap | HTMLImageElement;
  try { origem = await createImageBitmap(arquivo, { imageOrientation: 'from-image' } as ImageBitmapOptions); }
  catch {
    // navegadores antigos: carrega por <img>
    origem = await new Promise<HTMLImageElement>((ok, falha) => {
      const img = new Image(); const url = URL.createObjectURL(arquivo);
      img.onload = () => { URL.revokeObjectURL(url); ok(img); };
      img.onerror = () => { URL.revokeObjectURL(url); falha(new Error(`Não foi possível abrir "${arquivo.name}" como imagem`)); };
      img.src = url;
    });
  }
  const escala = Math.min(1, lado / Math.max(origem.width, origem.height));
  const largura = Math.max(1, Math.round(origem.width * escala)), altura = Math.max(1, Math.round(origem.height * escala));
  const canvas = document.createElement('canvas');
  canvas.width = largura; canvas.height = altura;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, largura, altura);   // PNG transparente vira fundo branco
  ctx.drawImage(origem, 0, 0, largura, altura);
  return { dados: canvas.toDataURL('image/jpeg', qualidade), largura, altura };
}

const tamanhoKb = (dataUrl: string) => Math.round((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75 / 1024);

export function FotosPdv({ pdv, focar, onMudou }: { pdv: { id: string; numero: number }; focar?: boolean; onMudou: () => void }) {
  const { pode } = useApp();
  const r = useCarregar(() => api('GET', `/api/pdvs/${pdv.id}/fotos`), [pdv.id]);
  const [enviar, setEnviar] = useState<File[] | null>(null);
  const [ver, setVer] = useState<number | null>(null);
  const secao = useRef<HTMLElement>(null);
  const escolher = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const toque = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const podeAnexar = pode('pdv.foto');

  useEffect(() => { if (focar) secao.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [focar]);

  const aoEscolher = (e: React.ChangeEvent<HTMLInputElement>) => {
    const lista = [...(e.target.files || [])].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
    e.target.value = '';
    if (lista.length) setEnviar(lista.slice(0, 10));
  };
  const fotos: any[] = r.dados || [];
  const atualizar = () => { r.recarregar(); onMudou(); };

  return (
    <section ref={secao} className="pdv-fotos" aria-labelledby="pdv-fotos-tit" style={{ scrollMarginTop: 12 }}>
      <div className="pdv-fotos-topo">
        <h3 id="pdv-fotos-tit" style={{ margin: 0 }}>Fotos do PDV {fotos.length > 0 && <span className="muted">({fotos.length})</span>}</h3>
        {podeAnexar && (
          <div className="pdv-fotos-acoes">
            {toque && <button type="button" className="btn" onClick={() => camera.current?.click()}><Ic.camera tamanho={16} />Tirar foto</button>}
            <button type="button" className="btn" onClick={() => escolher.current?.click()}><Ic.mais tamanho={16} />{toque ? 'Galeria' : 'Adicionar fotos'}</button>
            <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={aoEscolher} />
            <input ref={escolher} type="file" accept="image/*" multiple hidden onChange={aoEscolher} />
          </div>
        )}
      </div>
      <Carregando {...r}>{() => fotos.length === 0
        ? <div className="pdv-fotos-vazio">
            <Ic.camera tamanho={28} />
            <p>Nenhuma foto ainda.{podeAnexar && ' Registre o estado geral e as conexões do PDV para documentação.'}</p>
          </div>
        : <ul className="pdv-fotos-grade">
            {fotos.map((f, i) => (
              <li key={f.id}>
                <button type="button" onClick={() => setVer(i)} aria-label={`Ver foto: ${CATEGORIA_FOTO[f.categoria] || 'Foto'}${f.legenda ? ', ' + f.legenda : ''}, ${dataHora(f.registrado_em)}`}>
                  <img src={f.miniatura} alt="" loading="lazy" />
                  <span className="pdv-foto-cat">{CATEGORIA_FOTO[f.categoria] || 'Foto'}</span>
                </button>
                <div className="pdv-foto-leg" title={f.legenda || ''}>{f.legenda || <span className="muted">Sem legenda</span>}</div>
                <div className="muted small">{dataHora(f.registrado_em)} · {f.usuario}</div>
              </li>
            ))}
          </ul>}
      </Carregando>
      {/* sobre o detalhe do PDV: no body, irmãos do modal pai (Esc fecha só o de cima) */}
      {enviar && createPortal(<EnviarFotos pdv={pdv} arquivos={enviar} onFechar={() => setEnviar(null)} onOk={atualizar} />, document.body)}
      {ver !== null && fotos[ver] && createPortal(<VerFoto pdv={pdv} fotos={fotos} indice={ver} onIndice={setVer} onFechar={() => setVer(null)} onExcluida={() => { setVer(null); atualizar(); }} />, document.body)}
    </section>
  );
}

function EnviarFotos({ pdv, arquivos, onFechar, onOk }: { pdv: { id: string; numero: number }; arquivos: File[]; onFechar: () => void; onOk: () => void }) {
  const { avisar } = useApp();
  const [itens, setItens] = useState<{ nome: string; foto?: any; mini?: any; erro?: string }[]>(arquivos.map(a => ({ nome: a.name })));
  const [categoria, setCategoria] = useState('ESTADO');
  const [legenda, setLegenda] = useState('');
  const [progresso, setProgresso] = useState<string | null>(null);
  const acao = useAcao();

  // Reduz todas as fotos ao abrir (mostra a prévia já no tamanho que será enviado)
  useEffect(() => {
    let vivo = true;
    (async () => {
      for (let i = 0; i < arquivos.length; i++) {
        let item: any;
        try { item = { nome: arquivos[i].name, foto: await reduzir(arquivos[i], LADO_MAX, 0.82), mini: await reduzir(arquivos[i], LADO_MINI, 0.72) }; }
        catch (e: any) { item = { nome: arquivos[i].name, erro: e.message || 'Arquivo de imagem inválido' }; }
        if (!vivo) return;
        setItens(s => s.map((x, j) => (j === i ? item : x)));
      }
    })();
    return () => { vivo = false; };
  }, [arquivos]);

  const prontos = itens.filter(x => x.foto);
  const preparando = itens.some(x => !x.foto && !x.erro);
  const enviarTudo = () => acao.executar(async () => {
    if (!navigator.onLine) throw new Error('Sem conexão. As fotos precisam de conexão para serem enviadas.');
    for (let i = 0; i < prontos.length; i++) {
      setProgresso(`Enviando ${i + 1} de ${prontos.length}…`);
      const x = prontos[i];
      await api('POST', `/api/pdvs/${pdv.id}/fotos`, { imagem: x.foto.dados, miniatura: x.mini.dados, categoria,
        legenda: legenda.trim() || null, largura: x.foto.largura, altura: x.foto.altura });
    }
    avisar(prontos.length > 1 ? `${prontos.length} fotos anexadas` : 'Foto anexada');
    onOk(); onFechar();
  }).finally(() => setProgresso(null));

  return (
    <Modal titulo={`Anexar ${arquivos.length > 1 ? arquivos.length + ' fotos' : 'foto'} ao PDV ${String(pdv.numero).padStart(2, '0')}`} onFechar={onFechar}
      rodape={<>
        <button className="btn" onClick={onFechar} disabled={acao.enviando}>Cancelar</button>
        <button className="btn primario" onClick={enviarTudo} disabled={acao.enviando || preparando || !prontos.length}>
          {progresso || (preparando ? 'Preparando…' : `Enviar${prontos.length > 1 ? ' ' + prontos.length : ''}`)}
        </button></>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <ul className="pdv-fotos-previa">
        {itens.map((x, i) => (
          <li key={i}>
            {x.foto ? <img src={x.mini.dados} alt={`Prévia de ${x.nome}`} />
              : <div className={'pdv-previa-vazia' + (x.erro ? ' erro' : '')}>{x.erro ? 'Inválida' : 'Preparando…'}</div>}
            <span className="muted small" title={x.erro || x.nome}>{x.erro ? x.erro : x.foto ? `${x.foto.largura}×${x.foto.altura} · ${tamanhoKb(x.foto.dados)} KB` : x.nome}</span>
          </li>
        ))}
      </ul>
      <div className="campo" style={{ marginTop: 14 }}>
        <span className="rotulo-campo" id="cat-foto">O que a foto mostra</span>
        <div className="segmentado" role="radiogroup" aria-labelledby="cat-foto" style={{ alignSelf: 'flex-start' }}>
          {Object.entries(CATEGORIA_FOTO).map(([k, rot]) => (
            <label key={k} className={categoria === k ? 'ativo' : ''}><input type="radio" name="cat-foto" checked={categoria === k} onChange={() => setCategoria(k)} />{rot}</label>
          ))}
        </div>
      </div>
      <div className="campo" style={{ marginTop: 12 }}>
        <label htmlFor="leg-foto">Legenda (opcional)</label>
        <input id="leg-foto" value={legenda} maxLength={200} onChange={e => setLegenda(e.target.value)}
          placeholder="ex.: cabo de rede do switch, porta 12" />
        {prontos.length > 1 && <span className="muted small">A categoria e a legenda valem para todas as fotos deste envio.</span>}
      </div>
    </Modal>
  );
}

function VerFoto({ pdv, fotos, indice, onIndice, onFechar, onExcluida }: {
  pdv: { id: string; numero: number }; fotos: any[]; indice: number; onIndice: (i: number) => void; onFechar: () => void; onExcluida: () => void;
}) {
  const { avisar } = useApp();
  const f = fotos[indice];
  const [url, setUrl] = useState<string | null>(null);
  const [erro, setErro] = useState('');
  const acao = useAcao();

  useEffect(() => {
    let vivo = true, criada: string | null = null;
    setUrl(null); setErro('');
    baixarBlob(`/api/anexos/${f.id}/arquivo`)
      .then(b => { if (!vivo) return; criada = URL.createObjectURL(b); setUrl(criada); })
      .catch(e => vivo && setErro(e.message));
    return () => { vivo = false; if (criada) URL.revokeObjectURL(criada); };
  }, [f.id]);

  // Setas do teclado passam para a foto anterior/próxima
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' && indice > 0) onIndice(indice - 1);
      if (e.key === 'ArrowRight' && indice < fotos.length - 1) onIndice(indice + 1);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [indice, fotos.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const nomeArquivo = `pdv-${String(pdv.numero).padStart(2, '0')}-${(f.categoria || 'foto').toLowerCase()}-${String(f.registrado_em).slice(0, 10)}.jpg`;
  const excluir = async () => {
    if (!confirm('Excluir esta foto? Ela deixa de aparecer no PDV (o registro de quem enviou e excluiu fica no histórico).')) return;
    if (await acao.executar(() => api('POST', `/api/anexos/${f.id}/excluir`))) { avisar('Foto excluída'); onExcluida(); }
  };

  return (
    <Modal largo titulo={`${CATEGORIA_FOTO[f.categoria] || 'Foto'} · PDV ${String(pdv.numero).padStart(2, '0')}`} onFechar={onFechar}
      rodape={<>
        {f.pode_excluir && <button className="btn perigo" style={{ marginRight: 'auto' }} onClick={excluir} disabled={acao.enviando}><Ic.lixeira tamanho={16} />Excluir</button>}
        {url && <a className="btn" href={url} download={nomeArquivo}><Ic.baixar tamanho={16} />Baixar</a>}
        <button className="btn primario" onClick={onFechar}>Fechar</button>
      </>}>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <div className="pdv-foto-ver">
        {fotos.length > 1 && <button type="button" className="pdv-foto-nav ant" onClick={() => onIndice(indice - 1)} disabled={indice === 0} aria-label="Foto anterior">‹</button>}
        {erro ? <div className="aviso erro" role="alert">{erro}</div>
          : url ? <img src={url} alt={f.legenda || CATEGORIA_FOTO[f.categoria] || 'Foto do PDV'} />
          : <img src={f.miniatura} alt="" className="carregando" />}
        {fotos.length > 1 && <button type="button" className="pdv-foto-nav prox" onClick={() => onIndice(indice + 1)} disabled={indice === fotos.length - 1} aria-label="Próxima foto">›</button>}
      </div>
      <div className="pdv-foto-info">
        {f.legenda && <p style={{ margin: '0 0 4px', fontWeight: 600 }}>{f.legenda}</p>}
        <span className="muted small">
          Enviada por {f.usuario} em {dataHora(f.registrado_em)}
          {f.largura && <> · {f.largura}×{f.altura}</>}{f.tamanho && <> · {Math.round(f.tamanho / 1024)} KB</>}
          {fotos.length > 1 && <> · {indice + 1} de {fotos.length}</>}
        </span>
      </div>
    </Modal>
  );
}
