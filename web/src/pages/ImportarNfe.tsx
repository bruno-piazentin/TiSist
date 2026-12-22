// Importação de NF-e de compra: lê o PDF (DANFE) ou o XML da nota, mostra a prévia para conferir e cadastra
// os equipamentos (um por unidade) com loja, fornecedor, fabricante, modelo e valor de compra.
import { useRef, useState } from 'react';
import { api, ErroApi } from '../api';
import { Campo, Link, Opcoes, Voltar, data, moeda, useAcao, useApp } from '../ui';
import {
  corDaDescricao, departamentoSugerido, grupoDaDescricao, lerDanfe, lerXml, marcaDaDescricao, valorPorUnidade,
  type NotaLida, type TextoPdf,
} from '../nfeLeitura';

const NOVO = '__novo';
const MAX_UNIDADES = 100;

/** Texto do PDF com a posição de cada trecho. O pdf.js só é baixado quando alguém importa uma nota. */
async function textoDoPdf(arquivo: File): Promise<TextoPdf[]> {
  const caminho = '/pdfjs/pdf.min.mjs';
  const pdfjs: any = await import(caminho);
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';
  const tarefa = pdfjs.getDocument({ data: new Uint8Array(await arquivo.arrayBuffer()), isEvalSupported: false });
  const doc = await tarefa.promise;
  const saida: TextoPdf[] = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const pag = await doc.getPage(p);
      const vp = pag.getViewport({ scale: 1 });
      const tc = await pag.getTextContent();
      for (const it of tc.items as any[]) {
        if (it.str?.trim()) saida.push({ s: it.str, x: it.transform[4], y: vp.height - it.transform[5], w: it.width, h: it.height, p });
      }
    }
  } finally { await tarefa.destroy(); }
  return saida;
}

interface Unidade { numero_serie: string; patrimonio: string }
interface ItemForm {
  importar: boolean;
  codigo: string | null; descricao_nf: string; ncm: string | null; quantidade: number; unidade: string | null; valor_total: number;
  produto_id: string;
  m_descricao: string; m_modelo: string; m_marca: string; m_fabricante: string; m_fabricante_cnpj: string; m_grupo_id: string; m_garantia: string;
  descricao: string; departamento_id: string; cor: string; status: string; valor_unitario: string;
  unidades: Unidade[];
}

const mesmoNome = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const cnpjFmt = (c: string | null | undefined) => (c && c.length === 14 ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : c || '—');

