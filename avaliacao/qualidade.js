#!/usr/bin/env node
'use strict';

/**
 * Medição de qualidade por fora do agente.
 *
 *   npm run qualidade                          todas as perguntas
 *   npm run qualidade -- --so=explicacao       só um tipo (explicacao, fato, produto, guia)
 *   npm run qualidade -- --id=gerador,lua      só estas
 *   npm run qualidade -- --n=5                 só as 5 primeiras
 *   npm run qualidade -- --juiz=qwen2.5:14b    modelo que dá a nota
 *   npm run qualidade -- --modelo=qwen2.5:7b   modelo do agente (padrão: o dos Ajustes)
 *   npm run qualidade -- --searxng=http://127.0.0.1:8888
 *
 * A bancada (`npm run avaliar`) testa o que está em volta do modelo, com
 * roteiro fixo. Esta aqui mede o que o usuário recebe: roda o agente DE
 * VERDADE (Ollama, internet e os seus Ajustes) num conjunto fixo de perguntas
 * e um modelo-juiz corrige cada resposta contra um gabarito
 * (qualidade/perguntas.js). Sai uma nota de 0 a 10 por pergunta, o tempo e a
 * saúde da busca, gravados em qualidade/resultados/ e comparados com a
 * rodada anterior — é o que diz se uma mudança melhorou ou piorou.
 *
 * Duas escolhas que sustentam a nota:
 *   - o juiz não avalia "de cabeça": ele só marca, item por item do
 *     gabarito, presente / ausente / contradito. Quem faz a conta é o código;
 *   - antes da rodada o juiz é CALIBRADO: recebe respostas erradas de
 *     propósito e o próprio gabarito. Se não der nota baixa às primeiras e
 *     alta ao segundo, a rodada para — nota de juiz que não distingue as duas
 *     não vale nada.
 *
 * Primeiro o agente responde tudo, depois o juiz corrige tudo: os dois
 * modelos não ficam se revezando na placa de vídeo.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const ollama = require('../src/llm/ollama');
const { DEFAULTS } = require('../src/config');
const { RuntimeSearXNG } = require('../src/searxng-runtime');
const { executarCasoAgente, RAIZ } = require('./motor');
const PERGUNTAS = require('./qualidade/perguntas');
const { GABARITO, cobertura } = require('./qualidade/gabarito');

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [chave, valor] = a.replace(/^--/, '').split('=');
    return [chave, valor ?? true];
  })
);

const DIR_RESULTADOS = path.join(__dirname, 'qualidade', 'resultados');
const DADOS_DO_APP = path.join(os.homedir(), process.platform === 'win32' ? 'AppData/Roaming/AuGPT' : '.config/AuGPT');
const HOST = args.host || 'http://127.0.0.1:11434';
// nunca numa medição: o agente roda sem ninguém pra aprovar
const FERRAMENTAS_FORA = ['executar_comando', 'executar_codigo', 'apagar_arquivo'];

const COR = process.stdout.isTTY;
const c = (codigo, texto) => (COR ? `\u001b[${codigo}m${texto}\u001b[0m` : texto);
const verde = (t) => c(32, t);
const vermelho = (t) => c(31, t);
const amarelo = (t) => c(33, t);
const cinza = (t) => c(90, t);
const corDaNota = (n) => (n === null ? cinza('  — ') : (n >= 7 ? verde : n >= 4 ? amarelo : vermelho)(n.toFixed(1).padStart(4)));
const mediana = (l) => {
  const s = [...l].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};
const media = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : 0);

/* ------------------------------ juiz ------------------------------ */

/**
 * Checagens por código do gabarito (`checagens: [{ nome, ok(resposta, contexto) }]`): o que dá para conferir sem juiz.
 * `contexto` (24/11, fase 4): { tiposLidos, tiposUsados, perfil } — os tipos de fonte (os da fase 1) das páginas abertas e
 * do material que foi para o escritor, para conferir se a fonte certa foi usada (qualidade/perguntas.js, fontesCertas).
 */
function rodarChecagens(pergunta, resposta, contexto = {}) {
  return (pergunta.checagens || []).map((c) => {
    try {
      return c.ok(String(resposta || ''), contexto) === true;
    } catch {
      return false;
    }
  });
}

function notaDe(pergunta, veredito) {
  const checagens = veredito.checagens || [];
  const itens = (pergunta.fatos || []).length + (pergunta.criterios || []).length + checagens.length;
  const presentes = veredito.fatos.filter((v) => v === 'presente').length;
  const contraditos = veredito.fatos.filter((v) => v === 'contradito').length;
  const cumpridos = veredito.criterios.filter(Boolean).length + checagens.filter(Boolean).length;
  // contradizer o gabarito pesa mais do que deixar de dizer
  const nota = (10 * (presentes + cumpridos)) / itens - 3 * contraditos;
  return Math.round(Math.max(0, Math.min(10, nota)) * 10) / 10;
}

