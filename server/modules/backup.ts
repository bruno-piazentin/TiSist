// Backup pela tela Parâmetros: pedir um backup agora, atualizar a lista de pastas e acompanhar as execuções.
// Quem executa é o serviço "backup" (deploy/backup.sh): aqui só se grava o pedido e se lê o resultado.
import { constants, createReadStream } from 'node:fs';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { tx } from '../db';
import { exigir } from '../auth';
import { HttpError, validar, type Router } from '../http';
import { registrarEvento } from '../evento';
import { podeAlterarGrupo, podeVerConfiguracoes } from './configuracao';

/** O serviço dá sinal de vida a cada minuto; sem sinal há mais de 3 minutos (e sem backup em andamento) = parado. */
const SEM_SINAL_SEGUNDOS = 180;

/** Pasta dos backups vista pela aplicação (montada só para leitura no serviço app). */
const PASTA_BACKUPS = () => process.env.SISTI_BACKUPS_LEITURA || '/backups';
/** Backups da pasta principal (sem os mensais), como o deploy/backup.sh nomeia. */
const NOME_BACKUP = /^sisti-[A-Za-z0-9._-]+\.dump$/;
/** Nome dado ao computador na tela (identifica a máquina da cópia local). */
const maquinaSchema = z.string().trim().min(1, 'Informe o nome deste computador').max(60)
  .regex(/^[\p{L}\p{N} ._()-]+$/u, 'Use só letras, números, espaço, ponto, hífen e parênteses');

/** Backups prontos (com .sha256, ou seja, conferidos pelo serviço), do mais novo para o mais antigo. */
export async function listarBackups(): Promise<{ nome: string; tamanho: number; modificado: string; sha256: string }[]> {
  const dir = PASTA_BACKUPS();
  let nomes: string[];
  try { nomes = await readdir(dir); } catch { return []; }
  const lista: { nome: string; tamanho: number; modificado: string; sha256: string }[] = [];
  for (const nome of nomes) {
    if (!NOME_BACKUP.test(nome) || !nomes.includes(nome + '.sha256')) continue;
    try {
      const st = await stat(join(dir, nome));
      if (!st.isFile()) continue;
      await access(join(dir, nome), constants.R_OK);   // o serviço app (usuário node) precisa conseguir ler
      const sha256 = (await readFile(join(dir, nome + '.sha256'), 'utf8')).trim().split(/\s+/)[0];
      if (!/^[0-9a-f]{64}$/.test(sha256)) continue;
      lista.push({ nome, tamanho: st.size, modificado: st.mtime.toISOString(), sha256 });
    } catch { /* apagado pela limpeza enquanto lia */ }
  }
  return lista.sort((a, b) => b.modificado.localeCompare(a.modificado) || b.nome.localeCompare(a.nome));
}


