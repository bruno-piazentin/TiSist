// Leitura da NF-e de compra: XML da nota ou PDF do DANFE (texto com posição, extraído pelo pdf.js).
// Funções puras (sem React nem navegador), para poder testar fora da tela.
//
// No PDF, os dados vêm do layout do DANFE: o rótulo do campo fica em letra pequena e o valor logo abaixo.
// A chave de acesso (44 dígitos, com dígito verificador) é a base: dela saem o CNPJ do emitente, a série e o número.
// O que não for encontrado fica vazio, e a tela pede para conferir antes de gravar.

export interface TextoPdf { s: string; x: number; y: number; w: number; h: number; p: number }   // y cresce para baixo

export interface ItemNota {
  codigo: string | null;
  descricao: string;
  ncm: string | null;
  quantidade: number;
  unidade: string | null;
  valor_unitario: number;
  valor_total: number;
}

export interface Emitente {
  cnpj: string; razao_social: string; nome_fantasia?: string | null; telefone?: string | null;
  logradouro?: string | null; numero?: string | null; bairro?: string | null; cidade?: string | null; uf?: string | null; cep?: string | null;
}

export interface NotaLida {
  origem: 'PDF' | 'XML';
  chave: string;
  numero: number;
  serie: number;
  emissao: string | null;   // AAAA-MM-DD
  emitente: Emitente;
  destinatario: { cnpj: string | null; nome: string | null };
  cnpjs: string[];          // todos os CNPJs achados no documento
  totais: { produtos: number | null; frete: number | null; seguro: number | null; desconto: number | null; outras: number | null; ipi: number | null; st: number | null; nota: number | null };
  itens: ItemNota[];
  avisos: string[];
}

// ---------------------------------------------------------------- utilitários
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const norm = (s: string) => semAcento(s).toUpperCase().replace(/\s+/g, ' ').trim();
const digitos = (s: string) => s.replace(/\D/g, '');

