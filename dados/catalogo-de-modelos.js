#!/usr/bin/env node
'use strict';

/**
 * Gera dados/modelos-gguf.json — o catálogo de modelos do motor próprio (03/12, Davi: "melhorarmos a lista dos modelos de
 * IA que podemos baixar"). Para cada modelo da lista abaixo, pergunta ao Hugging Face o tamanho e o SHA-256 de cada arquivo
 * (o .gguf e, nos que enxergam, o da visão): o AuGPT confere os dois antes de usar. Rodar de novo atualiza o catálogo.
 *
 *   node dados/catalogo-de-modelos.js
 *
 * Os ids seguem os nomes do Ollama quando o modelo é o mesmo (qwen3.5:9b, gemma4:26b-a4b-it-qat): quem já tem o modelo
 * pelo Ollama vê "já instalado", e os Ajustes que citam o nome continuam valendo. As notas são das réguas do AuGPT.
 */

const fs = require('fs');
const path = require('path');

// os parâmetros de amostragem que o Ollama traz junto (lidos dos modelos dele): sem eles o llama-server usa os seus
const QWEN = { temperature: 1, top_k: 20, top_p: 0.95, presence_penalty: 1.5 };
const GEMMA = { temperature: 1, top_k: 64, top_p: 0.95 };

