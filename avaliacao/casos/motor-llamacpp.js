'use strict';

/**
 * O motor próprio (03/12, Davi: "os modelos de IA instalados usando o llama.cpp, sem depender do Ollama rodando em
 * segundo plano"): os modelos que o Ollama baixou lidos da pasta dele (src/llm/modelos-do-ollama.js) e rodados pelo
 * llama-server (src/llm/llamacpp.js); src/llm/ollama.js não precisa do Ollama no ar. Medido no app de verdade, com o
 * endereço do Ollama apontando para lugar nenhum: conversa, pesquisa e peça 3D (o especialista Qwen3.8) — e o Ollama
 * sem nada carregado.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const llamacpp = require('../../src/llm/llamacpp');
const ollama = require('../../src/llm/ollama');
const { modelosDoOllama, nomeDoManifesto } = require('../../src/llm/modelos-do-ollama');

/** Uma pasta de modelos do Ollama de mentira: o manifesto, o .gguf, a visão e os parâmetros nos blobs. */
function pastaDoOllama() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-ollama-'));
  const blob = (nome, conteudo) => {
    fs.mkdirSync(path.join(dir, 'blobs'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'blobs', `sha256-${nome}`), conteudo);
    return `sha256:${nome}`;
  };
  const manifesto = (partes, m) => {
    const f = path.join(dir, ...partes);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(m));
  };
  const camada = (tipo, digest) => ({ mediaType: `application/vnd.ollama.image.${tipo}`, digest, size: 10 });
  manifesto(['manifests', 'registry.ollama.ai', 'library', 'qwen3.5', '9b'], { runner: 'llamacpp', layers: [camada('projector', blob('aa', 'v')), camada('model', blob('bb', 'm')), camada('params', blob('cc', JSON.stringify({ top_k: 20, temperature: 1 })))] });
  // o formato novo repete a biblioteca como ollama.com/library: o mesmo modelo, o mesmo nome
  manifesto(['manifests-v2', 'ollama.com', 'library', 'qwen3.5', '9b'], { runner: 'llamacpp', layers: [camada('model', blob('bb', 'm'))] });
  manifesto(['manifests-v2', 'ollama.com', 'library', 'tev1-cpu', 'latest'], { runner: 'llamacpp', layers: [camada('model', blob('dd', 'm')), camada('params', blob('ee', JSON.stringify({ num_gpu: 0, num_ctx: 2050 })))] });
  manifesto(['manifests', 'registry.ollama.ai', 'library', 'embeddinggemma', '300m'], { runner: 'ggml', layers: [camada('model', blob('ff', 'm'))] });
  manifesto(['manifests', 'registry.ollama.ai', 'library', 'nomic-embed-text', 'latest'], { layers: [camada('model', blob('gg', 'm'))] });
  manifesto(['manifests', 'registry.ollama.ai', 'library', 'sem-blob', 'latest'], { layers: [camada('model', 'sha256:naoexiste')] });
  return dir;
}

function falso({ respostas = [] } = {}) {
  const iniciados = [];
  const pedidos = [];
  const fila = [...respostas];
  llamacpp._paraTestes({
    iniciar: (exe, args) => {
      const p = new EventEmitter();
      Object.assign(p, { stderr: new EventEmitter(), exitCode: null, kill: () => (p.morto = true) });
      iniciados.push({ exe, args, p });
      return p;
    },
    fetch: async (url, init = {}) => {
      if (url.endsWith('/health')) return { ok: true };
      if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
      const corpo = JSON.parse(init.body || '{}');
      pedidos.push({ url, corpo });
      if (url.endsWith('/v1/embeddings')) return new Response(JSON.stringify({ data: corpo.input.map((_, i) => ({ index: corpo.input.length - 1 - i, embedding: [corpo.input.length - 1 - i] })).reverse() }));
      const r = fila.shift() || { choices: [{ message: { content: 'ok' } }] };
      if (corpo.stream) return new Response(r.sse.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200 });
      return new Response(JSON.stringify(r), { status: 200 });
    },
  });
  return { iniciados, pedidos };
}

