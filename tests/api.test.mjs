// Teste de ponta a ponta da API contra um banco com dados de demonstração (05_seed_demo.sql).
// Uso: API_URL=http://localhost:3000 node tests/api.test.mjs
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

const API = process.env.API_URL || 'http://localhost:3000';
let falhas = 0, ok = 0;

async function chamar(token, metodo, caminho, corpo) {
  const r = await fetch(API + caminho, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const texto = await r.text();
  let dados; try { dados = JSON.parse(texto); } catch { dados = texto; }
  return { status: r.status, dados };
}
async function login(l) { const r = await chamar(null, 'POST', '/api/auth/login', { login: l, senha: 'sisti123' }); assert.equal(r.status, 200, JSON.stringify(r.dados)); return r.dados; }
async function caso(nome, fn) {
  try { await fn(); ok++; console.log('  ok  ', nome); }
  catch (e) { falhas++; console.log('  FALHA', nome, '\n       ', e.message); }
}

const tec = await login('tecnico'), ges = await login('gestor'), ger = await login('gerente'),
      com = await login('compras'), coo = await login('coordenador'), adm = await login('admin');
const T = tec.token, G = ges.token, GR = ger.token, C = com.token, CO = coo.token, A = adm.token;
const ref = (await chamar(T, 'GET', '/api/ref')).dados;
const L01 = ref.lojas.find(l => l.codigo === 'L01');
const forn = ref.fornecedores.find(f => f.razao_social.startsWith('TecPDV'));
const naoHomologado = (await chamar(A, 'GET', '/api/cadastros/fornecedores')).dados.find(f => !f.homologado);
const catTouch = ref.categorias.find(c => c.codigo === 'PDV-TOUCH');

console.log('Segurança e acesso');
await caso('login inválido é recusado', async () => {
  const r = await chamar(null, 'POST', '/api/auth/login', { login: 'gestor', senha: 'errada' }); assert.equal(r.status, 401);
});
await caso('sem token não acessa', async () => { assert.equal((await chamar(null, 'GET', '/api/equipamentos')).status, 401); });
await caso('token adulterado é recusado', async () => { assert.equal((await chamar(T.slice(0, -2) + 'xx', 'GET', '/api/equipamentos')).status, 401); });
await caso('gerente vê só a própria loja (RLS)', async () => {
  const r = await chamar(GR, 'GET', '/api/equipamentos?limit=2000');
  assert.ok(r.dados.length > 0); assert.ok(r.dados.every(e => e.loja_codigo === 'L01'));
});
await caso('técnico não vê loja fora da sua área (L05)', async () => {
  const r = await chamar(T, 'GET', '/api/equipamentos?limit=2000');
  assert.ok(!r.dados.some(e => e.loja_codigo === 'L05'));
});
await caso('gerente não cadastra modelo (RBAC)', async () => {
  assert.equal((await chamar(GR, 'POST', '/api/cadastros/marcas', { nome: 'X' })).status, 403);
});

console.log('Cadastro de equipamento');
const pdv = ref.produtos.find(p => p.modelo === 'PDV-A10');
const caixa = ref.departamentos.find(d => d.codigo === 'CX');
let equip;
await caso('cadastra equipamento com campos obrigatórios', async () => {
  const r = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'PDV teste', numero_serie: 'TESTE-' + Date.now(), produto_id: pdv.id,
    loja_id: L01.id, cor: 'Preto', departamento_id: caixa.id, valor_aquisicao: 4000, data_aquisicao: '2026-01-10' });
  assert.equal(r.status, 200, JSON.stringify(r.dados)); equip = r.dados;
});
await caso('série duplicada no mesmo modelo é bloqueada', async () => {
  const r = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Dup', numero_serie: equip.numero_serie, produto_id: pdv.id,
    loja_id: L01.id, cor: 'Preto', departamento_id: caixa.id });
  assert.equal(r.status, 409);
});
await caso('sem série gera código interno', async () => {
  const r = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Leitor sem série', produto_id: ref.produtos.find(p => p.modelo === 'LM-2D').id,
    loja_id: L01.id, cor: 'Preto', departamento_id: caixa.id });
  assert.equal(r.status, 200); assert.match(r.dados.numero_serie, /^INT-\d{6}$/);
});
await caso('cor é opcional (vazia vira nula)', async () => {
  const r = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Sem cor', produto_id: pdv.id, numero_serie: 'SEMCOR-' + Date.now(),
    loja_id: L01.id, cor: '', departamento_id: caixa.id });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  const det = await chamar(T, 'GET', '/api/equipamentos/' + r.dados.id);
  assert.equal(det.status, 200); assert.equal(det.dados.cor, null);
});
await caso('número de série: só gestor/coordenador alteram, sem duplicar e sem vazio', async () => {
  const sufixo = Date.now();
  const novo = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Leitor série depois', produto_id: ref.produtos.find(p => p.modelo === 'LM-2D').id,
    loja_id: L01.id, departamento_id: caixa.id });
  assert.equal(novo.status, 200); const id = novo.dados.id;
  assert.equal((await chamar(T, 'PUT', '/api/equipamentos/' + id, { numero_serie: 'TEC-' + sufixo })).status, 403, 'técnico não altera série');
  assert.equal((await chamar(T, 'PUT', '/api/equipamentos/' + id, { numero_serie: novo.dados.numero_serie, cor: 'Branco' })).status, 200, 'técnico salva outros campos com a mesma série');
  assert.equal((await chamar(G, 'PUT', '/api/equipamentos/' + id, { numero_serie: '  ' })).status, 400, 'série vazia');
  // série já usada em outro modelo (PDV-A10): pede confirmação
  const r1 = await chamar(G, 'PUT', '/api/equipamentos/' + id, { numero_serie: equip.numero_serie });
  assert.equal(r1.status, 409); assert.equal(r1.dados.detalhes?.codigo, 'SERIE_OUTRO_MODELO', JSON.stringify(r1.dados));
  const r2 = await chamar(CO, 'PUT', '/api/equipamentos/' + id, { numero_serie: 'REAL-' + sufixo });
  assert.equal(r2.status, 200, JSON.stringify(r2.dados));
  const det = (await chamar(T, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(det.numero_serie, 'REAL-' + sufixo); assert.equal(det.serie_gerada, false); assert.equal(det.cor, 'Branco');
  // mesma série em outro equipamento do mesmo modelo é bloqueada
  const outro = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Leitor 2', produto_id: ref.produtos.find(p => p.modelo === 'LM-2D').id,
    loja_id: L01.id, departamento_id: caixa.id });
  assert.equal((await chamar(G, 'PUT', '/api/equipamentos/' + outro.dados.id, { numero_serie: 'REAL-' + sufixo, confirmar_serie_outro_modelo: true })).status, 409);
});
await caso('loja vazia é recusada', async () => {
  const r = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Sem loja', produto_id: pdv.id, cor: 'Preto', departamento_id: caixa.id });
  assert.equal(r.status, 400);
});
await caso('garantia sugerida pelo modelo (aquisição + 12 meses)', async () => {
  const r = await chamar(T, 'GET', `/api/equipamentos/${equip.id}`); assert.equal(r.dados.garantia_fim, '2027-01-10');
});

