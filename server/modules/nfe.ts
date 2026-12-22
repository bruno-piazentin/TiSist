// Importação de NF-e de compra: a tela lê a nota (PDF do DANFE ou XML) e mostra a prévia; aqui a nota é conferida
// (loja pelo CNPJ do destinatário, fornecedor pelo CNPJ do emitente, nota já importada) e gravada numa transação só:
// fornecedor, fabricante, marca e modelo que faltarem, e um equipamento por unidade comprada, com o valor de compra.
// O valor de compra entra no relatório de despesas como "Compra de equipamentos". Tudo fica no mesmo registro:
// cancelar o registro cancela os cadastros dos equipamentos (os cadastros base criados continuam).
import { z } from 'zod';
import { tx, type Db } from '../db';
import { exigir } from '../auth';
import { HttpError, validar, type Router } from '../http';
import { opcional, uuid } from '../validacao';
import { criarEquipamento, novoEquipamento } from './equipamentos';

const soDigitos = (n: number, msg: string) => z.string().transform(s => s.replace(/\D/g, '')).refine(s => s.length === n, msg);
const cnpj = soDigitos(14, 'CNPJ deve ter 14 dígitos');
const chave = soDigitos(44, 'A chave de acesso da NF-e tem 44 dígitos');
const texto = (max: number) => opcional(z.string().trim().max(max));

/** Código do produto na nota, guardado no modelo: "CNPJ do emitente:código". Na próxima nota o modelo é reconhecido. */
const codigoNfe = (emitente: string, codigo: string | null | undefined) => (codigo ? `${emitente}:${codigo.trim().toUpperCase()}` : null);

async function equipamentosDaNota(db: Db, chaveNfe: string) {
  return db.query(
    `SELECT e.id, e.descricao, e.numero_serie, l.codigo AS loja_codigo, r.numero AS registro
       FROM equipamento e JOIN loja l ON l.id = e.loja_id LEFT JOIN registro r ON r.id = e.registro_id
      WHERE e.nfe_chave = $1 AND e.status <> 'CANCELADO' ORDER BY e.criado_em`, [chaveNfe]);
}

async function lojaPorCnpj(db: Db, cnpjs: string[]) {
  if (!cnpjs.length) return null;
  return db.one(
    `SELECT id, codigo, nome_fantasia, cnpj, ativo FROM loja WHERE cnpj = ANY($1::text[])
      ORDER BY array_position($1::text[], cnpj::text) LIMIT 1`, [cnpjs]);
}

const analisarSchema = z.object({
  chave,
  emitente_cnpj: cnpj,
  destinatario_cnpj: opcional(cnpj),
  cnpjs: z.array(z.string()).max(30).default([]),   // outros CNPJs achados no documento (reserva, se o destinatário não bater)
  itens: z.array(z.object({ codigo: texto(60), descricao: z.string().max(500) })).max(200).default([]),
});

const unidadeSchema = z.object({ numero_serie: texto(80), patrimonio: texto(40) });
const novoModeloSchema = z.object({
  descricao: z.string().trim().min(2).max(160),
  modelo: z.string().trim().min(1).max(80),
  marca_id: opcional(uuid), marca_nome: texto(80),
  fabricante_id: opcional(uuid), fabricante_nome: texto(160), fabricante_cnpj: opcional(cnpj),
  grupo_id: uuid,
  garantia_meses: z.coerce.number().int().min(0).max(120).default(12),
}).refine(m => m.marca_id || m.marca_nome, 'Informe a marca do modelo novo')
  .refine(m => m.fabricante_id || m.fabricante_nome, 'Informe o fabricante do modelo novo');

const importarSchema = z.object({
  chave,
  numero: z.coerce.number().int().positive('Número da nota inválido'),
  serie: z.coerce.number().int().min(0),
  emissao: z.string().date('Data de emissão inválida'),
  valor_total: z.coerce.number().min(0),
  destinatario_cnpj: opcional(cnpj),
  loja_id: uuid,
  emitente: z.object({
    cnpj, razao_social: z.string().trim().min(2, 'Informe a razão social do emitente').max(160),
    nome_fantasia: texto(160), telefone: texto(30), logradouro: texto(160), numero: texto(20), bairro: texto(80),
    cidade: texto(80), uf: opcional(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)), cep: opcional(soDigitos(8, 'CEP inválido')),
  }),
  itens: z.array(z.object({
    codigo: texto(60), descricao_nf: z.string().trim().min(1).max(500), ncm: texto(10),
    produto_id: opcional(uuid),
    novo_modelo: novoModeloSchema.nullish(),
    descricao: z.string().trim().min(2, 'Informe a descrição do equipamento').max(160),
    departamento_id: uuid,
    cor: texto(30),
    status: z.enum(['ATIVO', 'EM_ESTOQUE', 'EM_RESERVA']).default('ATIVO'),
    valor_unitario: z.coerce.number().min(0),
    unidades: z.array(unidadeSchema).min(1).max(100),
  }).refine(i => i.produto_id || i.novo_modelo, 'Escolha um modelo do catálogo ou preencha o modelo novo')).min(1).max(100),
  confirmar_serie_outro_modelo: z.boolean().default(false),
});