module.exports = [
  {
    nome: 'motor: a pasta do Ollama vira a lista de modelos — o nome de sempre (ollama.com/library repetido fica um só), o .gguf, a visão e os parâmetros; runner "ggml" (o motor próprio do Ollama) não é compatível; manifesto sem o arquivo fica de fora',
    tipo: 'unidade',
    executar() {
      const lista = modelosDoOllama(pastaDoOllama());
      const por = Object.fromEntries(lista.map((m) => [m.nome, m]));
      return [
        lista.map((m) => m.nome).join() === 'embeddinggemma:300m,nomic-embed-text,qwen3.5:9b,tev1-cpu' || lista.map((m) => m.nome).join(),
        por['qwen3.5:9b'].compativel && /sha256-bb$/.test(por['qwen3.5:9b'].arquivo) && /sha256-aa$/.test(por['qwen3.5:9b'].mmproj) && por['qwen3.5:9b'].parametros.top_k === 20 || JSON.stringify(por['qwen3.5:9b']),
        por['embeddinggemma:300m'].compativel === false && por['nomic-embed-text'].compativel === true || 'compatíveis',
        por['tev1-cpu'].parametros.num_gpu === 0 || 'parâmetros da cópia na CPU',
        nomeDoManifesto(['huggingface.co', 'mradermacher', 'Qwen3.8-27B-GGUF', 'Q3_K_M']) === 'huggingface.co/mradermacher/Qwen3.8-27B-GGUF:Q3_K_M' || 'nome do Hugging Face',
      ];
    },
  },
  {
    nome: 'motor: sem o Ollama no ar — versão, lista e ligados pelo llama.cpp; o modelo grande liga com --fit (placa e RAM sozinho), margem de 256 MB e a visão na RAM; embedding com --embedding e lote grande, ao lado do grande; a cópia na CPU com -ngl 0; o decisor do Tev1 dá erro (vale a regra do código); modelo que não existe dá 404',
    tipo: 'unidade',
    async executar() {
      const dir = pastaDoOllama();
      const exe = path.join(dir, 'llama-server.exe');
      fs.writeFileSync(exe, '');
      const { iniciados, pedidos } = falso();
      llamacpp.definirMotor({ ativo: true, exe, importados: modelosDoOllama(dir).filter((m) => m.compativel), numCtx: 16384 });
      try {
        const H = 'http://127.0.0.1:1';
        const versao = await ollama.health(H);
        const lista = (await ollama.listModels(H)).map((m) => m.name);
        await ollama.chat({ host: H, model: 'qwen3.5:9b', messages: [{ role: 'user', content: 'oi' }], pensar: false, numPredict: 50 });
        const vetores = await ollama.embed({ host: H, model: 'nomic-embed-text', input: ['a', 'b', 'c'] });
        await ollama.criarVariante(H, 'tev1-copia-cpu', 'tev1-cpu', { num_gpu: 0 });
        await ollama.chat({ host: H, model: 'tev1-copia-cpu', messages: [{ role: 'user', content: 'oi' }], numPredict: 5 });
        const ligados = (await ollama.psModels(H)).map((m) => `${m.name}:${m.sizeVram > 0 ? 'placa' : 'cpu'}`);
        let decisor = '';
        await ollama.decidir({ host: H, model: 'tev1-cpu', state: 'x', questions: {} }).catch((e) => (decisor = e.message));
        let inexistente = '';
        await ollama.chat({ host: H, model: 'nao-existe', messages: [{ role: 'user', content: 'oi' }] }).catch((e) => (inexistente = e.message));
        const args = (n) => iniciados.find((i) => i.args.includes(path.join(dir, 'blobs', `sha256-${n}`)))?.args.join(' ') || '';
        const pedidoChat = pedidos.find((p) => p.url.endsWith('/v1/chat/completions')).corpo;
        return [
          versao.online === true && /llama\.cpp/.test(versao.version) || JSON.stringify(versao),
          ['qwen3.5:9b', 'nomic-embed-text', 'tev1-cpu'].every((n) => lista.includes(n)) && !lista.includes('embeddinggemma:300m') || lista.join(),
          /--fit on --fit-target 256 --load-mode dio --no-mmproj-offload -c 16384 --jinja/.test(args('bb')) && /--mmproj/.test(args('bb')) || args('bb'),
          /--embedding -c 8192 -b 4096 -ub 4096/.test(args('gg')) || args('gg'),
          // o contexto: o maior entre o do modelo (2050 no Tev1) e o que o pedido pede
          / -ngl 0 /.test(` ${args('dd')} `) && Number(/-c (\d+)/.exec(args('dd'))?.[1]) >= 2050 || args('dd'),
          vetores.map((v) => v[0]).join() === '0,1,2' || `a ordem dos vetores: ${JSON.stringify(vetores)}`,
          pedidoChat.chat_template_kwargs.enable_thinking === false && pedidoChat.top_k === 20 && pedidoChat.temperature === 0.4 || JSON.stringify(pedidoChat).slice(0, 300),
          ligados.includes('qwen3.5:9b:placa') && ligados.includes('nomic-embed-text:placa') && ligados.includes('tev1-copia-cpu:cpu') || ligados.join(),
          /decisor do Tev1 só existe no Ollama/.test(decisor) || decisor,
          /não está instalado/.test(inexistente) || inexistente,
        ];
      } finally {
        llamacpp.pararTodos();
        llamacpp.definirMotor({ ativo: false });
      }
    },
  },
  {
    nome: 'motor: no streaming, o que o modelo pensa vira "thinking" (a tela mostra "pensando…") e as chamadas de ferramenta que chegam em pedaços viram uma só; "pensar" ligado e o esforço do gpt-oss passam ao modelo',
    tipo: 'unidade',
    async executar() {
      const dir = pastaDoOllama();
      const exe = path.join(dir, 'llama-server.exe');
      fs.writeFileSync(exe, '');
      const sse = [
        { choices: [{ delta: { reasoning_content: 'hmm ' } }] },
        { choices: [{ delta: { content: 'Olá' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'buscar', arguments: '{"q":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"mouse"}' } }] }, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } },
      ];
      const { pedidos } = falso({ respostas: [{ sse }] });
      llamacpp.definirMotor({ ativo: true, exe, importados: modelosDoOllama(dir).filter((m) => m.compativel), numCtx: 16384 });
      try {
        const m = llamacpp.doLlamaCpp('qwen3.5:9b');
        const r = await llamacpp.responderComoOllama(m, '/api/chat', { model: 'qwen3.5:9b', stream: true, think: true, messages: [{ role: 'user', content: 'oi' }] }, {});
        const linhas = (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
        const gptoss = llamacpp.pedidoOpenAI({ ...m, gerenciado: true }, { think: 'medium', messages: [] });
        return [
          linhas[0].message.thinking === 'hmm ' && linhas[1].message.content === 'Olá' || JSON.stringify(linhas.slice(0, 2)),
          JSON.stringify(linhas.find((l) => l.message?.tool_calls)?.message.tool_calls) === JSON.stringify([{ function: { name: 'buscar', arguments: { q: 'mouse' } } }]) || JSON.stringify(linhas),
          linhas[linhas.length - 1].done === true && linhas[linhas.length - 1].eval_count === 4 || 'a última linha',
          pedidos[0].corpo.chat_template_kwargs.enable_thinking === true || 'pensar ligado',
          gptoss.reasoning_effort === 'medium' && gptoss.chat_template_kwargs.reasoning_effort === 'medium' || 'o esforço do gpt-oss',
          llamacpp.capacidadesDe(m).join() === 'completion,tools,thinking,vision' && llamacpp.capacidadesDe(llamacpp.doLlamaCpp('nomic-embed-text')).join() === 'embedding' || 'capacidades',
        ];
      } finally {
        llamacpp.pararTodos();
        llamacpp.definirMotor({ ativo: false });
      }
    },
  },
  {
    nome: 'motor: o programa que ele roda (llamaServer) e a pasta dos modelos do Ollama nunca vêm da página (config:set); o padrão é o llama.cpp (as réguas deram 8,9 nos dois)',
    tipo: 'unidade',
    executar() {
      const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8');
      const { DEFAULTS } = require('../../src/config');
      return [
        /delete seguro\.llamaServer;/.test(main) && /delete seguro\.pastaModelosOllama;/.test(main) || 'filtro do config:set',
        DEFAULTS.motor === 'llamacpp' || `padrão ${DEFAULTS.motor}`,
        /aplicarMotor\(\); \/\/ o motor próprio/.test(main) || 'liga ao abrir',
      ];
    },
  },
  {
    nome: 'motor: catálogo de modelos — tudo com SHA-256 e tamanho, os nomes que a recomendação sugere existem; baixado = arquivos completos; SHA errado descarta',
    tipo: 'unidade',
    async executar() {
      const cat = require('../../src/llm/baixar-modelos');
      const lista = cat.catalogo();
      const fonte = fs.readFileSync(path.join(__dirname, '../../src/verificador-de-hardware.js'), 'utf8');
      const sugeridos = [...fonte.matchAll(/nome: '([a-z0-9.-]+(?::[a-z0-9.-]+)?)', rotulo/g)].map((x) => x[1]);
      const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-gguf-'));
      const nomic = lista.find((m) => m.id === 'nomic-embed-text');
      const arq = path.join(cat.pastaDoModelo(pasta, nomic.id), nomic.arquivos[0].arquivo);
      try {
        const antes = cat.baixados(pasta).length;
        fs.mkdirSync(path.dirname(arq), { recursive: true });
        fs.writeFileSync(arq, 'curto'); // pela metade
        const pelaMetade = cat.baixados(pasta).length;
        fs.truncateSync(arq, nomic.arquivos[0].bytes);
        const pronto = cat.baixados(pasta);
        fs.rmSync(arq);
        const corpo = { ok: true, headers: { get: () => '3' }, body: (async function* () { yield Buffer.from('abc'); })() };
        const erro = await cat.baixar(nomic.id, pasta, { buscar: async () => corpo }).then(() => '', (e) => e.message);
        return [
          lista.every((m) => m.arquivos.length && m.arquivos.every((a) => /^[0-9a-f]{64}$/.test(a.sha256) && a.bytes > 0 && a.url.startsWith('https://huggingface.co/'))) || 'sha/tamanho/url',
          sugeridos.length >= 8 && sugeridos.every((n) => lista.some((m) => m.id === n)) || `faltam: ${sugeridos.filter((n) => !lista.some((m) => m.id === n))}`,
          antes === 0 && pelaMetade === 0 || 'pela metade não conta',
          pronto.length === 1 && pronto[0].nome === 'nomic-embed-text' && pronto[0].arquivo === arq && pronto[0].mmproj === '' || JSON.stringify(pronto),
          /SHA-256/.test(erro) && !fs.existsSync(arq) && !fs.existsSync(`${arq}.parcial`) || `sha: ${erro}`,
          cat.remover(nomic.id, pasta) && !fs.existsSync(path.dirname(arq)) || 'remover',
        ];
      } finally {
        fs.rmSync(pasta, { recursive: true, force: true });
      }
    },
  },
  {
    nome: 'motor: modelo derrubado por outro enquanto liga desiste na hora (antes: 4 min de espera, e a pergunta na fila); num_gpu 0 (a voz em paralelo) liga uma cópia na CPU e não derruba o modelo da placa (05/12, o AuGPT parado em "Escrevendo a resposta")',
    tipo: 'unidade',
    async executar() {
      const dir = pastaDoOllama();
      const exe = path.join(dir, 'llama-server.exe');
      fs.writeFileSync(exe, '');
      const iniciados = [];
      let saudavel = false; // o primeiro servidor nunca fica pronto: está ligando quando o segundo chega
      llamacpp._paraTestes({
        iniciar: (x, args) => {
          const p = new EventEmitter();
          // como o ChildProcess do Windows: morto pelo kill(), exitCode continua null
          Object.assign(p, { stderr: new EventEmitter(), exitCode: null, signalCode: null, killed: false, kill: () => { p.killed = true; p.signalCode = 'SIGTERM'; } });
          iniciados.push({ args, p });
          return p;
        },
        fetch: async (url) => {
          if (url.endsWith('/health')) return { ok: saudavel };
          if (url.endsWith('/api/ps')) return new Response(JSON.stringify({ models: [] }));
          return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
        },
      });
      llamacpp.definirMotor({ ativo: true, exe, importados: modelosDoOllama(dir).filter((m) => m.compativel), numCtx: 16384 });
      const m = (n) => llamacpp.doLlamaCpp(n);
      const pedir = (n, opcoes = {}) => llamacpp.responderComoOllama(m(n), '/api/chat', { model: n, messages: [{ role: 'user', content: 'oi' }], options: opcoes }, {});
      try {
        const t = Date.now();
        const primeiro = pedir('qwen3.5:9b');
        await new Promise((r) => setTimeout(r, 50));
        saudavel = true;
        // outro modelo da placa chega: o primeiro é derrubado e tem de desistir já, com o motivo
        const tev1Placa = llamacpp.criarVariante('tev1-placa', 'tev1-cpu', { num_gpu: 99 });
        const [r1] = await Promise.all([primeiro, pedir(tev1Placa.nome)]);
        const erro1 = r1.status === 503 ? (await r1.json()).error : `status ${r1.status}`;
        const ms = Date.now() - t;
        // a voz: num_gpu 0 — a cópia na CPU, e o modelo da placa continua ligado
        await pedir('qwen3.5:9b');
        const voz = await pedir('tev1-placa', { num_gpu: 0 });
        const ligados = llamacpp.ligados().map((x) => x.name);
        const argsVoz = iniciados.at(-1).args.join(' ');
        return [
          /desligado para outro modelo/.test(erro1) || erro1,
          ms < 3000 || `demorou ${ms} ms para desistir`,
          voz.status === 200 || `voz ${voz.status}`,
          / -ngl 0 /.test(` ${argsVoz} `) || argsVoz,
          ligados.includes('qwen3.5:9b') && ligados.includes('tev1-placa-cpu') || ligados.join(),
        ];
      } finally {
        llamacpp.pararTodos();
        llamacpp.definirMotor({ ativo: false });
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
];
module.exports.push({
  nome: 'motor: aceleração por modelo — n-gramas no gpt-oss, no coder e nos deepseek-r1; MTP quando o arquivo traz a camada (qwen3.6 35B desligado por padrão); o drafter do Gemma (do catálogo ou ao lado do Ollama); a escolha nos Ajustes vale sobre o padrão',
  tipo: 'unidade',
  executar() {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'acel-'));
    const comMtp = path.join(raiz, 'com-mtp.gguf');
    const semMtp = path.join(raiz, 'sem-mtp.gguf');
    fs.writeFileSync(comMtp, 'GGUF....qwen35.nextn_predict_layers....');
    fs.writeFileSync(semMtp, 'GGUF....qwen35.block_count....');
    const blob = path.join(raiz, 'models', 'blobs', 'sha256-x');
    fs.mkdirSync(path.join(raiz, 'modelos-gguf', 'gemma4-mtp'), { recursive: true });
    fs.writeFileSync(path.join(raiz, 'modelos-gguf', 'gemma4-mtp', 'gemma4-12b-mtp-Q8_0.gguf'), '');
    const drafter = path.join(raiz, 'acelerador.gguf');
    fs.writeFileSync(drafter, '');
    const args = (nome, extra = {}) => llamacpp.argumentosDoMotor({ nome, gerenciado: true, origem: 'ollama', ...extra }, 9216).join(' ');
    try {
      const r = [
        ...['gpt-oss:20b', 'qwen2.5-coder:7b', 'deepseek-r1:8b'].map((n) => /--jinja --spec-type ngram-mod$/.test(args(n)) || args(n)),
        /--spec-type draft-mtp --spec-draft-n-max 2$/.test(args('qwen3.8:27b', { arquivo: comMtp })) || args('qwen3.8:27b', { arquivo: comMtp }),
        /--spec-draft-n-max 6$/.test(args('qwen3.5:9b-q8_0', { arquivo: comMtp })) || 'Qwen 3.5 com 6 de rascunho',
        !/spec-type/.test(args('qwen3.5:9b', { arquivo: semMtp })) || 'sem a camada, sem MTP',
        !/spec-type/.test(args('qwen3.6:35b-a3b', { arquivo: comMtp })) || 'qwen3.6 35B desligado por padrão',
        /--model-draft \S+gemma4-12b-mtp-Q8_0\.gguf$/.test(args('gemma4:12b-it-q8_0', { arquivo: blob })) || args('gemma4:12b-it-q8_0', { arquivo: blob }),
        !/spec-type/.test(args('gemma4:e4b-it-qat', { arquivo: blob })) || 'Gemma sem o drafter ao lado',
        /--model-draft \S+acelerador\.gguf$/.test(args('gemma4:26b-a4b-it-qat', { origem: 'catalogo', arquivo: path.join(raiz, 'g.gguf'), rascunho: drafter })) || 'drafter do catálogo',
        !/spec-type/.test(args('embeddinggemma:300m', { embedding: true })) || 'embedding',
      ];
      // a escolha da pessoa: desliga o do gpt-oss e liga o do qwen3.6
      llamacpp.definirMotor({ ativo: false, aceleracao: { 'gpt-oss:20b': false, 'qwen3.6:35b-a3b': true } });
      r.push(!/spec-type/.test(args('gpt-oss:20b')) || 'gpt-oss desligado pela pessoa');
      r.push(/draft-mtp/.test(args('qwen3.6:35b-a3b', { arquivo: comMtp })) || 'qwen3.6 ligado pela pessoa');
      return r;
    } finally {
      llamacpp.definirMotor({ ativo: false, aceleracao: {} });
      fs.rmSync(raiz, { recursive: true, force: true });
    }
  },
});
module.exports.push({
  nome: 'motor: a lista da aceleração para os Ajustes — cada modelo que aceita, o tipo, o padrão e se está ligada',
  tipo: 'unidade',
  executar() {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'acel-lista-'));
    const comMtp = path.join(raiz, 'q.gguf');
    fs.writeFileSync(comMtp, 'nextn_predict_layers');
    try {
      llamacpp.definirModelos([]);
      llamacpp.definirMotor({ ativo: true, exe: 'x', numCtx: 8192, aceleracao: { 'qwen3.8:27b': false }, importados: [
        { nome: 'gpt-oss:20b', arquivo: path.join(raiz, 'o.gguf') },
        { nome: 'qwen3.8:27b', arquivo: comMtp },
        { nome: 'qwen2.5:14b', arquivo: path.join(raiz, 'sem.gguf') },
        { nome: 'nomic-embed-text', arquivo: comMtp },
      ] });
      const l = llamacpp.aceleracoes();
      return [
        JSON.stringify(l) === JSON.stringify([{ nome: 'gpt-oss:20b', tipo: 'ngram', padrao: true, ligada: true }, { nome: 'qwen3.8:27b', tipo: 'mtp', padrao: true, ligada: false }]) || JSON.stringify(l),
      ];
    } finally {
      llamacpp.definirMotor({ ativo: false, exe: '', importados: [], aceleracao: {} });
      fs.rmSync(raiz, { recursive: true, force: true });
    }
  },
});
module.exports.push({
  nome: 'motor: modelo pelo Strata ({ nome, strata: "<launch>.json" }) liga com o Python do Strata Terminal em "strata serve --profile … --port N" (o Qwen 4: 38 → ~150 tok/s, mesma nota) e responde como os outros',
  tipo: 'unidade',
  async executar() {
    const os = require('os');
    const perfil = path.join(os.tmpdir(), `strata-teste-${process.pid}.json`);
    fs.writeFileSync(perfil, '{}');
    const antes = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = path.join(os.tmpdir(), `strata-local-${process.pid}`);
    const py = path.join(process.env.LOCALAPPDATA, 'Strata', 'terminal', 'current', 'python', 'python.exe');
    fs.mkdirSync(path.dirname(py), { recursive: true });
    fs.writeFileSync(py, '');
    const { iniciados } = falso();
    try {
      llamacpp.definirModelos([{ nome: 'qwen4:35b-a3b', strata: perfil }]);
      const r = await ollama.chat({ host: 'http://127.0.0.1:1', model: 'qwen4:35b-a3b', messages: [{ role: 'user', content: 'oi' }], numPredict: 20 });
      const i = iniciados.at(-1) || { args: [] };
      const a = i.args.join(' ');
      return [
        i.exe === py || i.exe,
        /strata\.py serve --profile \S+strata-teste-\d+\.json --host 127\.0\.0\.1 --port \d+$/.test(a) || a,
        !/ -m /.test(` ${a} `) || 'sem o -m do llama-server',
        /ok/.test(r?.content || r?.message?.content || '') || JSON.stringify(r).slice(0, 200),
      ];
    } finally {
      llamacpp.pararTodos();
      llamacpp.definirModelos([]);
      process.env.LOCALAPPDATA = antes;
    }
  },
});
module.exports.push({
  nome: 'motor: modelo com leitor de imagens e rascunho liga em um modo por vez — texto com o MTP e sem o mmproj; com imagem, o mmproj sem o rascunho (o llama.cpp trava ou perde o ganho com os dois)',
  tipo: 'unidade',
  executar() {
    const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'modo-'));
    const blob = path.join(raiz, 'models', 'blobs', 'sha256-x');
    fs.mkdirSync(path.join(raiz, 'modelos-gguf', 'gemma4-mtp'), { recursive: true });
    fs.writeFileSync(path.join(raiz, 'modelos-gguf', 'gemma4-mtp', 'gemma4-e4b-qat-mtp-Q8_0.gguf'), '');
    const gemma = { nome: 'gemma4:e4b-it-qat', gerenciado: true, origem: 'ollama', arquivo: blob, mmproj: 'visao.gguf' };
    const texto = { messages: [{ role: 'user', content: 'oi' }] };
    const imagem = { messages: [{ role: 'user', content: 'o que é?', images: ['AAAA'] }] };
    const gT = llamacpp.modoDoPedido(gemma, texto);
    const gI = llamacpp.modoDoPedido(gemma, imagem);
    const args = (m) => llamacpp.argumentosDoMotor(m, 8192).join(' ');
    const manual = { nome: 'qwen3.5:9b-q8_0', mmproj: 'mm.gguf', argumentos: '-c 16384 --jinja --spec-type draft-mtp --spec-draft-n-max 6' };
    const mT = llamacpp.modoDoPedido(manual, texto);
    const semVisaoNemRascunho = { nome: 'qwen2.5:14b', gerenciado: true, arquivo: blob, mmproj: 'visao.gguf' };
    const r = [
      (gT.mmproj === '' && /--spec-type draft-mtp --model-draft/.test(args(gT))) || `texto: ${gT.mmproj} | ${args(gT)}`,
      (gI.mmproj === 'visao.gguf' && !/spec-type/.test(args(gI))) || `imagem: ${args(gI)}`,
      mT.mmproj === '' || 'manual com rascunho no texto fica sem o mmproj',
      llamacpp.modoDoPedido(manual, imagem) === manual || 'manual com imagem fica igual',
      llamacpp.semRascunho(['-c', '16384', '--jinja', '--spec-type', 'draft-mtp', '--spec-draft-n-max', '6', '--model-draft', 'x.gguf', '--fit', 'on']).join(' ') === '-c 16384 --jinja --fit on' || 'semRascunho',
      llamacpp.modoDoPedido(semVisaoNemRascunho, texto) === semVisaoNemRascunho || 'sem rascunho não troca',
      // 09/12: a voz na CPU (gemma4:e2b-it-qat-cpu) só de texto liga sem o leitor de imagens; com imagem, com ele
      llamacpp.modoDoPedido({ ...semVisaoNemRascunho, naCpu: true }, texto).mmproj === '' || 'na CPU, texto sem o mmproj',
      llamacpp.modoDoPedido({ ...semVisaoNemRascunho, naCpu: true }, imagem).mmproj === 'visao.gguf' || 'na CPU, imagem com o mmproj',
    ];
    fs.rmSync(raiz, { recursive: true, force: true });
    return r;
  },
});
module.exports.push({
  nome: 'motor: a lista mostra o mesmo arquivo do Ollama uma vez só (llama3.1 e llama3.1:8b) e esconde as cópias sem nome "llamacpp:<sha256>"; o mesmo arquivo com outros parâmetros (o Tev1 da CPU) continua',
  tipo: 'unidade',
  executar() {
    const sha = 'a'.repeat(64);
    llamacpp.definirModelos([]);
    llamacpp.definirMotor({ ativo: true, exe: 'x', numCtx: 8192, importados: [
      { nome: 'llama3.1', arquivo: 'F:/blobs/l31' },
      { nome: 'llama3.1:8b', arquivo: 'F:/blobs/l31' },
      { nome: `llamacpp:${sha}`, arquivo: 'F:/blobs/outro' },
      { nome: 'tev1', arquivo: 'F:/blobs/tev' },
      { nome: 'tev1-cpu', arquivo: 'F:/blobs/tev', parametros: { num_gpu: 0 } },
    ] });
    const nomes = llamacpp.naLista().map((m) => m.name).filter((n) => ['llama3.1', 'llama3.1:8b', 'tev1', 'tev1-cpu'].includes(n) || n.startsWith('llamacpp:')).join(',');
    const ainda = Boolean(llamacpp.doLlamaCpp('llama3.1:8b'));
    llamacpp.definirMotor({ ativo: false, exe: '', importados: [] });
    return [nomes === 'llama3.1,tev1,tev1-cpu' || nomes, ainda || 'llama3.1:8b continua funcionando pelo nome'];
  },
});

