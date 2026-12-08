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
const { PROGRAMA, VERSAO } = require('../reranker');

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

/*
 * A versão CUDA do llama.cpp para placas NVIDIA (08/12, Davi: "Sim, use CUDA"). Medido na RTX 5070 Ti, num pedido como
 * os da pesquisa (12–15 mil tokens de material, contexto 16384): a leitura do material foi 30–38% mais rápida que na
 * Vulkan (gemma4:12b 3.132 → 4.082 tok/s, qwen3.5:9b 4.489 → 6.082, gpt-oss 6.570 → 9.051), a escrita do gemma 71 → 89
 * tok/s e o modelo liga 1–2 s antes; ~200 MB a mais de VRAM. Na Vulkan o servidor desliga a Flash Attention sozinho.
 * CUDA 13.5: a série RTX 50 precisa de 12.8 ou mais nova. Mesma versão fixa do reranker, conferida pelo SHA-256.
 */
const PROGRAMA_CUDA = [
  { nome: `llama-${VERSAO}-bin-win-cuda-13.5-x64.zip`, url: `https://github.com/ggml-org/llama.cpp/releases/download/${VERSAO}/llama-${VERSAO}-bin-win-cuda-13.5-x64.zip`, bytes: 178124493, sha256: '31013c2a0d7ed93489862613a08f34658861996741b310ee3fa9e27ec139642b', rotulo: 'o programa (llama.cpp CUDA)' },
  { nome: 'cudart-llama-bin-win-cuda-13.5-x64.zip', url: `https://github.com/ggml-org/llama.cpp/releases/download/${VERSAO}/cudart-llama-bin-win-cuda-13.5-x64.zip`, bytes: 426314199, sha256: 'c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba', rotulo: 'as bibliotecas da NVIDIA' },
];

/** O llama-server em `exe` vê a placa pela CUDA? (driver antigo demais ou sem NVIDIA: não) */
function vePelaCuda(exe, { executar = require('child_process').execFileSync } = {}) {
  try {
    return /CUDA0/.test(String(executar(exe, ['--list-devices'], { cwd: path.dirname(exe), timeout: 30000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })));
  } catch (err) {
    return /CUDA0/.test(String(err?.stdout || ''));
  }
}

/** A versão CUDA em `dir`/bin; só fica instalada se o servidor enxergar a placa por ela. */
async function instalarCuda(dir, { buscar = (...a) => fetch(...a), emitir = () => {}, extrairZip = (b, d) => require('../searxng-runtime').extrairZipPara(b, d), conferir = vePelaCuda } = {}) {
  const bin = path.join(dir, 'bin');
  const exe = path.join(bin, 'llama-server.exe');
  if (fs.existsSync(exe)) return exe;
  if (process.platform !== 'win32') throw new Error('por enquanto a versão CUDA é instalada só no Windows');
  fs.mkdirSync(dir, { recursive: true });
  const novo = `${bin}.novo`;
  fs.rmSync(novo, { recursive: true, force: true });
  for (const p of PROGRAMA_CUDA) {
    const zip = path.join(dir, p.nome);
    await baixarConferindo(p.url, zip, { sha256: p.sha256, buscar, emitir, rotulo: p.rotulo, total: p.bytes });
    emitir({ texto: 'Extraindo…' });
    extrairZip(fs.readFileSync(zip), novo);
    fs.rmSync(zip, { force: true });
  }
  if (!fs.existsSync(path.join(novo, 'llama-server.exe'))) throw new Error('o pacote baixado não tem o llama-server');
  if (!conferir(path.join(novo, 'llama-server.exe'))) {
    fs.rmSync(novo, { recursive: true, force: true });
    throw new Error('o llama.cpp CUDA não enxergou a placa (o driver da NVIDIA pode estar antigo) — continua a versão Vulkan');
  }
  fs.renameSync(novo, bin);
  return exe;
}

/** O servidor em uso é o CUDA? (a biblioteca da CUDA ao lado dele) */
const ehCuda = (exe) => Boolean(exe) && fs.existsSync(path.join(path.dirname(exe), 'ggml-cuda.dll'));

module.exports = { catalogo, baixados, baixar, remover, instalarPrograma, instalarCuda, vePelaCuda, ehCuda, PROGRAMA_CUDA, pastaDoModelo };