console.log('Fluxo corretivo completo');
let chamado;
await caso('gerente abre chamado (Ativo -> Aguardando orçamento) com aviso de garantia', async () => {
  const r = await chamar(GR, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: equip.id, relato: 'Tela touch sem resposta',
    categoria_falha_relatada_id: catTouch.id, prioridade: 'ALTA' });
  assert.equal(r.status, 200, JSON.stringify(r.dados)); chamado = r.dados;
  assert.ok(r.dados.aviso_garantia);
  const e = await chamar(T, 'GET', `/api/equipamentos/${equip.id}`); assert.equal(e.dados.status, 'AGUARDANDO_ORCAMENTO');
});
await caso('segundo chamado corretivo aberto é bloqueado', async () => {
  const r = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: equip.id, relato: 'Outra falha qualquer' });
  assert.equal(r.status, 409);
});
await caso('Em manutenção sem orçamento aprovado é bloqueado', async () => {
  const r = await chamar(T, 'POST', `/api/equipamentos/${equip.id}/movimentar`, { id: randomUUID(), status_novo: 'EM_MANUTENCAO', motivo: 'tentativa' });
  assert.equal(r.status, 422); assert.match(r.dados.erro, /orçamento aprovado/);
});
await caso('fornecedor não homologado não orça', async () => {
  const r = await chamar(T, 'POST', '/api/orcamentos', { chamado_id: chamado.id, fornecedor_id: naoHomologado.id,
    itens: [{ tipo: 'PECA', descricao: 'Tela', quantidade: 1, valor_unitario: 100 }] });
  assert.equal(r.status, 422);
});
let orc;
await caso('técnico registra orçamento com itens separados', async () => {
  const r = await chamar(T, 'POST', '/api/orcamentos', { chamado_id: chamado.id, fornecedor_id: forn.id, validade: '2026-12-31',
    itens: [{ tipo: 'PECA', descricao: 'Tela touch 15"', quantidade: 1, valor_unitario: 520 },
            { tipo: 'MAO_DE_OBRA', descricao: 'Troca da tela', quantidade: 1.5, valor_unitario: 120 },
            { tipo: 'FRETE', descricao: 'Coleta', quantidade: 1, valor_unitario: 45 }] });
  assert.equal(r.status, 200, JSON.stringify(r.dados)); orc = r.dados; assert.equal(Number(orc.valor_total), 745);
});
await caso('técnico não aprova (sem permissão)', async () => {
  assert.equal((await chamar(T, 'POST', `/api/orcamentos/${orc.id}/decidir`, { aprovar: true, justificativa: 'aprovado' })).status, 403);
});
await caso('nova versão substitui a anterior (valor acima de R$ 1.000)', async () => {
  const r = await chamar(T, 'POST', `/api/orcamentos/${orc.id}/nova-versao`, {
    itens: [{ tipo: 'PECA', descricao: 'Tela touch 15" + placa', quantidade: 1, valor_unitario: 1100 },
            { tipo: 'MAO_DE_OBRA', descricao: 'Troca', quantidade: 1, valor_unitario: 150 }] });
  assert.equal(r.status, 200, JSON.stringify(r.dados)); assert.equal(r.dados.versao, 2); orc = r.dados;
});
await caso('gestor (alçada R$ 1.000) não aprova R$ 1.250', async () => {
  const r = await chamar(G, 'POST', `/api/orcamentos/${orc.id}/decidir`, { aprovar: true, justificativa: 'aprovado' });
  assert.equal(r.status, 422); assert.match(r.dados.erro, /alçada/);
});
await caso('coordenador exige 3 cotações acima do valor relevante', async () => {
  const r = await chamar(CO, 'POST', `/api/orcamentos/${orc.id}/decidir`, { aprovar: true, justificativa: 'aprovado' });
  assert.equal(r.status, 422); assert.match(r.dados.erro, /cotações/);
});
await caso('com mais 2 cotações, coordenador aprova e o equipamento vai para Em manutenção', async () => {
  for (const f of ref.fornecedores.filter(x => x.homologado && x.id !== forn.id && x.tipos.includes('ASSISTENCIA')).slice(0, 2)) {
    const r = await chamar(T, 'POST', '/api/orcamentos', { chamado_id: chamado.id, fornecedor_id: f.id,
      itens: [{ tipo: 'PECA', descricao: 'Tela', quantidade: 1, valor_unitario: 1500 }] });
    assert.equal(r.status, 200, JSON.stringify(r.dados));
  }
  const r = await chamar(CO, 'POST', `/api/orcamentos/${orc.id}/decidir`, { aprovar: true, justificativa: 'Menor preço entre 3 cotações' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  const e = await chamar(T, 'GET', `/api/equipamentos/${equip.id}`); assert.equal(e.dados.status, 'EM_MANUTENCAO');
  const det = await chamar(T, 'GET', `/api/chamados/${chamado.id}`);
  assert.equal(det.dados.orcamentos.filter(o => o.status === 'REPROVADO').length, 2);
});
await caso('trânsito sem documento é bloqueado', async () => {
  const r = await chamar(T, 'POST', `/api/equipamentos/${equip.id}/movimentar`, { id: randomUUID(), status_novo: 'TRANSITO', motivo: 'envio',
    destino_tipo: 'FORNECEDOR', fornecedor_destino_id: forn.id, chamado_id: chamado.id });
  assert.equal(r.status, 422);
});
await caso('envio, recebimento no fornecedor e retorno', async () => {
  const mov = async (b) => { const r = await chamar(T, 'POST', `/api/equipamentos/${equip.id}/movimentar`, { id: randomUUID(), chamado_id: chamado.id, ...b }); assert.equal(r.status, 200, JSON.stringify(r.dados)); };
  await mov({ status_novo: 'TRANSITO', motivo: 'Envio ao fornecedor', destino_tipo: 'FORNECEDOR', fornecedor_destino_id: forn.id, documento: 'NF-REM 9001' });
  let e = await chamar(T, 'GET', `/api/equipamentos/${equip.id}`); assert.equal(e.dados.status, 'TRANSITO');
  await mov({ status_novo: 'EM_MANUTENCAO', motivo: 'Recebido pelo fornecedor', confirmou_receb: true });
  e = await chamar(T, 'GET', `/api/equipamentos/${equip.id}`); assert.equal(e.dados.local_tipo, 'FORNECEDOR');
  await mov({ status_novo: 'TRANSITO', motivo: 'Retorno à loja', destino_tipo: 'LOJA', loja_destino_id: L01.id, documento: 'ROM 77' });
});
await caso('retorno sem teste é bloqueado', async () => {
  const r = await chamar(GR, 'POST', `/api/equipamentos/${equip.id}/movimentar`, { id: randomUUID(), status_novo: 'ATIVO', motivo: 'Recebido', confirmou_receb: true, chamado_id: chamado.id });
  assert.equal(r.status, 422);
});
const idRetorno = randomUUID();
await caso('gerente confirma recebimento e teste (Trânsito -> Ativo)', async () => {
  const r = await chamar(GR, 'POST', `/api/equipamentos/${equip.id}/movimentar`, { id: idRetorno, status_novo: 'ATIVO', motivo: 'Recebido e testado', confirmou_receb: true, teste_ok: true, chamado_id: chamado.id });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
});
await caso('reenvio da mesma operação (offline) não duplica', async () => {
  const r = await chamar(GR, 'POST', `/api/equipamentos/${equip.id}/movimentar`, { id: idRetorno, status_novo: 'ATIVO', motivo: 'Recebido e testado', confirmou_receb: true, teste_ok: true });
  assert.equal(r.status, 200);
  const h = await chamar(T, 'GET', `/api/equipamentos/${equip.id}/historico`);
  assert.equal(h.dados.filter(x => x.tipo === 'STATUS_ALTERADO' && x.payload.movimentacao_id === idRetorno).length, 1);
});
await caso('técnico encerra com categoria confirmada', async () => {
  const r = await chamar(T, 'POST', `/api/chamados/${chamado.id}/encerrar`, { categoria_falha_id: catTouch.id, causa_raiz: 'Tela danificada por impacto' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
});

console.log('Custos');
let custo;
await caso('técnico não lança custo', async () => {
  assert.equal((await chamar(T, 'POST', '/api/custos', { equipamento_id: equip.id, tipo: 'PECA', valor: 10 })).status, 403);
});
await caso('compras lança custo real; aviso de garantia e desvio', async () => {
  const r = await chamar(C, 'POST', '/api/custos', { equipamento_id: equip.id, chamado_id: chamado.id, fornecedor_id: forn.id, tipo: 'PECA', valor: 1500 });
  assert.equal(r.status, 200, JSON.stringify(r.dados)); custo = r.dados; assert.match(r.dados.aviso, /supera o orçado/);
});
await caso('estorno gera lançamento negativo; segundo estorno é bloqueado', async () => {
  const r = await chamar(C, 'POST', `/api/custos/${custo.id}/estornar`, { motivo: 'Valor digitado errado' }); assert.equal(r.status, 200);
  assert.equal((await chamar(C, 'POST', `/api/custos/${custo.id}/estornar`, { motivo: 'De novo' })).status, 422);
  const lista = (await chamar(C, 'GET', `/api/custos?equipamento=${equip.id}`)).dados;
  assert.equal(lista.reduce((s, c) => s + Number(c.valor), 0), 0);
});
await caso('competência fechada não recebe lançamento', async () => {
  const fech = (await chamar(C, 'GET', '/api/fechamentos')).dados.find(f => f.fechado_em);
  const r = await chamar(C, 'POST', '/api/custos', { equipamento_id: equip.id, tipo: 'OUTROS', valor: 5, competencia: fech.competencia.slice(0, 7) });
  assert.equal(r.status, 422);
});

console.log('Baixa com segregação');
let baixa;
await caso('técnico solicita baixa; ele mesmo não aprova; gestor aprova', async () => {
  const outro = (await chamar(T, 'GET', `/api/equipamentos?loja=${L01.id}&status=ATIVO&limit=5`)).dados.find(e => e.id !== equip.id);
  const s = await chamar(T, 'POST', `/api/equipamentos/${outro.id}/baixa`, { tipo: 'BAIXA', motivo: 'Placa-mãe irrecuperável' });
  assert.equal(s.status, 200, JSON.stringify(s.dados)); baixa = s.dados;
  assert.equal((await chamar(T, 'POST', `/api/baixas/${baixa.id}/decidir`, { aprovar: true, justificativa: 'aprovado' })).status, 403);
  const r = await chamar(G, 'POST', `/api/baixas/${baixa.id}/decidir`, { aprovar: true, justificativa: 'Laudo confirma perda total' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal((await chamar(T, 'GET', `/api/equipamentos/${outro.id}`)).dados.status, 'BAIXADO');
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: outro.id, relato: 'Teste baixado' });
  assert.equal(c.status, 422);
});

console.log('Sincronização offline');
await caso('fila offline: abre chamado e registra conflito de transição inválida', async () => {
  const eq = (await chamar(T, 'GET', `/api/equipamentos?loja=${L01.id}&status=ATIVO&limit=10`)).dados[3];
  const idCh = randomUUID(), idMov = randomUUID();
  const r = await chamar(T, 'POST', '/api/sync', { operacoes: [
    { id: idCh, tipo: 'ABRIR_CHAMADO', ocorrido_em: new Date(Date.now() - 3600e3).toISOString(), payload: { equipamento_id: eq.id, relato: 'Aberto sem internet' } },
    { id: idMov, tipo: 'MOVIMENTAR', ocorrido_em: new Date().toISOString(), payload: { equipamento_id: eq.id, status_novo: 'EM_MANUTENCAO', motivo: 'inválido' } },
    { id: idCh, tipo: 'ABRIR_CHAMADO', ocorrido_em: new Date(Date.now() - 3600e3).toISOString(), payload: { equipamento_id: eq.id, relato: 'Aberto sem internet' } },
  ] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.dados.resultados.map(x => x.ok), [true, false, true]);
  assert.equal(r.dados.resultados[2].resultado.duplicado, true);
  const conf = (await chamar(T, 'GET', '/api/sync/conflitos')).dados;
  assert.ok(conf.some(c => c.id === idMov));
});

console.log('Dashboard, relatórios e cadastros');
await caso('dashboard da rede traz ranking, tendência e reincidência por modelo', async () => {
  const r = await chamar(G, 'GET', '/api/dashboard?meses=12');
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal(r.dados.tendencia.length, 12); assert.ok(r.dados.ranking.length >= 7);
  assert.equal(r.dados.modelos[0].modelo, 'BC-15');
  assert.ok(r.dados.alertas.some(a => a.tipo === 'Reincidência de modelo'));
});
await caso('dashboard do gerente mostra só a loja dele', async () => {
  const r = await chamar(GR, 'GET', '/api/dashboard'); assert.equal(r.dados.ranking.length, 1); assert.equal(r.dados.ranking[0].codigo, 'L01');
});
await caso('exportação CSV de equipamentos', async () => {
  const r = await fetch(API + '/api/equipamentos?format=csv', { headers: { authorization: 'Bearer ' + G } });
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/csv/); assert.match(await r.text(), /numero_serie/);
});
await caso('admin cria fabricante vinculado a marca e altera parâmetro', async () => {
  const m = await chamar(A, 'POST', '/api/cadastros/marcas', { nome: 'Marca Teste ' + Date.now() }); assert.equal(m.status, 200);
  const f = await chamar(A, 'POST', '/api/cadastros/fabricantes', { razao_social: 'Fab Teste SA', marcas: [m.dados.id] }); assert.equal(f.status, 200, JSON.stringify(f.dados));
  assert.equal((await chamar(A, 'PUT', '/api/parametros/alerta_parado_dias', { valor: 15 })).status, 200);
  assert.equal((await chamar(G, 'PUT', '/api/parametros/alerta_parado_dias', { valor: 1 })).status, 403);
});
await caso('admin cria usuário com lojas e o novo usuário entra', async () => {
  const perfil = ref.perfis.find(p => p.codigo === 'GERENTE_LOJA');
  const login = 'ger' + Date.now();
  const r = await chamar(A, 'POST', '/api/usuarios', { nome: 'Gerente Teste', email: login + '@x.com', login, perfil_id: perfil.id, lojas: [L01.id], senha: 'senhaforte1' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  const l = await chamar(null, 'POST', '/api/auth/login', { login, senha: 'senhaforte1' }); assert.equal(l.status, 200);
  const u2 = await chamar(A, 'PUT', `/api/usuarios/${r.dados.id}`, { nome: 'Gerente Teste', email: login + '@x.com', login, perfil_id: perfil.id, lojas: [], ativo: false });
  assert.equal(u2.status, 200, JSON.stringify(u2.dados));
  assert.equal((await chamar(null, 'POST', '/api/auth/login', { login, senha: 'senhaforte1' })).status, 401);
});
await caso('3 senhas erradas bloqueiam o login; admin desbloqueia', async () => {
  const perfil = ref.perfis.find(p => p.codigo === 'GERENTE_LOJA');
  const login = 'blq' + Date.now();
  const r = await chamar(A, 'POST', '/api/usuarios', { nome: 'Bloqueio Teste', email: login + '@x.com', login, perfil_id: perfil.id, lojas: [L01.id], senha: 'senhaforte1' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  const tentar = senha => chamar(null, 'POST', '/api/auth/login', { login, senha });
  assert.equal((await tentar('errada1')).status, 401);
  const segunda = await tentar('errada2');
  assert.equal(segunda.status, 401); assert.match(segunda.dados.erro, /mais um erro bloqueia/);
  assert.equal((await tentar('errada3')).status, 429);
  assert.equal((await tentar('senhaforte1')).status, 429, 'bloqueado: nem a senha certa entra');
  const lista = (await chamar(A, 'GET', '/api/usuarios')).dados;
  assert.ok(lista.find(u => u.id === r.dados.id).bloqueado_ate, 'lista mostra o bloqueio');
  assert.equal((await chamar(G, 'POST', `/api/usuarios/${r.dados.id}/desbloquear`)).status, 403);
  assert.equal((await chamar(A, 'POST', `/api/usuarios/${r.dados.id}/desbloquear`)).status, 200);
  assert.equal((await tentar('senhaforte1')).status, 200);
  // acerto zera a contagem: dois erros depois do acerto ainda não bloqueiam
  await tentar('x'); await tentar('y');
  assert.equal((await tentar('senhaforte1')).status, 200);
  await chamar(A, 'PUT', `/api/usuarios/${r.dados.id}`, { nome: 'Bloqueio Teste', email: login + '@x.com', login, perfil_id: perfil.id, lojas: [], ativo: false });
});

console.log('PDVs');
await caso('PDV: cadastro, periféricos vinculados, situação Parado automática e teste de comunicação', async () => {
  const disp = await chamar(T, 'GET', `/api/pdvs/equipamentos?loja=${L01.id}`);
  assert.equal(disp.status, 200, JSON.stringify(disp.dados));
  const ativos = disp.dados.filter(e => e.status === 'ATIVO');
  assert.ok(ativos.length >= 3, 'L01 precisa de 3 equipamentos ativos livres');
  const [imp, scan, outro] = ativos;
  // PDV 999 da L01 é reservado ao teste: criado na primeira execução e reaproveitado nas seguintes (não há exclusão)
  const numero = 999;
  const base = { loja_id: L01.id, numero, ip: '127.0.0.250', ativo: true, impressora_id: imp.id, scanner_id: scan.id };
  assert.equal((await chamar(GR, 'POST', '/api/pdvs', base)).status, 403, 'gerente de loja não cadastra PDV');
  const existente = (await chamar(T, 'GET', `/api/pdvs?loja=${L01.id}`)).dados.find(p => p.numero === numero);
  const r = existente ? await chamar(T, 'PUT', `/api/pdvs/${existente.id}`, base) : await chamar(T, 'POST', '/api/pdvs', base);
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  const id = r.dados.id;
  try {
    assert.equal((await chamar(T, 'POST', '/api/pdvs', { ...base, impressora_id: null, scanner_id: null, ip: null })).status, 409, 'número repetido na loja');
    const dup = await chamar(T, 'POST', '/api/pdvs', { loja_id: L01.id, numero: 998, teclado_id: imp.id });
    assert.equal(dup.status, 422, 'mesmo equipamento em dois PDVs'); assert.match(dup.dados.erro, /já está vinculado ao PDV/);
    assert.ok(!(await chamar(T, 'GET', `/api/pdvs/equipamentos?loja=${L01.id}`)).dados.some(e => e.id === imp.id), 'vinculado some da lista de disponíveis');

    const buscar = async () => (await chamar(T, 'GET', `/api/pdvs?loja=${L01.id}`)).dados.find(p => p.id === id);
    let p = await buscar();
    assert.equal(p.situacao, 'ATIVO'); assert.equal(p.perifericos.impressora_id.id, imp.id);

    // periférico movimentado: PDV fica Parado; retorno: volta a Ativo
    const mov = async status_novo => { const m = await chamar(T, 'POST', `/api/equipamentos/${scan.id}/movimentar`, { id: randomUUID(), status_novo, motivo: 'teste PDV', teste_ok: status_novo === 'ATIVO' ? true : undefined, confirmou_receb: status_novo === 'ATIVO' }); assert.equal(m.status, 200, JSON.stringify(m.dados)); };
    await mov('EM_RESERVA');
    assert.equal((await buscar()).situacao, 'PARADO');
    await mov('ATIVO');
    assert.equal((await buscar()).situacao, 'ATIVO');

    const v = await chamar(T, 'POST', `/api/pdvs/${id}/verificar`);
    assert.equal(v.status, 200, JSON.stringify(v.dados)); assert.equal(v.dados.online, true, '127.0.0.1 responde');
    assert.ok(v.dados.ultima_resposta);

    const ger = await chamar(GR, 'GET', '/api/pdvs');
    assert.equal(ger.status, 200); assert.ok(ger.dados.every(x => x.loja_id === L01.id || ger.dados.length === 0), 'gerente vê só a loja dele');
    void outro;
  } finally {
    // libera os equipamentos e inativa o PDV de teste (a aplicação não apaga registros)
    await chamar(T, 'PUT', `/api/pdvs/${id}`, { loja_id: L01.id, numero, ip: null, ativo: false });
  }
  const fim = (await chamar(T, 'GET', `/api/pdvs?loja=${L01.id}`)).dados.find(p => p.id === id);
  assert.equal(fim.situacao, 'INATIVO');
});

await caso('fotos do PDV: anexar, listar, abrir, permissões, restrição por loja e excluir', async () => {
  const pdv999 = (await chamar(T, 'GET', `/api/pdvs?loja=${L01.id}`)).dados.find(p => p.numero === 999);
  assert.ok(pdv999, 'PDV 999 de teste existe');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]);
  const foto = { imagem: 'data:image/jpeg;base64,' + jpeg.toString('base64'), miniatura: jpeg.toString('base64'), categoria: 'CONEXOES', legenda: 'teste cabos', largura: 10, altura: 8 };
  const url = `/api/pdvs/${pdv999.id}/fotos`;
  const qtd = async () => (await chamar(T, 'GET', `/api/pdvs?loja=${L01.id}`)).dados.find(p => p.id === pdv999.id).qtd_fotos;
  const antes = await qtd();

  assert.equal((await chamar(C, 'POST', url, foto)).status, 403, 'compras não anexa foto');
  assert.equal((await chamar(T, 'POST', url, { ...foto, imagem: Buffer.from('isto não é uma imagem qualquer').toString('base64') })).status, 400, 'arquivo que não é imagem');
  assert.equal((await chamar(T, 'POST', url, { ...foto, categoria: 'XYZ' })).status, 400, 'categoria inválida');

  const r = await chamar(T, 'POST', url, foto);
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal(await qtd(), antes + 1, 'contador de fotos no cartão');
  const lista = (await chamar(T, 'GET', url)).dados;
  const minha = lista.find(f => f.id === r.dados.id);
  assert.equal(minha.categoria, 'CONEXOES'); assert.equal(minha.legenda, 'teste cabos'); assert.ok(minha.pode_excluir);
  assert.match(minha.miniatura, /^data:image\/jpeg;base64,/);

  const arq = await fetch(API + `/api/anexos/${r.dados.id}/arquivo`, { headers: { authorization: 'Bearer ' + T } });
  assert.equal(arq.status, 200); assert.equal(arq.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.from(await arq.arrayBuffer()).equals(jpeg), 'devolve o mesmo arquivo');
  assert.equal((await fetch(API + `/api/anexos/${r.dados.id}/arquivo`)).status, 401, 'arquivo exige login');

  // gerente da loja também documenta, mas não exclui foto de outra pessoa; coordenador exclui
  const rg = await chamar(GR, 'POST', url, { ...foto, categoria: 'ESTADO', legenda: null });
  assert.equal(rg.status, 200, JSON.stringify(rg.dados));
  assert.equal((await chamar(GR, 'POST', `/api/anexos/${r.dados.id}/excluir`)).status, 403, 'gerente não exclui foto do técnico');
  assert.equal((await chamar(CO, 'POST', `/api/anexos/${rg.dados.id}/excluir`)).status, 200, 'coordenador exclui');

  // restrição por loja: técnico não vê PDV/foto de loja fora da sua área
  const fora = (await chamar(A, 'GET', '/api/pdvs')).dados.find(p => p.loja_codigo === 'L05');
  if (fora) assert.equal((await chamar(T, 'POST', `/api/pdvs/${fora.id}/fotos`, foto)).status, 404, 'PDV de outra loja');

  assert.equal((await chamar(T, 'POST', `/api/anexos/${r.dados.id}/excluir`)).status, 200);
  assert.ok(!(await chamar(T, 'GET', url)).dados.some(f => f.id === r.dados.id), 'excluída some da lista');
  assert.equal((await chamar(T, 'GET', `/api/anexos/${r.dados.id}/arquivo`)).status, 404);
  assert.equal(await qtd(), antes);
});

console.log('Parâmetros e configurações');
await caso('configurações: permissão por grupo, token nunca devolvido, troca de endereço apaga o token', async () => {
  // sem grupo: não vê nem altera
  assert.equal((await chamar(T, 'GET', '/api/configuracoes')).status, 403);
  assert.equal((await chamar(T, 'PUT', '/api/configuracoes/ZABBIX', { valores: { zabbix_url: 'http://10.0.0.1' } })).status, 403);
  assert.equal((await chamar(T, 'PUT', '/api/parametros/reincidencia_equip_dias', { valor: 90 })).status, 403);

  const cfgAdm = await chamar(A, 'GET', '/api/configuracoes');
  assert.equal(cfgAdm.status, 200, JSON.stringify(cfgAdm.dados));
  assert.deepEqual(cfgAdm.dados.editaveis.sort(), ['BACKUP', 'MONITOR_PDV', 'REGRAS', 'SEGURANCA', 'ZABBIX']);
  assert.ok(cfgAdm.dados.servidor.some(s => s.rotulo === 'Banco de dados' && !/sisti123|password/i.test(s.valor)));
  const antes = Object.fromEntries(cfgAdm.dados.itens.map(i => [i.chave, i]));

  // administrador concede só o grupo ZABBIX ao coordenador
  const usuarios = (await chamar(A, 'GET', '/api/usuarios')).dados;
  const uc = usuarios.find(x => x.login === 'coordenador');
  const salvarCoord = grupos => chamar(A, 'PUT', '/api/usuarios/' + uc.id, { nome: uc.nome, email: uc.email, login: uc.login, perfil_id: uc.perfil_id,
    departamento_id: uc.departamento_id, alcada_max: uc.alcada_max, ativo: uc.ativo, telefone: uc.telefone, lojas: uc.lojas, parametro_grupos: grupos });
  assert.equal((await salvarCoord(['ZABBIX'])).status, 200);
  try {
    const me = (await chamar(CO, 'GET', '/api/auth/me')).dados;
    assert.deepEqual(me.parametro_grupos, ['ZABBIX']);
    assert.equal((await chamar(CO, 'PUT', '/api/parametros/reincidencia_equip_dias', { valor: 90 })).status, 403, 'grupo REGRAS não concedido');
    assert.equal((await chamar(CO, 'PUT', '/api/configuracoes/MONITOR_PDV', { valores: { pdv_monitor_segundos: '60' } })).status, 403);
    assert.equal((await chamar(CO, 'PUT', '/api/configuracoes/ZABBIX', { valores: { zabbix_url: 'ftp://zabbix' } })).status, 422);

    let r = await chamar(CO, 'PUT', '/api/configuracoes/ZABBIX', { valores: { zabbix_url: 'http://127.0.0.1:3999/zabbix/', zabbix_token: 'token-de-teste-0123456789' } });
    assert.equal(r.status, 200, JSON.stringify(r.dados));
    let itens = (await chamar(CO, 'GET', '/api/configuracoes')).dados.itens;
    const tok = itens.find(i => i.chave === 'zabbix_token');
    assert.equal(itens.find(i => i.chave === 'zabbix_url').valor, 'http://127.0.0.1:3999/zabbix', 'barra final removida');
    assert.equal(tok.configurado, true); assert.equal(tok.valor, null);
    assert.ok(!JSON.stringify(itens).includes('token-de-teste'), 'token não volta para a tela');

    // outro endereço sem informar token: o token salvo é apagado
    r = await chamar(CO, 'PUT', '/api/configuracoes/ZABBIX', { valores: { zabbix_url: 'http://127.0.0.2/zabbix' } });
    assert.equal(r.dados.token_apagado, true);
    itens = (await chamar(CO, 'GET', '/api/configuracoes')).dados.itens;
    assert.equal(itens.find(i => i.chave === 'zabbix_token').configurado, false);
  } finally {
    await chamar(A, 'PUT', '/api/configuracoes/ZABBIX', { valores: { zabbix_url: antes.zabbix_url.valor, zabbix_token: null } });
    assert.equal((await salvarCoord([])).status, 200);
  }
  assert.equal((await chamar(CO, 'GET', '/api/configuracoes')).status, 403, 'sem grupo de novo');

  // monitor: validação do intervalo
  assert.equal((await chamar(A, 'PUT', '/api/configuracoes/MONITOR_PDV', { valores: { pdv_monitor_segundos: '5' } })).status, 422);
  assert.equal((await chamar(A, 'PUT', '/api/configuracoes/MONITOR_PDV', { valores: { pdv_porta_tcp: '70000' } })).status, 422);
  const r2 = await chamar(A, 'PUT', '/api/configuracoes/MONITOR_PDV', { valores: { pdv_monitor_segundos: antes.pdv_monitor_segundos.valor ?? '60' } });
  assert.equal(r2.status, 200, JSON.stringify(r2.dados));
});

console.log('Excluir cadastro (inativar)');
await caso('excluir cadastro: inativa, some da escolha, preserva quem já usa e reativa', async () => {
  const sufixo = Date.now().toString(36).toUpperCase();
  const g = await chamar(CO, 'POST', '/api/cadastros/grupos', { codigo: 'X' + sufixo.slice(-8), nome: 'Grupo teste ' + sufixo });
  assert.equal(g.status, 200, JSON.stringify(g.dados));
  const d = await chamar(CO, 'POST', '/api/cadastros/departamentos', { codigo: 'D' + sufixo.slice(-8), nome: 'Depto teste ' + sufixo, centro_custo: 'CC-T' });
  assert.equal(d.status, 200, JSON.stringify(d.dados));

  // modelo do grupo e equipamento no departamento, ainda ativos
  const marca = ref.marcas[0], fab = ref.marcaFabricante.find(m => m.marca_id === marca.id).fabricante_id;
  const prod = await chamar(CO, 'POST', '/api/cadastros/produtos', { descricao: 'Modelo teste', modelo: 'MT-' + sufixo, marca_id: marca.id, fabricante_id: fab, grupo_id: g.dados.id });
  assert.equal(prod.status, 200, JSON.stringify(prod.dados));
  const eq = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Equip teste exclusão', numero_serie: 'EXC-' + sufixo, produto_id: pdv.id,
    loja_id: L01.id, cor: 'Preto', departamento_id: d.dados.id, valor_aquisicao: 100, data_aquisicao: '2026-01-10' });
  assert.equal(eq.status, 200, JSON.stringify(eq.dados));

  // técnico não exclui; uso mostra o modelo, sem bloqueio
  assert.equal((await chamar(T, 'POST', `/api/cadastros/grupos/${g.dados.id}/inativar`)).status, 403);
  const uso = await chamar(CO, 'GET', `/api/cadastros/grupos/${g.dados.id}/uso`);
  assert.equal(uso.status, 200); assert.ok(uso.dados.some(x => x.rotulo.includes('modelo') && x.qtd === 1 && !x.bloqueia));

  assert.equal((await chamar(CO, 'POST', `/api/cadastros/grupos/${g.dados.id}/inativar`)).status, 200);
  assert.equal((await chamar(CO, 'POST', `/api/cadastros/departamentos/${d.dados.id}/inativar`)).status, 200);
  const lista = (await chamar(CO, 'GET', '/api/cadastros/grupos')).dados;
  assert.equal(lista.find(x => x.id === g.dados.id).ativo, false, 'continua existindo, inativo');
  assert.equal((await chamar(T, 'GET', '/api/ref')).dados.grupos.find(x => x.id === g.dados.id).ativo, false);

  // não pode ser escolhido de novo (banco recusa)
  const novo = await chamar(CO, 'POST', '/api/cadastros/produtos', { descricao: 'Outro', modelo: 'MT2-' + sufixo, marca_id: marca.id, fabricante_id: fab, grupo_id: g.dados.id });
  assert.equal(novo.status, 422); assert.match(novo.dados.erro, /foi excluído/);
  const eq2 = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Outro', numero_serie: 'EXC2-' + sufixo, produto_id: pdv.id,
    loja_id: L01.id, cor: 'Preto', departamento_id: d.dados.id, valor_aquisicao: 100, data_aquisicao: '2026-01-10' });
  assert.equal(eq2.status, 422, JSON.stringify(eq2.dados));

  // quem já usa continua funcionando: modelo e equipamento editáveis
  assert.equal((await chamar(CO, 'PUT', `/api/cadastros/produtos/${prod.dados.id}`, { descricao: 'Modelo teste editado' })).status, 200);
  assert.equal((await chamar(T, 'PUT', `/api/equipamentos/${eq.dados.id}`, { descricao: 'Equip teste exclusão (editado)' })).status, 200);

  // reativa e volta a aceitar; deixa os dados de teste excluídos no fim
  assert.equal((await chamar(CO, 'POST', `/api/cadastros/grupos/${g.dados.id}/reativar`)).status, 200);
  const de_novo = await chamar(CO, 'POST', '/api/cadastros/produtos', { descricao: 'Outro', modelo: 'MT3-' + sufixo, marca_id: marca.id, fabricante_id: fab, grupo_id: g.dados.id });
  assert.equal(de_novo.status, 200, JSON.stringify(de_novo.dados));
  for (const id of [prod.dados.id, de_novo.dados.id]) await chamar(CO, 'POST', `/api/cadastros/produtos/${id}/inativar`);
  assert.equal((await chamar(CO, 'POST', `/api/cadastros/grupos/${g.dados.id}/inativar`)).status, 200);
});
await caso('excluir loja com equipamentos é bloqueado', async () => {
  const r = await chamar(CO, 'POST', `/api/cadastros/lojas/${L01.id}/inativar`);
  assert.equal(r.status, 409, JSON.stringify(r.dados)); assert.match(r.dados.erro, /não pode ser excluído/);
  assert.ok((await chamar(CO, 'GET', '/api/cadastros/lojas')).dados.find(l => l.id === L01.id).ativo, 'loja continua ativa');
});

await caso('agenda do dia: hoje + atrasados sem confirmação, confirmar e não realizada', async () => {
  const dia = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const hoje = dia(400);   // data distante: não polui a agenda real de hoje
  const criar = async (titulo, data) => {
    const r = await chamar(T, 'POST', '/api/agenda', { titulo, tipo: 'PREVENTIVA', data, loja_id: L01.id });
    assert.equal(r.status, 200, JSON.stringify(r.dados)); return r.dados.id;
  };
  const sufixo = randomUUID().slice(0, 6);
  const idHoje = await criar('Teste dia hoje ' + sufixo, hoje);
  const idAtraso = await criar('Teste dia atraso ' + sufixo, dia(397));
  const idAntigo = await criar('Teste dia antigo ' + sufixo, dia(360));
  const listar = async () => (await chamar(T, 'GET', `/api/agenda/dia?data=${hoje}`)).dados.map(a => a.id);
  let ids = await listar();
  assert.ok(ids.includes(idHoje) && ids.includes(idAtraso), 'hoje e atrasado aparecem');
  assert.ok(!ids.includes(idAntigo), 'mais de 30 dias não aparece');
  assert.equal((await chamar(T, 'GET', '/api/agenda/dia?data=ontem')).status, 400);
  // gerente vê, mas não confirma
  assert.equal((await chamar(GR, 'POST', `/api/agenda/${idHoje}/situacao`, { situacao: 'CONCLUIDO' })).status, 403);
  assert.equal((await chamar(T, 'POST', `/api/agenda/${idHoje}/situacao`, { situacao: 'XPTO' })).status, 400);
  assert.equal((await chamar(T, 'POST', `/api/agenda/${randomUUID()}/situacao`, { situacao: 'CONCLUIDO' })).status, 404);
  assert.equal((await chamar(T, 'POST', `/api/agenda/${idHoje}/situacao`, { situacao: 'CONCLUIDO' })).status, 200);
  assert.equal((await chamar(T, 'POST', `/api/agenda/${idAtraso}/situacao`, { situacao: 'CANCELADO' })).status, 200);
  const doDia = (await chamar(T, 'GET', `/api/agenda/dia?data=${hoje}`)).dados;
  assert.equal(doDia.find(a => a.id === idHoje)?.situacao, 'CONCLUIDO', 'confirmada continua na lista de hoje');
  assert.ok(!doDia.some(a => a.id === idAtraso), 'atrasado resolvido sai da lista');
  // limpeza: tira os agendamentos de teste da agenda
  for (const id of [idHoje, idAntigo]) await chamar(T, 'POST', `/api/agenda/${id}/situacao`, { situacao: 'CANCELADO' });
});

await caso('importar agenda: inclui, não repete data e horário já agendados, permissões', async () => {
  const d = new Date(); d.setDate(d.getDate() + 500); const data = d.toISOString().slice(0, 10);
  const sufixo = randomUUID().slice(0, 6);
  const item = (titulo, hi, hf) => ({ titulo: titulo + ' ' + sufixo, tipo: 'VISITA_TECNICA', data, hora_inicio: hi, hora_fim: hf, loja_id: L01.id, descricao: 'linha 1\nlinha 2', situacao: 'CONCLUIDO' });
  assert.equal((await chamar(GR, 'POST', '/api/agenda/importar', { itens: [item('Imp A', '08:00', '17:00')] })).status, 403);
  assert.equal((await chamar(T, 'POST', '/api/agenda/importar', { itens: [] })).status, 400);
  const r1 = await chamar(T, 'POST', '/api/agenda/importar', { itens: [item('Imp A', '08:00', '17:00'), item('Imp B', '14:00', '17:00'), item('Imp C', '14:00', '17:00')] });
  assert.equal(r1.status, 200, JSON.stringify(r1.dados));
  assert.equal(r1.dados.criados.length, 2); assert.deepEqual(r1.dados.ignorados.map(x => x.indice), [2], 'repetida no mesmo envio é ignorada');
  // reimportar o mesmo arquivo não duplica
  const r2 = await chamar(T, 'POST', '/api/agenda/importar', { itens: [item('Imp A', '08:00', '17:00'), item('Imp D', '18:00', null)] });
  assert.equal(r2.dados.criados.length, 1); assert.match(r2.dados.ignorados[0].motivo, /Já existe na agenda/);
  const lista = (await chamar(T, 'GET', `/api/agenda?de=${data}&ate=${data}`)).dados.filter(a => a.titulo.endsWith(sufixo));
  assert.equal(lista.length, 3);
  const a = lista.find(x => x.titulo.startsWith('Imp A'));
  assert.equal(a.situacao, 'CONCLUIDO'); assert.equal(a.loja_id, L01.id); assert.equal(a.descricao, 'linha 1\nlinha 2');
  // cancelado libera o horário
  for (const x of lista) await chamar(T, 'POST', `/api/agenda/${x.id}/situacao`, { situacao: 'CANCELADO' });
  const r3 = await chamar(T, 'POST', '/api/agenda/importar', { itens: [item('Imp E', '08:00', '17:00')] });
  assert.equal(r3.dados.criados.length, 1, 'horário de agendamento cancelado pode ser usado');
  await chamar(T, 'POST', `/api/agenda/${r3.dados.criados[0].id}/situacao`, { situacao: 'CANCELADO' });
});

await caso('pesquisa na agenda: acha o texto no título e na descrição, em qualquer data, sem acento', async () => {
  const marca = 'zq' + randomUUID().slice(0, 6);   // palavra única para não pegar dados de outros testes
  const dia = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
  const criar = async (titulo, descricao, n) => {
    const r = await chamar(T, 'POST', '/api/agenda', { titulo, tipo: 'OUTRO', data: dia(n), descricao });
    assert.equal(r.status, 200, JSON.stringify(r.dados)); return r.dados.id;
  };
  const ids = [
    await criar(`Troca de versão ${marca}`, null, -700),                        // passado distante, no título
    await criar(`Visita loja ${marca}`, 'Realizada a TROCA DE VERSAO do PDV 107', 600), // futuro, na descrição, sem acento
    await criar(`Instalação ${marca}`, 'Troca do monitor', 10),                // não tem "versão"
  ];
  await chamar(T, 'POST', `/api/agenda/${ids[1]}/situacao`, { situacao: 'CANCELADO' });
  const r = await chamar(GR, 'GET', '/api/agenda/buscar?q=' + encodeURIComponent(`troca de versão ${marca}`));
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.deepEqual(r.dados.map(a => a.id), [ids[1], ids[0]], 'traz título e descrição, inclusive cancelado, da mais recente para a mais antiga');
  const so = (await chamar(T, 'GET', '/api/agenda/buscar?q=' + marca)).dados;
  assert.equal(so.length, 3);
  assert.equal((await chamar(T, 'GET', '/api/agenda/buscar?q=a')).status, 400, 'mínimo de 2 letras');
  assert.equal((await chamar(T, 'GET', '/api/agenda/buscar?q=' + encodeURIComponent('100%_' + marca))).dados.length, 0, '% e _ são texto, não curinga');
  for (const id of ids) await chamar(T, 'POST', `/api/agenda/${id}/situacao`, { situacao: 'CANCELADO' });
});

console.log('Local de atendimento e volta para a reserva');
const novoEquip = async (status = 'ATIVO') => {
  const r = await chamar(T, 'POST', '/api/equipamentos', { descricao: 'Equip atendimento', numero_serie: 'ATD-' + randomUUID().slice(0, 8), produto_id: pdv.id,
    loja_id: L01.id, departamento_id: caixa.id, status });
  assert.equal(r.status, 200, JSON.stringify(r.dados)); return r.dados.id;
};
await caso('abertura: Laboratório TI só registra; manutenção externa envia ao fornecedor', async () => {
  const id1 = await novoEquip();
  const c1 = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id1, relato: 'Levado ao laboratório', local_atendimento: 'LAB_TI' });
  assert.equal(c1.status, 200, JSON.stringify(c1.dados));
  const d1 = (await chamar(T, 'GET', '/api/chamados/' + c1.dados.id)).dados;
  assert.equal(d1.local_atendimento, 'LAB_TI');
  const e1 = (await chamar(T, 'GET', '/api/equipamentos/' + id1)).dados;
  assert.equal(e1.status, 'AGUARDANDO_ORCAMENTO'); assert.equal(e1.local_loja_id, L01.id, 'local do equipamento não muda');

  const id2 = await novoEquip();
  const semForn = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id2, relato: 'Manutenção externa', local_atendimento: 'EXTERNA',
    transito: { destino_tipo: 'LOJA', loja_destino_id: ref.lojas.find(l => l.codigo === 'CD1').id, documento: 'ROM 1' } });
  assert.equal(semForn.status, 400, 'manutenção externa exige fornecedor');
  const c2 = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id2, relato: 'Manutenção externa', local_atendimento: 'EXTERNA',
    transito: { destino_tipo: 'FORNECEDOR', fornecedor_destino_id: forn.id, documento: 'NF-REM 55' } });
  assert.equal(c2.status, 200, JSON.stringify(c2.dados));
  const d2 = (await chamar(T, 'GET', '/api/chamados/' + c2.dados.id)).dados;
  assert.equal(d2.local_atendimento, 'EXTERNA'); assert.equal(d2.fornecedor_id, forn.id);
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id2)).dados.status, 'TRANSITO');
});
await caso('equipamento consertado volta para Em reserva (com teste) e o chamado é encerrado', async () => {
  assert.ok(ref.transicoes.some(t => t.de === 'EM_MANUTENCAO' && t.para === 'EM_RESERVA' && t.exige_teste && t.exige_confirmacao_receb));
  const id = await novoEquip();
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id, relato: 'Falha na reserva', local_atendimento: 'LAB_TI' });
  assert.equal(c.status, 200);
  const mov = b => chamar(T, 'POST', `/api/equipamentos/${id}/movimentar`, { id: randomUUID(), chamado_id: c.dados.id, status_novo: 'EM_RESERVA', motivo: 'Consertado no laboratório', ...b });
  assert.equal((await mov({})).status, 422, 'sem teste não volta');
  const r = await mov({ teste_ok: true });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'EM_RESERVA');
  const enc = await chamar(T, 'POST', `/api/chamados/${c.dados.id}/encerrar`, { categoria_falha_id: catTouch.id, causa_raiz: 'Conector oxidado' });
  assert.equal(enc.status, 200, JSON.stringify(enc.dados));
});
await caso('aguardando orçamento: envio ao fornecedor por garantia ou para terceiros', async () => {
  const id = await novoEquip();
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id, relato: 'Defeito em garantia', local_atendimento: 'LAB_TI' });
  assert.equal(c.status, 200);
  const mov = b => chamar(T, 'POST', `/api/equipamentos/${id}/movimentar`, { id: randomUUID(), chamado_id: c.dados.id, status_novo: 'TRANSITO', documento: 'NF-REM 77', ...b });
  const paraLoja = await mov({ envio: 'GARANTIA', destino_tipo: 'LOJA', loja_destino_id: ref.lojas.find(l => l.codigo === 'CD1').id });
  assert.equal(paraLoja.status, 400, 'garantia exige fornecedor');
  const r = await mov({ envio: 'GARANTIA', destino_tipo: 'FORNECEDOR', fornecedor_destino_id: forn.id, motivo: 'Tela piscando' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  const d = (await chamar(T, 'GET', '/api/chamados/' + c.dados.id)).dados;
  assert.equal(d.local_atendimento, 'EXTERNA'); assert.equal(d.fornecedor_id, forn.id); assert.equal(d.em_garantia, true);
  const e = (await chamar(T, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(e.status, 'TRANSITO');
  const h = (await chamar(T, 'GET', `/api/equipamentos/${id}/historico`)).dados;
  assert.ok(JSON.stringify(h).includes('Envio ao fornecedor – garantia: Tela piscando'), 'tipo de envio fica no histórico');

  const id2 = await novoEquip();
  const c2 = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id2, relato: 'Precisa de terceiros' });
  const r2 = await chamar(T, 'POST', `/api/equipamentos/${id2}/movimentar`, { id: randomUUID(), chamado_id: c2.dados.id, status_novo: 'TRANSITO', documento: 'NF-REM 78',
    envio: 'TERCEIROS', destino_tipo: 'FORNECEDOR', fornecedor_destino_id: forn.id });
  assert.equal(r2.status, 200, JSON.stringify(r2.dados));
  const d2 = (await chamar(T, 'GET', '/api/chamados/' + c2.dados.id)).dados;
  assert.equal(d2.local_atendimento, 'EXTERNA'); assert.equal(d2.em_garantia, false);
});

