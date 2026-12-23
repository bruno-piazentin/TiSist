// Backup pela tela Parâmetros: pedir um backup agora, atualizar a lista de pastas e acompanhar as execuções.
// Quem executa é o serviço "backup" (deploy/backup.sh): aqui só se grava o pedido e se lê o resultado.
import { tx } from '../db';
import { exigir } from '../auth';
import { HttpError, type Router } from '../http';
import { registrarEvento } from '../evento';
import { podeAlterarGrupo, podeVerConfiguracoes } from './configuracao';

/** O serviço dá sinal de vida a cada minuto; sem sinal há mais de 3 minutos (e sem backup em andamento) = parado. */
const SEM_SINAL_SEGUNDOS = 180;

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
      const executando = andamento.some((a: any) => a.situacao === 'EXECUTANDO');
      return {
        servico: servico ? { ...servico, no_ar: executando || (servico.segundos_sem_sinal ?? 1e9) <= SEM_SINAL_SEGUNDOS } : null,
        execucoes, andamento, ultimo_bom: ultimoBom ?? null,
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
}