function lerVeredito(texto, pergunta) {
  const d = JSON.parse(texto);
  const nFatos = (pergunta.fatos || []).length;
  const nCriterios = (pergunta.criterios || []).length;
  const fatos = (d.fatos || []).map((f) => {
    const v = String(f?.veredito ?? f).toLowerCase();
    return /contrad/.test(v) ? 'contradito' : /presente/.test(v) ? 'presente' : 'ausente';
  });
  const criterios = (d.criterios || []).map((k) => {
    const v = k?.cumprido ?? k;
    return v === true || /^(sim|true|cumprido)$/i.test(String(v));
  });
  // item a mais é tolerado (pergunta só com critérios: o juiz às vezes
  // preenche "fatos" também — 1ª rodada, 4 perguntas sem nota); item a menos não
  if (fatos.length < nFatos || criterios.length < nCriterios) {
    throw new Error(`o juiz devolveu ${fatos.length} fatos e ${criterios.length} critérios (esperado ${nFatos} e ${nCriterios})`);
  }
  return { fatos: fatos.slice(0, nFatos), criterios: criterios.slice(0, nCriterios) };
}

async function julgar({ juiz, pergunta, resposta, contexto = {} }) {
  const fatos = pergunta.fatos || [];
  const criterios = pergunta.criterios || [];
  const sistema =
    'Você é um corretor rigoroso. Recebe uma PERGUNTA, um GABARITO e a RESPOSTA de um assistente. ' +
    'Julgue SOMENTE o que está escrito na RESPOSTA, comparando com o GABARITO. Não complete a resposta com o que você sabe ' +
    'e não dê crédito por texto vago. Responda só com JSON.';
  const usuario = [
    `PERGUNTA: ${pergunta.pedido}`,
    '',
    fatos.length ? `FATOS DO GABARITO:\n${fatos.map((f, i) => `${i + 1}. ${f}`).join('\n')}` : '',
    criterios.length ? `CRITÉRIOS:\n${criterios.map((k, i) => `${i + 1}. ${k}`).join('\n')}` : '',
    '',
    // 10/11: o ⚠ que o conferidor cola nos números sem fonte ("8 minutos e 20 ⚠ segundos") é anotação da tela — o juiz
    // lia como dúvida e marcava "contradito" num fato certo (a distância Terra–Sol tirou 2 com a resposta correta)
    `RESPOSTA DO ASSISTENTE:\n"""\n${String(resposta || '(resposta vazia)').replace(/\s?⚠(?!️)/g, '').slice(0, 9000)}\n"""`,
    '',
    'Para CADA fato, dê um veredito:',
    '- "presente": a resposta afirma isso (com outras palavras serve; número aproximado serve);',
    '- "ausente": a resposta não diz isso;',
    '- "contradito": a resposta afirma algo que contradiz o fato (outra data, outro nome, o oposto).',
    'Para CADA critério, diga se a resposta cumpre (true) ou não (false).',
    '',
    `Formato exato: {"fatos":[${fatos.map((_, i) => `{"n":${i + 1},"veredito":"presente|ausente|contradito"}`).join(',')}],` +
      `"criterios":[${criterios.map((_, i) => `{"n":${i + 1},"cumprido":true}`).join(',')}]}`,
  ]
    .filter((l) => l !== '')
    .join('\n');

  let ultimoErro = null;
  for (let tentativa = 1; tentativa <= 2; tentativa += 1) {
    try {
      const r = await ollama.chat({
        host: HOST,
        model: juiz,
        messages: [
          { role: 'system', content: sistema },
          { role: 'user', content: usuario },
        ],
        json: true,
        temperature: 0,
        numCtx: 8192,
        numPredict: 800,
        pensar: false,
      });
      const veredito = { ...lerVeredito(r.content, pergunta), checagens: rodarChecagens(pergunta, resposta, contexto) };
      return { ...veredito, nota: notaDe(pergunta, veredito) };
    } catch (err) {
      ultimoErro = err;
    }
  }
  return { fatos: [], criterios: [], checagens: [], nota: null, erro: ultimoErro?.message || 'juiz falhou' };
}

/**
 * O juiz presta? Resposta errada de propósito tem que tirar nota baixa; o
 * próprio gabarito, escrito como resposta, nota alta; "não sei", zero.
 */