export function rotasNfe(r: Router) {
  // Confere a nota lida pela tela: loja, fornecedor, nota já importada e modelos já conhecidos
  r.post('/api/nfe/analisar', async ({ usuario, body }) => {
    const u = exigir(usuario, 'nfe.importar');
    const d = validar(analisarSchema, body);
    return tx(u.id, async db => {
      const outros = d.cnpjs.map(c => c.replace(/\D/g, '')).filter(c => c.length === 14 && c !== d.emitente_cnpj && c !== d.destinatario_cnpj);
      const pelaDest = d.destinatario_cnpj ? await lojaPorCnpj(db, [d.destinatario_cnpj]) : null;
      const loja = pelaDest ?? await lojaPorCnpj(db, outros);
      const fornecedor = await db.one('SELECT id, razao_social, ativo, homologado FROM fornecedor WHERE cnpj = $1', [d.emitente_cnpj]);
      const fabricante = await db.one('SELECT id, razao_social, ativo FROM fabricante WHERE cnpj = $1', [d.emitente_cnpj]);
      const itens: { produto_id: string | null; produto: string | null }[] = [];
      for (const it of d.itens) {
        const cod = codigoNfe(d.emitente_cnpj, it.codigo);
        const p = await db.one(
          `SELECT id, modelo, descricao FROM produto
            WHERE ativo_catalogo AND (($1::text IS NOT NULL AND coalesce(especificacoes->'codigos_nfe', '[]'::jsonb) ? $1::text)
                                      OR lower(descricao) = lower($2))
            ORDER BY ($1::text IS NOT NULL AND coalesce(especificacoes->'codigos_nfe', '[]'::jsonb) ? $1::text) DESC LIMIT 1`,
          [cod, it.descricao.trim()]);
        itens.push({ produto_id: p?.id ?? null, produto: p ? `${p.modelo} – ${p.descricao}` : null });
      }
      return {
        loja: loja ? { ...loja, pelo_destinatario: !!pelaDest } : null,
        fornecedor: fornecedor ?? null,
        fabricante_emitente: fabricante ?? null,
        ja_importada: await equipamentosDaNota(db, d.chave),
        itens,
      };
    });
  });

  r.post('/api/nfe/importar', async ({ usuario, body }) => {
    const u = exigir(usuario, 'nfe.importar');
    const d = validar(importarSchema, body);
    return tx(u.id, async db => {
      const ja = await equipamentosDaNota(db, d.chave);
      if (ja.length) {
        throw new HttpError(409, `Esta NF-e já foi importada${ja[0].registro ? ` (registro ${ja[0].registro})` : ''}: ${ja.length} equipamento(s). `
          + 'Para importar de novo, cancele antes o registro da importação.', { codigo: 'NFE_JA_IMPORTADA', equipamentos: ja });
      }
      const loja = await db.one('SELECT id, codigo, cnpj FROM loja WHERE id = $1', [d.loja_id]);
      if (!loja) throw new HttpError(422, 'Loja não encontrada');

      // Fornecedor = emitente da nota (cadastrado se ainda não existir)
      const e = d.emitente;
      let fornecedor = await db.one('SELECT id FROM fornecedor WHERE cnpj = $1', [e.cnpj]);
      const fornecedorCriado = !fornecedor;
      if (!fornecedor) {
        fornecedor = await db.one(
          `INSERT INTO fornecedor (razao_social, cnpj, tipos, nome_fantasia, telefone, logradouro, numero, bairro, cidade, uf, cep)
           VALUES ($1, $2, ARRAY['PECAS'], $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [e.razao_social, e.cnpj, e.nome_fantasia, e.telefone, e.logradouro, e.numero, e.bairro, e.cidade, e.uf, e.cep]);
      }

      // Séries repetidas na própria nota (no mesmo modelo o banco bloquearia com mensagem genérica)
      const vistas = new Set<string>();
      for (const it of d.itens) for (const un of it.unidades) {
        if (!un.numero_serie) continue;
        const k = `${it.produto_id ?? it.novo_modelo?.modelo}|${un.numero_serie.toUpperCase()}`;
        if (vistas.has(k)) throw new HttpError(422, `Número de série ${un.numero_serie} repetido na importação`);
        vistas.add(k);
      }

      let modelosCriados = 0;
      const equipamentos: { id: string; numero_serie: string; descricao: string }[] = [];
      for (const it of d.itens) {
        const cod = codigoNfe(e.cnpj, it.codigo);
        let produtoId = it.produto_id;
        if (!produtoId) {
          const m = it.novo_modelo!;
          // Marca: escolhida, ou pelo nome (cadastrada se não existir)
          let marcaId = m.marca_id;
          if (!marcaId) {
            marcaId = (await db.one('SELECT id FROM marca WHERE lower(nome) = lower($1)', [m.marca_nome]))?.id
              ?? (await db.one('INSERT INTO marca (nome) VALUES ($1) RETURNING id', [m.marca_nome])).id;
          }
          // Fabricante: escolhido, ou pelo CNPJ, ou pelo nome (cadastrado se não existir)
          let fabricanteId = m.fabricante_id;
          if (!fabricanteId && m.fabricante_cnpj) fabricanteId = (await db.one('SELECT id FROM fabricante WHERE cnpj = $1', [m.fabricante_cnpj]))?.id;
          if (!fabricanteId) fabricanteId = (await db.one('SELECT id FROM fabricante WHERE lower(razao_social) = lower($1) ORDER BY ativo DESC LIMIT 1', [m.fabricante_nome]))?.id;
          if (!fabricanteId) {
            fabricanteId = (await db.one('INSERT INTO fabricante (razao_social, cnpj) VALUES ($1, $2) RETURNING id', [m.fabricante_nome, m.fabricante_cnpj])).id;
          }
          await db.query('INSERT INTO marca_fabricante (marca_id, fabricante_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [marcaId, fabricanteId]);
          // Mesmo modelo da mesma marca já no catálogo: usa o existente
          produtoId = (await db.one('SELECT id FROM produto WHERE marca_id = $1 AND lower(modelo) = lower($2)', [marcaId, m.modelo]))?.id;
          if (!produtoId) {
            produtoId = (await db.one(
              `INSERT INTO produto (descricao, modelo, marca_id, fabricante_id, grupo_id, garantia_meses, cor_padrao, especificacoes)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
              [m.descricao, m.modelo, marcaId, fabricanteId, m.grupo_id, m.garantia_meses, it.cor,
               JSON.stringify({ codigos_nfe: cod ? [cod] : [], ...(it.ncm ? { ncm: it.ncm } : {}) })])).id;
            modelosCriados++;
          }
        }
        // Guarda o código da nota no modelo, para reconhecer na próxima importação
        if (cod) {
          await db.query(
            `UPDATE produto SET especificacoes = jsonb_set(coalesce(especificacoes, '{}'::jsonb), '{codigos_nfe}',
                    coalesce(especificacoes->'codigos_nfe', '[]'::jsonb) || to_jsonb($2::text))
              WHERE id = $1 AND NOT coalesce(especificacoes->'codigos_nfe', '[]'::jsonb) ? $2::text`, [produtoId, cod]);
        }
        for (const un of it.unidades) {
          const eq = novoEquipamento.parse({
            descricao: it.descricao, cor: it.cor, departamento_id: it.departamento_id, patrimonio: un.patrimonio,
            data_aquisicao: d.emissao, nota_fiscal: `NF-e ${d.numero} série ${d.serie}`, valor_aquisicao: it.valor_unitario,
            fornecedor_compra_id: fornecedor.id, numero_serie: un.numero_serie, produto_id: produtoId, loja_id: d.loja_id,
            status: it.status, confirmar_serie_outro_modelo: d.confirmar_serie_outro_modelo,
          });
          const row = await criarEquipamento(db, u.id, { ...eq, nfe_chave: d.chave },
            { origem: 'NFE', nfe_numero: d.numero, nfe_serie: d.serie, destinatario_cnpj: d.destinatario_cnpj, codigo_nfe: it.codigo });
          equipamentos.push({ id: row.id, numero_serie: row.numero_serie, descricao: it.descricao });
        }
      }
      return { equipamentos, fornecedor_id: fornecedor.id, fornecedor_criado: fornecedorCriado, modelos_criados: modelosCriados, loja_codigo: loja.codigo };
    });
  });
}