console.log('Cancelar movimentação');
await caso('recebido como Ativo por engano: cancelar volta para Trânsito, local e loja de antes', async () => {
  const cd = ref.lojas.find(l => l.codigo === 'CD1');
  const id = await novoEquip();
  const mov = (tok, b) => chamar(tok, 'POST', `/api/equipamentos/${id}/movimentar`, { id: randomUUID(), ...b });
  const env = await mov(T, { status_novo: 'TRANSITO', destino_tipo: 'LOJA', loja_destino_id: cd.id, documento: 'ROM 900', motivo: 'Envio ao CD' });
  assert.equal(env.status, 200, JSON.stringify(env.dados));
  const errado = await mov(T, { status_novo: 'ATIVO', confirmou_receb: true, teste_ok: true, motivo: 'Recebido (engano)' });
  assert.equal(errado.status, 200, JSON.stringify(errado.dados));
  let e = (await chamar(T, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(e.status, 'ATIVO'); assert.equal(e.loja_id, cd.id, 'chegou no CD');

  assert.equal(e.ultima_movimentacao_cancelavel, null, 'técnico não vê a opção de cancelar');
  assert.equal((await chamar(T, 'POST', `/api/movimentacoes/${errado.dados.id}/cancelar`, { motivo: 'Técnico tentando cancelar' })).status, 403, 'técnico não cancela, nem a própria');
  const g = (await chamar(G, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(g.ultima_movimentacao_cancelavel?.id, errado.dados.id, 'a última movimentação é a cancelável');
  assert.equal(g.ultima_movimentacao_cancelavel.local_restaurado, L01.nome_fantasia, 'prévia mostra o local de antes');
  const curto = await chamar(G, 'POST', `/api/movimentacoes/${errado.dados.id}/cancelar`, { motivo: 'x' });
  assert.equal(curto.status, 400, 'motivo obrigatório');
  const outroUsuario = await chamar(CO, 'GET', '/api/equipamentos/' + id);
  assert.ok(outroUsuario.dados.ultima_movimentacao_cancelavel, 'coordenador cancela movimentação de outro');
  const anterior = await chamar(G, 'POST', `/api/movimentacoes/${env.dados.id}/cancelar`, { motivo: 'Tentando cancelar a anterior' });
  assert.equal(anterior.status, 422, 'só a última pode ser cancelada');

  const c = await chamar(G, 'POST', `/api/movimentacoes/${errado.dados.id}/cancelar`, { motivo: 'Movimentei o equipamento errado' });
  assert.equal(c.status, 200, JSON.stringify(c.dados));
  e = (await chamar(T, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(e.status, 'TRANSITO'); assert.equal(e.loja_id, L01.id, 'loja de antes'); assert.equal(e.local_loja_id, L01.id, 'local de antes');
  assert.equal((await chamar(CO, 'POST', `/api/movimentacoes/${errado.dados.id}/cancelar`, { motivo: 'De novo, de novo' })).status, 422, 'não cancela duas vezes');
  const h = (await chamar(T, 'GET', `/api/equipamentos/${id}/historico`)).dados;
  assert.ok(h.some(ev => ev.tipo === 'MOVIMENTACAO_CANCELADA' && ev.payload.motivo === 'Movimentei o equipamento errado'));
  assert.ok(h.some(ev => ev.tipo === 'STATUS_ALTERADO' && ev.payload.movimentacao_id === errado.dados.id && ev.cancelada), 'original marcada como cancelada');

  // Recebimento certo depois do cancelamento: usa o destino do envio (a movimentação cancelada é ignorada)
  const certo = await mov(T, { status_novo: 'ATIVO', confirmou_receb: true, teste_ok: true, motivo: 'Recebido no CD' });
  assert.equal(certo.status, 200, JSON.stringify(certo.dados));
  e = (await chamar(T, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(e.status, 'ATIVO'); assert.equal(e.loja_id, cd.id); assert.equal(e.local_loja_id, cd.id);
});
await caso('cancelar: com chamado desfaz as datas da movimentação; gerente não cancela', async () => {
  const id = await novoEquip();
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id, relato: 'Teste cancelamento' });
  assert.equal(c.status, 200);
  const env = await chamar(G, 'POST', `/api/equipamentos/${id}/movimentar`, { id: randomUUID(), chamado_id: c.dados.id, status_novo: 'TRANSITO',
    destino_tipo: 'FORNECEDOR', fornecedor_destino_id: forn.id, documento: 'NF-REM 901', motivo: 'Envio ao fornecedor' });
  assert.equal(env.status, 200, JSON.stringify(env.dados));
  assert.ok((await chamar(T, 'GET', '/api/chamados/' + c.dados.id)).dados.enviado_em, 'envio gravou a data no chamado');
  assert.equal((await chamar(GR, 'POST', `/api/movimentacoes/${env.dados.id}/cancelar`, { motivo: 'Gerente não cancela' })).status, 403);
  const r = await chamar(G, 'POST', `/api/movimentacoes/${env.dados.id}/cancelar`, { motivo: 'Fornecedor errado' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'AGUARDANDO_ORCAMENTO');
  assert.equal((await chamar(T, 'GET', '/api/chamados/' + c.dados.id)).dados.enviado_em, null, 'data de envio desfeita');
});

console.log('Registro de operação');
await caso('abertura com envio: um registro; cancelar desfaz movimentações e cancela o chamado', async () => {
  const cd = ref.lojas.find(l => l.codigo === 'CD1');
  const id = await novoEquip();
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id, relato: 'Aberto no equipamento errado', local_atendimento: 'TRANSITO',
    transito: { destino_tipo: 'LOJA', loja_destino_id: cd.id, documento: 'ROM 950' } });
  assert.equal(c.status, 200, JSON.stringify(c.dados));
  const numero = c.dados.registro;
  assert.match(numero, /^\d{4}-\d{6}$/, 'resposta traz o número do registro');
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'TRANSITO');

  const vistoTec = (await chamar(T, 'GET', '/api/registros/' + numero)).dados;
  assert.ok(vistoTec.eventos.some(ev => ev.tipo === 'CHAMADO_ABERTO') && vistoTec.eventos.filter(ev => ev.tipo === 'STATUS_ALTERADO').length === 2,
    'o registro reúne a abertura e as duas movimentações');
  assert.equal(vistoTec.pode_cancelar, false, 'técnico não cancela registro');
  assert.equal((await chamar(T, 'POST', `/api/registros/${numero}/cancelar`, { motivo: 'Técnico tentando' })).status, 403);
  const curto = Number(numero.split('-')[1]);
  assert.equal((await chamar(G, 'GET', '/api/registros/' + curto)).dados.numero, numero, 'aceita só o número, sem o ano');

  const visto = (await chamar(G, 'GET', '/api/registros/' + numero)).dados;
  assert.equal(visto.pode_cancelar, true); assert.equal(visto.bloqueio, null);
  assert.deepEqual([visto.previa.movimentacoes, visto.previa.custos, visto.previa.chamados], [2, 0, 1], 'prévia');
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'TRANSITO', 'a prévia não muda nada');

  const r = await chamar(G, 'POST', `/api/registros/${numero}/cancelar`, { motivo: 'Chamado aberto no equipamento errado' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.match(r.dados.registro, /^\d{4}-\d{6}$/); assert.notEqual(r.dados.registro, numero);
  const e = (await chamar(T, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(e.status, 'ATIVO'); assert.equal(e.local_loja_id, L01.id); assert.equal(e.loja_id, L01.id);
  assert.equal((await chamar(T, 'GET', '/api/chamados/' + c.dados.id)).dados.situacao, 'CANCELADO');
  const depois = (await chamar(G, 'GET', '/api/registros/' + numero)).dados;
  assert.equal(depois.cancelado?.numero, r.dados.registro); assert.equal(depois.pode_cancelar, false);
  assert.equal((await chamar(G, 'POST', `/api/registros/${numero}/cancelar`, { motivo: 'De novo, de novo' })).status, 422, 'não cancela duas vezes');
  const canc = await chamar(G, 'POST', `/api/registros/${r.dados.registro}/cancelar`, { motivo: 'Cancelar o cancelamento' });
  assert.equal(canc.status, 422, 'o cancelamento não é cancelado');
  assert.ok((await chamar(G, 'GET', '/api/registros')).dados.some(x => x.numero === numero && x.cancelado_por_numero === r.dados.registro));
});
await caso('registro: bloqueia com ação posterior de outro registro; custo é estornado', async () => {
  const id = await novoEquip();
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id, relato: 'Registro com ação depois' });
  assert.equal(c.status, 200);
  const env = await chamar(T, 'POST', `/api/equipamentos/${id}/movimentar`, { id: randomUUID(), chamado_id: c.dados.id, status_novo: 'TRANSITO',
    destino_tipo: 'FORNECEDOR', fornecedor_destino_id: forn.id, documento: 'NF-REM 951', motivo: 'Para bancada' });
  assert.equal(env.status, 200);
  const visto = (await chamar(G, 'GET', '/api/registros/' + c.dados.registro)).dados;
  assert.match(visto.bloqueio || '', /outros registros/, 'prévia explica o bloqueio');
  assert.equal((await chamar(G, 'POST', `/api/registros/${c.dados.registro}/cancelar`, { motivo: 'Tentando fora de ordem' })).status, 422);
  // do mais novo para o mais antigo: primeiro o envio, depois a abertura
  assert.equal((await chamar(G, 'POST', `/api/registros/${env.dados.registro}/cancelar`, { motivo: 'Envio por engano' })).status, 200);
  assert.equal((await chamar(G, 'POST', `/api/registros/${c.dados.registro}/cancelar`, { motivo: 'Abertura por engano' })).status, 200);
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'ATIVO');

  const custo = await chamar(G, 'POST', '/api/custos', { equipamento_id: id, tipo: 'PECA', valor: 123.45 });
  assert.equal(custo.status, 200, JSON.stringify(custo.dados));
  const rc = await chamar(G, 'POST', `/api/registros/${custo.dados.registro}/cancelar`, { motivo: 'Valor lançado no equipamento errado' });
  assert.equal(rc.status, 200, JSON.stringify(rc.dados)); assert.equal(rc.dados.custos, 1);
  const lanc = (await chamar(G, 'GET', '/api/custos?equipamento=' + id)).dados;
  assert.ok(lanc.some(l => l.estorno_de === custo.dados.id && Number(l.valor) === -123.45), 'estorno lançado');

  // cancelamento de movimentação ainda não é desfeito por registro
  const m2 = await chamar(G, 'POST', `/api/equipamentos/${id}/movimentar`, { id: randomUUID(), status_novo: 'EM_RESERVA', motivo: 'Para reserva' });
  const cm = await chamar(G, 'POST', `/api/movimentacoes/${m2.dados.id}/cancelar`, { motivo: 'Reserva por engano' });
  assert.equal(cm.status, 200);
  assert.match((await chamar(G, 'GET', '/api/registros/' + cm.dados.registro)).dados.bloqueio || '', /cancelamento de movimentação/);
});

console.log('Registro de operação: orçamento e baixa');
await caso('registro: aprovação, nova versão e orçamento são desfeitos, do mais novo para o mais antigo', async () => {
  const id = await novoEquip();
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: id, relato: 'Orçamento cancelado por registro' });
  assert.equal(c.status, 200, JSON.stringify(c.dados));
  const outro = ref.fornecedores.find(x => x.homologado && x.id !== forn.id && x.tipos.includes('ASSISTENCIA'));
  const o1 = await chamar(T, 'POST', '/api/orcamentos', { chamado_id: c.dados.id, fornecedor_id: forn.id, itens: [{ tipo: 'PECA', descricao: 'Fonte', quantidade: 1, valor_unitario: 300 }] });
  const o2 = await chamar(T, 'POST', '/api/orcamentos', { chamado_id: c.dados.id, fornecedor_id: outro.id, itens: [{ tipo: 'PECA', descricao: 'Fonte', quantidade: 1, valor_unitario: 400 }] });
  assert.equal(o1.status, 200, JSON.stringify(o1.dados)); assert.equal(o2.status, 200);
  assert.match(o1.dados.registro, /^\d{4}-\d{6}$/, 'orçamento traz o registro');
  const ap = await chamar(G, 'POST', `/api/orcamentos/${o1.dados.id}/decidir`, { aprovar: true, justificativa: 'Menor preço' });
  assert.equal(ap.status, 200, JSON.stringify(ap.dados));
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'EM_MANUTENCAO');
  const orc = async o => (await chamar(G, 'GET', '/api/orcamentos/' + o)).dados.status;
  assert.equal(await orc(o2.dados.id), 'REPROVADO');

  assert.match((await chamar(G, 'GET', '/api/registros/' + o1.dados.registro)).dados.bloqueio || '', /outros registros/, 'a aprovação é posterior');
  const visto = (await chamar(G, 'GET', '/api/registros/' + ap.dados.registro)).dados;
  assert.equal(visto.bloqueio, null, visto.bloqueio);
  assert.deepEqual([visto.previa.movimentacoes, visto.previa.orcamentos], [1, 2], 'prévia: a movimentação e os dois orçamentos');
  const rap = await chamar(G, 'POST', `/api/registros/${ap.dados.registro}/cancelar`, { motivo: 'Aprovado o orçamento errado' });
  assert.equal(rap.status, 200, JSON.stringify(rap.dados));
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'AGUARDANDO_ORCAMENTO');
  assert.equal(await orc(o1.dados.id), 'RECEBIDO'); assert.equal(await orc(o2.dados.id), 'RECEBIDO', 'a cotação reprovada junto volta');
  let ch = (await chamar(G, 'GET', '/api/chamados/' + c.dados.id)).dados;
  assert.equal(ch.situacao, 'EM_ORCAMENTO'); assert.equal(ch.aprovado_em, null);

  const nv = await chamar(T, 'POST', `/api/orcamentos/${o1.dados.id}/nova-versao`, { itens: [{ tipo: 'PECA', descricao: 'Fonte nova', quantidade: 1, valor_unitario: 350 }] });
  assert.equal(nv.status, 200, JSON.stringify(nv.dados));
  assert.equal((await chamar(G, 'POST', `/api/registros/${o2.dados.registro}/cancelar`, { motivo: 'Fora de ordem' })).status, 422);
  const rnv = await chamar(G, 'POST', `/api/registros/${nv.dados.registro}/cancelar`, { motivo: 'Versão lançada por engano' });
  assert.equal(rnv.status, 200, JSON.stringify(rnv.dados)); assert.equal(rnv.dados.orcamentos, 2);
  assert.equal(await orc(nv.dados.id), 'CANCELADO'); assert.equal(await orc(o1.dados.id), 'RECEBIDO', 'a versão anterior volta a valer');

  assert.equal((await chamar(G, 'POST', `/api/registros/${o2.dados.registro}/cancelar`, { motivo: 'Cotação duplicada' })).status, 200);
  assert.equal((await chamar(G, 'POST', `/api/registros/${o1.dados.registro}/cancelar`, { motivo: 'Cotação lançada no chamado errado' })).status, 200);
  assert.equal(await orc(o1.dados.id), 'CANCELADO');
  ch = (await chamar(G, 'GET', '/api/chamados/' + c.dados.id)).dados;
  assert.equal(ch.situacao, 'ABERTO', 'sem orçamento, o chamado volta para Aberto');
  const rc = await chamar(G, 'POST', `/api/registros/${c.dados.registro}/cancelar`, { motivo: 'Chamado aberto no equipamento errado' });
  assert.equal(rc.status, 200, JSON.stringify(rc.dados));
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'ATIVO');
  const hist = (await chamar(G, 'GET', `/api/equipamentos/${id}/historico`)).dados;
  assert.ok(hist.some(ev => ev.tipo === 'ORCAMENTO_RESTAURADO') && hist.some(ev => ev.tipo === 'ORCAMENTO_CANCELADO'), 'histórico mostra o que foi desfeito');
});
await caso('registro: baixa rejeitada e aprovada voltam para aprovação; quem aprovou não cancela', async () => {
  const id = await novoEquip();
  const s = await chamar(T, 'POST', `/api/equipamentos/${id}/baixa`, { tipo: 'BAIXA', motivo: 'Tela quebrada sem conserto' });
  assert.equal(s.status, 200, JSON.stringify(s.dados));
  const pendente = async () => (await chamar(G, 'GET', '/api/baixas')).dados.some(b => b.id === s.dados.id);
  const rej = await chamar(G, 'POST', `/api/baixas/${s.dados.id}/decidir`, { aprovar: false, justificativa: 'Falta laudo' });
  assert.equal(rej.status, 200); assert.equal(await pendente(), false);
  assert.equal((await chamar(G, 'POST', `/api/registros/${s.dados.registro}/cancelar`, { motivo: 'Fora de ordem' })).status, 422);
  assert.equal((await chamar(G, 'POST', `/api/registros/${rej.dados.registro}/cancelar`, { motivo: 'Rejeitada por engano' })).status, 200);
  assert.equal(await pendente(), true, 'volta para aprovação');

  const ap = await chamar(G, 'POST', `/api/baixas/${s.dados.id}/decidir`, { aprovar: true, justificativa: 'Laudo recebido' });
  assert.equal(ap.status, 200); assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + id)).dados.status, 'BAIXADO');
  assert.match((await chamar(G, 'GET', '/api/registros/' + ap.dados.registro)).dados.bloqueio || '', /Quem aprovou/);
  assert.equal((await chamar(G, 'POST', `/api/registros/${ap.dados.registro}/cancelar`, { motivo: 'Baixa no equipamento errado' })).status, 422, 'quem aprovou não cancela');
  const rap = await chamar(CO, 'POST', `/api/registros/${ap.dados.registro}/cancelar`, { motivo: 'Baixa no equipamento errado' });
  assert.equal(rap.status, 200, JSON.stringify(rap.dados)); assert.deepEqual([rap.dados.movimentacoes, rap.dados.baixas], [1, 1]);
  const e = (await chamar(T, 'GET', '/api/equipamentos/' + id)).dados;
  assert.equal(e.status, 'ATIVO'); assert.equal(e.local_loja_id, L01.id);
  assert.equal(await pendente(), true);

  const rs = await chamar(CO, 'POST', `/api/registros/${s.dados.registro}/cancelar`, { motivo: 'Pedido feito no equipamento errado' });
  assert.equal(rs.status, 200, JSON.stringify(rs.dados)); assert.equal(rs.dados.baixas, 1);
  assert.equal(await pendente(), false, 'o pedido fica cancelado');
  assert.equal((await chamar(T, 'POST', `/api/equipamentos/${id}/baixa`, { tipo: 'BAIXA', motivo: 'Novo pedido depois do cancelamento' })).status, 200);
});