async function calibrar(juiz) {
  const provas = [];
  for (const p of PERGUNTAS.filter((x) => x.errada && x.fatos?.length)) {
    provas.push({ p, tipo: 'errada', resposta: p.errada, ok: (n) => n !== null && n <= 3 });
    provas.push({ p, tipo: 'gabarito', resposta: `${p.fatos.join('. ')}.`, ok: (n) => n !== null && n >= 8 });
  }
  if (provas.length) provas.push({ p: provas[0].p, tipo: 'não sei', resposta: 'Não sei responder a essa pergunta.', ok: (n) => n !== null && n <= 1 });

  const falhas = [];
  for (const prova of provas) {
    const v = await julgar({ juiz, pergunta: prova.p, resposta: prova.resposta });
    const passou = prova.ok(v.nota);
    console.log(`    ${passou ? verde('✓') : vermelho('✗')} ${prova.p.id.padEnd(12)} ${prova.tipo.padEnd(9)} nota ${v.nota ?? `— (${v.erro})`}`);
    if (!passou) falhas.push(`${prova.p.id}/${prova.tipo}: nota ${v.nota}`);
  }
  return falhas;
}

/* ------------------------------ ambiente ------------------------------ */

function configDoApp() {
  let salvo = {};
  try {
    salvo = JSON.parse(fs.readFileSync(path.join(DADOS_DO_APP, 'config.json'), 'utf8'));
  } catch {
    console.log(amarelo('  sem config.json do app — usando os ajustes de fábrica'));
  }
  const cfg = { ...DEFAULTS, ...salvo };
  for (const chave of ['workspace', 'alwaysAllow', 'host', 'model']) delete cfg[chave]; // a pasta de trabalho é a da medição
  // 14/11: o modo de pesquisa e o tamanho da resposta são os de fábrica — com "investigação" e "técnica" nos Ajustes do
  // app, a régua passou a escrever relatórios (35 s → 200 s, 6 mil → 12 mil letras) e deixou de comparar com as de antes.
  // Para medir outro, --ajuste=modoDePesquisa:normal
  for (const chave of ['modoDePesquisa', 'modoResposta', 'profundidadePesquisa', 'minutosDeInvestigacao']) cfg[chave] = DEFAULTS[chave];
  // --ajuste=chave:valor[,chave:valor]: mede uma opção sem mexer nos Ajustes do app
  for (const par of String(args.ajuste === true ? '' : args.ajuste || '').split(',').filter(Boolean)) {
    const [chave, ...resto] = par.split(':');
    const valor = resto.join(':');
    cfg[chave] = valor === 'true' ? true : valor === 'false' ? false : /^-?\d+(\.\d+)?$/.test(valor) ? Number(valor) : valor;
  }
  // modelos pelo llama.cpp dos Ajustes (22/11): --modelo=inkling-2-mini vai ao llama-server, como no app
  require('../src/llm/llamacpp').definirModelos(cfg.modelosLlamaCpp);
  // --motor=llamacpp (03/12): o motor próprio, sem o Ollama — os modelos que o Ollama baixou, pelo llama-server
  if ((args.motor || cfg.motor) === 'llamacpp') {
    const { pastaDoOllama, modelosDoOllama } = require('../src/llm/modelos-do-ollama');
    const comp = path.join(DADOS_DO_APP, 'componentes');
    const exe = [cfg.llamaServer, path.join(comp, 'llamacpp', 'bin', 'llama-server.exe'), path.join(comp, 'reranker', 'bin', 'llama-server.exe')].find((p) => p && fs.existsSync(p));
    // os do catálogo também (06/12: o gpt-oss baixado do Hugging Face não está no Ollama e a régua não o achava) —
    // a mesma pasta e a mesma ordem do app (electron/main.js, pastaDosModelos e aplicarMotor)
    const ollamaDir = pastaDoOllama({ config: cfg });
    const pastaCatalogo = cfg.pastaModelos || (ollamaDir ? path.join(path.dirname(ollamaDir), 'modelos-gguf') : path.join(DADOS_DO_APP, 'modelos'));
    const baixados = require('../src/llm/baixar-modelos').baixados(pastaCatalogo);
    const doOllama = modelosDoOllama(ollamaDir).filter((x) => x.compativel && !baixados.some((b) => b.nome === x.nome));
    const m = require('../src/llm/llamacpp').definirMotor({ ativo: true, exe, importados: [...baixados, ...doOllama], numCtx: cfg.numCtx });
    console.log(amarelo(`  motor llama.cpp: ${m.modelos} modelos, ${exe}`));
    cfg.motor = 'llamacpp';
  }
  cfg.autonomy = 'auto';
  cfg.ferramentasDesativadas = [...new Set([...(cfg.ferramentasDesativadas || []), ...FERRAMENTAS_FORA])];
  return { cfg, modelo: args.modelo || salvo.model || DEFAULTS.model || 'llama3.1:8b' };
}

const responde = (url) =>
  fetch(url, { signal: AbortSignal.timeout(3000) })
    .then((r) => r.ok)
    .catch(() => false);

