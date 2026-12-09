'use strict';

/**
 * Modelos pelo llama.cpp (22/11, Davi: "implemente uma opção dentro do augpt para usar"): o Inkling 2 Mini saiu em
 * 20/11 e o Ollama do Windows ainda não carrega a arquitetura dele ("unknown model architecture: 'inkling2_loop'"; o
 * Ollama 0.40.17 só roda no Mac). O llama.cpp do dia já roda. Aqui o AuGPT liga o llama-server que o usuário escolheu
 * nos Ajustes (Componentes → Modelos pelo llama.cpp), no primeiro uso do modelo, e responde no formato do Ollama: quem
 * chama (src/llm/ollama.js) não sabe a diferença. Um servidor por vez (a placa é uma só); desliga depois de 10 minutos
 * parado e ao fechar o app.
 *
 * Medido com o Inkling 2 Mini (RTX 5070 Ti 16 GB, UD-Q3_K_XL "Mainline" do Unsloth, `--n-cpu-moe 6 -c 16384`): 870
 * tok/s lendo o prompt, 53 tok/s escrevendo; nas perguntas de produto da régua, escolhas iguais às do Qwen 3.5 9B
 * (Simgot EM6L em 1º no fone) e 1,5 a 2× mais lento. Ele pensa mesmo com o esforço no mínimo: o limite de saída ganha
 * `folga` (1024 tokens) — sem ela, o JSON das decisões curtas (60–160 tokens) voltava vazio.
 *
 * RAM (23/11, Davi: "está vazando para a RAM"): com o arquivo mapeado (o padrão do llama.cpp, `mmap`), o Windows
 * deixava o modelo INTEIRO também na RAM — 14,4 GB em uso pelo processo, num PC de 32 GB, e 414/24 tok/s. Com
 * `--load-mode dio` (leitura direta do disco) ficam só as camadas dos especialistas na CPU: 4,3 GB, 881/49 tok/s.
 * `--load-mode none` também tira o mapa, mas leva mais de 2 minutos para carregar. Vai nos argumentos (o llama.cpp
 * antigo usa `--no-mmap`).
 */

const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');

const OCIOSO_MS = 10 * 60 * 1000;
const LIGAR_MS = 240 * 1000; // modelo de 14 GB no SSD: ~16 s; folga para disco lento
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

let modelos = [];
const servidores = new Map(); // nome → { processo, url, relogio, assinatura, saida, ctx }
let iniciarProcesso = spawn;
let buscar = (...a) => fetch(...a);

/*
 * O motor (03/12, Davi: "os modelos instalados usando o llama.cpp, sem depender do Ollama rodando em segundo plano"):
 * com `motor.ativo`, TODO modelo roda pelo llama-server — os que o Ollama já baixou (src/llm/modelos-do-ollama.js, sem o
 * Ollama ligado) e os do catálogo —, e src/llm/ollama.js manda para cá também a lista, o que está ligado, os embeddings
 * e as cópias com outros parâmetros. Medido em 03/12 (RTX 5070 Ti, b12340 Vulkan), Ollama × llama.cpp em tok/s: 9B
 * 82×83, 4B 178×188, gpt-oss 167×176, Gemma 4 26B 136×128, Qwen3.8 27B 52×46 — com `--fit on` (o llama.cpp divide
 * placa e RAM sozinho, como o Ollama; sem ele os grandes nem abriam), margem de 256 MB e a visão (mmproj) na RAM.
 */
const motor = { ativo: false, exe: '', importados: [], variantes: [], numCtx: 16384, aceleracao: {} };
const EMBEDDING = /embed|bge-|bge$|nomic|minilm|e5-|gte-|snowflake/i;

const semLatest = (n) => String(n || '').replace(/:latest$/, '');
const assinatura = (m) => JSON.stringify([m.servidor, m.arquivo, m.mmproj || '', m.argumentos || '']);
const todos = () => (motor.ativo ? [...modelos, ...motor.variantes, ...motor.importados] : modelos);
const ehGerenciado = (m) => Boolean(m?.gerenciado);

/** Um modelo do motor a partir dos arquivos (Ollama ou catálogo): os argumentos vêm dos parâmetros dele. */
function doMotor({ nome, arquivo, mmproj = '', rascunho = '', parametros = {}, origem = 'ollama' }) {
  const embedding = EMBEDDING.test(nome);
  const naCpu = Number(parametros.num_gpu) === 0;
  const ctxProprio = Number(parametros.num_ctx) > 0 ? Math.max(2048, Number(parametros.num_ctx)) : 0;
  return {
    nome: semLatest(nome),
    servidor: motor.exe,
    arquivo,
    mmproj: embedding ? '' : mmproj,
    rascunho,
    argumentos: '',
    esforco: 'low',
    folga: 0,
    gerenciado: true,
    origem,
    embedding,
    naCpu,
    ctxProprio,
    parametros,
  };
}