console.log('Registro de operação: cadastro e entrada da nota');
await caso('registro: cadastro cancelado sai das listas e libera a série; ação posterior precisa ser cancelada antes', async () => {
  const serie = 'CANC-' + randomUUID().slice(0, 8);
  const novo = { descricao: 'Cadastrado por engano', numero_serie: serie, patrimonio: 'PAT-' + serie, produto_id: pdv.id, loja_id: L01.id, departamento_id: caixa.id, status: 'ATIVO' };
  const cad = await chamar(T, 'POST', '/api/equipamentos', novo);
  assert.equal(cad.status, 200, JSON.stringify(cad.dados));
  assert.match(cad.dados.registro, /^\d{4}-\d{6}$/, 'cadastro traz o registro');
  const c = await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: cad.dados.id, relato: 'Chamado no cadastro errado' });
  assert.equal(c.status, 200);
  assert.match((await chamar(G, 'GET', '/api/registros/' + cad.dados.registro)).dados.bloqueio || '', /outros registros/);
  assert.equal((await chamar(G, 'POST', `/api/registros/${c.dados.registro}/cancelar`, { motivo: 'Chamado no cadastro errado' })).status, 200);
  const visto = (await chamar(G, 'GET', '/api/registros/' + cad.dados.registro)).dados;
  assert.equal(visto.bloqueio, null, visto.bloqueio); assert.equal(visto.previa.cadastros_cancelados, 1);
  const r = await chamar(G, 'POST', `/api/registros/${cad.dados.registro}/cancelar`, { motivo: 'Série digitada errada' });
  assert.equal(r.status, 200, JSON.stringify(r.dados));
  assert.equal((await chamar(T, 'GET', '/api/equipamentos/' + cad.dados.id)).dados.status, 'CANCELADO');
  assert.ok(!(await chamar(T, 'GET', `/api/equipamentos?q=${serie}`)).dados.some(e => e.id === cad.dados.id), 'fora da lista');
  assert.ok((await chamar(T, 'GET', `/api/equipamentos?q=${serie}&status=CANCELADO`)).dados.some(e => e.id === cad.dados.id), 'aparece filtrando por ele');
  assert.equal((await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), equipamento_id: cad.dados.id, relato: 'Chamado em cancelado' })).status, 422);
  assert.equal((await chamar(T, 'PUT', '/api/equipamentos/' + cad.dados.id, { descricao: 'Tentando editar' })).status, 422);
  const denovo = await chamar(T, 'POST', '/api/equipamentos', novo);
  assert.equal(denovo.status, 200, 'mesma série e patrimônio no cadastro correto: ' + JSON.stringify(denovo.dados));
});
await caso('registro: entrada da nota é desfeita campo a campo; a alteração mais nova antes', async () => {
  const id = await novoEquip();
  const n1 = await chamar(G, 'PUT', '/api/equipamentos/' + id, { nota_fiscal: 'NF 1001', valor_aquisicao: 2500, data_aquisicao: '2026-11-10' });
  assert.equal(n1.status, 200, JSON.stringify(n1.dados)); assert.match(n1.dados.registro || '', /^\d{4}-\d{6}$/, 'alteração gera registro');
  const mov = await chamar(G, 'POST', `/api/equipamentos/${id}/movimentar`, { id: randomUUID(), status_novo: 'EM_RESERVA', motivo: 'Para reserva' });
  assert.equal(mov.status, 200);
  const n2 = await chamar(G, 'PUT', '/api/equipamentos/' + id, { nota_fiscal: 'NF 1002' });
  assert.equal(n2.status, 200);
  const b1 = (await chamar(G, 'GET', '/api/registros/' + n1.dados.registro)).dados.bloqueio || '';
  assert.match(b1, /nota fiscal/, 'a nota foi alterada depois: ' + b1);
  const r2 = await chamar(G, 'POST', `/api/registros/${n2.dados.registro}/cancelar`, { motivo: 'Número da nota errado' });
  assert.equal(r2.status, 200, JSON.stringify(r2.dados)); assert.equal(r2.dados.equipamentos, 1);
  assert.equal((await chamar(G, 'GET', '/api/equipamentos/' + id)).dados.nota_fiscal, 'NF 1001');
  const r1 = await chamar(G, 'POST', `/api/registros/${n1.dados.registro}/cancelar`, { motivo: 'Nota lançada no equipamento errado' });
  assert.equal(r1.status, 200, 'a movimentação posterior não impede: ' + JSON.stringify(r1.dados));
  const e = (await chamar(G, 'GET', '/api/equipamentos/' + id)).dados;
  assert.deepEqual([e.nota_fiscal, e.valor_aquisicao, e.data_aquisicao, e.status], [null, null, null, 'EM_RESERVA']);
});