const LISTA = [
  { id: 'qwen3.5:27b', parametros: QWEN, nome: 'Qwen 3.5 27B', grupo: 'conversa', repo: 'unsloth/Qwen3.5-27B-MTP-GGUF', arquivo: 'Qwen3.5-27B-Q4_K_M.gguf', visao: 'mmproj-F16.gguf', placaGB: 20, recursos: ['vê imagens', 'pensa antes de responder'], resumo: 'Para placas de 20 GB ou mais: o maior da família, mais cuidadoso que o 9B, porém mais lento.' },
  { id: 'qwen3.5:9b', parametros: QWEN, nome: 'Qwen 3.5 9B', grupo: 'conversa', repo: 'unsloth/Qwen3.5-9B-MTP-GGUF', arquivo: 'Qwen3.5-9B-Q4_K_M.gguf', visao: 'mmproj-F16.gguf', placaGB: 8, recursos: ['vê imagens', 'pensa antes de responder'], resumo: 'O modelo em que o AuGPT foi ajustado e medido: a melhor nota nas réguas de pesquisa para placas de 8 a 12 GB.' },
  { id: 'qwen3.5:9b-q8_0', parametros: QWEN, nome: 'Qwen 3.5 9B · Q8', grupo: 'conversa', repo: 'unsloth/Qwen3.5-9B-MTP-GGUF', arquivo: 'Qwen3.5-9B-Q8_0.gguf', visao: 'mmproj-F16.gguf', placaGB: 12, recursos: ['vê imagens', 'pensa antes de responder'], resumo: 'O mesmo 9B com mais precisão (8 bits): respostas um pouco mais fiéis, para placas de 12 GB ou mais.' },
  { id: 'qwen3.5:4b', parametros: QWEN, nome: 'Qwen 3.5 4B', grupo: 'conversa', repo: 'unsloth/Qwen3.5-4B-MTP-GGUF', arquivo: 'Qwen3.5-4B-Q4_K_M.gguf', visao: 'mmproj-F16.gguf', placaGB: 4.5, recursos: ['vê imagens', 'pensa antes de responder'], resumo: 'Para placas de 4,5 a 8 GB: cabe inteiro e responde rápido (188 tokens/s numa RTX 5070 Ti).' },
  { id: 'qwen3.5:2b', parametros: QWEN, nome: 'Qwen 3.5 2B', grupo: 'conversa', repo: 'unsloth/Qwen3.5-2B-MTP-GGUF', arquivo: 'Qwen3.5-2B-Q4_K_M.gguf', visao: 'mmproj-F16.gguf', placaGB: 3, recursos: ['vê imagens'], resumo: 'Para placas de 3 a 4,5 GB ou só o processador com 8 GB de RAM: nos testes teve a nota do 4B na metade do tempo.' },
  { id: 'qwen3.5:0.8b', parametros: QWEN, nome: 'Qwen 3.5 0.8B', grupo: 'conversa', repo: 'unsloth/Qwen3.5-0.8B-MTP-GGUF', arquivo: 'Qwen3.5-0.8B-Q4_K_M.gguf', visao: 'mmproj-F16.gguf', placaGB: 0, recursos: ['vê imagens'], resumo: 'O menor: roda em qualquer computador, só com o processador. Qualidade baixa — para PCs muito fracos.' },
  { id: 'gemma4:e4b-it-qat', parametros: GEMMA, nome: 'Gemma 4 E4B', grupo: 'conversa', repo: 'google/gemma-4-E4B-it-qat-q4_0-gguf', arquivo: 'gemma-4-E4B_q4_0-it.gguf', visao: 'gemma-4-E4B-it-mmproj.gguf', rascunho: { repo: 'mradermacher/gemma-4-E4B-it-qat-q4_0-unquantized-assistant-GGUF', arquivo: 'gemma-4-E4B-it-qat-q4_0-unquantized-assistant.Q4_K_M.gguf' }, placaGB: 6, recursos: ['vê imagens'], resumo: 'O pequeno do Google: rápido (162 tokens/s) e bom com imagens, para placas de 6 a 8 GB.' },
  // 16/12 (Davi: "as linhas gemma 4 do E2B ao 12B QAT com drafter MTP"): o 12B com o acelerador — na RTX 5070 Ti, 97 → 176
  // tokens/s (63% dos rascunhos aceitos); o E4B 184 → 264, o E2B 296 → 342
  { id: 'gemma4:12b-it-qat', parametros: GEMMA, nome: 'Gemma 4 12B', grupo: 'conversa', repo: 'google/gemma-4-12B-it-qat-q4_0-gguf', arquivo: 'gemma-4-12b-it-qat-q4_0.gguf', visao: 'mmproj-gemma-4-12b-it-qat-q4_0.gguf', rascunho: { repo: 'Janvitos/gemma-4-12B-it-qat-assistant-MTP-Q8_0-GGUF', arquivo: 'gemma-4-12B-it-qat-assistant-MTP-Q8_0.gguf' }, placaGB: 10, recursos: ['vê imagens'], resumo: 'O modelo em que o AuGPT é medido hoje, para placas de 10 a 16 GB: o melhor equilíbrio entre qualidade e velocidade (176 tokens/s com o acelerador numa RTX 5070 Ti).' },
  { id: 'gemma4:26b-a4b-it-qat', parametros: GEMMA, nome: 'Gemma 4 26B', grupo: 'conversa', repo: 'google/gemma-4-26B-A4B-it-qat-q4_0-gguf', arquivo: 'gemma-4-26B_q4_0-it.gguf', visao: 'gemma-4-26B-it-mmproj.gguf', rascunho: { repo: 'mradermacher/gemma-4-26B-A4B-it-qat-q4_0-unquantized-assistant-GGUF', arquivo: 'gemma-4-26B-A4B-it-qat-q4_0-unquantized-assistant.Q4_K_M.gguf' }, placaGB: 15, recursos: ['vê imagens'], resumo: 'Para placas de 16 GB: escreve mais rápido e com mais fluidez, com nota quase igual à do 9B; acertou 11 de 15 peças 3D.' },
  { id: 'gpt-oss:20b', parametros: { temperature: 1 }, nome: 'gpt-oss 20B', grupo: 'conversa', repo: 'ggml-org/gpt-oss-20b-GGUF', arquivo: 'gpt-oss-20b-MXFP4.gguf', placaGB: 14, recursos: ['pensa antes de responder'], resumo: 'O mais rápido para placas de 16 GB (176 tokens/s), mas erra mais fatos que o 9B nos testes. Não vê imagens.' },
  { id: 'qwen3.8:27b', parametros: QWEN, nome: 'Qwen3.8 27B', grupo: 'especialista', repo: 'unsloth/Qwen3.8-27B-GGUF', arquivo: 'Qwen3.8-27B-UD-Q3_K_XL.gguf', visao: 'mmproj-F16.gguf', placaGB: 15, recursos: ['vê imagens', 'pensa antes de responder'], resumo: 'O especialista de peças 3D: acertou 14 de 15 peças nos testes (o 9B, 5). Lento para conversar (~46 tokens/s); o AuGPT usa só nas peças.' },
  // 09/12: a voz (Jarvis/Pipo) no processador, sem a visão (a voz não vê imagens). Na régua do modelo leve
  // (avaliacao/modelos-leves): 33/39 contra 32/39 do Qwen 3.5 4B, com metade da RAM (2,2 × 4,2 GB) e 1,0 × 1,9 s por fala
  { id: 'gemma4:e2b-it-qat', parametros: GEMMA, nome: 'Gemma 4 E2B', grupo: 'apoio', repo: 'google/gemma-4-E2B-it-qat-q4_0-gguf', arquivo: 'gemma-4-E2B_q4_0-it.gguf', rascunho: { repo: 'amaranus/Gemma-4-E2B-it-qat-assistant-MTP-Q8_0-GGUF', arquivo: 'gemma-4-E2B-it-qat-assistant-MTP-Q8_0.gguf' }, placaGB: 0, recursos: [], resumo: 'A voz do AuGPT: conversa com você enquanto o modelo principal pesquisa, só no processador (~2 GB de RAM, ~1 s por fala).' },
  { id: 'embeddinggemma:300m', parametros: {}, nome: 'EmbeddingGemma', grupo: 'apoio', repo: 'ggml-org/embeddinggemma-300M-GGUF', arquivo: 'embeddinggemma-300M-Q8_0.gguf', placaGB: 0, recursos: [], resumo: 'Escolhe os trechos das páginas lidas: o trecho certo em 29 de 31 perguntas nos testes (o Nomic, 19). Obrigatório para pesquisar bem.' },
  { id: 'nomic-embed-text', parametros: {}, nome: 'Nomic Embed Text', grupo: 'apoio', repo: 'nomic-ai/nomic-embed-text-v1.5-GGUF', arquivo: 'nomic-embed-text-v1.5.f16.gguf', placaGB: 0, recursos: [], resumo: 'A memória entre conversas e a busca nos seus arquivos.' },
];

