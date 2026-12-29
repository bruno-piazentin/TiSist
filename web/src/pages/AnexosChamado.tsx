// Anexos do chamado: documentos (PDF, Word, Excel, texto) e imagens para registro do problema.
// Imagens são reduzidas no aparelho (como as fotos do PDV) e levam uma "impressão digital" visual (dHash),
// base para reconhecer depois a mesma imagem (ex.: a mesma tela de erro) em outros chamados.
import { useEffect, useRef, useState } from 'react';
import { api, baixarBlob } from '../api';
import { Ic } from '../icones';
import { Carregando, dataHora, useAcao, useApp, useCarregar } from '../ui';
import { reduzir } from './PdvFotos';

export const MAX_ANEXO_MB = 10;
export const MAX_ANEXOS = 10;   // por envio (o servidor aceita até 20 por chamado)
export const ACEITA_ANEXO = 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.txt,.csv,.log';
const EXT_ACEITA = /\.(jpe?g|png|webp|heic|heif|pdf|docx?|xlsx?|pptx?|odt|ods|txt|csv|log)$/i;
const ehImagem = (f: File) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name);

export const tamanho = (b: number) => b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/**
 * Impressão digital visual de 256 bits: a imagem reduzida a 16×16 tons de cinza; cada bit diz se o bloco é mais
 * claro que a mediana. Resiste a redução, troca de formato (PNG/JPEG) e compressão; telas diferentes ficam longe.
 */
export async function impressaoDigital(arquivo: File): Promise<string | null> {
  try {
    const img = await createImageBitmap(arquivo, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    const c = document.createElement('canvas'); c.width = 16; c.height = 16;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, 16, 16);
    const px = ctx.getImageData(0, 0, 16, 16).data;
    const g: number[] = [];
    for (let i = 0; i < 256; i++) g.push(px[i * 4] * 0.299 + px[i * 4 + 1] * 0.587 + px[i * 4 + 2] * 0.114);
    const mediana = [...g].sort((x, y) => x - y)[128];
    let hex = '';
    for (let i = 0; i < 256; i += 4) hex += ((g[i] > mediana ? 8 : 0) | (g[i + 1] > mediana ? 4 : 0) | (g[i + 2] > mediana ? 2 : 0) | (g[i + 3] > mediana ? 1 : 0)).toString(16);
    return hex;
  } catch { return null; }
}

const lerBase64 = (f: Blob) => new Promise<string>((ok, falha) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result)); r.onerror = () => falha(new Error('Não foi possível ler o arquivo'));
  r.readAsDataURL(f);
});

/** Confere tipo e tamanho antes de enviar; devolve os aceitos e as mensagens dos recusados. */
export function filtrarAnexos(novos: File[], atuais: File[]) {
  const recusados: string[] = [];
  const aceitos: File[] = [];
  for (const f of novos) {
    if (!EXT_ACEITA.test(f.name) && !ehImagem(f)) recusados.push(`"${f.name}": tipo não aceito`);
    else if (!ehImagem(f) && f.size > MAX_ANEXO_MB * 1024 * 1024) recusados.push(`"${f.name}": maior que ${MAX_ANEXO_MB} MB`);
    else if (atuais.length + aceitos.length >= MAX_ANEXOS) recusados.push(`"${f.name}": máximo de ${MAX_ANEXOS} arquivos por vez`);
    else aceitos.push(f);
  }
  return { aceitos, recusados };
}

/** Envia os arquivos ao chamado, um por vez. Imagens vão reduzidas (até 1600 px) com miniatura e impressão digital. */
export async function enviarAnexos(chamadoId: string, arquivos: File[], progresso?: (feitos: number, total: number) => void) {
  const falhas: string[] = [];
  let enviados = 0;
  for (let i = 0; i < arquivos.length; i++) {
    progresso?.(i, arquivos.length);
    const f = arquivos[i];
    try {
      let corpo: Record<string, unknown>;
      if (ehImagem(f)) {
        const [foto, mini, phash] = await Promise.all([reduzir(f, 1600, 0.82), reduzir(f, 360, 0.72), impressaoDigital(f)]);
        corpo = { nome: f.name.replace(/\.(png|webp|heic|heif|jpeg)$/i, '.jpg'), arquivo: foto.dados, miniatura: mini.dados,
                  largura: foto.largura, altura: foto.altura, phash };
      } else {
        corpo = { nome: f.name, arquivo: await lerBase64(f) };
      }
      await api('POST', `/api/chamados/${chamadoId}/anexos`, corpo);
      enviados++;
    } catch (e: any) { falhas.push(`"${f.name}": ${e.message}`); }
  }
  progresso?.(arquivos.length, arquivos.length);
  return { enviados, falhas };
}

