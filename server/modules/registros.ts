// Registros de operação: consulta do que um registro fez e cancelamento por registro (etapas 1, 2 e 3).
// O número nasce no banco (db/23_registro.sql; o que cada registro alterou fica em registro_alteracao, db/24) na primeira gravação de cada transação.
import { z } from 'zod';
import { tx, type Db } from '../db';
import { exigir, pode } from '../auth';
import { HttpError, validar, type Router } from '../http';

/** Aceita "2026-000123", "2026-123" ou só "123" (o mais recente com esse número). */
async function acharRegistro(db: Db, texto: string) {
  const t = texto.trim();
  let m = t.match(/^(\d{4})-(\d{1,9})$/);
  if (m) return db.one('SELECT * FROM registro WHERE numero = $1', [`${m[1]}-${m[2].padStart(6, '0')}`]);
  m = t.match(/^\d{1,9}$/);
  if (m) return db.one(`SELECT * FROM registro WHERE numero LIKE '%-' || $1 ORDER BY criado_em DESC LIMIT 1`, [t.padStart(6, '0')]);
  throw new HttpError(400, 'Número de registro inválido. Use o formato 2026-000123');
}

export function rotasRegistros(r: Router) {
  r.get('/api/registros', async ({ usuario }) => {
    const u = exigir(usuario);
    // Últimos registros com algo visível para o usuário (o RLS dos eventos filtra por loja)
    return tx(u.id, db => db.query(
      `SELECT r.numero, r.criado_em, us.nome AS usuario, r.motivo,
              rc.numero AS cancela_numero, rx.numero AS cancelado_por_numero,
              (SELECT count(*) FROM evento ev WHERE ev.registro_id = r.id) AS eventos,
              (SELECT ev.tipo FROM evento ev WHERE ev.registro_id = r.id ORDER BY ev.id LIMIT 1) AS primeiro_tipo,
              (SELECT e.descricao FROM evento ev JOIN equipamento e ON e.id = ev.equipamento_id
                WHERE ev.registro_id = r.id ORDER BY ev.id LIMIT 1) AS equipamento
         FROM registro r LEFT JOIN usuario us ON us.id = r.usuario_id
         LEFT JOIN registro rc ON rc.id = r.cancela_registro_id
         LEFT JOIN registro rx ON rx.cancela_registro_id = r.id
        WHERE EXISTS (SELECT 1 FROM evento ev WHERE ev.registro_id = r.id)
        ORDER BY r.criado_em DESC LIMIT 50`));
  });

  r.get('/api/registros/:numero', async ({ usuario, params }) => {
    const u = exigir(usuario);
    return tx(u.id, async db => {
      const reg = await acharRegistro(db, params.numero);
      if (!reg) throw new HttpError(404, `Registro ${params.numero} não encontrado`);
      const [autor, eventos, cancela, cancelado] = await Promise.all([
        db.one('SELECT nome FROM usuario WHERE id = $1', [reg.usuario_id]),
        db.query(`SELECT ev.id, ev.tipo, ev.payload, ev.ocorrido_em, ev.equipamento_id, e.descricao AS equipamento, e.numero_serie
                    FROM evento ev LEFT JOIN equipamento e ON e.id = ev.equipamento_id
                   WHERE ev.registro_id = $1 ORDER BY ev.ocorrido_em, ev.id`, [reg.id]),
        reg.cancela_registro_id ? db.one('SELECT numero FROM registro WHERE id = $1', [reg.cancela_registro_id]) : null,
        db.one(`SELECT r.numero, r.criado_em, r.motivo, us.nome AS usuario FROM registro r LEFT JOIN usuario us ON us.id = r.usuario_id
                 WHERE r.cancela_registro_id = $1`, [reg.id]),
      ]);
      if (!eventos.length) throw new HttpError(404, `Registro ${reg.numero} não encontrado ou sem acesso`);
      const podeCancelar = pode(u, 'registro.cancelar') && !reg.cancela_registro_id && !cancelado;
      // Prévia: simula o cancelamento e desfaz (mostra o que vai acontecer ou por que não dá)
      let previa: any = null, bloqueio: string | null = null;
      if (podeCancelar) {
        await db.query('SAVEPOINT previa');
        try { previa = (await db.one('SELECT fn_cancelar_registro($1, $2, $3, true) AS r', [reg.id, u.id, 'prévia'])).r; }
        catch (e: any) { bloqueio = e?.message || 'Não é possível cancelar'; }
        await db.query('ROLLBACK TO SAVEPOINT previa');
      }
      return { numero: reg.numero, criado_em: reg.criado_em, usuario: autor?.nome ?? null, motivo: reg.motivo,
               cancela_numero: cancela?.numero ?? null, cancelado: cancelado ?? null, eventos,
               pode_cancelar: podeCancelar, previa, bloqueio };
    });
  });

  r.post('/api/registros/:numero/cancelar', async ({ usuario, params, body }) => {
    const u = exigir(usuario, 'registro.cancelar');
    const { motivo } = validar(z.object({ motivo: z.string().trim().min(5, 'Descreva o motivo do cancelamento (mínimo 5 caracteres)').max(500) }), body);
    return tx(u.id, async db => {
      const reg = await acharRegistro(db, params.numero);
      if (!reg) throw new HttpError(404, `Registro ${params.numero} não encontrado`);
      return (await db.one('SELECT fn_cancelar_registro($1, $2, $3) AS r', [reg.id, u.id, motivo])).r;
    });
  });
}