async function arquivoDoHf(repo, nome) {
  const lista = await fetch(`https://huggingface.co/api/models/${repo}/tree/main?recursive=1`, { headers: { 'User-Agent': 'AuGPT' } }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`${repo}: HTTP ${r.status}`))));
  const f = lista.find((x) => x.path === nome);
  if (!f?.lfs?.oid) throw new Error(`${repo}: não achei ${nome}`);
  return { arquivo: path.basename(nome), url: `https://huggingface.co/${repo}/resolve/main/${nome}`, bytes: f.size, sha256: f.lfs.oid };
}

async function gerar() {
  const modelos = [];
  for (const m of LISTA) {
    const { visao, rascunho, arquivo, repo, ...resto } = m;
    const arquivos = [await arquivoDoHf(repo, arquivo)];
    if (visao) arquivos.push({ ...(await arquivoDoHf(repo, visao)), arquivo: `${m.id.replace(/[:/]/g, '-')}-visao.gguf`, visao: true });
    // o acelerador (07/12): o drafter MTP do Gemma 4, de outro repositório, baixado junto
    if (rascunho) arquivos.push({ ...(await arquivoDoHf(rascunho.repo, rascunho.arquivo)), arquivo: `${m.id.replace(/[:/]/g, '-')}-acelerador.gguf`, rascunho: true });
    const bytes = arquivos.reduce((s, a) => s + a.bytes, 0);
    modelos.push({ ...resto, fonte: `https://huggingface.co/${repo}`, bytes, arquivos });
    console.log(`${m.id.padEnd(24)} ${(bytes / 1e9).toFixed(2)} GB  ${arquivos.map((a) => a.sha256.slice(0, 10)).join(' ')}`);
  }
  const saida = path.join(__dirname, 'modelos-gguf.json');
  fs.writeFileSync(saida, `${JSON.stringify({ gerado: new Date().toISOString().slice(0, 10), modelos }, null, 2)}\n`);
  console.log(`\n${modelos.length} modelos em ${saida}`);
}

// só quando rodado direto
if (require.main === module) {
  gerar().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
