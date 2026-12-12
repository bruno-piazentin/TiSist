// Importar atividades para a agenda a partir de um arquivo texto (ex.: agenda.txt).
// O arquivo é lido no navegador; a prévia mostra o que será incluído e o que já existe na agenda (mesma data e horário).
import { useRef, useState } from 'react';
import { api } from '../api';
import { Ic } from '../icones';
import { Modal, Opcoes, Pill, useApp } from '../ui';
import { lerAgendaTexto, lerArquivoTexto, type AtividadeTexto } from '../agendaTexto';
import { TIPO_AGENDA, horario, isoLocal } from './Agenda';

type Linha = AtividadeTexto & { incluir: boolean; existe: string | null; situacao: string };

const EXEMPLO = `09/12/2026

08:00 as 17:00 visita a loja 007 - Sabará
Instalado e configurado o novo NUC do monitor dos PDVs Self
Realizada a configuração do transmissor Wi-Fi do HDMI

11/12/2026

14:00 as 17:00 visita a loja 003 - Violim
Instalado novo monitor cliente PDV 107`;

const dataBr = (iso: string) => iso.split('-').reverse().join('/');
const chave = (a: { data: string; hora_inicio: string | null; hora_fim: string | null }) => `${a.data}|${a.hora_inicio ?? ''}|${a.hora_fim ?? ''}`;
const temErro = (a: Linha) => a.titulo.trim().length < 3 || a.avisos.some(x => /^Horário inválido|hora final/.test(x));

