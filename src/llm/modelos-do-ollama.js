'use strict';

/**
 * Os modelos que o Ollama já baixou, lidos direto da pasta dele (03/12, Davi: "os modelos de IA instalados usando o
 * llama.cpp, sem depender do Ollama rodando em segundo plano" — e reaproveitando o que já foi baixado). O Ollama guarda
 * cada modelo como um manifesto (manifests/<registro>/<dono>/<nome>/<tag>) apontando para arquivos em blobs/sha256-…:
 * o `.gguf` do modelo (application/vnd.ollama.image.model) e, nos que enxergam, o da visão (…image.projector).
 *
 * Medido em 03/12 com o llama-server b12340: os de `runner: llamacpp` (ou sem runner, os mais antigos) abrem no
 * llama.cpp comum, com visão; os de `runner: ggml` são do motor próprio do Ollama (embeddinggemma, glm-4.7-flash) e não
 * abrem — ficam de fora, e o catálogo traz o .gguf oficial deles.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

/** A pasta dos modelos do Ollama: OLLAMA_MODELS, a escolhida nos Ajustes, ou a padrão (~/.ollama/models). */
function pastaDoOllama({ config = {}, env = process.env } = {}) {
  const candidatas = [config.pastaModelosOllama, env.OLLAMA_MODELS, path.join(os.homedir(), '.ollama', 'models')].filter(Boolean);
  return candidatas.find((p) => fs.existsSync(path.join(p, 'blobs'))) || null;
}

// o nome como o Ollama mostra: "qwen3.5:9b" (biblioteca), "huggingface.co/dono/repo:tag" (Hugging Face)
function nomeDoManifesto(partes) {
  const tag = partes[partes.length - 1];
  const resto = partes.slice(0, -1);
  // o formato novo (manifests-v2) guarda a biblioteca como ollama.com/library/<nome>: o mesmo modelo, o mesmo nome
  if ((resto[0] === 'registry.ollama.ai' || resto[0] === 'ollama.com') && resto[1] === 'library') return `${resto.slice(2).join('/')}:${tag}`;
  if (resto[0] === 'registry.ollama.ai') return `${resto.slice(1).join('/')}:${tag}`;
  return `${resto.join('/')}:${tag}`;
}

function arquivosEm(dir) {
  const saida = [];
  const andar = (d, partes) => {
    let itens = [];
    try {
      itens = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of itens) {
      if (it.isDirectory()) andar(path.join(d, it.name), [...partes, it.name]);
      else saida.push({ arquivo: path.join(d, it.name), partes: [...partes, it.name] });
    }
  };
  andar(dir, []);
  return saida;
}

/**
 * Os modelos do Ollama: [{ nome, arquivo, mmproj, tamanho, compativel, runner }]. `compativel` = abre no llama.cpp
 * comum (runner llamacpp ou sem runner). Manifesto ilegível ou sem o arquivo do modelo fica de fora.
 */
function modelosDoOllama(pasta) {
  if (!pasta) return [];
  const blob = (digest) => path.join(pasta, 'blobs', String(digest).replace(':', '-'));
  const vistos = new Map();
  for (const base of ['manifests', 'manifests-v2']) {
    for (const { arquivo, partes } of arquivosEm(path.join(pasta, base))) {
      let m;
      try {
        m = JSON.parse(fs.readFileSync(arquivo, 'utf8'));
      } catch {
        continue;
      }
      const camadas = Array.isArray(m.layers) ? m.layers : [];
      const modelo = camadas.find((l) => /image\.model$/.test(l.mediaType));
      if (!modelo || !fs.existsSync(blob(modelo.digest))) continue;
      const visao = camadas.find((l) => /image\.projector$/.test(l.mediaType));
      const nome = nomeDoManifesto(partes).replace(/:latest$/, '');
      if (vistos.has(nome)) continue;
      const runner = m.runner || '';
      // os parâmetros do Ollama (num_gpu 0 nas cópias "-cpu" do Tev1, num_ctx…), para o llama-server fazer igual
      let parametros = {};
      const params = camadas.find((l) => /image.params$/.test(l.mediaType));
      try {
        if (params) parametros = JSON.parse(fs.readFileSync(blob(params.digest), 'utf8')) || {};
      } catch {
        parametros = {};
      }
      vistos.set(nome, {
        nome,
        arquivo: blob(modelo.digest),
        mmproj: visao && fs.existsSync(blob(visao.digest)) ? blob(visao.digest) : '',
        tamanho: Number(modelo.size) || 0,
        runner,
        parametros,
        compativel: runner === '' || runner === 'llamacpp',
      });
    }
  }
  return [...vistos.values()].sort((a, b) => a.nome.localeCompare(b.nome));
}

module.exports = { pastaDoOllama, modelosDoOllama, nomeDoManifesto };