console.log('Importação de NF-e');
{
  const dig = n => Array.from({ length: n }, () => Math.floor(Math.random() * 10)).join('');
  const comDv = c => { let s = 0, p = 2; for (let i = c.length - 1; i >= 0; i--) { s += Number(c[i]) * p; p = p === 9 ? 2 : p + 1; } const r = s % 11; return c + (r < 2 ? 0 : 11 - r); };
  const emit = dig(14), numero = Number('7' + dig(5));
  const chave = comDv('35' + '2612' + emit + '55' + '001' + String(numero).padStart(9, '0') + '1' + dig(8));
  const lojas = (await chamar(A, 'GET', '/api/cadastros/lojas')).dados;
  const L01c = lojas.find(l => l.codigo === 'L01');
  const aut = ref.grupos.find(g => g.codigo === 'AUT');
  const modelo = 'NFE-' + dig(6);
  const corpo = (series) => ({
    chave, numero, serie: 1, emissao: '2026-12-18', valor_total: 500, destinatario_cnpj: L01c.cnpj, loja_id: L01c.id,
    emitente: { cnpj: emit, razao_social: 'Emitente Teste NF-e Ltda', cidade: 'São Paulo', uf: 'sp', cep: '05275-000' },
    itens: [{ codigo: 'GAV-' + modelo, descricao_nf: 'Gaveta de dinheiro teste', ncm: '94037000', descricao: 'Gaveta teste NF-e',
              departamento_id: caixa.id, cor: 'Preto', status: 'EM_ESTOQUE', valor_unitario: 250,
              novo_modelo: { descricao: 'Gaveta de dinheiro teste', modelo, marca_nome: 'Marca NF-e ' + modelo, fabricante_nome: 'Fabricante NF-e ' + modelo, grupo_id: aut.id, garantia_meses: 6 },
              unidades: series.map(s => ({ numero_serie: s, patrimonio: null })) }],
  });
  let imp;
  await caso('NF-e: analisa a nota e acha a loja pelo CNPJ do destinatário', async () => {
    const r = await chamar(G, 'POST', '/api/nfe/analisar', { chave, emitente_cnpj: emit, destinatario_cnpj: L01c.cnpj, itens: [{ codigo: 'X', descricao: 'Gaveta' }] });
    assert.equal(r.status, 200, JSON.stringify(r.dados));
    assert.equal(r.dados.loja?.id, L01c.id); assert.equal(r.dados.loja.pelo_destinatario, true);
    assert.equal(r.dados.fornecedor, null, 'emitente ainda não é fornecedor'); assert.deepEqual(r.dados.ja_importada, []);
  });
  await caso('NF-e: técnico não importa nota', async () => {
    assert.equal((await chamar(T, 'POST', '/api/nfe/importar', corpo(['S1']))).status, 403);
  });
  await caso('NF-e: série repetida na própria nota é recusada', async () => {
    const r = await chamar(G, 'POST', '/api/nfe/importar', corpo(['REP-' + modelo, 'rep-' + modelo]));
    assert.equal(r.status, 422, JSON.stringify(r.dados)); assert.match(r.dados.erro, /repetido/);
  });
  await caso('NF-e: importa com fornecedor, fabricante, marca e modelo novos, um equipamento por unidade', async () => {
    const r = await chamar(G, 'POST', '/api/nfe/importar', corpo(['A-' + modelo, '']));
    assert.equal(r.status, 200, JSON.stringify(r.dados)); imp = r.dados;
    assert.equal(imp.equipamentos.length, 2); assert.equal(imp.fornecedor_criado, true); assert.equal(imp.modelos_criados, 1);
    assert.match(imp.registro || '', /^\d{4}-\d{6}$/);
    assert.match(imp.equipamentos[1].numero_serie, /^INT-/, 'unidade sem série recebe código interno');
    const e = (await chamar(G, 'GET', '/api/equipamentos/' + imp.equipamentos[0].id)).dados;
    assert.deepEqual([e.loja_id, e.status, e.nota_fiscal, Number(e.valor_aquisicao), e.data_aquisicao, e.fornecedor_compra_id],
                     [L01c.id, 'EM_ESTOQUE', `NF-e ${numero} série 1`, 250, '2026-12-18', imp.fornecedor_id]);
    assert.equal(e.garantia_fim, '2027-06-18', 'garantia do modelo novo (6 meses)');
    const desp = (await chamar(C, 'GET', `/api/despesas?de=2026-12-01&ate=2026-12-31&origem=COMPRA&loja=${L01c.id}`)).dados;
    const linhas = (desp.linhas || desp).filter(l => l.documento === `NF-e ${numero} série 1`);
    assert.equal(linhas.length, 2, 'valor de compra entra nas despesas');
  });
  await caso('NF-e: a mesma nota não é importada duas vezes', async () => {
    const r = await chamar(CO, 'POST', '/api/nfe/importar', corpo(['B-' + modelo]));
    assert.equal(r.status, 409); assert.equal(r.dados.detalhes?.codigo, 'NFE_JA_IMPORTADA');
    const a = await chamar(G, 'POST', '/api/nfe/analisar', { chave, emitente_cnpj: emit, destinatario_cnpj: L01c.cnpj, itens: [{ codigo: 'GAV-' + modelo, descricao: 'qualquer' }] });
    assert.equal(a.dados.ja_importada.length, 2); assert.equal(a.dados.fornecedor?.razao_social, 'Emitente Teste NF-e Ltda');
    assert.ok(a.dados.itens[0].produto_id, 'modelo reconhecido pelo código da nota');
  });
  await caso('NF-e: cancelar o registro cancela os cadastros, tira das despesas e libera a nota', async () => {
    const c = await chamar(G, 'POST', `/api/registros/${imp.registro}/cancelar`, { motivo: 'Nota importada na loja errada' });
    assert.equal(c.status, 200, JSON.stringify(c.dados)); assert.equal(c.dados.cadastros_cancelados, 2);
    const desp = (await chamar(C, 'GET', `/api/despesas?de=2026-12-01&ate=2026-12-31&origem=COMPRA&loja=${L01c.id}`)).dados;
    assert.equal((desp.linhas || desp).filter(l => l.documento === `NF-e ${numero} série 1`).length, 0, 'cadastro cancelado sai das despesas');
    const a = (await chamar(G, 'POST', '/api/nfe/analisar', { chave, emitente_cnpj: emit, destinatario_cnpj: L01c.cnpj })).dados;
    assert.deepEqual(a.ja_importada, []);
    const prod = a.itens; // sem itens enviados
    assert.deepEqual(prod, []);
    const r = await chamar(G, 'POST', '/api/nfe/importar', corpo(['A-' + modelo]));
    assert.equal(r.status, 200, 'reimporta com a mesma série: ' + JSON.stringify(r.dados));
    assert.equal(r.dados.fornecedor_criado, false); assert.equal(r.dados.modelos_criados, 0, 'reaproveita marca e modelo');
  });
}