export function ImportarAgenda({ responsaveis, onFechar, onOk }: { responsaveis: any[]; onFechar: () => void; onOk: (primeiraData: string) => void }) {
  const { ref, usuario, avisar } = useApp();
  const arquivo = useRef<HTMLInputElement>(null);
  const [nome, setNome] = useState('');
  const [linhas, setLinhas] = useState<Linha[] | null>(null);
  const [erros, setErros] = useState<string[]>([]);
  const [lendo, setLendo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [falha, setFalha] = useState('');
  const responsavel = responsaveis.some(p => p.id === usuario.id) ? usuario.id : null;

  const escolher = async (f: File | undefined) => {
    if (!f) return;
    setFalha(''); setLendo(true); setNome(f.name);
    try {
      if (f.size > 512 * 1024) throw new Error('Arquivo grande demais (máximo 512 KB).');
      const { itens, erros } = lerAgendaTexto(await lerArquivoTexto(f), ref.lojas);
      setErros(erros);
      if (!itens.length) { setLinhas([]); return; }
      // O que já está na agenda no mesmo dia e horário (não cancelado) não entra
      const datas = itens.map(a => a.data).sort();
      const agenda: any[] = await api('GET', `/api/agenda?de=${datas[0]}&ate=${datas[datas.length - 1]}`);
      const ocupado = new Map(agenda.filter(a => a.situacao !== 'CANCELADO').map(a => [chave(a), a.titulo as string]));
      const noArquivo = new Set<string>();
      const hoje = isoLocal(new Date());
      setLinhas(itens.map(a => {
        const k = chave(a);
        const existe = ocupado.get(k) ?? (noArquivo.has(k) ? 'repetida neste arquivo' : null);
        noArquivo.add(k);
        // Datas passadas descrevem o que já foi feito: entram como concluídas
        const l: Linha = { ...a, existe, incluir: !existe, situacao: a.data < hoje ? 'CONCLUIDO' : 'AGENDADO' };
        if (temErro(l)) l.incluir = false;
        return l;
      }));
    } catch (e: any) { setFalha(e.message); setLinhas(null); }
    finally { setLendo(false); if (arquivo.current) arquivo.current.value = ''; }
  };

  const mudar = (i: number, campos: Partial<Linha>) => setLinhas(ls => ls!.map((l, j) => {
    if (j !== i) return l;
    const n = { ...l, ...campos };
    if ('titulo' in campos && n.titulo.trim().length >= 3) n.avisos = n.avisos.filter(x => !x.startsWith('Sem título'));
    if ('loja_id' in campos) n.avisos = n.avisos.filter(x => !/loja/i.test(x));
    return n;
  }));

  const selecionadas = (linhas ?? []).filter(l => l.incluir && !l.existe && !temErro(l));
  const importar = async () => {
    setEnviando(true); setFalha('');
    try {
      const corpo = selecionadas.map(l => ({ titulo: l.titulo.trim(), tipo: l.tipo, data: l.data, hora_inicio: l.hora_inicio, hora_fim: l.hora_fim,
        loja_id: l.loja_id, responsavel_id: responsavel, descricao: l.descricao || null, situacao: l.situacao }));
      const r = await api('POST', '/api/agenda/importar', { itens: corpo });
      const n = r.criados.length, ign = r.ignorados.length;
      avisar(`${n} atividade(s) importada(s)` + (ign ? `; ${ign} não incluída(s) porque a data e o horário já estavam na agenda` : ''), n ? 'ok' : 'info');
      onOk(selecionadas[0].data);
    } catch (e: any) { setFalha(e.message); } finally { setEnviando(false); }
  };

  const jaExistem = (linhas ?? []).filter(l => l.existe).length;
  return (
    <Modal largo titulo="Importar atividades para a agenda" onFechar={onFechar} rodape={<>
      {linhas && <button className="btn" style={{ marginRight: 'auto' }} onClick={() => arquivo.current?.click()} disabled={enviando}>Escolher outro arquivo</button>}
      <button className="btn" onClick={onFechar}>Cancelar</button>
      <button className="btn primario" disabled={!selecionadas.length || enviando} onClick={importar}>
        {enviando ? 'Importando…' : selecionadas.length ? `Importar ${selecionadas.length} atividade(s)` : 'Nada a importar'}</button></>}>
      <input ref={arquivo} type="file" accept=".txt,text/plain" hidden onChange={e => escolher(e.target.files?.[0])} />
      {falha && <div className="aviso erro" role="alert">{falha}</div>}

      {!linhas && <div className="imp-inicio">
        <p style={{ marginTop: 0 }}>Escolha o arquivo texto com as atividades (por exemplo <strong>agenda.txt</strong>).
          Ao clicar no botão abaixo, abre a janela do Windows para você ir até a pasta onde o arquivo está.</p>
        <button className="btn primario" onClick={() => arquivo.current?.click()} disabled={lendo}><Ic.baixar tamanho={16} />{lendo ? 'Lendo…' : 'Escolher arquivo…'}</button>
        <details style={{ marginTop: 14 }}>
          <summary>Como montar o arquivo</summary>
          <ul className="small">
            <li>Uma linha com a <strong>data</strong> (dd/mm/aaaa) vale para as atividades abaixo dela.</li>
            <li>Cada atividade começa com o <strong>horário</strong> e o título: <span className="mono">08:00 as 17:00 visita a loja 007 - Sabará</span>.</li>
            <li>As linhas seguintes viram a <strong>descrição</strong>. Linhas em branco são ignoradas.</li>
            <li>A loja é reconhecida por "loja 007 - Nome". Se já existir agendamento na mesma data e horário, a atividade não é incluída.</li>
          </ul>
          <pre className="imp-exemplo">{EXEMPLO}</pre>
        </details>
      </div>}

      {linhas && <>
        <p className="muted small" style={{ marginTop: 0 }}>
          Arquivo <strong>{nome}</strong>: {linhas.length} atividade(s) encontrada(s){jaExistem ? `, ${jaExistem} já na agenda` : ''}.
          Confira e ajuste antes de importar. Datas passadas entram como <strong>concluídas</strong>.
        </p>
        {erros.length > 0 && <div className="aviso atencao"><strong>Linhas não reconhecidas:</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{erros.map((e, i) => <li key={i}>{e}</li>)}</ul></div>}
        {linhas.length === 0 && <div className="muted">Nenhuma atividade encontrada no arquivo. Veja o modelo em "Como montar o arquivo".</div>}
        <ul className="imp-lista">
          {linhas.map((l, i) => {
            const bloqueada = !!l.existe || temErro(l);
            return (
              <li key={i} className={'imp-item' + (l.existe ? ' existe' : '') + (!l.incluir ? ' fora' : '')}>
                <div className="imp-cab">
                  <label className="imp-check">
                    <input type="checkbox" checked={l.incluir && !bloqueada} disabled={bloqueada} onChange={e => mudar(i, { incluir: e.target.checked })} />
                    <strong>{dataBr(l.data)}</strong> · {horario(l)}
                  </label>
                  {l.existe ? <span className="pill p-cinza">Já existe na agenda: não será incluída</span>
                    : temErro(l) ? <span className="pill p-vermelho">Corrigir</span>
                    : <Pill mapa={{ CONCLUIDO: { rotulo: 'Entra como concluída', cor: 'verde' }, AGENDADO: { rotulo: 'Entra como agendada', cor: 'azul' } }} valor={l.situacao} />}
                </div>
                {l.existe && l.existe !== 'repetida neste arquivo' && <div className="muted small">Na agenda: {l.existe}</div>}
                {l.existe === 'repetida neste arquivo' && <div className="muted small">Mesma data e horário de outra atividade deste arquivo.</div>}
                <fieldset disabled={!!l.existe} className="imp-campos">
                  <label className="imp-largo"><span className="rotulo-campo">Título</span>
                    <input value={l.titulo} maxLength={120} onChange={e => mudar(i, { titulo: e.target.value })} /></label>
                  <label><span className="rotulo-campo">Loja</span>
                    <Opcoes itens={ref.lojas} valor={l.loja_id ?? ''} onChange={v => mudar(i, { loja_id: v || null })} vazio="Toda a rede / não se aplica" rotulo={x => `${x.codigo} – ${x.nome_fantasia}`} /></label>
                  <label><span className="rotulo-campo">Tipo</span>
                    <select value={l.tipo} onChange={e => mudar(i, { tipo: e.target.value })}>{Object.entries(TIPO_AGENDA).map(([k, t]) => <option key={k} value={k}>{t.rotulo}</option>)}</select></label>
                  <label><span className="rotulo-campo">Situação</span>
                    <select value={l.situacao} onChange={e => mudar(i, { situacao: e.target.value })}><option value="AGENDADO">Agendado</option><option value="CONCLUIDO">Concluído</option></select></label>
                  <label className="imp-largo"><span className="rotulo-campo">Descrição</span>
                    <textarea rows={Math.min(5, Math.max(2, l.descricao.split('\n').length))} value={l.descricao} onChange={e => mudar(i, { descricao: e.target.value })} /></label>
                </fieldset>
                {l.avisos.length > 0 && !l.existe && <ul className="imp-avisos">{l.avisos.map((a, j) => <li key={j}><Ic.alerta tamanho={14} />{a}</li>)}</ul>}
              </li>
            );
          })}
        </ul>
      </>}
    </Modal>
  );
}