/** Escolha de arquivos na abertura do chamado (os arquivos são enviados depois que o chamado é criado). */
export function SeletorAnexos({ arquivos, onMudar, desabilitado }: { arquivos: File[]; onMudar: (f: File[]) => void; desabilitado?: boolean }) {
  const escolher = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [recusados, setRecusados] = useState<string[]>([]);
  const toque = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const aoEscolher = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { aceitos, recusados } = filtrarAnexos([...(e.target.files || [])], arquivos);
    e.target.value = '';
    setRecusados(recusados);
    if (aceitos.length) onMudar([...arquivos, ...aceitos]);
  };
  return (
    <div className="anexos-seletor">
      <div className="anexos-botoes">
        {toque && <button type="button" className="btn" disabled={desabilitado} onClick={() => camera.current?.click()}><Ic.camera tamanho={16} />Tirar foto</button>}
        <button type="button" className="btn" disabled={desabilitado} onClick={() => escolher.current?.click()}><Ic.mais tamanho={16} />Anexar arquivos</button>
        <span className="muted small">Imagens, PDF, Word, Excel ou texto · até {MAX_ANEXO_MB} MB cada</span>
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={aoEscolher} />
        <input ref={escolher} type="file" accept={ACEITA_ANEXO} multiple hidden onChange={aoEscolher} />
      </div>
      {recusados.length > 0 && <div className="aviso atencao small" role="alert">{recusados.join(' · ')}</div>}
      {arquivos.length > 0 && (
        <ul className="anexos-lista">
          {arquivos.map((f, i) => (
            <li key={f.name + i}>
              <span className="anexo-tipo" aria-hidden="true">{ehImagem(f) ? <Ic.camera tamanho={16} /> : extensao(f.name)}</span>
              <span className="anexo-nome" title={f.name}>{f.name}</span>
              <span className="muted small">{tamanho(f.size)}</span>
              <button type="button" className="btn pequeno perigo" disabled={desabilitado} aria-label={`Remover ${f.name}`} onClick={() => onMudar(arquivos.filter((_, j) => j !== i))}><Ic.lixeira tamanho={16} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const extensao = (nome: string) => (nome.match(/\.([a-z0-9]{1,4})$/i)?.[1] || 'arq').toUpperCase();

/** Card de anexos no detalhe do chamado: lista, abre/baixa, anexa mais e exclui. */
export function AnexosChamado({ chamadoId, podeAnexar, onMudou }: { chamadoId: string; podeAnexar: boolean; onMudou?: () => void }) {
  const { avisar } = useApp();
  const r = useCarregar(() => api<any[]>('GET', `/api/chamados/${chamadoId}/anexos`), [chamadoId]);
  const [novos, setNovos] = useState<File[]>([]);
  const [enviando, setEnviando] = useState('');
  const acao = useAcao();
  const lista: any[] = r.dados || [];

  const enviar = async () => {
    const res = await enviarAnexos(chamadoId, novos, (n, t) => setEnviando(`Enviando ${Math.min(n + 1, t)} de ${t}…`));
    setEnviando('');
    if (res.falhas.length) avisar(res.falhas.join(' · '), 'erro'); else avisar(res.enviados === 1 ? 'Arquivo anexado' : `${res.enviados} arquivos anexados`);
    setNovos([]); r.recarregar(); onMudou?.();
  };
  const abrir = async (a: any) => {
    try {
      const url = URL.createObjectURL(await baixarBlob(`/api/anexos/${a.id}/arquivo`));
      if (a.mime.startsWith('image/') || a.mime === 'application/pdf') window.open(url, '_blank', 'noopener');
      else { const l = document.createElement('a'); l.href = url; l.download = a.nome || 'arquivo'; l.click(); }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e: any) { avisar(e.message, 'erro'); }
  };
  const excluir = async (a: any) => {
    if (!confirm(`Excluir o anexo "${a.nome}"? Ele deixa de aparecer no chamado (quem enviou e quem excluiu fica no histórico).`)) return;
    if (await acao.executar(() => api('POST', `/api/anexos/${a.id}/excluir`))) { avisar('Anexo excluído'); r.recarregar(); onMudou?.(); }
  };

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <h2>Anexos {lista.length > 0 && <span className="muted">({lista.length})</span>}</h2>
      {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
      <Carregando {...r}>{() => lista.length === 0
        ? <div className="muted small" style={{ marginBottom: podeAnexar ? 12 : 0 }}>Nenhum arquivo anexado.</div>
        : <ul className="anexos-grade">
            {lista.map(a => (
              <li key={a.id}>
                <button type="button" className="anexo-cartao" onClick={() => abrir(a)} aria-label={`Abrir ${a.nome}`}>
                  {a.miniatura ? <img src={a.miniatura} alt="" loading="lazy" /> : <span className="anexo-doc">{extensao(a.nome || '')}</span>}
                </button>
                <div className="anexo-nome" title={a.nome}>{a.nome}</div>
                <div className="muted small">{tamanho(a.tamanho)} · {dataHora(a.registrado_em)} · {a.usuario}</div>
                {a.pode_excluir && <button type="button" className="btn pequeno perigo" style={{ marginTop: 6 }} onClick={() => excluir(a)} disabled={acao.enviando}>Excluir</button>}
              </li>
            ))}
          </ul>}
      </Carregando>
      {podeAnexar && (
        <>
          <SeletorAnexos arquivos={novos} onMudar={setNovos} desabilitado={!!enviando} />
          {novos.length > 0 && <div style={{ marginTop: 10 }}><button className="btn primario" disabled={!!enviando} onClick={enviar}>{enviando || `Enviar ${novos.length === 1 ? 'o arquivo' : novos.length + ' arquivos'}`}</button></div>}
        </>
      )}
    </div>
  );
}

// ----- Sugestão de solução pela imagem -----
const cacheImpressao = new WeakMap<File, Promise<string | null>>();
const impressaoDe = (f: File) => {
  let p = cacheImpressao.get(f);
  if (!p) { p = impressaoDigital(f); cacheImpressao.set(f, p); }
  return p;
};

export interface Sugestao {
  id: string; numero: number; tipo: string; categoria_servico: string | null; categoria_servico_id: string | null;
  relato: string; solucao: string; encerrado_em: string; loja_codigo: string; loja: string; equipamento: string | null;
  miniatura: string | null; semelhanca: number;
}

/** Procura chamados encerrados com imagem igual ou parecida às escolhidas (a busca não envia a imagem, só a impressão digital). */
export function useSugestoesImagem(arquivos: File[]) {
  const [sugestoes, setSugestoes] = useState<Sugestao[]>([]);
  const [procurando, setProcurando] = useState(false);
  const imagens = arquivos.filter(ehImagem);
  const chave = imagens.map(f => f.name + f.size + f.lastModified).join('|');
  useEffect(() => {
    let vivo = true;
    if (!imagens.length) { setSugestoes([]); return; }
    setProcurando(true);
    (async () => {
      const hs = (await Promise.all(imagens.slice(0, 10).map(impressaoDe))).filter(Boolean) as string[];
      const r = hs.length ? await api<Sugestao[]>('GET', '/api/sugestoes/imagem?h=' + hs.join(',')).catch(() => []) : [];
      if (vivo) { setSugestoes(r); setProcurando(false); }
    })();
    return () => { vivo = false; };
  }, [chave]); // eslint-disable-line react-hooks/exhaustive-deps
  return { sugestoes, procurando };
}

/** Painel "esta imagem já apareceu": mostra a solução dos chamados anteriores e permite usá-la. */
export function SugestoesImagem({ sugestoes, procurando, onUsar }: { sugestoes: Sugestao[]; procurando: boolean; onUsar?: (s: Sugestao) => void }) {
  if (procurando && !sugestoes.length) return <div className="muted small" role="status" style={{ marginTop: 8 }}>Procurando chamados anteriores com a mesma imagem…</div>;
  if (!sugestoes.length) return null;
  return (
    <section className="sugestoes-imagem" aria-label="Soluções de chamados anteriores com a mesma imagem">
      <div className="sugestoes-tit"><Ic.alerta tamanho={16} /> Esta imagem já apareceu em {sugestoes.length === 1 ? 'outro chamado' : `${sugestoes.length} chamados`}. Veja a solução usada:</div>
      <ul>
        {sugestoes.map(s => (
          <li key={s.id}>
            {s.miniatura ? <img src={s.miniatura} alt="" /> : <span className="anexo-doc" aria-hidden="true">IMG</span>}
            <div className="sugestao-corpo">
              <div className="small"><strong>Chamado nº {s.numero}</strong> · {s.loja_codigo} · {dataHora(s.encerrado_em)} · <span className="sugestao-pct">{s.semelhanca}% parecida</span></div>
              <div className="muted small">{s.categoria_servico || s.equipamento} — {s.relato.length > 110 ? s.relato.slice(0, 110) + '…' : s.relato}</div>
              <div className="sugestao-solucao"><span className="muted small">Solução:</span> {s.solucao}</div>
              <div className="sugestao-acoes">
                {onUsar && <button type="button" className="btn pequeno primario" onClick={() => onUsar(s)}>Usar esta solução</button>}
                <a className="btn pequeno" href={'/chamados/' + s.id} target="_blank" rel="noopener">Ver chamado</a>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