/** Número no formato brasileiro (1.234,56). */
export function numeroBr(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = s.match(/-?\d{1,3}(?:\.\d{3})*(?:,\d+)?|-?\d+(?:,\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

const dataBrIso = (s: string | null | undefined) => {
  const m = s?.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

/** Dígito verificador da chave de acesso (módulo 11, pesos 2 a 9 da direita para a esquerda). */
export function chaveValida(chave: string) {
  if (!/^\d{44}$/.test(chave)) return false;
  let soma = 0, peso = 2;
  for (let i = 42; i >= 0; i--) { soma += Number(chave[i]) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const resto = soma % 11;
  const dv = resto < 2 ? 0 : 11 - resto;
  return dv === Number(chave[43]);
}

/** Partes da chave: CNPJ do emitente (posições 7-20), modelo, série e número. */
export function partesChave(chave: string) {
  return { cnpj: chave.slice(6, 20), modelo: chave.slice(20, 22), serie: Number(chave.slice(22, 25)), numero: Number(chave.slice(25, 34)),
           ano_mes: `20${chave.slice(2, 4)}-${chave.slice(4, 6)}` };
}

const RE_CNPJ = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;

// ---------------------------------------------------------------- XML
function decodificar(s: string) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&').trim();
}
function tag(xml: string | undefined, nome: string): string | undefined {
  if (!xml) return undefined;
  const m = xml.match(new RegExp(`<(?:\\w+:)?${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${nome}>`));
  return m ? m[1] : undefined;
}
const txt = (xml: string | undefined, nome: string) => { const v = tag(xml, nome); return v === undefined ? null : decodificar(v); };
const numXml = (xml: string | undefined, nome: string) => { const v = txt(xml, nome); return v === null || v === '' ? null : Number(v); };

export function lerXml(xml: string): NotaLida {
  const inf = tag(xml, 'infNFe');
  if (!inf) throw new Error('O arquivo não é o XML de uma NF-e (não tem o grupo infNFe).');
  const avisos: string[] = [];
  const id = xml.match(/<(?:\w+:)?infNFe[^>]*\bId="NFe(\d{44})"/)?.[1] ?? txt(xml, 'chNFe');
  if (!id || !/^\d{44}$/.test(id)) throw new Error('Não achei a chave de acesso no XML.');
  if (!chaveValida(id)) avisos.push('O dígito verificador da chave de acesso não confere: confira o arquivo.');
  const ide = tag(inf, 'ide'); const emit = tag(inf, 'emit'); const dest = tag(inf, 'dest');
  const ender = tag(emit, 'enderEmit'); const tot = tag(inf, 'ICMSTot');
  const emissao = (txt(ide, 'dhEmi') ?? txt(ide, 'dEmi'))?.slice(0, 10) ?? null;
  const itens: ItemNota[] = [];
  for (const m of inf.matchAll(/<(?:\w+:)?det\b[^>]*>([\s\S]*?)<\/(?:\w+:)?det>/g)) {
    const prod = tag(m[1], 'prod');
    const q = numXml(prod, 'qCom') ?? 1;
    const vt = numXml(prod, 'vProd') ?? 0;
    itens.push({ codigo: txt(prod, 'cProd'), descricao: txt(prod, 'xProd') ?? '', ncm: txt(prod, 'NCM'), quantidade: q,
                 unidade: txt(prod, 'uCom'), valor_unitario: numXml(prod, 'vUnCom') ?? (q ? vt / q : vt), valor_total: vt });
  }
  const cnpjEmit = txt(emit, 'CNPJ') ?? partesChave(id).cnpj;
  const cnpjDest = txt(dest, 'CNPJ');
  return {
    origem: 'XML', chave: id, numero: Number(txt(ide, 'nNF') ?? partesChave(id).numero), serie: Number(txt(ide, 'serie') ?? partesChave(id).serie),
    emissao,
    emitente: {
      cnpj: cnpjEmit, razao_social: txt(emit, 'xNome') ?? '', nome_fantasia: txt(emit, 'xFant'), telefone: txt(ender, 'fone'),
      logradouro: txt(ender, 'xLgr'), numero: txt(ender, 'nro'), bairro: txt(ender, 'xBairro'), cidade: txt(ender, 'xMun'),
      uf: txt(ender, 'UF'), cep: txt(ender, 'CEP'),
    },
    destinatario: { cnpj: cnpjDest, nome: txt(dest, 'xNome') },
    cnpjs: [cnpjEmit, cnpjDest].filter((c): c is string => !!c),
    totais: { produtos: numXml(tot, 'vProd'), frete: numXml(tot, 'vFrete'), seguro: numXml(tot, 'vSeg'), desconto: numXml(tot, 'vDesc'),
              outras: numXml(tot, 'vOutro'), ipi: numXml(tot, 'vIPI'), st: numXml(tot, 'vST'), nota: numXml(tot, 'vNF') },
    itens, avisos,
  };
}

// ---------------------------------------------------------------- PDF (DANFE)
/** Valor logo abaixo do rótulo (mesma coluna). Rótulos comparados sem acento e em maiúsculas. */
function valorAbaixo(itens: TextoPdf[], rotulo: RegExp, depoisDe?: TextoPdf): string | null {
  const rotulos = itens.filter(i => rotulo.test(norm(i.s)) && (!depoisDe || i.p > depoisDe.p || (i.p === depoisDe.p && i.y > depoisDe.y)));
  for (const r of rotulos) {
    const largura = Math.max(r.w, 50);
    const cand = itens.filter(i => i !== r && i.p === r.p && i.y > r.y + 2 && i.y < r.y + 16 && i.x >= r.x - 8 && i.x <= r.x + largura)
      .sort((a, b) => (a.y - b.y) || (Math.abs(a.x - r.x) - Math.abs(b.x - r.x)));
    // Outro rótulo logo abaixo (mesma letra pequena, só maiúsculas) não é valor
    const valor = cand.find(c => c.h >= r.h + 1 || /\d/.test(c.s) || !/^[A-Z .\/]+$/.test(c.s));
    if (valor) return valor.s.trim();
  }
  return null;
}

const RE_TITULO = /^(FATURA|DUPLICATA|CALCULO DO IMPOSTO|TOTAL DOS PRODUTOS|IMPOSTO|TRANSPORTADOR|DADOS DOS PRODUTOS|DADOS DO PRODUTO)/;

export function lerDanfe(itensPdf: TextoPdf[]): NotaLida {
  const itens = itensPdf.filter(i => i.s.trim());
  const avisos: string[] = [];
  const ordenados = [...itens].sort((a, b) => (a.p - b.p) || (a.y - b.y) || (a.x - b.x));
  const textoTodo = ordenados.map(i => i.s).join(' ');

  // Chave de acesso: 44 dígitos (com ou sem espaços) com dígito verificador certo
  // (primeiro num texto só; depois em qualquer trecho de dígitos, que pode vir grudado em números vizinhos)
  let chave: string | null = itens.map(i => digitos(i.s)).find(d => d.length === 44 && chaveValida(d)) ?? null;
  for (const m of chave ? [] : textoTodo.matchAll(/(?:\d[\s.]?){44,}/g)) {
    const d = digitos(m[0]);
    for (let k = 0; k + 44 <= d.length && !chave; k++) if (chaveValida(d.slice(k, k + 44))) chave = d.slice(k, k + 44);
    if (chave) break;
  }
  if (!chave) {
    const c = textoTodo.match(/(?:\d{4}\s?){11}/)?.[0];
    if (c && digitos(c).length === 44) { chave = digitos(c); avisos.push('O dígito verificador da chave de acesso não confere: confira a nota.'); }
  }
  if (!chave) throw new Error('Não achei a chave de acesso (44 dígitos) no PDF. Confira se é o DANFE de uma NF-e, ou use o XML da nota.');
  const pc = partesChave(chave);

  // Emitente: CNPJ pela chave; razão social pelo canhoto ("RECEBEMOS DE ... OS PRODUTOS") ou pelo nome em destaque no topo
  let razao = textoTodo.match(/RECEBEMOS DE\s+(.+?)\s+OS PRODUTOS/i)?.[1]?.trim() ?? '';
  if (!razao) {
    const danfe = itens.find(i => i.p === 1 && norm(i.s) === 'DANFE');
    const topo = itens.filter(i => i.p === 1 && i.h >= 9 && danfe && i.x < danfe.x - 10 && i.y < danfe.y + 40 && !/\d{3}/.test(i.s))
      .sort((a, b) => a.y - b.y);
    razao = topo.map(i => i.s.trim()).join(' ');
  }
  if (!razao) avisos.push('Não achei a razão social do emitente: preencha antes de importar.');

  // Destinatário: bloco "DESTINATÁRIO / REMETENTE"
  const tituloDest = ordenados.find(i => /^DESTINATARIO/.test(norm(i.s)));
  let cnpjDest: string | null = null; let nomeDest: string | null = null;
  if (tituloDest) {
    const fim = ordenados.find(i => (i.p > tituloDest.p || i.y > tituloDest.y + 5) && RE_TITULO.test(norm(i.s)));
    const noBloco = ordenados.filter(i => i.p === tituloDest.p && i.y > tituloDest.y && (fim && fim.p === tituloDest.p ? i.y < fim.y : i.y < tituloDest.y + 70));
    cnpjDest = noBloco.map(i => i.s.match(RE_CNPJ)?.[0]).find(Boolean) ?? null;
    nomeDest = valorAbaixo(noBloco, /^NOME ?\/ ?RAZAO SOCIAL$/);
  }
  if (!cnpjDest) avisos.push('Não achei o CNPJ do destinatário: escolha a loja.');

  const cnpjs = [...new Set([...textoTodo.matchAll(RE_CNPJ)].map(m => digitos(m[0])))];
  const emissao = dataBrIso(valorAbaixo(itens, /^DATA (DA|DE) EMISSAO$/)) ?? dataBrIso(valorAbaixo(itens, /^EMISSAO$/));
  if (!emissao) avisos.push('Não achei a data de emissão: preencha antes de importar.');

  const total = (re: RegExp) => numeroBr(valorAbaixo(itens, re));
  const totais = {
    produtos: total(/^V(ALOR|\.)? ?TOTAL DOS PRODUTOS$/), frete: total(/^V(ALOR|\.)? ?(DO )?FRETE$/), seguro: total(/^V(ALOR|\.)? ?(DO )?SEGURO$/),
    desconto: total(/^(V(ALOR|\.)? ?(DO )?)?DESCONTO$/), outras: total(/^OUTRAS DESP(ESAS)?( ACESSORIAS)?$/),
    ipi: total(/^V(ALOR|\.)? ?(TOTAL )?(DO )?IPI$/), st: total(/^V(ALOR|\.)? ?(DO )?ICMS (ST|SUBST(ITUICAO)?)$/), nota: total(/^V(ALOR|\.)? ?TOTAL DA NOTA$/),
  };
  if (totais.nota === null) avisos.push('Não achei o valor total da nota.');

  const produtos = lerProdutos(itens);
  if (!produtos.length) avisos.push('Não consegui ler os produtos da nota: confira os itens ou use o XML.');

  return {
    origem: 'PDF', chave, numero: pc.numero, serie: pc.serie, emissao,
    emitente: { cnpj: pc.cnpj, razao_social: razao },
    destinatario: { cnpj: cnpjDest ? digitos(cnpjDest) : null, nome: nomeDest },
    cnpjs, totais, itens: produtos, avisos,
  };
}

type Coluna = 'codigo' | 'descricao' | 'ncm' | 'qtd' | 'un' | 'vunit' | 'vtotal' | 'outra';
function tipoColuna(t: string): Coluna {
  if (/DESCRI/.test(t)) return 'descricao';
  if (/^COD/.test(t)) return 'codigo';
  if (/NCM/.test(t)) return 'ncm';
  if (/^(QTD|QUANT|QTDE)/.test(t)) return 'qtd';
  if (/^UN(ID|D|\.|$|\s)/.test(t)) return 'un';
  if (/UNIT/.test(t)) return 'vunit';
  if (/^V(ALOR|LR|L)?\.? ?(TOTAL|LIQ)/.test(t)) return 'vtotal';
  return 'outra';
}

/** Tabela "DADOS DOS PRODUTOS / SERVIÇOS": colunas pelo cabeçalho; uma linha por valor na coluna do valor total. */
function lerProdutos(itens: TextoPdf[]): ItemNota[] {
  const saida: ItemNota[] = [];
  const paginas = [...new Set(itens.map(i => i.p))].sort((a, b) => a - b);
  for (const p of paginas) {
    const pag = itens.filter(i => i.p === p);
    const cab = pag.find(i => /^DESCRI.*PRODUTO/.test(norm(i.s)) || norm(i.s) === 'DESCRICAO');
    if (!cab) continue;
    // Cabeçalho: textos na mesma faixa; rótulos quebrados em duas linhas são juntados pela posição
    const faixa = pag.filter(i => Math.abs(i.y - cab.y) <= 8 && i.h <= cab.h + 1).sort((a, b) => a.x - b.x);
    const cols: { x: number; t: string }[] = [];
    for (const i of faixa) {
      const ultima = cols[cols.length - 1];
      if (ultima && Math.abs(i.x - ultima.x) < 4) ultima.t += ' ' + norm(i.s); else cols.push({ x: i.x, t: norm(i.s) });
    }
    const colunas = cols.map((c, k) => ({ tipo: tipoColuna(c.t), de: c.x - 4, ate: k + 1 < cols.length ? cols[k + 1].x - 4 : Infinity }));
    // "QTD / UN" numa coluna só: vale como quantidade
    const col = (t: Coluna) => colunas.find(c => c.tipo === t);
    const cVtotal = col('vtotal'); const cDesc = col('descricao');
    if (!cVtotal || !cDesc) continue;
    const fimCab = Math.max(...faixa.map(i => i.y)) + 3;
    const fimTabela = pag.filter(i => i.y > fimCab && /^(DADOS ADICIONAIS|CALCULO DO ISSQN|INFORMACOES COMPLEMENTARES)/.test(norm(i.s)))
      .reduce((m, i) => Math.min(m, i.y), Infinity);
    const corpo = pag.filter(i => i.y > fimCab && i.y < fimTabela);
    const dentro = (i: TextoPdf, c?: { de: number; ate: number }) => !!c && i.x >= c.de && i.x < c.ate;
    const ancoras = corpo.filter(i => dentro(i, cVtotal) && numeroBr(i.s) !== null).sort((a, b) => a.y - b.y);
    ancoras.forEach((a, k) => {
      const de = a.y - 2; const ate = k + 1 < ancoras.length ? ancoras[k + 1].y - 2 : fimTabela;
      const linha = corpo.filter(i => i.y >= de && i.y < ate);
      const naColuna = (c?: { de: number; ate: number }) => linha.filter(i => dentro(i, c)).sort((x, y) => (x.y - y.y) || (x.x - y.x));
      // Descrição: linhas da coluna, sem o código e sem as informações adicionais do item
      const linhas: string[] = [];
      let yAnterior = -99;
      for (const i of naColuna(cDesc)) {
        if (linhas.length && Math.abs(i.y - yAnterior) < 2) linhas[linhas.length - 1] += ' ' + i.s.trim(); else linhas.push(i.s.trim());
        yAnterior = i.y;
      }
      let codigo = naColuna(col('codigo')).map(i => i.s.trim()).join(' ') || null;
      const desc: string[] = [];
      for (const l of linhas) {
        const cod = l.match(/^C[OÓ]D(?:IGO)?\.?:?\s*(\S.*)$/i);
        if (cod && !codigo) { codigo = cod[1].trim(); continue; }
        const corte = l.search(/\b(xPed|nItemPed|Total aproximado|Valor aproximado|Trib(utos)? aprox|NCM\s*:|cClassTrib|FCI\b|Inf\.? ?Ad)/i);
        if (corte === 0) break;
        if (corte > 0) { desc.push(l.slice(0, corte).trim()); break; }
        desc.push(l);
      }
      const textoLinha = linha.map(i => i.s).join(' ');
      const ncm = naColuna(col('ncm')).map(i => digitos(i.s)).find(s => s.length === 8) ?? textoLinha.match(/NCM[:\s]*([\d.]{8,10})/i)?.[1]?.replace(/\D/g, '') ?? null;
      const qtdTextos = naColuna(col('qtd')).map(i => i.s.trim());
      const quantidade = qtdTextos.map(s => numeroBr(s)).find(n => n !== null) ?? null;
      const unidade = naColuna(col('un')).map(i => i.s.trim()).find(s => /^[A-Za-z]{1,6}$/.test(s)) ?? qtdTextos.find(s => /^[A-Za-z]{1,6}$/.test(s)) ?? null;
      const vtotal = numeroBr(a.s) ?? 0;
      const vunit = naColuna(col('vunit')).map(i => numeroBr(i.s)).find(n => n !== null) ?? null;
      const q = quantidade ?? (vunit ? Math.round(vtotal / vunit) : 1);
      saida.push({ codigo: codigo ? codigo.slice(0, 60) : null, descricao: desc.join(' ').replace(/\s+/g, ' ').trim(), ncm,
                   quantidade: q, unidade, valor_unitario: vunit ?? (q ? vtotal / q : vtotal), valor_total: vtotal });
    });
  }
  return saida;
}

// ---------------------------------------------------------------- sugestões para a prévia
/** Valor de compra por unidade: valor do item + parte proporcional de frete, seguro, IPI, ST e outras despesas, menos desconto. */
export function valorPorUnidade(nota: NotaLida, item: ItemNota) {
  const { produtos, nota: totalNota } = nota.totais;
  const somaItens = nota.itens.reduce((s, i) => s + i.valor_total, 0);
  const base = produtos || somaItens;
  const extra = totalNota !== null && base ? totalNota - base : 0;
  const parte = base ? extra * (item.valor_total / base) : 0;
  const q = Math.max(1, Math.round(item.quantidade));
  return Math.round(((item.valor_total + parte) / q) * 100) / 100;
}

const CORES: [RegExp, string][] = [
  [/\bPRET[OA]S?\b/, 'Preto'], [/\bBRANC[OA]S?\b/, 'Branco'], [/\bCINZA\b/, 'Cinza'], [/\bPRATA\b/, 'Prata'], [/\bGRAFITE\b/, 'Grafite'],
  [/\bAZU(L|IS)\b/, 'Azul'], [/\bVERMELH[OA]S?\b/, 'Vermelho'], [/\bBEGE\b/, 'Bege'], [/\bVERDES?\b/, 'Verde'], [/\bAMAREL[OA]S?\b/, 'Amarelo'],
];
export function corDaDescricao(descricao: string) {
  const t = norm(descricao);
  return CORES.find(([re]) => re.test(t))?.[1] ?? '';
}

/** Grupo pelo tipo de equipamento na descrição (pelo nome do grupo cadastrado). */
const GRUPOS: [RegExp, RegExp][] = [
  [/\bBALANCA/, /BALANCA/],
  [/\bIMPRESSORA|\bETIQUETADORA|\bTONER\b/, /IMPRESS/],
  [/\bGAVETA|\bPDV\b|\bLEITOR|\bSCANNER|\bPIN ?PAD|\bTECLADO PROGRAMAVEL|\bCHECKOUT|\bSAT\b|\bTERMINAL DE CONSULTA/, /AUTOMA/],
  [/\bSWITCH|\bROTEADOR|\bACCESS POINT|\bPATCH|\bRACK\b|\bMODEM/, /\bREDE/],
  [/\bCAMERA|\bDVR\b|\bNVR\b|\bCFTV|\bTV\b|\bTELEVISOR/, /VIDEO|SEGURANCA/],
  [/\bNOBREAK|\bNO-BREAK|\bESTABILIZADOR|\bBATERIA|\bFONTE\b/, /ENERGIA/],
  [/\bCOMPUTADOR|\bDESKTOP|\bNOTEBOOK|\bMONITOR|\bMOUSE|\bTECLADO|\bSSD\b|\bMEMORIA|\bTABLET|\bCPU\b|\bMINI ?PC/, /INFORMATICA/],
];
export function grupoDaDescricao(descricao: string, grupos: { id: string; nome: string; ativo?: boolean }[]) {
  const t = norm(descricao);
  for (const [tipo, nome] of GRUPOS) {
    if (!tipo.test(t)) continue;
    const g = grupos.find(x => x.ativo !== false && nome.test(norm(x.nome)));
    if (g) return g.id;
  }
  return '';
}

/** Departamento: automação comercial e balança vão para o Caixa; o resto para TI (se existirem). */
export function departamentoSugerido(descricao: string, departamentos: { id: string; nome: string; codigo?: string; ativo?: boolean }[]) {
  const t = norm(descricao);
  const ativo = departamentos.filter(d => d.ativo !== false);
  const porNome = (re: RegExp) => ativo.find(d => re.test(norm(d.nome)))?.id ?? '';
  if (/\bGAVETA|\bPDV\b|\bLEITOR|\bSCANNER|\bPIN ?PAD|\bCHECKOUT|\bSAT\b/.test(t)) return porNome(/^CAIXA/) || porNome(/^TI$/);
  if (/\bBALANCA/.test(t)) return '';
  return porNome(/^TI$/);
}

/** Marca citada na descrição (pelo nome das marcas cadastradas). */
export function marcaDaDescricao(descricao: string, marcas: { id: string; nome: string; ativo?: boolean }[]) {
  const t = ` ${norm(descricao).replace(/[^A-Z0-9]+/g, ' ')} `;
  return marcas.find(m => m.ativo !== false && norm(m.nome).length >= 3 && t.includes(` ${norm(m.nome).replace(/[^A-Z0-9]+/g, ' ')} `)) ?? null;
}