/**
 * Liga ou desliga o motor. `exe`: o llama-server; `importados`: os modelos lidos da pasta do Ollama (e, na fase 2, os
 * do catálogo). Os servidores de modelos que mudaram ou sumiram desligam.
 */
function definirMotor({ ativo = false, exe = '', importados = [], numCtx, aceleracao } = {}) {
  motor.ativo = Boolean(ativo && exe);
  if (aceleracao && typeof aceleracao === 'object') motor.aceleracao = aceleracao;
  motor.exe = exe || '';
  if (Number(numCtx) > 0) motor.numCtx = Number(numCtx);
  motor.importados = motor.ativo ? importados.map((x) => doMotor(x)) : [];
  for (const [nome] of servidores) if (!todos().some((m) => m.nome === nome)) parar(nome);
  return estadoDoMotor();
}
const motorAtivo = () => motor.ativo;
function estadoDoMotor() {
  return { ativo: motor.ativo, exe: motor.exe, modelos: motor.importados.length + motor.variantes.length, ligados: ligados().map((x) => x.name) };
}

/** Uma cópia de um modelo com outros parâmetros (o Tev1 na CPU: num_gpu 0) — o mesmo arquivo, nada a baixar. */
function criarVariante(nome, de, parametros = {}) {
  const base = doLlamaCpp(de);
  if (!base) throw new Error(`o modelo ${de} não está instalado`);
  const v = doMotor({ nome, arquivo: base.arquivo, mmproj: base.mmproj, parametros: { ...(base.parametros || {}), ...parametros }, origem: 'variante' });
  motor.variantes = [...motor.variantes.filter((x) => x.nome !== v.nome), v];
  return v;
}

// Strata (06/12): motor para MoE que não cabe na placa — o Qwen 4 foi de 38 para ~150 tok/s, mesma nota na régua.
// `strata serve` fica em primeiro plano como o llama-server (liga, responde em /health, cai junto com o processo).
const STRATA_PYTHON = () => path.join(process.env.LOCALAPPDATA || '', 'Strata', 'terminal', 'current', 'python', 'python.exe');
function comoStrata(m, porta) {
  const py = path.join(path.dirname(path.dirname(m.servidor)), 'strata.py');
  return {
    args: [py, 'serve', '--profile', m.arquivo, '--host', '127.0.0.1', '--port', String(porta)],
    // o Python privado do Strata, sem nada de fora (o mesmo que o strata.cmd faz)
    env: { ...process.env, PYTHONUTF8: '1', PYTHONNOUSERSITE: '1', PYTHONHOME: '', PYTHONPATH: '' },
  };
}

