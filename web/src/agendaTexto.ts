// Leitura de um arquivo texto de atividades para a agenda (sem React: pode ser testado isolado).
//
// Layout esperado (linhas em branco são ignoradas):
//   09/12/2026                                   <- data: vale para as atividades abaixo dela
//   08:00 as 17:00 visita a loja 007 - Sabará     <- horário + título (começa uma atividade)
//   Instalado e configurado o novo NUC ...        <- demais linhas: descrição da atividade
//
// Horário aceita "08:00 as 17:00", "08:00 às 17:00", "8h00 - 17h00", "08:00 até 17:00" ou só o início ("08:00 ...").
// Uma linha logo após a data, sem horário, também começa uma atividade (dia todo).

export interface AtividadeTexto {
  linha: number;               // linha do arquivo onde a atividade começa
  data: string;                // AAAA-MM-DD
  hora_inicio: string | null;  // HH:MM
  hora_fim: string | null;
  titulo: string;
  descricao: string;
  tipo: string;
  loja_id: string | null;
  loja_texto: string | null;   // o que estava escrito (ex.: "loja 007 - Sabará"), para conferência
  avisos: string[];
}

export interface Loja { id: string; codigo: string; nome_fantasia: string }

const RE_DATA = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/;
const RE_HORA = /^(\d{1,2})\s*[:hH]\s*(\d{2})(?:\s*(?:às|as|a|à|até|ate|-|–|—)\s*(\d{1,2})\s*[:hH]\s*(\d{2}))?(?:\s*[-–:]\s*|\s+|$)(.*)$/i;
const RE_LOJA = /\bloja\s*(?:n[º°o.]?\s*)?(\d{1,4})(?:\s*[-–—]\s*([^,;()\n]+))?/i;

const pad = (n: number) => String(n).padStart(2, '0');
const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function lerData(t: string): string | null {
  const m = RE_DATA.exec(t);
  if (!m) return null;
  const dia = +m[1], mes = +m[2], ano = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  const d = new Date(ano, mes - 1, dia);
  if (d.getFullYear() !== ano || d.getMonth() !== mes - 1 || d.getDate() !== dia) return null;
  return `${ano}-${pad(mes)}-${pad(dia)}`;
}

function hora(h: string, m: string): string | null {
  const H = +h, M = +m;
  return H <= 23 && M <= 59 ? `${pad(H)}:${pad(M)}` : null;
}

export function sugerirTipo(titulo: string, descricao: string): string {
  const t = semAcento(titulo), tudo = t + ' ' + semAcento(descricao);
  if (/preventiva/.test(tudo)) return 'PREVENTIVA';
  if (/reuniao/.test(t)) return 'REUNIAO';
  if (/visita/.test(t)) return 'VISITA_TECNICA';
  if (/instala/.test(t)) return 'INSTALACAO';
  if (/coleta|entrega|retirada/.test(t)) return 'COLETA_ENTREGA';
  if (/visita/.test(tudo)) return 'VISITA_TECNICA';
  if (/instala/.test(tudo)) return 'INSTALACAO';
  return 'OUTRO';
}

/** Acha a loja pelo número ("loja 007" → código com o número 7) ou, se não achar, pelo nome ("Sabará"). */
export function acharLoja(texto: string, lojas: Loja[]): { loja_id: string | null; loja_texto: string | null; nome_confere: boolean } {
  const m = RE_LOJA.exec(texto);
  if (!m) return { loja_id: null, loja_texto: null, nome_confere: true };
  const num = +m[1];
  const nome = m[2] ? semAcento(m[2]) : '';
  const porNumero = lojas.filter(l => { const d = l.codigo.replace(/\D/g, ''); return d !== '' && +d === num; });
  const porNome = nome ? lojas.filter(l => { const n = semAcento(l.nome_fantasia); return n.includes(nome) || nome.includes(n); }) : [];
  // Número e nome apontando para a mesma loja é o caso ideal; senão, o nome desempata entre lojas de mesmo número
  const ambos = porNumero.filter(l => porNome.includes(l));
  const escolhida = ambos[0] ?? (porNumero.length === 1 ? porNumero[0] : porNome.length === 1 ? porNome[0] : porNumero[0]) ?? null;
  return { loja_id: escolhida?.id ?? null, loja_texto: m[0].trim(), nome_confere: !nome || (!!escolhida && porNome.includes(escolhida)) };
}