module.exports.push({
  nome: 'motor (08/12, Davi: "veja se os modelos estão ficando divididos entre VRAM e RAM"): o llama-server liga com o log da carga (-lv 4) e o quadro dos modelos usa as camadas que ele pôs na placa — 20 de 33 vira "GPU+CPU (61%)"; sem a linha, o modelo inteiro na placa, como antes',
  tipo: 'unidade',
  async executar() {
    const dir = pastaDoOllama();
    fs.writeFileSync(path.join(dir, 'blobs', 'sha256-bb'), Buffer.alloc(3300));
    const exe = path.join(dir, 'llama-server.exe');
    fs.writeFileSync(exe, '');
    const { iniciados } = falso();
    llamacpp.definirMotor({ ativo: true, exe, importados: modelosDoOllama(dir).filter((m) => m.compativel), numCtx: 16384 });
    const { montarQuadroDeModelos } = require('../../src/modelos-carregados');
    try {
      await ollama.chat({ host: 'http://127.0.0.1:1', model: 'qwen3.5:9b', messages: [{ role: 'user', content: 'oi' }], pensar: false, numPredict: 5 });
      const antes = llamacpp.ligados().find((x) => x.name === 'qwen3.5:9b');
      iniciados.at(-1).p.stderr.emit('data', 'I load_tensors: offloading 31 repeating layers to GPU\nI load_tensors: offloaded 20/33 layers to GPU\n');
      const depois = (await ollama.psModels('http://127.0.0.1:1')).find((x) => x.name === 'qwen3.5:9b');
      const quadro = montarQuadroDeModelos({ config: { model: 'qwen3.5:9b' }, carregados: [depois] })[0];
      return [
        / -lv 4 /.test(` ${iniciados.at(-1).args.join(' ')} `) || iniciados.at(-1).args.join(' '),
        antes.size_vram === 3300 || `sem a linha: ${antes.size_vram}`,
        depois.sizeVram === 2000 || `com 20/33: ${depois.sizeVram}`,
        (quadro.onde === 'GPU+CPU' && quadro.gpuPct === 61 && quadro.situacao === 'atencao') || JSON.stringify(quadro),
      ];
    } finally {
      llamacpp.pararTodos();
      llamacpp.definirMotor({ ativo: false });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
});

module.exports.push({
  nome: 'motor (08/12, Davi: "Sim, use CUDA"): a versão CUDA baixa os dois pacotes conferidos (programa e bibliotecas da NVIDIA) e só fica se o servidor enxergar a placa pela CUDA — senão a pasta é apagada e fica a Vulkan; o motor prefere a CUDA à Vulkan; a placa NVIDIA instala a CUDA no primeiro uso; Ajustes → Componentes tem o cartão',
  tipo: 'unidade',
  async executar() {
    const crypto = require('crypto');
    const catalogo = require('../../src/llm/baixar-modelos');
    const raiz = path.join(__dirname, '../..');
    const ler = (f) => fs.readFileSync(path.join(raiz, f), 'utf8');
    const conteudo = { 'llama-b12340-bin-win-cuda-13.5-x64.zip': 'programa', 'cudart-llama-bin-win-cuda-13.5-x64.zip': 'bibliotecas' };
    const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
    const originais = catalogo.PROGRAMA_CUDA.map((p) => ({ ...p }));
    catalogo.PROGRAMA_CUDA.forEach((p) => Object.assign(p, { sha256: sha(conteudo[p.nome]), bytes: conteudo[p.nome].length }));
    const buscar = async (url) => new Response(conteudo[url.split('/').pop()]);
    const extrairZip = (buffer, destino) => {
      fs.mkdirSync(destino, { recursive: true });
      const t = buffer.toString();
      fs.writeFileSync(path.join(destino, t === 'programa' ? 'llama-server.exe' : 'cudart64_13.dll'), t);
      if (t === 'programa') fs.writeFileSync(path.join(destino, 'ggml-cuda.dll'), '');
    };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-cuda-'));
    try {
      let erro = '';
      await catalogo.instalarCuda(path.join(dir, 'sem-placa'), { buscar, extrairZip, conferir: () => false }).catch((e) => (erro = e.message));
      const exe = await catalogo.instalarCuda(path.join(dir, 'com-placa'), { buscar, extrairZip, conferir: () => true });
      const main = ler('electron/main.js');
      return [
        (/não enxergou a placa/.test(erro) && !fs.existsSync(path.join(dir, 'sem-placa', 'bin')) && !fs.existsSync(path.join(dir, 'sem-placa', 'bin.novo'))) || `sem a placa: ${erro}`,
        (fs.existsSync(exe) && fs.existsSync(path.join(path.dirname(exe), 'cudart64_13.dll')) && catalogo.ehCuda(exe)) || 'os dois pacotes na mesma pasta',
        !catalogo.ehCuda(path.join(dir, 'nada', 'llama-server.exe')) || 'sem a biblioteca, não é CUDA',
        /'llamacpp-cuda', 'bin', 'llama-server\.exe'\), path\.join\(comp, 'llamacpp', 'bin'/.test(main) || 'a CUDA antes da Vulkan',
        /if \(!nvidia \|\| !\(await catalogo\.instalarCuda/.test(main) || 'NVIDIA instala a CUDA no primeiro uso',
        (/id="compCuda"/.test(ler('renderer/index.html')) && /instalarCuda: \(\) => ipcRenderer\.invoke\('componentes:instalarCuda'\)/.test(ler('electron/preload.js'))) || 'cartão em Componentes',
      ];
    } finally {
      catalogo.PROGRAMA_CUDA.forEach((p, i) => Object.assign(p, originais[i]));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
});