/** Separa os argumentos como o terminal ("-c 16384 --jinja", com aspas para caminho com espaço). */
function separarArgumentos(texto) {
  return (String(texto || '').match(/"[^"]*"|\S+/g) || []).map((a) => a.replace(/^"(.*)"$/, '$1'));
}

/** A lista dos Ajustes (`modelosLlamaCpp`): só o que tem nome, programa e arquivo; o servidor de um item mudado desliga. */
function definirModelos(lista = []) {
  const validos = (Array.isArray(lista) ? lista : [])
    .map((m) => ({
      nome: semLatest(String(m?.nome || '').trim()),
      // Strata (06/12): { nome, strata: "<configuração do launch>.json" } — o servidor é o Python do Strata Terminal
      ...(String(m?.strata || '').trim()
        ? { servidor: STRATA_PYTHON(), arquivo: String(m.strata).trim(), strata: true }
        : { servidor: String(m?.servidor || '').trim(), arquivo: String(m?.arquivo || '').trim() }),
      mmproj: String(m?.mmproj || '').trim(),
      argumentos: String(m?.argumentos || '').trim(),
      esforco: String(m?.esforco || 'low').trim() || 'low',
      folga: Number.isFinite(Number(m?.folga)) ? Math.max(0, Number(m.folga)) : 1024,
    }))
    .filter((m) => m.nome && m.servidor && m.arquivo);
  for (const [nome, s] of servidores) {
    const novo = validos.find((m) => m.nome === nome);
    if (!novo || assinatura(novo) !== s.assinatura) parar(nome);
  }
  modelos = validos;
  return modelos;
}

/** O modelo do llama.cpp com esse nome (com ou sem ":latest"), ou null. */
function doLlamaCpp(nome) {
  const n = semLatest(nome);
  return n ? todos().find((m) => m.nome === n) || null : null;
}

/** Para a lista de modelos (no formato de /api/tags). */
// a lista sem repetição (06/12, Davi: "minha lista de modelos ficou duplicada"): o mesmo arquivo com os mesmos parâmetros
// sob dois nomes do Ollama (llama3.1 e llama3.1:8b) aparece uma vez, e as cópias sem nome que o Ollama cria
// ("llamacpp:<sha256>") saem. Os nomes escondidos continuam funcionando se a configuração usar algum.
const SEM_NOME = /^llamacpp:[0-9a-f]{64}$/i;
function naLista() {
  const vistos = new Set();
  return todos().filter((m) => {
    if (!m.gerenciado) return true;
    const chave = JSON.stringify([m.arquivo, m.parametros || {}]);
    if (SEM_NOME.test(m.nome) || vistos.has(chave)) return false;
    return vistos.add(chave);
  }).map((m) => {
    let size = 0;
    try {
      size = fs.statSync(m.arquivo).size;
    } catch {
      // arquivo fora do lugar: aparece, e o erro vem ao ligar
    }
    const tamanho = /(\d+(?:\.\d+)?)b\b/i.exec(m.nome)?.[1];
    return { name: m.nome, model: m.nome, size, details: { family: m.gerenciado ? m.nome.split(/[:/]/)[0] : 'llama.cpp', parameter_size: tamanho ? `${tamanho}B` : '', quantization_level: m.gerenciado ? '' : path.basename(m.arquivo) } };
  });
}

/** Os que estão ligados (no formato de /api/ps): na CPU, size_vram 0; os outros, contados como na placa. */
// o nível 4 do log traz "offloaded X/Y layers" ao ligar (o padrão só mostra avisos); ~35 linhas por pedido, sem uma por palavra
const LOG_DA_CARGA = ['-lv', '4'];

function ligados() {
  return [...servidores.entries()].filter(([, s]) => s.url).map(([nome]) => {
    const m = doLlamaCpp(nome);
    let size = 0;
    try {
      size = fs.statSync(m?.arquivo || '').size;
    } catch {
      size = 0;
    }
    // 08/12 (Davi: "veja se os modelos estão ficando divididos entre VRAM e RAM"): a parte na placa é a das camadas que o
    // llama-server diz ter posto nela ("offloaded 33/33 layers"); antes era sempre o modelo inteiro
    const c = servidores.get(nome)?.camadas;
    return { name: nome, model: nome, size, size_vram: m?.naCpu ? 0 : c?.total ? Math.round((size * c.placa) / c.total) : size };
  });
}

function portaLivre() {
  return new Promise((ok, falha) => {
    const s = net.createServer();
    s.once('error', falha);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

/*
 * A placa livre antes de ligar (23/11, Davi: "o inkling-2-mini está vazando para a RAM"): o Ollama mantém o modelo
 * usado por 30 minutos — com o Qwen 3.5 9B (9 GB) ainda na placa, o Inkling ligou com ~5 GB dela e pôs 6,3 GB na
 * memória compartilhada (lento). Os modelos grandes do Ollama saem da placa antes; o embedding (650 MB) fica.
 */
const GRANDE_NA_PLACA = 1500 * 1024 * 1024;
async function liberarPlaca(host) {
  if (!host) return [];
  const base = String(host).replace(/\/$/, '');
  try {
    const r = await buscar(`${base}/api/ps`, { signal: AbortSignal.timeout(3000) });
    const grandes = ((await r.json())?.models || []).filter((x) => (x.size_vram || 0) >= GRANDE_NA_PLACA).map((x) => x.name);
    await Promise.all(grandes.map((nome) => buscar(`${base}/api/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: nome, keep_alive: 0 }), signal: AbortSignal.timeout(15000) }).catch(() => null)));
    return grandes;
  } catch {
    return []; // Ollama fora do ar: liga assim mesmo
  }
}

/** Os argumentos do llama-server para um modelo do motor (o resto vem de `m.argumentos`, os do usuário). */
function argumentosDoMotor(m, ctx) {
  if (!ehGerenciado(m)) return [];
  // embeddings: o pedaço inteiro num lote só (o llama-server recusa entrada maior que o lote físico). Lote 4096, não
  // 8192 (05/12): com os dois embeddings e o reranker em 8192 ligados antes, o gpt-oss caía de 220 para 80 tok/s; em
  // 4096 fica em 220 e os embeddings no mesmo tempo. Os textos vão até 4000 caracteres (memória), então cabe.
  if (m.embedding) return ['--embedding', '-c', '8192', '-b', '4096', '-ub', '4096', ...(m.naCpu ? ['-ngl', '0'] : ['--fit', 'on', '--fit-target', '256'])];
  // leitura direta do disco (06/12, Davi: "os modelos estão usando muita RAM"): mapeado (o padrão), o Windows deixava
  // o modelo inteiro também na RAM — gpt-oss 11 GB no processo; com `dio`, 1 GB, mesma velocidade (220 tok/s) e
  // 2,6 s a mais para carregar. O da CPU (-ngl 0) precisa dele na RAM de qualquer jeito: fica mapeado.
  const lugar = m.naCpu ? ['-ngl', '0'] : ['--fit', 'on', '--fit-target', '256', '--load-mode', 'dio', ...(m.mmproj ? ['--no-mmproj-offload'] : [])];
  // com o leitor de imagens ligado, sem rascunho (ver modoDoPedido)
  const a = m.mmproj ? null : aceleracaoDe(m);
  return [...lugar, '-c', String(ctx), '--jinja', ...(a?.ligada ? a.args : [])];
}

/*
 * Aceleração (speculative decoding) por modelo — escolhida nos Ajustes → Modelos (07/12, Davi: "possam ser
 * escolhidos pelos usuários, ativadas por padrão nos modelos que testamos"). Três tipos:
 * - n-gramas (ngram-mod): o que repete o texto já visto sai adiantado. gpt-oss: ajustar código 216 → 632 tok/s, texto
 *   igual (~224). O coder e os deepseek-r1 (repetem o raciocínio na resposta — a documentação do llama.cpp cita os
 *   dois). Fora da família Qwen 3.5/3.8: nela o texto do Qwen3.8 caiu de 45 para 14 tok/s.
 * - MTP: o arquivo traz a camada (nextn) — Qwen3.8 27B (+30 a +60% na comunidade), o Qwen 3.5 das versões "MTP" da
 *   Unsloth (9B Q8: ~150–170 tok/s no texto). Desligado por padrão no qwen3.6 35B: não cabe na placa de 16 GB e no
 *   Qwen 4 de mesma forma caiu de 34–42 para 17–20 tok/s.
 * - drafter: o Gemma 4 usa um modelo à parte do Google (o "assistant") — o do catálogo vem junto no download
 *   (`m.rascunho`); o dos Gemma do Ollama fica em <pasta do Ollama>/../modelos-gguf/gemma4-mtp/.
 * A escolha da pessoa (`motor.aceleracao[nome]`) vale sobre o padrão.
 */
const NGRAM = /gpt-oss|qwen2.5-coder:7b|deepseek-r1/i;
const MTP_DESLIGADO = /qwen3.6:35b/i;
const temMtp = (() => {
  const vistos = new Map();
  return (arquivo) => {
    if (!arquivo) return false;
    if (!vistos.has(arquivo)) {
      let sim = false;
      try {
        const fd = fs.openSync(arquivo, 'r');
        const b = Buffer.alloc(64 * 1024);
        fs.readSync(fd, b, 0, b.length, 0);
        fs.closeSync(fd);
        sim = b.includes('nextn_predict_layers'); // a chave fica no começo do cabeçalho, nos parâmetros da arquitetura
      } catch {
        // arquivo fora do lugar: sem aceleração
      }
      vistos.set(arquivo, sim);
    }
    return vistos.get(arquivo);
  };
})();
function drafterDoGemma(m) {
  if (m.rascunho) return fs.existsSync(m.rascunho) ? m.rascunho : '';
  const t = /^gemma4:(26b-a4b|12b|e4b|e2b)-it-(qat|q8_0)/i.exec(m.nome || '');
  if (!t || !m.arquivo || m.origem !== 'ollama') return '';
  const arquivo = path.join(path.dirname(path.dirname(path.dirname(m.arquivo))), 'modelos-gguf', 'gemma4-mtp', `gemma4-${t[1].toLowerCase()}${/qat/i.test(t[2]) ? '-qat' : ''}-mtp-Q8_0.gguf`);
  return fs.existsSync(arquivo) ? arquivo : '';
}
/** A aceleração que o modelo aceita ({ tipo, padrao, ligada, args }) ou null. */
function aceleracaoDe(m) {
  if (!ehGerenciado(m) || m.embedding || m.naCpu) return null;
  const drafter = drafterDoGemma(m);
  const a = NGRAM.test(m.nome)
    ? { tipo: 'ngram', padrao: true, args: ['--spec-type', 'ngram-mod'] }
    : drafter
      ? { tipo: 'drafter', padrao: true, args: ['--spec-type', 'draft-mtp', '--model-draft', drafter] }
      : temMtp(m.arquivo)
        ? { tipo: 'mtp', padrao: !MTP_DESLIGADO.test(m.nome), args: ['--spec-type', 'draft-mtp', '--spec-draft-n-max', /qwen3.5/i.test(m.nome) ? '6' : '2'] }
        : null;
  if (!a) return null;
  const escolha = motor.aceleracao[m.nome];
  return { ...a, ligada: typeof escolha === 'boolean' ? escolha : a.padrao };
}
/** Para os Ajustes → Modelos: os modelos que aceitam aceleração e como está cada um. */
function aceleracoes() {
  return todos()
    .map((m) => ({ nome: m.nome, a: aceleracaoDe(m) }))
    .filter((x) => x.a)
    .map(({ nome, a }) => ({ nome, tipo: a.tipo, padrao: a.padrao, ligada: a.ligada }));
}

/*
 * Imagem × rascunho (06/12, Davi: "E quanto imagem tem como resolver?"): o llama.cpp com o leitor de imagens (mmproj)
 * e o MTP juntos trava ao receber imagem (issue #22867) ou perde o ganho (unsloth #5534). Então o modelo que tem os
 * dois liga em um modo por vez: pedido só de texto → com o rascunho e sem o mmproj; com imagem → com o mmproj e sem o
 * rascunho. A troca religa o servidor (a assinatura muda); conversa só de texto ou só de imagem não troca.
 */
const RASCUNHO_ARG = /^--(spec-|model-draft)/;
function semRascunho(args) {
  const saida = [];
  for (let i = 0; i < args.length; i += 1) {
    if (!RASCUNHO_ARG.test(args[i])) saida.push(args[i]);
    else if (args[i + 1] && !args[i + 1].startsWith('-')) i += 1; // o valor da opção sai junto
  }
  return saida;
}
const argumentosDoUsuario = (m) => (m.mmproj ? semRascunho(separarArgumentos(m.argumentos)) : separarArgumentos(m.argumentos));
function modoDoPedido(m, corpo = {}) {
  if (!m.mmproj || m.strata) return m;
  const comImagem = (corpo.messages || []).some((x) => Array.isArray(x.images) && x.images.length);
  if (comImagem) return m;
  const semLeitor = { ...m, mmproj: '' };
  const temRascunho = [...argumentosDoMotor(semLeitor, 0), ...argumentosDoUsuario(semLeitor)].some((a) => RASCUNHO_ARG.test(a));
  // na CPU (a voz, 09/12): pedido só de texto liga sem o leitor de imagens — ~1 GB a menos de RAM no gemma4:e2b
  return temRascunho || m.naCpu ? semLeitor : m;
}

async function _ligar(m, host, ctx = 0) {
  if (!fs.existsSync(m.servidor)) throw new Error(m.strata ? 'não achei o Strata Terminal (instale pelo install.ps1 do Strata)' : `não achei o llama-server em ${m.servidor}`);
  if (!fs.existsSync(m.arquivo)) throw new Error(`não achei o modelo em ${m.arquivo}`);
  // a placa é uma só para os modelos de conversa: o outro desliga antes. Embeddings e os da CPU (o Tev1 "-cpu") ficam
  // ligados juntos — como o Ollama fazia com o nomic ao lado do modelo principal.
  const grande = !m.embedding && !m.naCpu;
  for (const [nome] of servidores) {
    const outro = doLlamaCpp(nome);
    if (nome !== m.nome && (!ehGerenciado(m) || (grande && outro && !outro.embedding && !outro.naCpu) || !outro)) parar(nome);
  }
  if (grande || !ehGerenciado(m)) await liberarPlaca(host);
  const porta = await portaLivre();
  const contexto = Math.max(ctx || 0, m.ctxProprio || 0, ehGerenciado(m) ? (m.ctxProprio ? 0 : motor.numCtx) : 0);
  const strata = m.strata ? comoStrata(m, porta) : null;
  const args = strata?.args || ['-m', m.arquivo, ...(m.mmproj ? ['--mmproj', m.mmproj] : []), '--host', '127.0.0.1', '--port', String(porta), ...argumentosDoMotor(m, contexto), ...(ehGerenciado(m) ? LOG_DA_CARGA : []), ...argumentosDoUsuario(m)];
  const p = iniciarProcesso(m.servidor, args, { cwd: path.dirname(m.servidor), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], ...(strata ? { env: strata.env } : {}) });
  const s = { processo: p, url: null, assinatura: assinatura(m), saida: '', relogio: null, ctx: contexto };
  servidores.set(m.nome, s);
  p.stderr?.on('data', (d) => {
    s.saida = (s.saida + d).slice(-3000);
    const c = !s.camadas && /offloaded (\d+)\/(\d+) layers/.exec(s.saida);
    if (c) s.camadas = { placa: Number(c[1]), total: Number(c[2]) };
  });
  p.on('exit', () => {
    if (servidores.get(m.nome)?.processo === p) servidores.delete(m.nome);
  });
  const url = `http://127.0.0.1:${porta}`;
  const fim = Date.now() + LIGAR_MS;
  while (Date.now() < fim) {
    await pausa(500);
    // 05/12 (Davi: "o augpt não está funcionando"): derrubado por outro modelo (parar), no Windows o processo morto fica
    // com exitCode null e signalCode "SIGTERM" — a espera não via e seguia 4 min; a pergunta esperava na fila dela
    if (p.exitCode != null || p.signalCode != null || p.killed) break;
    const ok = await buscar(`${url}/health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.ok).catch(() => false);
    if (ok) {
      s.url = url;
      return s;
    }
  }
  // só o parar() mata o processo antes daqui (o outro modelo tomou a placa); o que caiu sozinho segue com o erro dele
  if (p.killed) throw new Error(`o llama-server de ${m.nome} foi desligado para outro modelo usar a placa`);
  p.kill();
  servidores.delete(m.nome);
  const ultima = s.saida.trim().split('\n').filter((l) => / E |error|erro/i.test(l)).pop() || s.saida.trim().split('\n').pop() || 'sem resposta';
  throw new Error(`o llama-server não ligou: ${ultima.slice(0, 300)}`);
}

// as chamadas que chegam juntas no primeiro uso esperam o MESMO servidor ligar (o AuGPT faz várias em paralelo)
const ligando = new Map();
async function ligar(m, host, ctx = 0) {
  const s = servidores.get(m.nome);
  // pedido com contexto maior que o do servidor ligado (o modelo do motor liga com o numCtx dos Ajustes): religa maior
  if (s?.url && s.assinatura === assinatura(m) && !(ehGerenciado(m) && !m.embedding && ctx > (s.ctx || 0))) return s;
  if (s?.url && !ligando.has(m.nome)) parar(m.nome);
  if (!ligando.has(m.nome)) ligando.set(m.nome, _ligar(m, host, ctx).finally(() => ligando.delete(m.nome)));
  return ligando.get(m.nome);
}

function adiarDesligamento(m) {
  const s = servidores.get(m.nome);
  if (!s) return;
  clearTimeout(s.relogio);
  s.relogio = setTimeout(() => parar(m.nome), OCIOSO_MS);
  s.relogio.unref?.();
}

function parar(nome) {
  const s = servidores.get(nome);
  if (!s) return;
  clearTimeout(s.relogio);
  s.processo?.kill();
  servidores.delete(nome);
}
const pararTodos = () => [...servidores.keys()].forEach(parar);
// o servidor nunca fica órfão: se o AuGPT sair sem passar pelo "ao fechar" (erro, bancada), ele cai junto
process.once('exit', pararTodos);

/* ------------------------------ formato do Ollama ⇄ OpenAI ------------------------------ */

/** Mensagens do Ollama → OpenAI: imagens em partes, tool_calls com id, e a resposta da ferramenta ligada ao id. */
function mensagensOpenAI(msgs = []) {
  const saida = [];
  let pendentes = [];
  let n = 0;
  for (const m of msgs) {
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const calls = m.tool_calls.map((c) => ({ id: `c${(n += 1)}`, type: 'function', function: { name: c.function?.name, arguments: typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments || {}) } }));
      pendentes = calls.map((c) => c.id);
      saida.push({ role: 'assistant', content: m.content || '', tool_calls: calls });
    } else if (m.role === 'tool') {
      saida.push({ role: 'tool', tool_call_id: pendentes.shift() || `c${(n += 1)}`, content: String(m.content ?? '') });
    } else if (Array.isArray(m.images) && m.images.length) {
      saida.push({ role: m.role, content: [{ type: 'text', text: m.content || '' }, ...m.images.map((b) => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${b}` } }))] });
    } else {
      saida.push({ role: m.role, content: m.content ?? '' });
    }
  }
  return saida;
}

function pedidoOpenAI(m, b) {
  const o = b.options || {};
  const formato = b.format === 'json' ? { response_format: { type: 'json_object' } } : b.format && typeof b.format === 'object' ? { response_format: { type: 'json_schema', json_schema: { name: 'saida', schema: b.format } } } : {};
  // modelo do motor (03/12): o "pensar" do Ollama (think: false/true, ou "low"/"medium"/"high" no gpt-oss) vira o do
  // modelo de conversa — enable_thinking (Qwen, Gemma) e reasoning_effort (gpt-oss) —, e os parâmetros que o Ollama
  // guardou com o modelo (top_k, top_p, presence_penalty do Qwen 3.5) valem quando o pedido não diz
  const p = ehGerenciado(m) ? m.parametros || {} : {};
  const think = b.think;
  const esforco = typeof think === 'string' ? think : m.esforco;
  const pensa = ehGerenciado(m) && think !== undefined ? { enable_thinking: think !== false } : {};
  const amostra = {};
  for (const [de, para] of [['top_k', 'top_k'], ['top_p', 'top_p'], ['min_p', 'min_p'], ['presence_penalty', 'presence_penalty'], ['frequency_penalty', 'frequency_penalty'], ['repeat_penalty', 'repeat_penalty'], ['seed', 'seed']]) {
    const v = o[de] ?? p[de];
    if (v !== undefined) amostra[para] = v;
  }
  const paradas = o.stop ?? p.stop;
  return {
    messages: mensagensOpenAI(b.messages),
    stream: Boolean(b.stream),
    ...(b.stream ? { stream_options: { include_usage: true } } : {}),
    temperature: o.temperature ?? p.temperature ?? 0.6,
    ...amostra,
    ...(paradas ? { stop: paradas } : {}),
    // o modelo que pensa mesmo com o esforço no mínimo: folga no limite (como o AuGPT faz com o gpt-oss)
    ...(o.num_predict > 0 ? { max_tokens: o.num_predict + m.folga } : {}),
    ...(Array.isArray(b.tools) && b.tools.length ? { tools: b.tools } : {}),
    ...formato,
    reasoning_effort: esforco,
    chat_template_kwargs: { reasoning_effort: esforco, ...pensa },
  };
}

/** As capacidades no formato do Ollama (/api/show), pelo que se sabe do modelo sem abri-lo. */
function capacidadesDe(m) {
  if (m.embedding) return ['embedding'];
  const pensa = /qwen3|qwq|deepseek-r1|gpt-oss|gemma4|glm|magistral|phi4-reason|inkling/i.test(m.nome) ? ['thinking'] : [];
  return ['completion', 'tools', ...pensa, ...(m.mmproj ? ['vision'] : [])];
}

const chamadasOllama = (calls) =>
  (calls || []).map((c) => {
    let args = c.function?.arguments;
    try {
      args = typeof args === 'string' ? JSON.parse(args || '{}') : args || {};
    } catch {
      args = {};
    }
    return { function: { name: c.function?.name, arguments: args } };
  });

const json = (dados, status = 200) => new Response(JSON.stringify(dados), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * Responde a um pedido da API do Ollama (`/api/chat`, `/api/show`, `/api/generate`) com o llama-server: devolve um
 * Response como o do Ollama (JSON ou NDJSON no streaming). Erro do servidor volta com o texto dele (o de contexto
 * cheio é reconhecido por src/llm/ollama.js, que reduz o pedido e tenta de novo).
 */
async function responderComoOllama(m, caminho, corpo = {}, { signal, host } = {}) {
  if (caminho.startsWith('/api/show')) return json({ capabilities: capacidadesDe(m), details: { family: ehGerenciado(m) ? m.nome.split(/[:/]/)[0] : 'llama.cpp' } });
  if (caminho.startsWith('/api/generate')) {
    if (corpo.keep_alive === 0 || corpo.keep_alive === '0') parar(m.nome);
    return json({ done: true });
  }
  // embeddings (03/12): o servidor do modelo de embedding, /v1/embeddings → o formato de /api/embed do Ollama
  if (caminho.startsWith('/api/embed')) {
    let s;
    try {
      s = await ligar(m, host);
    } catch (err) {
      return json({ error: err.message }, 503);
    }
    adiarDesligamento(m);
    const entrada = Array.isArray(corpo.input) ? corpo.input : [corpo.input ?? corpo.prompt ?? ''];
    const r = await buscar(`${s.url}/v1/embeddings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input: entrada }), signal });
    if (!r.ok) return json({ error: (await r.text()).slice(0, 2000) }, r.status);
    const j = await r.json();
    const lista = [...(j.data || [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding);
    return json({ model: m.nome, embeddings: lista });
  }
  if (!caminho.startsWith('/api/chat')) return json({ error: `${caminho} não existe para modelo do llama.cpp` }, 404);
  // num_gpu 0 = na CPU (05/12): a voz em paralelo pede assim (electron/main.js, vozParalela) para não tirar o modelo
  // principal da placa. O motor ignorava: o qwen3.5:4b da voz ligava na placa e derrubava o gpt-oss no meio da conversa
  if (Number(corpo.options?.num_gpu) === 0 && ehGerenciado(m) && !m.naCpu && !m.embedding) {
    m = doLlamaCpp(`${m.nome}-cpu`) || criarVariante(`${m.nome}-cpu`, m.nome, { num_gpu: 0 }); // eslint-disable-line no-param-reassign
  }
  m = modoDoPedido(m, corpo); // eslint-disable-line no-param-reassign
  let s;
  try {
    s = await ligar(m, host, Number(corpo.options?.num_ctx) || 0);
  } catch (err) {
    return json({ error: err.message }, 503);
  }
  adiarDesligamento(m);
  const t0 = Date.now();
  const r = await buscar(`${s.url}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pedidoOpenAI(m, corpo)), signal });
  if (!r.ok) {
    const texto = await r.text();
    // contexto cheio: no texto do Ollama, com as contagens — src/llm/ollama.js reduz o pedido e tenta de novo
    let e = null;
    try {
      e = JSON.parse(texto)?.error;
    } catch {
      e = null;
    }
    const cheio = e?.n_prompt_tokens && e?.n_ctx ? `request (${e.n_prompt_tokens} tokens) exceeds the available context size (${e.n_ctx} tokens)` : '';
    return json({ error: cheio || (e?.message ? String(e.message) : texto).slice(0, 2000) }, r.status);
  }
  if (!corpo.stream) {
    const j = await r.json();
    const msg = j.choices?.[0]?.message || {};
    adiarDesligamento(m);
    return json({
      model: m.nome,
      done: true,
      done_reason: j.choices?.[0]?.finish_reason || 'stop',
      message: { role: 'assistant', content: msg.content || '', ...(msg.reasoning_content ? { thinking: msg.reasoning_content } : {}), ...(msg.tool_calls?.length ? { tool_calls: chamadasOllama(msg.tool_calls) } : {}) },
      prompt_eval_count: j.usage?.prompt_tokens || 0,
      eval_count: j.usage?.completion_tokens || 0,
      total_duration: (Date.now() - t0) * 1e6,
    });
  }
  // streaming: SSE do llama-server → NDJSON do Ollama (uma linha por pedaço, a última com done e as contagens)
  const enc = new TextEncoder();
  const linha = (o) => enc.encode(`${JSON.stringify(o)}\n`);
  const corpoNdjson = new ReadableStream({
    async start(ctrl) {
      let resto = '';
      let uso = {};
      let fim = 'stop';
      const chamadas = []; // as chamadas de ferramenta chegam em pedaços (o nome, depois os argumentos aos poucos)
      try {
        for await (const pedaco of r.body) {
          resto += Buffer.from(pedaco).toString('utf8');
          const linhas = resto.split('\n');
          resto = linhas.pop();
          for (const l of linhas) {
            const d = l.replace(/^data:\s*/, '').trim();
            if (!d || d === '[DONE]') continue;
            let j;
            try {
              j = JSON.parse(d);
            } catch {
              continue;
            }
            if (j.usage) uso = j.usage;
            const delta = j.choices?.[0]?.delta || {};
            if (j.choices?.[0]?.finish_reason) fim = j.choices[0].finish_reason;
            // o que o modelo pensa vem à parte (reasoning_content): no Ollama, message.thinking — a tela mostra "pensando…"
            if (delta.reasoning_content) ctrl.enqueue(linha({ model: m.nome, done: false, message: { role: 'assistant', content: '', thinking: delta.reasoning_content } }));
            if (delta.content) ctrl.enqueue(linha({ model: m.nome, done: false, message: { role: 'assistant', content: delta.content } }));
            for (const c of delta.tool_calls || []) {
              const i = c.index ?? chamadas.length;
              chamadas[i] ||= { function: { name: '', arguments: '' } };
              if (c.function?.name) chamadas[i].function.name += c.function.name;
              if (c.function?.arguments) chamadas[i].function.arguments += c.function.arguments;
            }
          }
        }
        if (chamadas.length) ctrl.enqueue(linha({ model: m.nome, done: false, message: { role: 'assistant', content: '', tool_calls: chamadasOllama(chamadas.filter(Boolean)) } }));
        ctrl.enqueue(linha({ model: m.nome, done: true, done_reason: fim === 'length' ? 'length' : 'stop', message: { role: 'assistant', content: '' }, prompt_eval_count: uso.prompt_tokens || 0, eval_count: uso.completion_tokens || 0, total_duration: (Date.now() - t0) * 1e6 }));
        ctrl.close();
      } catch (err) {
        ctrl.error(err);
      } finally {
        adiarDesligamento(m);
      }
    },
  });
  return new Response(corpoNdjson, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
}

/** Para a bancada: troca o processo e o fetch, e devolve o estado interno. */
function _paraTestes({ iniciar, fetch: f } = {}) {
  if (iniciar) iniciarProcesso = iniciar;
  if (f) buscar = f;
  return { servidores };
}

/** Para os Ajustes: o que está configurado e o que está ligado agora. */
function estado() {
  return modelos.map((m) => ({ ...m, ligado: Boolean(servidores.get(m.nome)?.url) }));
}

module.exports = { argumentosDoMotor, aceleracoes, modoDoPedido, semRascunho, liberarPlaca, definirModelos, definirMotor, motorAtivo, estadoDoMotor, criarVariante, doLlamaCpp, naLista, ligados, responderComoOllama, parar, pararTodos, estado, separarArgumentos, mensagensOpenAI, pedidoOpenAI, capacidadesDe, _paraTestes };