export function lerAgendaTexto(texto: string, lojas: Loja[]): { itens: AtividadeTexto[]; erros: string[] } {
  const itens: AtividadeTexto[] = [];
  const erros: string[] = [];
  let data: string | null = null;
  let atual: AtividadeTexto | null = null;
  let novaData = false;   // acabou de ler uma data e ainda não começou atividade nela

  const fechar = () => { if (atual) { finalizar(atual); itens.push(atual); } atual = null; };
  const finalizar = (a: AtividadeTexto) => {
    a.descricao = a.descricao.trim();
    if (!a.titulo) {   // sem título na linha do horário: usa a 1ª linha da descrição
      const [primeira, ...resto] = a.descricao.split('\n');
      a.titulo = primeira ?? ''; a.descricao = resto.join('\n').trim();
    }
    a.titulo = a.titulo.replace(/\s+/g, ' ').trim();
    a.titulo = a.titulo.charAt(0).toUpperCase() + a.titulo.slice(1);
    if (a.titulo.length > 120) { a.descricao = (a.titulo + '\n' + a.descricao).trim(); a.titulo = a.titulo.slice(0, 117) + '…'; }
    if (a.titulo.length < 3) a.avisos.push('Sem título: preencha antes de importar');
    a.tipo = sugerirTipo(a.titulo, a.descricao);
    const { nome_confere, ...loja } = acharLoja(a.titulo + '\n' + a.descricao, lojas);
    Object.assign(a, loja);
    if (a.loja_texto && !a.loja_id) a.avisos.push(`Loja não encontrada no cadastro ("${a.loja_texto}"): escolha a loja`);
    else if (a.loja_id && !nome_confere) a.avisos.push(`Confira a loja: o nome em "${a.loja_texto}" não confere com o cadastro`);
  };
  const nova = (linha: number, hi: string | null, hf: string | null, titulo: string): AtividadeTexto =>
    ({ linha, data: data!, hora_inicio: hi, hora_fim: hf, titulo, descricao: '', tipo: 'OUTRO', loja_id: null, loja_texto: null, avisos: [] });

  texto.replace(/^﻿/, '').split(/\r\n|\r|\n/).forEach((bruta, i) => {
    const n = i + 1;
    const t = bruta.trim();
    if (!t) return;

    const d = lerData(t);
    if (d) { fechar(); data = d; novaData = true; return; }
    if (RE_DATA.test(t)) { erros.push(`Linha ${n}: data inválida "${t}"`); fechar(); data = null; return; }

    const h = RE_HORA.exec(t);
    if (h) {
      if (!data) { erros.push(`Linha ${n}: horário sem uma data antes ("${t}")`); return; }
      fechar(); novaData = false;
      const hi = hora(h[1], h[2]);
      const hf = h[3] ? hora(h[3], h[4]) : null;
      atual = nova(n, hi, hf, h[5] ?? '');
      if (!hi || (h[3] && !hf)) { atual.avisos.push('Horário inválido: corrija antes de importar'); }
      else if (hf && hf <= hi) atual.avisos.push('A hora final deve ser depois da inicial');
      return;
    }

    if (atual) { (atual as AtividadeTexto).descricao += t + '\n'; return; }
    if (data && novaData) { atual = nova(n, null, null, t); novaData = false; return; }
    erros.push(`Linha ${n}: texto fora de uma atividade ("${t.length > 60 ? t.slice(0, 57) + '…' : t}")`);
  });
  fechar();
  return { itens, erros };
}

/** Lê o arquivo como UTF-8; se não for UTF-8 válido (Bloco de Notas antigo), usa Windows-1252. */
export async function lerArquivoTexto(f: Blob): Promise<string> {
  const buf = await f.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}