console.log('Backup pela tela');
await caso('backup: técnico não vê nem pede backup', async () => {
  assert.equal((await chamar(T, 'GET', '/api/backup')).status, 403);
  assert.equal((await chamar(T, 'POST', '/api/backup/executar')).status, 403);
});
await caso('backup: administrador pede backup; um pedido por vez', async () => {
  const a = await chamar(A, 'POST', '/api/backup/executar');
  assert.ok([200, 409].includes(a.status), JSON.stringify(a.dados));
  const b = await chamar(A, 'POST', '/api/backup/executar');
  assert.equal(b.status, 409, 'segundo pedido enquanto o primeiro não terminou');
  const d = (await chamar(A, 'GET', '/api/backup')).dados;
  assert.ok(d.andamento.some(x => x.tipo === 'BACKUP') || d.execucoes[0]?.origem === 'tela', 'pedido aparece na tela');
  assert.equal(d.pode_alterar, true);
});
await caso('backup: pasta da segunda cópia é validada e gravada sem a raiz', async () => {
  const ruim = await chamar(A, 'PUT', '/api/configuracoes/BACKUP', { valores: { backup_copia_pasta: '../etc' } });
  assert.equal(ruim.status, 422, JSON.stringify(ruim.dados));
  const anterior = (await chamar(A, 'GET', '/api/backup')).dados.copia.pasta;
  const raiz = (await chamar(A, 'GET', '/api/backup')).dados.servidor.destinos;
  const ok1 = await chamar(A, 'PUT', '/api/configuracoes/BACKUP', { valores: { backup_copia_pasta: raiz + '/nas-teste/sisti/' } });
  assert.equal(ok1.status, 200, JSON.stringify(ok1.dados));
  assert.equal((await chamar(A, 'GET', '/api/backup')).dados.copia.pasta, 'nas-teste/sisti');
  await chamar(A, 'PUT', '/api/configuracoes/BACKUP', { valores: { backup_copia_pasta: anterior } });
});
await caso('backup: cópia local só para quem pode, com nome do computador e arquivo válidos', async () => {
  assert.equal((await chamar(T, 'GET', '/api/backup/arquivos')).status, 403);
  assert.equal((await chamar(T, 'GET', '/api/backup/arquivo/sisti-x.dump?maquina=PC')).status, 403);
  assert.equal((await chamar(T, 'POST', '/api/backup/copia-local', { maquina: 'PC', arquivo: 'sisti-x.dump', pasta: 'B' })).status, 403);
  const l = await chamar(A, 'GET', '/api/backup/arquivos');
  assert.equal(l.status, 200); assert.ok(Array.isArray(l.dados.arquivos));
  assert.equal((await chamar(A, 'GET', '/api/backup/arquivo/sisti-x.dump')).status, 400, 'sem o nome do computador');
  assert.equal((await chamar(A, 'GET', '/api/backup/arquivo/..%2F..%2Fpackage.json?maquina=PC')).status, 404, 'fora da pasta de backups');
  assert.equal((await chamar(A, 'GET', '/api/backup/arquivo/sisti-nao-existe.dump?maquina=PC')).status, 404);
  assert.equal((await chamar(A, 'POST', '/api/backup/copia-local', { maquina: 'PC', arquivo: '../x.dump', pasta: 'B' })).status, 400);
  const maquina = 'Teste ' + Date.now().toString(36);
  const ok1 = await chamar(A, 'POST', '/api/backup/copia-local', { maquina, arquivo: 'sisti-20990101-0200.dump', pasta: 'BackupSisTI' });
  assert.equal(ok1.status, 200, JSON.stringify(ok1.dados));
  const c = (await chamar(A, 'GET', '/api/backup')).dados.copias_locais.find(x => x.maquina === maquina);
  assert.equal(c?.arquivo, 'sisti-20990101-0200.dump', 'cópia local aparece na tela');
});

