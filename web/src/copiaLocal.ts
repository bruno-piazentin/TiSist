// Cópia local do backup: uma pasta escolhida neste computador (Chrome/Edge) recebe o backup mais recente do
// servidor. O navegador guarda a pasta e o nome do computador (IndexedDB); o backup automático do servidor
// continua igual. Cada arquivo é conferido pelo sha256 antes de ser gravado de vez.
import { ErroApi, SemConexao, api, sessao } from './api';

export interface ConfigCopiaLocal { pasta: any; maquina: string; manter: number; desde: string }
export interface ArquivoBackup { nome: string; tamanho: number; modificado: string; sha256: string }
export type SituacaoCopia =
  | { tipo: 'sem-config' }
  | { tipo: 'sem-backup' }                                  // o servidor ainda não tem backup pronto
  | { tipo: 'em-dia'; ultimo: ArquivoBackup }
  | { tipo: 'atrasada'; ultimo: ArquivoBackup; localMaisNovo: string | null }
  | { tipo: 'permissao'; ultimo: ArquivoBackup | null }     // o navegador precisa que a pasta seja liberada de novo
  | { tipo: 'pasta-sumiu' }                                 // a pasta foi apagada, renomeada ou está num disco desligado
  | { tipo: 'erro'; mensagem: string };

const BANCO = 'sisti-copia-local', LOJA = 'config', CHAVE = 'atual';
const NOME_LOCAL = /^sisti-[A-Za-z0-9._-]+\.dump$/;

export const suportado = () => typeof (window as any).showDirectoryPicker === 'function' && window.isSecureContext;

function abrir(): Promise<IDBDatabase> {
  return new Promise((ok, falha) => {
    const r = indexedDB.open(BANCO, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(LOJA);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => falha(r.error);
  });
}
async function idb<T>(modo: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await abrir();
  try {
    return await new Promise<T>((ok, falha) => {
      const req = f(db.transaction(LOJA, modo).objectStore(LOJA));
      req.onsuccess = () => ok(req.result as T);
      req.onerror = () => falha(req.error);
    });
  } finally { db.close(); }
}
export const lerConfig = () => idb<ConfigCopiaLocal | undefined>('readonly', s => s.get(CHAVE)).catch(() => undefined);
export const salvarConfig = (c: ConfigCopiaLocal) => idb('readwrite', s => s.put(c, CHAVE));
export const apagarConfig = () => idb('readwrite', s => s.delete(CHAVE));

/** Abre a janela do Windows para escolher a pasta (precisa de um clique do usuário). */
export async function escolherPasta(): Promise<any | null> {
  try { return await (window as any).showDirectoryPicker({ id: 'sisti-backup', mode: 'readwrite', startIn: 'documents' }); }
  catch (e: any) { if (e?.name === 'AbortError') return null; throw e; }
}

/** Situação da permissão da pasta. pedir=true só dentro de um clique (o navegador mostra "Permitir"). */
export async function permissao(pasta: any, pedir = false): Promise<'granted' | 'prompt' | 'denied'> {
  const opc = { mode: 'readwrite' };
  let p = await pasta.queryPermission(opc);
  if (p !== 'granted' && pedir) p = await pasta.requestPermission(opc);
  return p;
}

/** Backups sisti-*.dump já gravados na pasta local, do mais novo para o mais antigo (o nome começa pela data). */
async function backupsLocais(pasta: any): Promise<string[]> {
  const nomes: string[] = [];
  for await (const [nome, h] of pasta.entries()) if (h.kind === 'file' && NOME_LOCAL.test(nome)) nomes.push(nome);
  return nomes.sort().reverse();
}

export async function arquivosServidor(): Promise<ArquivoBackup[]> {
  return (await api<{ arquivos: ArquivoBackup[] }>('GET', '/api/backup/arquivos')).arquivos;
}

/** Compara o backup mais recente do servidor com a pasta local. Não pede permissão (pode rodar sem clique). */
export async function verificar(cfg?: ConfigCopiaLocal): Promise<SituacaoCopia> {
  cfg = cfg ?? await lerConfig();
  if (!cfg) return { tipo: 'sem-config' };
  let ultimo: ArquivoBackup | null = null;
  try { ultimo = (await arquivosServidor())[0] ?? null; }
  catch (e: any) {
    if (e instanceof SemConexao) return { tipo: 'erro', mensagem: 'Sem conexão com o servidor' };
    return { tipo: 'erro', mensagem: e.message };
  }
  try {
    if (await permissao(cfg.pasta) !== 'granted') return { tipo: 'permissao', ultimo };
    if (!ultimo) return { tipo: 'sem-backup' };
    const locais = await backupsLocais(cfg.pasta);
    // Em dia: o arquivo e o .sha256 que gravamos ao terminar a conferência estão na pasta
    if (locais.includes(ultimo.nome)) {
      try { await cfg.pasta.getFileHandle(ultimo.nome + '.sha256'); return { tipo: 'em-dia', ultimo }; } catch { /* incompleto */ }
    }
    return { tipo: 'atrasada', ultimo, localMaisNovo: locais[0] ?? null };
  } catch (e: any) {
    if (e?.name === 'NotFoundError' || e?.name === 'NotReadableError') return { tipo: 'pasta-sumiu' };
    return { tipo: 'erro', mensagem: e?.message || String(e) };
  }
}

/**
 * Baixa o backup para a pasta, conferindo o sha256 enquanto baixa. O navegador grava num arquivo temporário e só
 * coloca o arquivo no lugar ao fechar: se a conferência falhar ou a conexão cair, nada fica pela metade.
 * Depois apaga da pasta os backups mais antigos que os "manter" mais recentes.
 */
export async function copiar(cfg: ConfigCopiaLocal, arq: ArquivoBackup, progresso?: (feito: number, total: number) => void) {
  const r = await fetch(`/api/backup/arquivo/${encodeURIComponent(arq.nome)}?maquina=${encodeURIComponent(cfg.maquina)}`,
    { headers: sessao.token ? { Authorization: 'Bearer ' + sessao.token } : {} }).catch(() => { throw new SemConexao(); });
  if (!r.ok || !r.body) { const d = await r.json().catch(() => null); throw new ErroApi(r.status, d?.erro || `Erro ${r.status}`); }

  const fh = await cfg.pasta.getFileHandle(arq.nome, { create: true });
  const w = await fh.createWritable();
  const hash = new Sha256();
  let feito = 0;
  try {
    const leitor = r.body.getReader();
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      hash.update(value);
      await w.write(value);
      feito += value.length;
      progresso?.(feito, arq.tamanho);
    }
    const obtido = hash.hex();
    if (feito !== arq.tamanho || obtido !== arq.sha256) throw new Error('O arquivo baixado não confere com o do servidor (sha256). Tente de novo.');
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    // Arquivo novo que não chegou a ser gravado: tira a entrada vazia
    if (!(await backupsLocaisCompletos(cfg.pasta)).has(arq.nome)) await cfg.pasta.removeEntry(arq.nome).catch(() => {});
    throw e;
  }
  const sh = await (await cfg.pasta.getFileHandle(arq.nome + '.sha256', { create: true })).createWritable();
  await sh.write(`${arq.sha256}  ${arq.nome}\n`);
  await sh.close();

  // Limpeza: só backups do SisTI (sisti-*.dump e o .sha256 de cada um)
  const apagados: string[] = [];
  for (const nome of (await backupsLocais(cfg.pasta)).slice(Math.max(1, cfg.manter))) {
    await cfg.pasta.removeEntry(nome).catch(() => {});
    await cfg.pasta.removeEntry(nome + '.sha256').catch(() => {});
    apagados.push(nome);
  }
  await api('POST', '/api/backup/copia-local', { maquina: cfg.maquina, arquivo: arq.nome, pasta: cfg.pasta.name });
  return { apagados };
}
async function backupsLocaisCompletos(pasta: any) {
  const s = new Set<string>();
  for (const n of await backupsLocais(pasta)) { try { await pasta.getFileHandle(n + '.sha256'); s.add(n); } catch { /* sem conferência */ } }
  return s;
}