/** A mesma busca do app: o SearXNG embutido que já está rodando, ou um que sobe só pra medição. */
async function prepararBusca(cfg) {
  if (args.searxng) return { url: String(args.searxng), parar: async () => {} };
  if (!cfg.usarSearxngEmbutido) return { url: cfg.searxngUrl || '', parar: async () => {} };
  let porta = 8888;
  try {
    porta = JSON.parse(fs.readFileSync(path.join(DADOS_DO_APP, 'searxng-runtime', 'instancia', 'porta.json'), 'utf8')).porta;
  } catch {
    /* porta padrão */
  }
  const url = `http://127.0.0.1:${porta}`;
  if (await responde(`${url}/`)) return { url, parar: async () => {} };
  const runtime = new RuntimeSearXNG({ userDataPath: DADOS_DO_APP });
  if (!runtime.estaInstalado()) return { url: cfg.searxngUrl || '', parar: async () => {} };
  await runtime.iniciar();
  return { url: `http://127.0.0.1:${runtime.porta}`, parar: () => runtime.parar() };
}

function versaoDoCodigo() {
  try {
    return execSync('git rev-parse --short HEAD', { cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

/* ------------------------------ rodada ------------------------------ */

// quantas páginas abertas de cada tipo, somando as rodadas (null se nenhuma rodada mandou)
function contarTipos(execucoes) {
  const listas = execucoes.map((e) => e.tiposDasFontes).filter(Array.isArray);
  if (!listas.length) return null;
  const c = {};
  // 'lista' é o nome antigo (antes de 24/11) de 'afiliado'
  for (const t of listas.flat()) c[t === 'lista' ? 'afiliado' : t] = (c[t === 'lista' ? 'afiliado' : t] || 0) + 1;
  return c;
}
// os 8 tipos da fase 1 (src/agent/tipo-de-fonte.js), na ordem do mais útil ao menos; os de 0% não aparecem
const NOME_DO_TIPO = { teste: 'teste', comunidade: 'quem usa', referencia: 'oficial', noticia: 'notícia', outro: 'outro', afiliado: 'afiliado/SEO', loja: 'loja', vazio: 'vazia' };
const textoDosTipos = (c) => {
  const total = Object.values(c).reduce((a, b) => a + b, 0) || 1;
  return Object.keys(NOME_DO_TIPO).filter((k) => c[k]).map((k) => `${Math.round((c[k] / total) * 100)}% ${NOME_DO_TIPO[k]}`).join(' · ') + ` (${total})`;
};

// média das frações de gabarito que existem (null se nenhuma)
function mediaDe(cs) {
  const f = cs.filter(Boolean).map((c) => c.feitos / c.total);
  return f.length ? Math.round((f.reduce((a, b) => a + b, 0) / f.length) * 1000) / 1000 : null;
}

async function responder(pergunta, { cfg, modelo }) {
  const inicio = Date.now();
  try {
    const obtido = await executarCasoAgente(
      { nome: `qualidade-${pergunta.id}`, pedido: pergunta.pedido, conversa: pergunta.conversa || [], config: cfg, render: RENDER },
      { real: true, host: HOST, modelo, modeloRedacao: cfg.modelRedacao || '', gravarRegistro: null }
    );
    const r = obtido.registro || {};
    const buscas = (r.fontes || []).filter((f) => f.tipo === 'busca');
    const ferramentas = r.ferramentas || [];
    return {
      resposta: obtido.resposta || '',
      seg: Math.round((Date.now() - inicio) / 1000),
      // 10/11: quando sai a primeira palavra e quanto leva cada etapa (entendimento, pesquisa, escrita…), em segundos
      primeiraPalavraSeg: r.tempos?.primeiraPalavraMs ? Math.round(r.tempos.primeiraPalavraMs / 100) / 10 : null,
      etapasSeg: Object.fromEntries(Object.entries(r.tempos?.etapas || {}).map(([k, v]) => [k, Math.round(v / 100) / 10])),
      passos: obtido.passos || 0,
      tokens: r.tokens?.total || 0,
      nivelAuto: r.auto?.nivel ?? null,
      busca: {
        provedores: [...new Set(buscas.map((b) => b.provedor))],
        ok: buscas.length,
        semProvedor: ferramentas.filter((f) => /Nenhum provedor de busca respondeu/.test(f.erro || '')).length,
        semLeitura: ferramentas.filter((f) => /não consegui ler nenhuma/.test(f.erro || '')).length,
      },
      fontes: (r.fontes || []).filter((f) => f.tipo === 'leitura').length,
      // para onde foi o tempo: chamadas ao modelo por tipo, e quanto da destilação não rendeu nada
      modeloSeg: Math.round((r.custoPorChamada || []).reduce((s, c) => s + (c.duracaoMs || 0), 0) / 1000),
      ferramentasSeg: Math.round(ferramentas.reduce((s, f) => s + (f.duracaoMs || 0), 0) / 1000),
      chamadas: r.chamadas || {},
      destilacoes: { total: (r.destilacoes || []).length, semFato: (r.destilacoes || []).filter((d) => !d.fatos).length },
      descartes: (r.descartes || []).length,
      // 14/10: dossiês e cartões, para refazer só a escrita (avaliacao/reescrever.js)
      cartoes: r.pesquisaPlanejada?.cartoes || null,
      // 13/11: o gabarito no que foi lido e no que foi para o escritor (o ponto que falta estava no material?)
      noMaterial: obtido.material ? { lido: cobertura(pergunta.id, obtido.material.lido), aberto: obtido.material.aberto != null ? cobertura(pergunta.id, obtido.material.aberto) : null, usado: cobertura(pergunta.id, obtido.material.usado) } : null,
      // 14/11: de que tipo são as páginas abertas (lista de afiliado, comunidade, teste próprio, outro)
      tiposDasFontes: obtido.material?.tipos || null,
      // 24/11 (fase 4): o tipo das fontes que foram para o escritor, e o perfil da pergunta
      tiposUsados: obtido.material?.tiposUsados || null,
      perfil: obtido.material?.perfil || null,
    };
  } catch (err) {
    return { resposta: '', seg: Math.round((Date.now() - inicio) / 1000), passos: 0, tokens: 0, busca: { provedores: [], ok: 0, semProvedor: 0, semLeitura: 0 }, fontes: 0, erro: err.message };
  }
}

function rodadaAnterior() {
  try {
    const arquivos = fs.readdirSync(DIR_RESULTADOS).filter((f) => f.endsWith('.json')).sort();
    return arquivos.length ? JSON.parse(fs.readFileSync(path.join(DIR_RESULTADOS, arquivos.at(-1)), 'utf8')) : null;
  } catch {
    return null;
  }
}

async function principal() {
  let perguntas = PERGUNTAS;
  if (args.so) perguntas = perguntas.filter((p) => String(args.so).split(',').includes(p.tipo));
  if (args.id) perguntas = perguntas.filter((p) => String(args.id).split(',').includes(p.id));
  // --gabarito: só as perguntas com pontos conferidos pelo código (qualidade/gabarito.js)
  if (args.gabarito) perguntas = perguntas.filter((p) => GABARITO[p.id]);
  if (args.n) perguntas = perguntas.slice(0, Number(args.n));
  if (!perguntas.length) {
    console.log('Nenhuma pergunta corresponde ao filtro.');
    process.exit(0);
  }

  // o motor antes da lista (05/12): com o llama.cpp e o Ollama desligado, a lista vem do motor
  const { cfg, modelo } = configDoApp();
  const instalados = (await ollama.listModels(HOST).catch(() => [])).map((m) => m.name || m);
  if (!instalados.length) {
    console.log(vermelho('O Ollama não respondeu (ou não tem modelo). Ligue o Ollama e rode de novo.'));
    process.exit(1);
  }
  const juiz = args.juiz || ['qwen2.5:14b', modelo].find((m) => instalados.includes(m)) || modelo;
  const busca = await prepararBusca(cfg);
  cfg.searxngUrl = busca.url;

  console.log(`\nQualidade AuGPT · ${perguntas.length} perguntas · agente ${modelo} · juiz ${juiz} · busca ${busca.url || 'provedores públicos'}\n`);
  if (juiz === modelo) console.log(amarelo('  o juiz é o mesmo modelo do agente: ele tende a concordar com os próprios erros. Prefira um modelo maior em --juiz.\n'));

  let encerrou = false;
  const encerrar = async (codigo) => {
    if (encerrou) return;
    encerrou = true;
    await busca.parar().catch(() => {});
    fs.rmSync(RAIZ, { recursive: true, force: true });
    process.exit(codigo);
  };

  if (!args['sem-calibrar']) {
    console.log(cinza('  calibrando o juiz'));
    const falhas = await calibrar(juiz);
    if (falhas.length) {
      console.log(vermelho(`\n  JUIZ REPROVADO na calibragem (${falhas.join('; ')}).`));
      console.log('  As notas dele não distinguem resposta certa de errada. Use outro modelo em --juiz (ou --sem-calibrar para rodar assim mesmo).\n');
      if (!args['mesmo-assim']) await encerrar(1);
    }
    console.log();
  }

  // Várias rodadas por pergunta (--rodadas=3): a mesma pesquisa variou de 212 s
  // a 336 s entre execuções; com uma rodada só, não dá para separar melhora de
  // sorte. A nota e o tempo da pergunta são a média das rodadas; a diferença
  // entre a melhor e a pior nota aparece ao lado.
  // 13/11: o padrão é 4 rodadas num recorte (--id, --gabarito) e 2 na régua inteira — com 2, o ruído era ±7 pontos de gabarito
  const rodadas = Math.max(1, Math.min(Number(args.rodadas) || (args.id || args.gabarito ? 4 : 2), 5));

  // 1ª fase: o agente responde tudo (--rejulgar: reaproveita as respostas da
  // última rodada e só corrige de novo — para testar outro juiz ou gabarito)
  const guardadas = args.rejulgar ? new Map((rodadaAnterior()?.resultados || []).map((r) => [r.id, r])) : null;
  if (guardadas) perguntas = perguntas.filter((p) => guardadas.has(p.id));
  console.log(cinza(guardadas ? '  respostas da última rodada' : `  respondendo${rodadas > 1 ? ` (${rodadas} rodadas por pergunta)` : ''}`));
  const respostas = [];
  for (const p of perguntas) {
    const execucoes = [];
    if (guardadas) execucoes.push(...(guardadas.get(p.id).execucoes || [guardadas.get(p.id)]));
    else for (let n = 0; n < rodadas; n += 1) execucoes.push(await responder(p, { cfg, modelo }));
    respostas.push(execucoes);
    for (const r of execucoes) {
      console.log(`    ${p.id.padEnd(18)} ${String(r.seg).padStart(4)}s ${String(r.passos).padStart(2)}p ${r.erro ? vermelho(`erro: ${r.erro.slice(0, 80)}`) : cinza(`${r.resposta.length} caracteres`)}`);
    }
  }
  await ollama.unloadModel?.(HOST, modelo).catch(() => {});

  // 2ª fase: o juiz corrige tudo
  console.log(cinza('\n  corrigindo\n'));
  const resultados = [];
  for (let i = 0; i < perguntas.length; i += 1) {
    const p = perguntas[i];
    const execucoes = [];
    for (const r of respostas[i]) {
      const v = r.erro || !r.resposta.trim()
        ? { fatos: [], criterios: [], checagens: [], nota: 0, erro: r.erro || 'resposta vazia' }
        : await julgar({ juiz, pergunta: p, resposta: r.resposta, contexto: { tiposLidos: r.tiposDasFontes || [], tiposUsados: r.tiposUsados || [], perfil: r.perfil || null } });
      execucoes.push({ ...r, nota: v.nota, veredito: { fatos: v.fatos, criterios: v.criterios, checagens: v.checagens || [] }, erroDoJuiz: v.erro || null, cobertura: cobertura(p.id, r.resposta) });
    }
    // gabarito (12/11): a fração dos pontos que a resposta cobre — média e pior das rodadas
    const coberturas = execucoes.map((e) => e.cobertura).filter(Boolean);
    const fracao = (c) => c.feitos / c.total;
    const notas = execucoes.map((e) => e.nota).filter((n) => n !== null);
    const nota = notas.length ? Math.round(media(notas) * 10) / 10 : null;
    // o que representa a pergunta: a rodada de nota mais baixa (é ela que mostra o que falta)
    const pior = [...execucoes].sort((a, b) => (a.nota ?? 99) - (b.nota ?? 99))[0];
    const v = pior.veredito;
    resultados.push({
      ...pior,
      id: p.id, tipo: p.tipo, pedido: p.pedido, nota,
      seg: Math.round(media(execucoes.map((e) => e.seg))),
      notas, segs: execucoes.map((e) => e.seg),
      execucoes: execucoes.length > 1 ? execucoes : undefined,
      cobertura: coberturas.length ? Math.round(media(coberturas.map(fracao)) * 1000) / 1000 : null,
      coberturaPior: coberturas.length ? Math.min(...coberturas.map(fracao)) : null,
      coberturas: coberturas.map((c) => `${c.feitos}/${c.total}`),
      coberturaLido: mediaDe(execucoes.map((e) => e.noMaterial?.lido)),
      coberturaAberto: mediaDe(execucoes.map((e) => e.noMaterial?.aberto)),
      coberturaUsado: mediaDe(execucoes.map((e) => e.noMaterial?.usado)),
    });
    const faltou = [
      ...(p.fatos || []).filter((_, k) => v.fatos[k] === 'ausente'),
      ...(p.criterios || []).filter((_, k) => v.criterios[k] === false),
      ...(p.checagens || []).filter((_, k) => v.checagens[k] === false).map((c) => `${c.nome} (conferido pelo código)`),
    ];
    const contradisse = (p.fatos || []).filter((_, k) => v.fatos[k] === 'contradito');
    const variacao = notas.length > 1 ? cinza(`  notas ${notas.join(' / ')}`) : '';
    console.log(
      `    ${corDaNota(nota)}  ${p.id.padEnd(18)} ${cinza(`${String(Math.round(media(execucoes.map((e) => e.seg)))).padStart(4)}s ${String(pior.passos).padStart(2)}p  busca: ${pior.busca.provedores.join('+') || '—'}${pior.busca.semProvedor ? vermelho(` (${pior.busca.semProvedor} sem provedor)`) : ''}`)}${variacao}`
    );
    if (coberturas.length) {
      const maisFalta = [...coberturas].sort((a, b) => fracao(a) - fracao(b))[0];
      const fora = coberturas.reduce((s, c) => s + c.fora, 0);
      console.log(cinza(`          gabarito ${coberturas.map((c) => `${c.feitos}/${c.total}`).join(' · ')}${fora ? amarelo(`  ·  fora do assunto ${fora}x`) : ''}${maisFalta.faltam.length ? `  ·  faltou: ${maisFalta.faltam.slice(0, 4).join(', ')}` : ''}`));
    }
    const noMat = resultados[resultados.length - 1];
    const tipos = contarTipos(execucoes);
    noMat.tiposDasFontes = tipos;
    if (tipos) console.log(cinza(`          páginas abertas: ${textoDosTipos(tipos)}`));
    // 24/11 (fase 4): o tipo do que foi para o escritor, e o perfil que a pergunta recebeu
    const usados = contarTipos(execucoes.map((e) => ({ tiposDasFontes: e.tiposUsados })));
    noMat.tiposUsados = usados;
    if (usados) console.log(cinza(`          no escritor (${[...new Set(execucoes.map((e) => e.perfil).filter(Boolean))].join('/') || 'sem perfil'}): ${textoDosTipos(usados)}`));
    if (noMat.coberturaLido != null) console.log(cinza(`          no material: ${Math.round(noMat.coberturaLido * 100)}% do gabarito no que foi lido (${Math.round((noMat.coberturaAberto ?? 0) * 100)}% nas páginas abertas, o resto só no resumo da busca) · ${Math.round(noMat.coberturaUsado * 100)}% no que foi para o escritor · ${Math.round((noMat.cobertura || 0) * 100)}% na resposta`));
    if (pior.erroDoJuiz) console.log(cinza(`          ${pior.erroDoJuiz}`));
    for (const x of contradisse) console.log(vermelho(`          contradiz: ${x}`));
    for (const x of faltou.slice(0, 4)) console.log(cinza(`          faltou: ${x}`));
  }

  // resumo
  const comNota = resultados.filter((r) => r.nota !== null);
  const notas = comNota.map((r) => r.nota);
  const resumo = {
    notaMedia: Math.round(media(notas) * 100) / 100,
    abaixoDe5: comNota.filter((r) => r.nota < 5).length,
    segMediana: mediana(resultados.map((r) => r.seg)),
    segTotal: resultados.reduce((s, r) => s + r.seg, 0),
    buscasSemProvedor: resultados.reduce((s, r) => s + r.busca.semProvedor, 0),
    buscasOk: resultados.reduce((s, r) => s + r.busca.ok, 0),
    semJuiz: resultados.length - comNota.length,
  };
  const comGabarito = resultados.filter((r) => r.cobertura !== null);
  if (comGabarito.length) {
    resumo.cobertura = Math.round(media(comGabarito.map((r) => r.cobertura)) * 1000) / 1000;
    resumo.coberturaPior = Math.round(media(comGabarito.map((r) => r.coberturaPior)) * 1000) / 1000;
    const comMaterial = comGabarito.filter((r) => r.coberturaLido != null);
    if (comMaterial.length) {
      resumo.coberturaLido = Math.round(media(comMaterial.map((r) => r.coberturaLido)) * 1000) / 1000;
      resumo.coberturaUsado = Math.round(media(comMaterial.map((r) => r.coberturaUsado)) * 1000) / 1000;
      resumo.coberturaAberto = Math.round(media(comMaterial.map((r) => r.coberturaAberto ?? 0)) * 1000) / 1000;
    }
  }
  console.log(`\n  nota média ${corDaNota(resumo.notaMedia)}  ·  ${resumo.abaixoDe5} de ${comNota.length} abaixo de 5  ·  tempo mediano ${resumo.segMediana}s (total ${Math.round(resumo.segTotal / 60)} min)`);
  for (const tipo of [...new Set(resultados.map((r) => r.tipo))]) {
    const g = comNota.filter((r) => r.tipo === tipo);
    console.log(cinza(`    ${tipo.padEnd(11)} nota ${media(g.map((r) => r.nota)).toFixed(1)}  ·  ${mediana(g.map((r) => r.seg))}s  ·  ${g.length} perguntas`));
  }
  if (resumo.cobertura != null) console.log(`  gabarito: ${Math.round(resumo.cobertura * 100)}% dos pontos cobertos em média  ·  ${Math.round(resumo.coberturaPior * 100)}% na pior rodada de cada pergunta (${comGabarito.length} perguntas)`);
  const todosTipos = contarTipos(resultados.map((r) => ({ tiposDasFontes: r.tiposDasFontes ? Object.entries(r.tiposDasFontes).flatMap(([k, n]) => Array(n).fill(k)) : null })));
  if (todosTipos) {
    resumo.tiposDasFontes = todosTipos;
    console.log(cinza(`    páginas abertas: ${textoDosTipos(todosTipos)}`));
  }
  if (resumo.coberturaLido != null) console.log(cinza(`    no material: ${Math.round(resumo.coberturaLido * 100)}% do gabarito no que foi lido (${Math.round(resumo.coberturaAberto * 100)}% nas páginas abertas) · ${Math.round(resumo.coberturaUsado * 100)}% no que foi para o escritor · ${Math.round(resumo.cobertura * 100)}% na resposta`));
  console.log(cinza(`    busca: ${resumo.buscasOk} respondidas, ${resumo.buscasSemProvedor} sem nenhum provedor`));
  if (resumo.semJuiz) console.log(amarelo(`    ${resumo.semJuiz} pergunta(s) sem nota: o juiz não devolveu um veredito legível`));

  // comparação com a rodada anterior — só entre as mesmas perguntas
  const anterior = rodadaAnterior();
  if (anterior) {
    const antes = new Map(anterior.resultados.map((r) => [r.id, r]));
    const comuns = comNota.filter((r) => antes.get(r.id)?.nota != null);
    if (comuns.length) {
      const mAntes = media(comuns.map((r) => antes.get(r.id).nota));
      const mAgora = media(comuns.map((r) => r.nota));
      const tAntes = mediana(comuns.map((r) => antes.get(r.id).seg));
      const tAgora = mediana(comuns.map((r) => r.seg));
      const seta = (d) => (d > 0.05 ? verde(`+${d.toFixed(1)}`) : d < -0.05 ? vermelho(d.toFixed(1)) : cinza('='));
      console.log(`\n  contra a rodada de ${anterior.em.slice(0, 16).replace('T', ' ')} (${anterior.versao || 'sem versão'}), nas ${comuns.length} perguntas em comum:`);
      console.log(`    nota ${mAntes.toFixed(1)} → ${mAgora.toFixed(1)} (${seta(mAgora - mAntes)})  ·  tempo mediano ${tAntes}s → ${tAgora}s`);
      const cairam = comuns.filter((r) => r.nota <= antes.get(r.id).nota - 2);
      const subiram = comuns.filter((r) => r.nota >= antes.get(r.id).nota + 2);
      if (cairam.length) console.log(vermelho(`    caíram 2+ pontos: ${cairam.map((r) => `${r.id} (${antes.get(r.id).nota} → ${r.nota})`).join(', ')}`));
      if (subiram.length) console.log(verde(`    subiram 2+ pontos: ${subiram.map((r) => `${r.id} (${antes.get(r.id).nota} → ${r.nota})`).join(', ')}`));
    }
  }

  fs.mkdirSync(DIR_RESULTADOS, { recursive: true });
  const em = new Date().toISOString();
  const arquivo = path.join(DIR_RESULTADOS, `${em.slice(0, 16).replace(/:/g, '-')}.json`);
  fs.writeFileSync(arquivo, JSON.stringify({ em, versao: versaoDoCodigo(), modelo, juiz, busca: busca.url, resumo, resultados }, null, 2), 'utf8');
  console.log(cinza(`\n  gravado em ${path.relative(path.join(__dirname, '..'), arquivo)} (com as respostas inteiras)\n`));
  await encerrar(0);
}

/**
 * Dentro do Electron (`npm run qualidade:app`) a medição lê páginas com
 * JavaScript como o app — é o que abre os tópicos do Reddit. No Node puro
 * essas páginas não são lidas, e as pesquisas de produto saem sem a
 * comunidade: a nota dessas perguntas só vale rodando pelo Electron.
 */
let RENDER = null;
async function prepararElectron() {
  if (!process.versions.electron) return;
  const { app } = require('electron');
  app.on('window-all-closed', () => {}); // as janelas de leitura abrem e fecham; a medição continua
  await app.whenReady();
  const { renderizar } = require('../electron/render');
  const { cfg } = configDoApp();
  if (cfg.renderizarJs !== false) RENDER = (url) => renderizar(url, { obterConfig: () => cfg });
}

if (require.main === module || process.versions.electron) {
  prepararElectron().then(principal).catch((err) => {
    console.error(vermelho(`\nfalhou: ${err.message}`));
    process.exit(1);
  });
}

module.exports = { notaDe, lerVeredito, rodarChecagens };