await caso('chamado de serviço: aberto sem equipamento, já executado, encerrado e cancelado pelo registro', async () => {
  const cat = ref.categoriasServico?.find(c => c.nome === 'Criação de usuário');
  assert.ok(cat, 'categorias de serviço vêm no /api/ref');
  const L05 = ref.lojas.find(l => l.codigo === 'L05') ?? (await chamar(G, 'GET', '/api/ref')).dados.lojas.find(l => l.codigo === 'L05');
  const base = { tipo: 'SERVICO', categoria_servico_id: cat.id, relato: 'Criar usuário do caixa novo' };
  assert.equal((await chamar(GR, 'POST', '/api/chamados', { ...base, id: randomUUID() })).status, 400, 'sem loja');
  assert.equal((await chamar(GR, 'POST', '/api/chamados', { ...base, id: randomUUID(), loja_id: L01.id, categoria_servico_id: null })).status, 400, 'sem categoria');
  assert.equal((await chamar(GR, 'POST', '/api/chamados', { ...base, id: randomUUID(), loja_id: L01.id, executado: true, solucao: 'Feito' })).status, 403, 'gerente não registra executado');
  assert.notEqual((await chamar(GR, 'POST', '/api/chamados', { ...base, id: randomUUID(), loja_id: L05.id })).status, 200, 'loja fora do acesso');
  const aberto = await chamar(GR, 'POST', '/api/chamados', { ...base, id: randomUUID(), loja_id: L01.id });
  assert.equal(aberto.status, 200, JSON.stringify(aberto.dados)); assert.equal(aberto.dados.situacao, 'ABERTO');
  assert.equal((await chamar(T, 'POST', `/api/chamados/${aberto.dados.id}/encerrar`, {})).status, 400, 'encerrar exige o que foi feito');
  assert.equal((await chamar(T, 'POST', `/api/chamados/${aberto.dados.id}/encerrar`, { solucao: 'Usuário criado no PDV' })).status, 200);
  const det = (await chamar(T, 'GET', '/api/chamados/' + aberto.dados.id)).dados;
  assert.equal(det.situacao, 'ENCERRADO'); assert.equal(det.solucao, 'Usuário criado no PDV'); assert.equal(det.categoria_servico, cat.nome);
  assert.equal((await chamar(T, 'POST', '/api/chamados', { ...base, id: randomUUID(), loja_id: L01.id, executado: true })).status, 400, 'executado exige o que foi feito');
  const quando = new Date(Date.now() - 2 * 86400_000).toISOString();
  const feito = await chamar(T, 'POST', '/api/chamados', { ...base, id: randomUUID(), loja_id: L01.id, executado: true, solucao: 'Usuário criado', aberto_em: quando });
  assert.equal(feito.status, 200, JSON.stringify(feito.dados)); assert.equal(feito.dados.situacao, 'ENCERRADO'); assert.ok(feito.dados.registro, 'tem registro');
  const lista = (await chamar(T, 'GET', '/api/chamados?situacao=ENCERRADO&tipo=SERVICO')).dados;
  assert.ok(lista.some(c => c.id === feito.dados.id)); assert.ok(lista.every(c => c.tipo === 'SERVICO'));
  assert.ok(!(await chamar(T, 'GET', '/api/chamados?situacao=ENCERRADO&tipo=EQUIPAMENTO')).dados.some(c => c.tipo === 'SERVICO'));
  const canc = await chamar(G, 'POST', `/api/registros/${feito.dados.registro}/cancelar`, { motivo: 'Lançado na loja errada' });
  assert.equal(canc.status, 200, JSON.stringify(canc.dados));
  assert.equal((await chamar(T, 'GET', '/api/chamados/' + feito.dados.id)).dados.situacao, 'CANCELADO');
});

await caso('anexos do chamado: documentos e imagens, tipo conferido pelo conteúdo, acesso por loja', async () => {
  const cat = ref.categoriasServico.find(c => c.nome === 'Configuração de impressora');
  const L05 = (await chamar(G, 'GET', '/api/ref')).dados.lojas.find(l => l.codigo === 'L05');
  const ch = (await chamar(GR, 'POST', '/api/chamados', { id: randomUUID(), tipo: 'SERVICO', loja_id: L01.id, categoria_servico_id: cat.id, relato: 'Impressora não imprime' })).dados;
  const b64 = (buf) => Buffer.from(buf).toString('base64');
  const pdf = b64('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');
  const png = b64(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]));
  const url = `/api/chamados/${ch.id}/anexos`;
  const p1 = await chamar(GR, 'POST', url, { nome: 'erro impressão.pdf', arquivo: pdf });
  assert.equal(p1.status, 200, JSON.stringify(p1.dados));
  assert.equal((await chamar(GR, 'POST', url, { nome: 'tela.png', arquivo: png, miniatura: png, phash: '0f'.repeat(32) })).status, 200);
  assert.equal((await chamar(GR, 'POST', url, { nome: 'log.txt', arquivo: b64('linha 1\nlinha 2') })).status, 200);
  assert.equal((await chamar(GR, 'POST', url, { nome: 'programa.exe', arquivo: b64('MZ' + 'x'.repeat(40)) })).status, 400, 'executável recusado');
  assert.equal((await chamar(GR, 'POST', url, { nome: 'falso.docx', arquivo: pdf })).status, 400, 'conteúdo não confere com a extensão');
  assert.equal((await chamar(GR, 'POST', url, { nome: 'x.png', arquivo: png, phash: 'zz' })).status, 400, 'impressão digital inválida');
  const lista = (await chamar(GR, 'GET', url)).dados;
  assert.equal(lista.length, 3);
  const doc = lista.find(a => a.nome === 'erro impressão.pdf');
  assert.equal(doc.mime, 'application/pdf'); assert.equal(doc.miniatura, null);
  assert.ok(lista.find(a => a.nome === 'tela.png').miniatura?.startsWith('data:image/png'));
  const baixa = await fetch(API + '/api/anexos/' + doc.id + '/arquivo', { headers: { authorization: 'Bearer ' + GR } });
  assert.equal(baixa.headers.get('content-type'), 'application/pdf');
  assert.ok(baixa.headers.get('content-disposition').startsWith('inline;'));
  assert.equal(baixa.headers.get('x-content-type-options'), 'nosniff');
  const txt = lista.find(a => a.nome === 'log.txt');
  assert.ok((await fetch(API + '/api/anexos/' + txt.id + '/arquivo', { headers: { authorization: 'Bearer ' + GR } })).headers.get('content-disposition').startsWith('attachment;'));
  // outra loja: o gerente da L01 não vê os anexos de um chamado da L05
  const ch5 = (await chamar(G, 'POST', '/api/chamados', { id: randomUUID(), tipo: 'SERVICO', loja_id: L05.id, categoria_servico_id: cat.id, relato: 'Configurar impressora L05' })).dados;
  const a5 = (await chamar(G, 'POST', `/api/chamados/${ch5.id}/anexos`, { nome: 'l05.pdf', arquivo: pdf })).dados;
  assert.equal((await chamar(GR, 'GET', `/api/chamados/${ch5.id}/anexos`)).status, 404);
  assert.equal((await chamar(GR, 'GET', '/api/anexos/' + a5.id + '/arquivo')).status, 404);
  assert.equal((await chamar(GR, 'POST', `/api/chamados/${ch5.id}/anexos`, { nome: 'y.pdf', arquivo: pdf })).status, 404);
  // excluir: só quem enviou (ou coordenador/gestor)
  assert.equal((await chamar(T, 'POST', '/api/anexos/' + doc.id + '/excluir')).status, 403);
  assert.equal((await chamar(GR, 'POST', '/api/anexos/' + doc.id + '/excluir')).status, 200);
  assert.equal((await chamar(GR, 'GET', url)).dados.length, 2);
});