/** Data e hora do backup a partir do nome (sisti-AAAAMMDD-HHMM...). */
export function dataDoBackup(nome: string, modificado?: string) {
  const m = /^sisti-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(nome);
  if (m) return `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}`;
  return modificado ? new Date(modificado).toLocaleString('pt-BR') : nome;
}

// SHA-256 incremental (o crypto.subtle só calcula de uma vez, e um backup pode ter centenas de MB).
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);

export class Sha256 {
  private h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  private bloco = new Uint8Array(64);
  private usado = 0;
  private total = 0;
  private w = new Uint32Array(64);

  update(dados: Uint8Array) {
    let i = 0;
    this.total += dados.length;
    if (this.usado) {
      const n = Math.min(64 - this.usado, dados.length);
      this.bloco.set(dados.subarray(0, n), this.usado); this.usado += n; i = n;
      if (this.usado < 64) return this;
      this.processar(this.bloco, 0); this.usado = 0;
    }
    for (; i + 64 <= dados.length; i += 64) this.processar(dados, i);
    if (i < dados.length) { this.bloco.set(dados.subarray(i), 0); this.usado = dados.length - i; }
    return this;
  }

  hex() {
    const bits = this.total * 8;
    const fim = new Uint8Array(this.usado < 56 ? 64 : 128);
    fim.set(this.bloco.subarray(0, this.usado));
    fim[this.usado] = 0x80;
    const v = new DataView(fim.buffer);
    v.setUint32(fim.length - 8, Math.floor(bits / 0x100000000));
    v.setUint32(fim.length - 4, bits >>> 0);
    for (let i = 0; i < fim.length; i += 64) this.processar(fim, i);
    return Array.from(this.h, x => x.toString(16).padStart(8, '0')).join('');
  }

  private processar(d: Uint8Array, o: number) {
    const w = this.w, h = this.h;
    for (let t = 0; t < 16; t++) w[t] = (d[o + 4 * t] << 24) | (d[o + 4 * t + 1] << 16) | (d[o + 4 * t + 2] << 8) | d[o + 4 * t + 3];
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15], b = w[t - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let a = h[0], b = h[1], c = h[2], e = h[4], f = h[5], g = h[6], hh = h[7], dd = h[3];
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (dd + t1) | 0; dd = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += dd; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
}