export function ImportarNfe() {
  const { ref, pode, navegar, avisar, recarregarRef } = useApp();
  const arquivo = useRef<HTMLInputElement>(null);
  const [lendo, setLendo] = useState(false);
  const [erroLeitura, setErroLeitura] = useState<string | null>(null);
  const [nomeArquivo, setNomeArquivo] = useState('');
  const [nota, setNota] = useState<NotaLida | null>(null);
  const [analise, setAnalise] = useState<any>(null);
  const [cab, setCab] = useState({ razao_social: '', emissao: '', loja_id: '' });
  const [itens, setItens] = useState<ItemForm[]>([]);
  const [resultado, setResultado] = useState<any>(null);
  const acao = useAcao();

  if (!pode('nfe.importar')) return <div className="card">Somente Gestor de TI, Coordenador ou Administrador importam NF-e.</div>;

  const recomecar = () => { setNota(null); setAnalise(null); setItens([]); setResultado(null); setErroLeitura(null); setNomeArquivo(''); acao.setErro(null); };

  const escolher = async (f?: File) => {
    if (!f) return;
    recomecar(); setNomeArquivo(f.name); setLendo(true);
    try {
      const xml = /\.xml$/i.test(f.name) || f.type.includes('xml');
      const n = xml ? lerXml(await f.text()) : lerDanfe(await textoDoPdf(f));
      const a = await api<any>('POST', '/api/nfe/analisar', {
        chave: n.chave, emitente_cnpj: n.emitente.cnpj, destinatario_cnpj: n.destinatario.cnpj, cnpjs: n.cnpjs,
        itens: n.itens.map(i => ({ codigo: i.codigo, descricao: i.descricao })),
      });
      setNota(n); setAnalise(a);
      setCab({ razao_social: n.emitente.razao_social || a.fornecedor?.razao_social || '', emissao: n.emissao ?? '', loja_id: a.loja?.id ?? '' });
      setItens(n.itens.map((i, k) => {
        const marca = marcaDaDescricao(i.descricao, ref.marcas);
        const fabDaMarca = marca ? ref.marcaFabricante.find((mf: any) => mf.marca_id === marca.id) : null;
        const fab = a.fabricante_emitente ?? (fabDaMarca ? ref.fabricantes.find((x: any) => x.id === fabDaMarca.fabricante_id) : null);
        const qtd = Math.min(MAX_UNIDADES, Math.max(1, Math.round(i.quantidade)));
        const descricao = i.descricao.slice(0, 160);
        return {
          importar: true, codigo: i.codigo, descricao_nf: i.descricao, ncm: i.ncm, quantidade: i.quantidade, unidade: i.unidade, valor_total: i.valor_total,
          produto_id: a.itens[k]?.produto_id ?? NOVO,
          m_descricao: descricao, m_modelo: (i.codigo && i.codigo.length <= 80 ? i.codigo : descricao.split(' ').slice(0, 3).join(' ')).slice(0, 80),
          m_marca: marca?.nome ?? '', m_fabricante: fab?.razao_social ?? '', m_fabricante_cnpj: a.fabricante_emitente ? n.emitente.cnpj : '',
          m_grupo_id: grupoDaDescricao(i.descricao, ref.grupos), m_garantia: '12',
          descricao, departamento_id: departamentoSugerido(i.descricao, ref.departamentos), cor: corDaDescricao(i.descricao), status: 'ATIVO',
          valor_unitario: valorPorUnidade(n, i).toFixed(2),
          unidades: Array.from({ length: qtd }, () => ({ numero_serie: '', patrimonio: '' })),
        };
      }));
    } catch (e: any) {
      setErroLeitura(e.message || String(e));
    } finally {
      setLendo(false);
      if (arquivo.current) arquivo.current.value = '';
    }
  };

  const mudar = (k: number, campos: Partial<ItemForm>) => setItens(lista => lista.map((it, i) => (i === k ? { ...it, ...campos } : it)));
  const mudarUnidade = (k: number, u: number, campos: Partial<Unidade>) =>
    setItens(lista => lista.map((it, i) => (i === k ? { ...it, unidades: it.unidades.map((x, j) => (j === u ? { ...x, ...campos } : x)) } : it)));

  const selecionados = itens.filter(i => i.importar);
  const qtdEquip = selecionados.reduce((s, i) => s + i.unidades.length, 0);
  const totalEquip = selecionados.reduce((s, i) => s + (Number(i.valor_unitario) || 0) * i.unidades.length, 0);
  const pendencias: string[] = [];
  if (nota) {
    if (analise?.ja_importada?.length) pendencias.push('Esta nota já foi importada');
    if (!cab.loja_id) pendencias.push('Escolha a loja');
    if (cab.razao_social.trim().length < 2) pendencias.push('Preencha a razão social do emitente');
    if (!cab.emissao) pendencias.push('Preencha a data de emissão');
    if (!selecionados.length) pendencias.push('Marque ao menos um item para importar');
    itens.forEach((it, k) => {
      if (!it.importar) return;
      const n = `Item ${k + 1}`;
      if (it.descricao.trim().length < 2) pendencias.push(`${n}: descrição do equipamento`);
      if (!it.departamento_id) pendencias.push(`${n}: departamento`);
      if (!(Number(it.valor_unitario) >= 0) || it.valor_unitario === '') pendencias.push(`${n}: valor de compra`);
      if (!it.produto_id) pendencias.push(`${n}: modelo`);
      if (it.produto_id === NOVO) {
        if (!it.m_modelo.trim()) pendencias.push(`${n}: nome do modelo`);
        if (it.m_descricao.trim().length < 2) pendencias.push(`${n}: descrição do modelo`);
        if (!it.m_marca.trim()) pendencias.push(`${n}: marca`);
        if (it.m_fabricante.trim().length < 2) pendencias.push(`${n}: fabricante`);
        if (!it.m_grupo_id) pendencias.push(`${n}: grupo`);
      }
    });
  }

  const importar = async () => {
    if (!nota) return;
    const corpo = {
      chave: nota.chave, numero: nota.numero, serie: nota.serie, emissao: cab.emissao, valor_total: nota.totais.nota ?? totalEquip,
      destinatario_cnpj: nota.destinatario.cnpj, loja_id: cab.loja_id,
      emitente: { ...nota.emitente, razao_social: cab.razao_social.trim() },
      itens: selecionados.map(it => {
        const marca = ref.marcas.find((m: any) => mesmoNome(m.nome, it.m_marca));
        const fab = ref.fabricantes.find((f: any) => mesmoNome(f.razao_social, it.m_fabricante));
        return {
          codigo: it.codigo, descricao_nf: it.descricao_nf || it.descricao, ncm: it.ncm,
          produto_id: it.produto_id === NOVO ? null : it.produto_id,
          novo_modelo: it.produto_id === NOVO ? {
            descricao: it.m_descricao, modelo: it.m_modelo, grupo_id: it.m_grupo_id, garantia_meses: Number(it.m_garantia) || 0,
            marca_id: marca?.id ?? null, marca_nome: marca ? null : it.m_marca.trim(),
            fabricante_id: fab?.id ?? null, fabricante_nome: fab ? null : it.m_fabricante.trim(), fabricante_cnpj: fab ? null : it.m_fabricante_cnpj || null,
          } : null,
          descricao: it.descricao, departamento_id: it.departamento_id, cor: it.cor, status: it.status,
          valor_unitario: Number(it.valor_unitario), unidades: it.unidades,
        };
      }),
    };
    const r = await acao.executar(async () => {
      try { return await api<any>('POST', '/api/nfe/importar', corpo); }
      catch (e) {
        if (e instanceof ErroApi && e.detalhes?.codigo === 'SERIE_OUTRO_MODELO' && confirm(e.message)) return api<any>('POST', '/api/nfe/importar', { ...corpo, confirmar_serie_outro_modelo: true });
        throw e;
      }
    });
    if (r) {
      setResultado(r);
      avisar(`${r.equipamentos.length} equipamento(s) cadastrado(s)${r.registro ? ` · registro ${r.registro}` : ''}`);
      recarregarRef();
      window.scrollTo({ top: 0 });
    }
  };

  // ------------------------------------------------------------------ resultado
  if (resultado) return (
    <>
      <Voltar padrao="/equipamentos" />
      <div className="topo"><div><div className="migalha"><Link para="/equipamentos">Equipamentos</Link></div><h1>Importar NF-e</h1></div></div>
      <div className="card">
        <div className="aviso ok" role="status">
          NF-e {nota?.numero} importada: {resultado.equipamentos.length} equipamento(s) cadastrado(s) na loja {resultado.loja_codigo}.
          {resultado.registro && <> Registro <Link para={`/registros/${resultado.registro}`}>{resultado.registro}</Link>.</>}
        </div>
        <ul>
          {resultado.equipamentos.map((e: any) => <li key={e.id}><Link para={`/equipamentos/${e.id}`}>{e.descricao}</Link> <span className="muted small">· série {e.numero_serie}</span></li>)}
        </ul>
        <p className="muted small">
          {resultado.fornecedor_criado ? 'O emitente foi cadastrado como fornecedor (não homologado). ' : ''}
          {resultado.modelos_criados ? `${resultado.modelos_criados} modelo(s) novo(s) no catálogo. ` : ''}
          O valor de compra aparece no relatório de despesas como compra de equipamentos. Se algo saiu errado, cancele o registro em Registros.
        </p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primario" onClick={recomecar}>Importar outra nota</button>
          <button className="btn" onClick={() => navegar('/equipamentos')}>Ver equipamentos</button>
        </div>
      </div>
    </>
  );

  // ------------------------------------------------------------------ escolha do arquivo e prévia
  const lojaAnalise = analise?.loja;
  return (
    <>
      <Voltar padrao="/equipamentos" />
      <div className="topo">
        <div><div className="migalha"><Link para="/equipamentos">Equipamentos</Link></div><h1>Importar NF-e</h1></div>
        <div className="acoes">
          <button className="btn primario" disabled={lendo} onClick={() => arquivo.current?.click()}>{lendo ? 'Lendo a nota…' : nota ? 'Escolher outra nota' : 'Escolher arquivo da nota'}</button>
        </div>
      </div>
      <input ref={arquivo} type="file" accept=".pdf,.xml,application/pdf,text/xml,application/xml" hidden onChange={e => escolher(e.target.files?.[0])} />

      {!nota && (
        <div className="card">
          <p>Escolha o <strong>PDF da nota (DANFE)</strong> ou o <strong>XML da NF-e</strong>. O sistema lê a nota, identifica a loja pelo CNPJ do destinatário e o fornecedor pelo CNPJ do emitente, e mostra tudo para você conferir antes de gravar.</p>
          <p className="muted small">Cada unidade comprada vira um equipamento, com o valor de compra da nota (frete, IPI e descontos rateados). O XML traz os dados exatos; no PDF, confira os campos lidos.</p>
          {erroLeitura && <div className="aviso erro" role="alert">{nomeArquivo}: {erroLeitura}</div>}
        </div>
      )}

      {nota && (
        <>
          <div className="card">
            <h3>Nota fiscal <span className="pill p-cinza" style={{ marginLeft: 6 }}>{nota.origem === 'XML' ? 'lida do XML' : 'lida do PDF'}</span></h3>
            {nota.avisos.map(a => <div key={a} className="aviso atencao" role="status">{a}</div>)}
            {analise?.ja_importada?.length > 0 && (
              <div className="aviso erro" role="alert">
                Esta NF-e já foi importada{analise.ja_importada[0].registro ? <> (registro <Link para={`/registros/${analise.ja_importada[0].registro}`}>{analise.ja_importada[0].registro}</Link>)</> : ''}:{' '}
                {analise.ja_importada.map((e: any, i: number) => <span key={e.id}>{i ? ', ' : ''}<Link para={`/equipamentos/${e.id}`}>{e.descricao}</Link></span>)}.
                Para importar de novo, cancele antes o registro da importação.
              </div>
            )}
            <div className="campos">
              <Campo rotulo="Número / série"><input disabled value={`${nota.numero} / ${nota.serie}`} /></Campo>
              <Campo rotulo="Data de emissão" obrigatorio><input type="date" value={cab.emissao} onChange={e => setCab({ ...cab, emissao: e.target.value })} /></Campo>
              <Campo rotulo="Valor total da nota"><input disabled value={moeda(nota.totais.nota)} /></Campo>
              <Campo rotulo="Chave de acesso" largo><input disabled value={nota.chave.replace(/(\d{4})(?=\d)/g, '$1 ')} /></Campo>
            </div>
            <h3 style={{ marginTop: 16 }}>Emitente (fornecedor)</h3>
            <div className="campos">
              <Campo rotulo="Razão social" obrigatorio><input value={cab.razao_social} maxLength={160} onChange={e => setCab({ ...cab, razao_social: e.target.value })} /></Campo>
              <Campo rotulo="CNPJ"><input disabled value={cnpjFmt(nota.emitente.cnpj)} /></Campo>
            </div>
            <p className="small" style={{ marginTop: 4 }}>
              {analise?.fornecedor
                ? <><span className="pill p-verde">fornecedor cadastrado</span> {analise.fornecedor.razao_social}{analise.fornecedor.ativo ? '' : <strong> · está excluído (inativo): reative em Cadastros base antes de importar</strong>}</>
                : <><span className="pill p-ambar">fornecedor novo</span> será cadastrado com esta razão social e CNPJ (não homologado).</>}
            </p>
            <h3 style={{ marginTop: 16 }}>Destinatário (loja)</h3>
            <div className="campos">
              <Campo rotulo="CNPJ do destinatário"><input disabled value={cnpjFmt(nota.destinatario.cnpj)} /></Campo>
              <Campo rotulo="Loja" obrigatorio>
                <Opcoes obrigatorio itens={ref.lojas.filter((l: any) => l.situacao !== 'FECHADA')} valor={cab.loja_id} onChange={v => setCab({ ...cab, loja_id: v })} rotulo={l => `${l.codigo} – ${l.nome_fantasia}`} />
              </Campo>
            </div>
            <p className="small" style={{ marginTop: 4 }}>
              {lojaAnalise && lojaAnalise.id === cab.loja_id
                ? <><span className="pill p-verde">{lojaAnalise.pelo_destinatario ? 'identificada pelo CNPJ' : 'identificada por outro CNPJ da nota'}</span> {lojaAnalise.codigo} – {lojaAnalise.nome_fantasia}</>
                : lojaAnalise ? <span className="muted">Loja trocada à mão: pelo CNPJ seria {lojaAnalise.codigo} – {lojaAnalise.nome_fantasia}.</span>
                : <><span className="pill p-ambar">não identificada</span> Nenhuma loja tem o CNPJ {cnpjFmt(nota.destinatario.cnpj)}: escolha a loja (ou corrija o CNPJ em Cadastros base → Lojas).</>}
            </p>
          </div>

          {itens.map((it, k) => (
            <div className="card" key={k} style={it.importar ? undefined : { opacity: .6 }}>
              <label className="small" style={{ display: 'flex', gap: 8, alignItems: 'center', float: 'right' }}>
                <input type="checkbox" checked={it.importar} onChange={e => mudar(k, { importar: e.target.checked })} /> Importar este item
              </label>
              <h3>Item {k + 1}: {it.descricao_nf || '(sem descrição)'}</h3>
              <p className="muted small">
                {it.codigo ? `Código ${it.codigo} · ` : ''}{it.ncm ? `NCM ${it.ncm} · ` : ''}
                Quantidade {String(it.quantidade).replace('.', ',')} {it.unidade ?? ''} · Valor do item {moeda(it.valor_total)}
                {Math.round(it.quantidade) !== it.quantidade && <strong> · quantidade fracionada: confira as unidades</strong>}
              </p>
              {it.importar && (
                <>
                  <div className="campos">
                    <Campo rotulo="Modelo (catálogo)" obrigatorio>
                      <select value={it.produto_id} onChange={e => mudar(k, { produto_id: e.target.value })}>
                        <option value={NOVO}>+ Cadastrar modelo novo</option>
                        {ref.produtos.filter((p: any) => p.ativo_catalogo).map((p: any) => <option key={p.id} value={p.id}>{p.modelo} – {p.descricao}</option>)}
                      </select>
                    </Campo>
                    {analise?.itens?.[k]?.produto_id && analise.itens[k].produto_id === it.produto_id && (
                      <p className="small" style={{ alignSelf: 'end' }}><span className="pill p-verde">modelo reconhecido</span></p>
                    )}
                  </div>
                  {it.produto_id === NOVO && (
                    <div className="campos" style={{ marginTop: 8 }}>
                      <Campo rotulo="Descrição do modelo" obrigatorio><input value={it.m_descricao} maxLength={160} onChange={e => mudar(k, { m_descricao: e.target.value })} /></Campo>
                      <Campo rotulo="Modelo" obrigatorio><input value={it.m_modelo} maxLength={80} onChange={e => mudar(k, { m_modelo: e.target.value })} /></Campo>
                      <Campo rotulo="Marca" obrigatorio><input list="nfe-marcas" value={it.m_marca} maxLength={80} placeholder="Escolha ou digite uma nova" onChange={e => mudar(k, { m_marca: e.target.value })} /></Campo>
                      <Campo rotulo="Fabricante" obrigatorio>
                        <input list="nfe-fabricantes" value={it.m_fabricante} maxLength={160} placeholder="Escolha ou digite um novo"
                          onChange={e => mudar(k, { m_fabricante: e.target.value, m_fabricante_cnpj: mesmoNome(e.target.value, cab.razao_social) ? nota.emitente.cnpj : '' })} />
                      </Campo>
                      <Campo rotulo="Grupo" obrigatorio><Opcoes obrigatorio itens={ref.grupos} valor={it.m_grupo_id} onChange={v => mudar(k, { m_grupo_id: v })} rotulo={g => g.nome} /></Campo>
                      <Campo rotulo="Garantia (meses)"><input type="number" min="0" max="120" value={it.m_garantia} onChange={e => mudar(k, { m_garantia: e.target.value })} /></Campo>
                      <p className="muted small" style={{ gridColumn: '1 / -1' }}>
                        A nota não informa o fabricante.{' '}
                        {!mesmoNome(it.m_fabricante, cab.razao_social) && (
                          <button type="button" className="btn pequeno" onClick={() => mudar(k, { m_fabricante: cab.razao_social, m_fabricante_cnpj: nota.emitente.cnpj })}>Usar o emitente como fabricante</button>
                        )}
                        {' '}Marca e fabricante que não existirem são cadastrados.
                      </p>
                    </div>
                  )}
                  <div className="campos" style={{ marginTop: 8 }}>
                    <Campo rotulo="Descrição do equipamento" obrigatorio><input value={it.descricao} maxLength={160} onChange={e => mudar(k, { descricao: e.target.value })} /></Campo>
                    <Campo rotulo="Departamento" obrigatorio><Opcoes obrigatorio itens={ref.departamentos} valor={it.departamento_id} onChange={v => mudar(k, { departamento_id: v })} rotulo={d => d.nome} /></Campo>
                    <Campo rotulo="Cor"><input value={it.cor} maxLength={30} onChange={e => mudar(k, { cor: e.target.value })} /></Campo>
                    <Campo rotulo="Status inicial">
                      <select value={it.status} onChange={e => mudar(k, { status: e.target.value })}><option value="ATIVO">Ativo / em loja</option><option value="EM_ESTOQUE">Em estoque</option><option value="EM_RESERVA">Em reserva</option></select>
                    </Campo>
                    <Campo rotulo="Valor de compra por unidade (R$)" obrigatorio><input type="number" step="0.01" min="0" value={it.valor_unitario} onChange={e => mudar(k, { valor_unitario: e.target.value })} /></Campo>
                  </div>
                  <div className="tabela-wrap" style={{ marginTop: 10 }}>
                    <table>
                      <thead><tr><th>Unidade</th><th>Nº de série</th><th>Patrimônio</th></tr></thead>
                      <tbody>
                        {it.unidades.map((u, j) => (
                          <tr key={j}>
                            <td>{j + 1}</td>
                            <td><input aria-label={`Número de série da unidade ${j + 1} do item ${k + 1}`} value={u.numero_serie} maxLength={80} placeholder="Vazio = código interno" onChange={e => mudarUnidade(k, j, { numero_serie: e.target.value })} /></td>
                            <td><input aria-label={`Patrimônio da unidade ${j + 1} do item ${k + 1}`} value={u.patrimonio} maxLength={40} onChange={e => mudarUnidade(k, j, { patrimonio: e.target.value })} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <button type="button" className="btn pequeno" disabled={it.unidades.length >= MAX_UNIDADES} onClick={() => mudar(k, { unidades: [...it.unidades, { numero_serie: '', patrimonio: '' }] })}>+ Unidade</button>
                    <button type="button" className="btn pequeno" disabled={it.unidades.length <= 1} onClick={() => mudar(k, { unidades: it.unidades.slice(0, -1) })}>− Unidade</button>
                  </div>
                </>
              )}
            </div>
          ))}

          <datalist id="nfe-marcas">{ref.marcas.filter((m: any) => m.ativo !== false).map((m: any) => <option key={m.id} value={m.nome} />)}</datalist>
          <datalist id="nfe-fabricantes">{ref.fabricantes.filter((f: any) => f.ativo !== false).map((f: any) => <option key={f.id} value={f.razao_social} />)}</datalist>

          <div className="card">
            <p>
              <strong>{qtdEquip} equipamento(s)</strong> · valor de compra {moeda(totalEquip)}
              {nota.totais.nota !== null && Math.abs(totalEquip - nota.totais.nota) >= 0.05 && selecionados.length === itens.length && (
                <span className="muted"> · a nota soma {moeda(nota.totais.nota)}: confira os valores</span>
              )}
            </p>
            {acao.erro && <div className="aviso erro" role="alert">{acao.erro}</div>}
            {pendencias.length > 0 && <div className="aviso atencao" role="status">Antes de importar: {pendencias.join('; ')}.</div>}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn primario" disabled={acao.enviando || pendencias.length > 0} onClick={() => importar()}>
                {acao.enviando ? 'Importando…' : `Importar ${qtdEquip} equipamento(s)`}
              </button>
              <button className="btn" onClick={recomecar}>Cancelar</button>
            </div>
            <p className="muted small" style={{ marginTop: 8 }}>Emissão {data(cab.emissao)} · tudo é gravado num registro só: cancelar o registro desfaz os cadastros dos equipamentos.</p>
          </div>
        </>
      )}
    </>
  );
}