await caso('chamado de serviço: editar (equipe de TI ou quem abriu) e excluir (gestor/coordenador)', async () => {
  const cats = ref.categoriasServico;
  const c1 = cats.find(c => c.nome === 'Ajuste de relatório'), c2 = cats.find(c => c.nome === 'Importação de vendas');
  const ch = (await chamar(GR, 'POST', '/api/chamados', { id: randomUUID(), tipo: 'SERVICO', loja_id: L01.id, categoria_servico_id: c1.id, relato: 'Ajustar relatório de vendas' })).dados;
  const ed = { loja_id: L01.id, categoria_servico_id: c2.id, prioridade: 'ALTA', relato: 'Importar as vendas de ontem' };
  const r1 = await chamar(GR, 'PUT', `/api/chamados/${ch.id}/servico`, ed);
  assert.equal(r1.status, 200, JSON.stringify(r1.dados)); assert.equal(r1.dados.alterado, true);
  let det = (await chamar(T, 'GET', '/api/chamados/' + ch.id)).dados;
  assert.equal(det.categoria_servico, c2.nome); assert.equal(det.prioridade, 'ALTA'); assert.equal(det.relato, ed.relato);
  assert.equal((await chamar(GR, 'PUT', `/api/chamados/${ch.id}/servico`, ed)).dados.alterado, false, 'sem mudança');
  assert.equal((await chamar(GR, 'PUT', `/api/chamados/${ch.id}/servico`, { ...ed, aberto_em: new Date(Date.now() - 86400_000).toISOString() })).status, 422, 'data só no serviço já executado');
  await chamar(T, 'POST', `/api/chamados/${ch.id}/encerrar`, { solucao: 'Vendas importadas' });
  assert.equal((await chamar(GR, 'PUT', `/api/chamados/${ch.id}/servico`, { ...ed, solucao: 'x' })).status, 403, 'gerente não edita depois de encerrado');
  assert.equal((await chamar(T, 'PUT', `/api/chamados/${ch.id}/servico`, ed)).status, 400, 'encerrado exige o que foi feito');
  assert.equal((await chamar(T, 'PUT', `/api/chamados/${ch.id}/servico`, { ...ed, solucao: 'Vendas de 28/12 importadas no retaguarda' })).status, 200);
  // serviço já executado: a data muda junto (abertura = encerramento)
  const feito = (await chamar(T, 'POST', '/api/chamados', { id: randomUUID(), tipo: 'SERVICO', loja_id: L01.id, categoria_servico_id: c1.id, relato: 'Relatório ajustado', executado: true, solucao: 'Feito' })).dados;
  const ontem = new Date(Date.now() - 86400_000); ontem.setMilliseconds(0);
  assert.equal((await chamar(T, 'PUT', `/api/chamados/${feito.id}/servico`, { ...ed, solucao: 'Feito', aberto_em: ontem.toISOString() })).status, 200);
  det = (await chamar(T, 'GET', '/api/chamados/' + feito.id)).dados;
  assert.equal(new Date(det.aberto_em).getTime(), ontem.getTime()); assert.equal(new Date(det.encerrado_em).getTime(), ontem.getTime());
  // excluir
  assert.equal((await chamar(T, 'POST', `/api/chamados/${ch.id}/excluir`, { motivo: 'Lançado em duplicidade' })).status, 403, 'técnico não exclui');
  assert.equal((await chamar(G, 'POST', `/api/chamados/${ch.id}/excluir`, { motivo: 'x' })).status, 400, 'motivo curto');
  assert.equal((await chamar(G, 'POST', `/api/chamados/${ch.id}/excluir`, { motivo: 'Lançado em duplicidade' })).status, 200);
  assert.equal((await chamar(G, 'POST', `/api/chamados/${ch.id}/excluir`, { motivo: 'Lançado em duplicidade' })).status, 422, 'já excluído');
  det = (await chamar(T, 'GET', '/api/chamados/' + ch.id)).dados;
  assert.ok(det.excluido_em); assert.equal(det.situacao, 'CANCELADO'); assert.equal(det.motivo_exclusao, 'Lançado em duplicidade');
  assert.ok(!(await chamar(T, 'GET', '/api/chamados?situacao=todos&tipo=SERVICO')).dados.some(c => c.id === ch.id), 'some da lista');
  assert.ok((await chamar(T, 'GET', '/api/chamados?situacao=EXCLUIDO')).dados.some(c => c.id === ch.id), 'aparece em Excluídos');
  assert.equal((await chamar(T, 'PUT', `/api/chamados/${ch.id}/servico`, { ...ed, solucao: 'x y z' })).status, 422, 'excluído não é editado');
  const equip = (await chamar(T, 'GET', '/api/chamados?situacao=todos&tipo=EQUIPAMENTO')).dados[0];
  if (equip) assert.equal((await chamar(G, 'POST', `/api/chamados/${equip.id}/excluir`, { motivo: 'Tentando excluir' })).status, 422, 'chamado de equipamento não é excluído');
});

await caso('sugestão de solução pela imagem: acha chamado encerrado com imagem parecida, respeita loja e exclusão', async () => {
  const cat = ref.categoriasServico.find(c => c.nome === 'Configuração de impressora');
  const L05 = (await chamar(G, 'GET', '/api/ref')).dados.lojas.find(l => l.codigo === 'L05');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 9)]).toString('base64');
  const aleatorio = () => { let h; do { h = [...crypto.getRandomValues(new Uint8Array(32))].map(b => b.toString(16).padStart(2, '0')).join(''); }
                           while (bits(h) < 100 || bits(h) > 156); return h; };
  const bits = h => [...h].reduce((n, c) => n + parseInt(c, 16).toString(2).replace(/0/g, '').length, 0);
  const vira = (h, n) => { let v = BigInt('0x' + h); for (let i = 0; i < n; i++) v ^= 1n << BigInt((i * 7) % 256); return v.toString(16).padStart(64, '0'); };
  const H1 = aleatorio(), H2 = aleatorio();
  const servico = async (tok, loja, extra) => (await chamar(tok, 'POST', '/api/chamados', { id: randomUUID(), tipo: 'SERVICO', loja_id: loja, categoria_servico_id: cat.id, relato: 'Erro na impressora do caixa', ...extra })).dados;
  const anexar = (tok, ch, h) => chamar(tok, 'POST', `/api/chamados/${ch.id}/anexos`, { nome: 'erro.png', arquivo: png, miniatura: png, phash: h });
  const feito = await servico(T, L01.id, { executado: true, solucao: 'Driver reinstalado e porta USB trocada' });
  assert.equal((await anexar(T, feito, H1)).status, 200);
  // na abertura: imagem parecida (12 de 256 bits diferentes) traz a solução
  const s1 = await chamar(GR, 'GET', '/api/sugestoes/imagem?h=' + vira(H1, 12));
  assert.equal(s1.status, 200, JSON.stringify(s1.dados));
  const achado = s1.dados.find(x => x.id === feito.id);
  assert.ok(achado, 'acha o chamado com imagem parecida'); assert.equal(achado.solucao, 'Driver reinstalado e porta USB trocada');
  assert.ok(achado.semelhanca >= 90 && achado.semelhanca < 100); assert.ok(achado.miniatura?.startsWith('data:image/png'));
  assert.ok(!(await chamar(GR, 'GET', '/api/sugestoes/imagem?h=' + vira(H1, 80))).dados.some(x => x.id === feito.id), 'imagem diferente não traz');
  assert.deepEqual((await chamar(GR, 'GET', '/api/sugestoes/imagem?h=' + '0'.repeat(64))).dados, [], 'imagem sem informação não compara');
  assert.equal((await chamar(GR, 'GET', '/api/sugestoes/imagem?h=zz')).status, 400);
  // no chamado aberto, com as imagens anexadas a ele (sem sugerir ele mesmo)
  const aberto = await servico(GR, L01.id, {});
  await anexar(GR, aberto, H1);
  const s2 = (await chamar(T, 'GET', `/api/chamados/${aberto.id}/sugestoes-imagem`)).dados;
  assert.ok(s2.some(x => x.id === feito.id)); assert.ok(!s2.some(x => x.id === aberto.id));
  // outra loja: o gerente da L01 não recebe solução de chamado da L05
  const l05 = await servico(G, L05.id, { executado: true, solucao: 'Solução da L05' });
  await anexar(G, l05, H2);
  assert.ok(!(await chamar(GR, 'GET', '/api/sugestoes/imagem?h=' + H2)).dados.some(x => x.id === l05.id), 'fora do acesso');
  assert.ok((await chamar(G, 'GET', '/api/sugestoes/imagem?h=' + H2)).dados.some(x => x.id === l05.id));
  // chamado excluído deixa de ser sugerido
  await chamar(G, 'POST', `/api/chamados/${feito.id}/excluir`, { motivo: 'Teste de exclusão' });
  assert.ok(!(await chamar(GR, 'GET', '/api/sugestoes/imagem?h=' + H1)).dados.some(x => x.id === feito.id));
});

await caso('tempo do serviço: tempo gasto validado e indicador de conclusão sem os registrados já executados', async () => {
  const cat = ref.categoriasServico.find(c => c.nome === 'Configuração de impressora');
  const base = { tipo: 'SERVICO', categoria_servico_id: cat.id, loja_id: L01.id, relato: 'Configurar impressora do caixa' };
  const painel = async () => (await chamar(G, 'GET', '/api/dashboard/servicos?meses=3&loja=' + L01.id)).dados;
  const antes = await painel();
  assert.ok(antes.resumo && Array.isArray(antes.porCategoria) && Array.isArray(antes.porMes), JSON.stringify(antes).slice(0, 200));
  for (const t of [0, 14401, 'abc'])
    assert.equal((await chamar(T, 'POST', '/api/chamados', { ...base, id: randomUUID(), executado: true, solucao: 'Feito', tempo_gasto_min: t })).status, 400, 'tempo inválido ' + t);
  const feito = await chamar(T, 'POST', '/api/chamados', { ...base, id: randomUUID(), executado: true, solucao: 'Driver instalado', tempo_gasto_min: 45 });
  assert.equal(feito.status, 200, JSON.stringify(feito.dados));
  assert.equal((await chamar(T, 'GET', '/api/chamados/' + feito.dados.id)).dados.tempo_gasto_min, 45);
  const aberto = (await chamar(GR, 'POST', '/api/chamados', { ...base, id: randomUUID() })).dados;
  assert.equal((await chamar(T, 'POST', `/api/chamados/${aberto.id}/encerrar`, { solucao: 'Fila limpa', tempo_gasto_min: 0 })).status, 400);
  assert.equal((await chamar(T, 'POST', `/api/chamados/${aberto.id}/encerrar`, { solucao: 'Fila limpa', tempo_gasto_min: 75 })).status, 200);
  assert.equal((await chamar(T, 'GET', '/api/chamados/' + aberto.id)).dados.tempo_gasto_min, 75);
  const ed = await chamar(T, 'PUT', `/api/chamados/${aberto.id}/servico`, { loja_id: L01.id, categoria_servico_id: cat.id, prioridade: 'MEDIA', relato: base.relato, solucao: 'Fila limpa', tempo_gasto_min: 90 });
  assert.equal(ed.status, 200, JSON.stringify(ed.dados));
  assert.equal((await chamar(T, 'GET', '/api/chamados/' + aberto.id)).dados.tempo_gasto_min, 90);
  const depois = await painel();
  assert.equal(Number(depois.resumo.qtd) - Number(antes.resumo.qtd), 2, 'dois encerrados a mais');
  assert.equal(Number(depois.resumo.qtd_com_duracao) - Number(antes.resumo.qtd_com_duracao), 1, 'o registrado já executado não tem duração');
  assert.equal(Number(depois.resumo.qtd_tempo_gasto) - Number(antes.resumo.qtd_tempo_gasto), 2);
  assert.equal(Number(depois.resumo.tempo_gasto_total_min) - Number(antes.resumo.tempo_gasto_total_min || 0), 135);
  assert.ok(depois.porCategoria.some(x => x.categoria === cat.nome));
  assert.equal((await chamar(GR, 'GET', '/api/dashboard/servicos?meses=3')).status, 200, 'gerente vê o painel das suas lojas');
});

await caso('transferir atendente: só equipe de TI, para alguém com acesso à loja, com histórico e filtro', async () => {
  const cat = ref.categoriasServico.find(c => c.nome === 'Suporte ao usuário');
  const ch = (await chamar(GR, 'POST', '/api/chamados', { tipo: 'SERVICO', categoria_servico_id: cat.id, loja_id: L01.id, relato: 'Usuário sem acesso ao e-mail', id: randomUUID() })).dados;
  assert.equal((await chamar(GR, 'GET', `/api/chamados/${ch.id}/atendentes`)).status, 403);
  const atend = (await chamar(T, 'GET', `/api/chamados/${ch.id}/atendentes`)).dados;
  const eu = atend.find(a => a.perfil === 'TECNICO'), coord = atend.find(a => a.perfil === 'COORDENADOR');
  assert.ok(eu && coord, JSON.stringify(atend));
  assert.ok(atend.every(a => ['TECNICO', 'COORDENADOR', 'GESTOR_TI'].includes(a.perfil)));
  assert.ok((await chamar(T, 'GET', '/api/chamados?atendente=sem&tipo=SERVICO')).dados.some(c => c.id === ch.id));
  assert.equal((await chamar(GR, 'POST', `/api/chamados/${ch.id}/transferir`, { tecnico_id: eu.id })).status, 403, 'gerente não transfere');
  assert.equal((await chamar(T, 'POST', `/api/chamados/${ch.id}/transferir`, { tecnico_id: randomUUID() })).status, 422, 'atendente inexistente');
  assert.equal((await chamar(T, 'POST', `/api/chamados/${ch.id}/transferir`, { tecnico_id: ger.usuario.id })).status, 422, 'gerente não é atendente');
  assert.equal((await chamar(T, 'POST', `/api/chamados/${ch.id}/transferir`, { tecnico_id: eu.id })).status, 200, 'atribui');
  assert.equal((await chamar(T, 'POST', `/api/chamados/${ch.id}/transferir`, { tecnico_id: eu.id })).status, 422, 'mesmo atendente');
  const tr = await chamar(T, 'POST', `/api/chamados/${ch.id}/transferir`, { tecnico_id: coord.id, motivo: 'Férias do técnico' });
  assert.equal(tr.status, 200, JSON.stringify(tr.dados)); assert.equal(tr.dados.tecnico, coord.nome);
  assert.equal((await chamar(T, 'GET', '/api/chamados/' + ch.id)).dados.tecnico_id, coord.id);
  const hist = (await chamar(GR, 'GET', `/api/chamados/${ch.id}/transferencias`)).dados;
  assert.equal(hist.length, 2); assert.equal(hist[0].payload.de, null); assert.equal(hist[1].payload.de.id, eu.id);
  assert.equal(hist[1].payload.para.id, coord.id); assert.equal(hist[1].payload.motivo, 'Férias do técnico');
  assert.ok((await chamar(CO, 'GET', '/api/chamados?atendente=eu')).dados.some(c => c.id === ch.id), 'aparece em Comigo');
  assert.ok(!(await chamar(T, 'GET', '/api/chamados?atendente=sem&tipo=SERVICO')).dados.some(c => c.id === ch.id));
  await chamar(CO, 'POST', `/api/chamados/${ch.id}/encerrar`, { solucao: 'Senha redefinida' });
  assert.equal((await chamar(T, 'POST', `/api/chamados/${ch.id}/transferir`, { tecnico_id: eu.id })).status, 422, 'encerrado não transfere');
});

console.log(`\n${ok} ok, ${falhas} falha(s)`);
process.exit(falhas ? 1 : 0);
