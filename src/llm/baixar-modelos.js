'use strict';

/**
 * Os modelos do motor próprio (03/12): o catálogo (dados/modelos-gguf.json, gerado por dados/catalogo-de-modelos.js),
 * o download para a pasta que a pessoa escolheu (cada arquivo conferido pelo SHA-256 antes de valer) e o programa llama.cpp.
 *
 * Não há lista guardada do que foi baixado: um modelo está instalado quando os arquivos dele estão em
 * <pasta>/<id>/ com o tamanho do catálogo (o .parcial de um download pela metade não conta).
 */

const fs = require('fs');
const path = require('path');
const { baixarConferindo } = require('../gerador-de-imagens');
const { PROGRAMA } = require('../reranker');

const catalogo = () => require('../../dados/modelos-gguf.json').modelos;
const pastaDoModelo = (pasta, id) => path.join(pasta, id.replace(/[:/]/g, '-'));
const pronto = (arq, bytes) => {
  try {
    return fs.statSync(arq).size === bytes;
  } catch {
    return false;
  }
};

/** Os modelos do catálogo já baixados em `pasta`, no formato que o motor importa (src/llm/llamacpp.js, definirMotor). */
function baixados(pasta) {
  if (!pasta) return [];
  return catalogo()
    .filter((m) => m.arquivos.every((a) => pronto(path.join(pastaDoModelo(pasta, m.id), a.arquivo), a.bytes)))
    .map((m) => {
      const dir = pastaDoModelo(pasta, m.id);
      const visao = m.arquivos.find((a) => a.visao);
      const rascunho = m.arquivos.find((a) => a.rascunho); // o drafter do Gemma 4 (07/12): vem junto no download
      return { nome: m.id, arquivo: path.join(dir, m.arquivos.find((a) => !a.visao && !a.rascunho).arquivo), mmproj: visao ? path.join(dir, visao.arquivo) : '', rascunho: rascunho ? path.join(dir, rascunho.arquivo) : '', parametros: m.parametros || {}, origem: 'catalogo' };
    });
}

/** Baixa o que falta do modelo `id` (os arquivos já completos ficam). */
async function baixar(id, pasta, { buscar = (...a) => fetch(...a), emitir = () => {} } = {}) {
  const m = catalogo().find((x) => x.id === id);
  if (!m) throw new Error(`o modelo "${id}" não está no catálogo`);
  if (!pasta) throw new Error('escolha antes a pasta dos modelos');
  const dir = pastaDoModelo(pasta, id);
  fs.mkdirSync(dir, { recursive: true });
  for (const a of m.arquivos) {
    const destino = path.join(dir, a.arquivo);
    if (pronto(destino, a.bytes)) continue;
    await baixarConferindo(a.url, destino, { sha256: a.sha256, buscar, emitir, rotulo: a.visao ? `a visão do ${m.nome}` : a.rascunho ? `o acelerador do ${m.nome}` : `o ${m.nome}`, total: a.bytes });
  }
  return baixados(pasta).find((x) => x.nome === id);
}

function remover(id, pasta) {
  if (!catalogo().some((x) => x.id === id) || !pasta) return false;
  fs.rmSync(pastaDoModelo(pasta, id), { recursive: true, force: true });
  return true;
}

/** O llama.cpp (a mesma versão fixa do reranker, conferida pelo SHA-256) em `dir`/bin. */
async function instalarPrograma(dir, { buscar = (...a) => fetch(...a), emitir = () => {}, extrairZip = (b, d) => require('../searxng-runtime').extrairZipPara(b, d) } = {}) {
  const bin = path.join(dir, 'bin');
  const exe = path.join(bin, 'llama-server.exe');
  if (fs.existsSync(exe)) return exe;
  if (process.platform !== 'win32') throw new Error('por enquanto o motor próprio é instalado só no Windows');
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, PROGRAMA.nome);
  await baixarConferindo(PROGRAMA.url, zip, { sha256: PROGRAMA.sha256, buscar, emitir, rotulo: 'o programa (llama.cpp)', total: PROGRAMA.bytes });
  emitir({ texto: 'Extraindo…' });
  const novo = `${bin}.novo`;
  fs.rmSync(novo, { recursive: true, force: true });
  extrairZip(fs.readFileSync(zip), novo);
  fs.rmSync(zip, { force: true });
  if (!fs.existsSync(path.join(novo, 'llama-server.exe'))) throw new Error('o pacote baixado não tem o llama-server');
  fs.renameSync(novo, bin);
  return exe;
}

module.exports = { catalogo, baixados, baixar, remover, instalarPrograma, pastaDoModelo };