export function rotasBackup(r: Router) {
  r.get('/api/backup', async ({ usuario }) => {
    const u = exigir(usuario);
    if (!podeVerConfiguracoes(u)) throw new HttpError(403, 'Seu usuário não tem acesso às configurações');
    return tx(u.id, async db => {
      const servico = await db.one(
        `SELECT *, extract(epoch FROM now() - visto_em)::int AS segundos_sem_sinal FROM backup_servico WHERE id = 1`);
      const execucoes = await db.query(
        `SELECT b.*, us.nome AS pedido_por_nome FROM backup_execucao b LEFT JOIN usuario us ON us.id = b.pedido_por
          WHERE b.tipo = 'BACKUP' ORDER BY b.id DESC LIMIT 15`);
      const andamento = await db.query(
        `SELECT id, tipo, situacao, pedido_em, iniciado_em FROM backup_execucao WHERE situacao IN ('PENDENTE', 'EXECUTANDO') ORDER BY id`);
      const ultimoBom = await db.one(
        `SELECT concluido_em, arquivo, situacao, copia_ok FROM backup_execucao WHERE tipo = 'BACKUP' AND situacao IN ('OK', 'PARCIAL') ORDER BY id DESC LIMIT 1`);
      const pasta = await db.one(`SELECT valor, atualizado_em, (SELECT nome FROM usuario WHERE id = atualizado_por) AS atualizado_por
                                    FROM configuracao WHERE chave = 'backup_copia_pasta'`);
      // Última cópia local de cada computador (registrada pelo navegador depois de conferir o arquivo)
      const copiasLocais = await db.query(
        `SELECT DISTINCT ON (e.payload->>'maquina') e.payload->>'maquina' AS maquina, e.payload->>'pasta' AS pasta,
                e.payload->>'arquivo' AS arquivo, e.ocorrido_em, us.nome AS usuario
           FROM evento e LEFT JOIN usuario us ON us.id = e.usuario_id
          WHERE e.tipo = 'BACKUP_COPIA_LOCAL'
          ORDER BY e.payload->>'maquina', e.ocorrido_em DESC`);
      const executando = andamento.some((a: any) => a.situacao === 'EXECUTANDO');
      return {
        servico: servico ? { ...servico, no_ar: executando || (servico.segundos_sem_sinal ?? 1e9) <= SEM_SINAL_SEGUNDOS } : null,
        execucoes, andamento, ultimo_bom: ultimoBom ?? null, copias_locais: copiasLocais,
        copia: { pasta: pasta?.valor ?? null, atualizado_em: pasta?.atualizado_em ?? null, atualizado_por: pasta?.atualizado_por ?? null },
        servidor: { principal: process.env.BACKUP_PASTA || './backups', destinos: (process.env.BACKUP_DESTINOS || '/mnt').replace(/\/+$/, '') },
        pode_alterar: podeAlterarGrupo(u, 'BACKUP'),
      };
    });
  });

  r.post('/api/backup/executar', async ({ usuario }) => {
    const u = exigir(usuario);
    if (!podeAlterarGrupo(u, 'BACKUP')) throw new HttpError(403, 'Seu usuário não pode fazer backup (grupo Backup em Parâmetros)');
    return tx(u.id, async db => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('sisti-backup-pedido'))");   // dois cliques ao mesmo tempo: um pedido só
      const ja = await db.one(`SELECT id, situacao FROM backup_execucao WHERE tipo = 'BACKUP' AND situacao IN ('PENDENTE', 'EXECUTANDO') LIMIT 1`);
      if (ja) throw new HttpError(409, ja.situacao === 'EXECUTANDO' ? 'Já há um backup em andamento. Aguarde terminar.' : 'Já há um backup pedido, aguardando o serviço de backup.');
      const row = await db.one(`INSERT INTO backup_execucao (tipo, origem, pedido_por) VALUES ('BACKUP', 'tela', $1) RETURNING id, pedido_em`, [u.id]);
      await registrarEvento(db, { tipo: 'BACKUP_SOLICITADO', entidade: 'backup', payload: { execucao: row.id }, usuarioId: u.id });
      return row;
    });
  });

  r.post('/api/backup/verificar-pastas', async ({ usuario }) => {
    const u = exigir(usuario);
    if (!podeAlterarGrupo(u, 'BACKUP')) throw new HttpError(403, 'Seu usuário não pode alterar o backup (grupo Backup em Parâmetros)');
    return tx(u.id, async db => {
      const ja = await db.one(`SELECT id FROM backup_execucao WHERE tipo = 'VERIFICAR_PASTAS' AND situacao IN ('PENDENTE', 'EXECUTANDO') LIMIT 1`);
      if (ja) return { id: ja.id };
      return db.one(`INSERT INTO backup_execucao (tipo, origem, pedido_por) VALUES ('VERIFICAR_PASTAS', 'tela', $1) RETURNING id`, [u.id]);
    });
  });

  // Cópia local (pasta escolhida no computador de quem usa a tela): lista os backups prontos para baixar
  r.get('/api/backup/arquivos', async ({ usuario }) => {
    const u = exigir(usuario);
    if (!podeAlterarGrupo(u, 'BACKUP')) throw new HttpError(403, 'Seu usuário não pode copiar backups (grupo Backup em Parâmetros)');
    return { arquivos: await listarBackups() };
  });

  // Baixa um backup para a cópia local. Cada download fica registrado (quem, qual arquivo, qual computador).
  r.get('/api/backup/arquivo/:nome', async ({ usuario, params, query, res }) => {
    const u = exigir(usuario);
    if (!podeAlterarGrupo(u, 'BACKUP')) throw new HttpError(403, 'Seu usuário não pode copiar backups (grupo Backup em Parâmetros)');
    const maquina = validar(maquinaSchema, query.get('maquina') ?? '');
    const arq = (await listarBackups()).find(a => a.nome === params.nome);
    if (!arq) throw new HttpError(404, 'Backup não encontrado (pode ter sido apagado pela limpeza automática)');
    await tx(u.id, db => registrarEvento(db, { tipo: 'BACKUP_BAIXADO', entidade: 'backup', usuarioId: u.id,
      payload: { arquivo: arq.nome, tamanho: arq.tamanho, maquina } }));
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(arq.tamanho),
      'Content-Disposition': `attachment; filename="${arq.nome}"`, 'Cache-Control': 'no-store', 'X-Sha256': arq.sha256 });
    await new Promise<void>((ok, falha) => {
      const st = createReadStream(join(PASTA_BACKUPS(), arq.nome));
      st.on('error', e => { res.destroy(e); falha(e); });
      res.on('close', () => { st.destroy(); ok(); });
      st.pipe(res);
    }).catch(() => { /* conexão interrompida: o navegador descarta o arquivo incompleto */ });
  });

  // O navegador avisa que gravou e conferiu (sha256) o backup na pasta local
  r.post('/api/backup/copia-local', async ({ usuario, body }) => {
    const u = exigir(usuario);
    if (!podeAlterarGrupo(u, 'BACKUP')) throw new HttpError(403, 'Seu usuário não pode copiar backups (grupo Backup em Parâmetros)');
    const d = validar(z.object({ maquina: maquinaSchema, arquivo: z.string().regex(NOME_BACKUP), pasta: z.string().trim().max(120) }), body);
    await tx(u.id, db => registrarEvento(db, { tipo: 'BACKUP_COPIA_LOCAL', entidade: 'backup', usuarioId: u.id, payload: d }));
    return { ok: true };
  });
}
