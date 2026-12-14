'use strict';

/**
 * A porta de entrada das perguntas (saiu do loop.js em 19/10, revisão do projeto): as rotas que o
 * código responde (rotas-do-codigo.js), a investigação e o núcleo de pesquisa, e o acabamento da
 * resposta (fotos, onde comprar, vídeos, relatório em PDF, fontes). Roda como método do Agent
 * (`this` é o agente): o loop.js instala esta função no protótipo.
 */

const path = require('path');
const fs = require('fs');
const ollama = require('../llm/ollama');
const { Sandbox } = require('../tools/sandbox');
const { consultasNaComunidade, forumEmInglesDoAssunto } = require('../tools/comunidade');
const { preferenciasDaPergunta } = require('./memoria-no-chat');
const traducao = require('./traducao');
const lugares = require('./lugares');
const agendaNoChat = require('./agenda-no-chat');
const imagens = require('../tools/imagens');
const identificarImagem = require('./identificar-imagem');
const search = require('../tools/search');
const { lerComCache } = require('../tools/web');
const nucleo = require('./nucleo');
const { investigar } = require('./nucleo/investigacao');
const { ondeComprar, linhaOndeComprar, avisoDePrecoAntigo, semPrecoComLoja } = require('./onde-comprar');
const { protegerGraficos } = require('./nucleo/graficos');
const catalogo = require('./capacidades');
const rotas = require('./rotas-do-codigo');
const { jogoDoTexto } = require('../rede/rotas');

// a mesma busca e as mesmas opções (14/12: era /s+/ — a letra "s", não o espaço —, e "rtx 5080s" recebia o resultado da "rtx 5080")
const chaveDaBusca = (q, opcoes = {}) => JSON.stringify([String(q).toLowerCase().replace(/\s+/g, ' ').trim(), opcoes.categoria || '', opcoes.periodo || '', opcoes.idioma || '', opcoes.pular || []]);
const { gerarPdf } = require('../formatos/pdf-escrita');
const { YtDlp, pareceMudancaDoYouTube, idDoVideo } = require('../ytdlp');
const { Tesseract } = require('../tesseract');
const { GeradorDeImagens, pastaPadrao } = require('../gerador-de-imagens');
const { explicarTermos } = require('./glossario');
const { comLinks } = require('./escritor-de-cartoes');
const { notaSemNasLojas } = require('./compras-no-chat');
const { mesmaResposta } = require('./resposta-repetida');
const { semPalavrao } = require('./sem-palavrao');
const { escolherEspecialista } = require('./especialistas');
const { embedDasPaginas } = require('./embed-paginas');

/*
 * Site que não abre (07/12, Davi: "melhorias na pesquisa"): nos 300 registros, o TikTok falhou 15 de 19 leituras (6,6 s
 * cada), o ozon.ru 5 de 5 (8 s), um endereço "go" 32 de 32 (5,8 s). Duas falhas seguidas e o site fica 30 min sem
 * leitura nesta sessão do app; uma leitura que abre zera a conta.
 */
const FALHAS_PARA_PULAR = 2;
const PULAR_MS = 30 * 60_000;
const leiturasDoSite = new Map(); // site → { seguidas, ate }
function sitePulado(site, agora = Date.now()) {
  return Boolean(site) && (leiturasDoSite.get(site)?.ate || 0) > agora;
}
function anotarLeitura(site, ok, agora = Date.now()) {
  if (!site) return;
  if (ok) return void leiturasDoSite.delete(site);
  const s = leiturasDoSite.get(site) || { seguidas: 0, ate: 0 };
  s.seguidas += 1;
  if (s.seguidas >= FALHAS_PARA_PULAR) s.ate = agora + PULAR_MS;
  leiturasDoSite.set(site, s);
}
const { tev1DaPlaca, doOllama } = require('./tev1-da-placa');
const { rerankerDe } = require('../reranker');
const { openscadDe } = require('../cad/openscad');

/** Nome de arquivo de imagem do app (augpt-img://), como as fotos das respostas. */
const nomeAleatorio = (ext) => `${Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]).join('')}.${ext}`;

/**
 * Imagem no tamanho que o modelo lê bem (16/10, foto de 474 px de um EPOS H6PRO:
 * o 9B lia o "EPOS" miúdo como "EP05" e inventava o modelo; ampliada para 1024 px,
 * leu "EPOS" 4 de 4). Foto muito grande é reduzida (menos tempo na placa). Fora do
 * Electron (bancada), a imagem vai como veio.
 */
function imagemParaOModelo(arquivo) {
  const original = fs.readFileSync(arquivo);
  try {
    const { nativeImage } = require('electron');
    const img = nativeImage?.createFromBuffer?.(original);
    const largura = img && !img.isEmpty() ? img.getSize().width : 0;
    if (!largura || (largura >= 900 && largura <= 1600)) return original.toString('base64');
    return img.resize({ width: largura < 900 ? 1024 : 1600, quality: 'best' }).toJPEG(90).toString('base64');
  } catch {
    return original.toString('base64');
  }
}

/**
 * Núcleo de pesquisa (15/10, src/agent/nucleo): entender → o modelo pesquisa
 * com ferramentas nativas → uma escrita com fontes numeradas. Devolve a
 * resposta final, ou null quando falhou (quem chama segue pelo caminho antigo).
 */
async function responderPeloNucleo({ objetivo, conversa: conversaCrua, imagens: anexadas = [] }) {
  // o JSON dos cartões (calendário, clima, mapa; 23/10) é para a tela desenhar: no histórico, fica
  // só um rastro curto do que o cartão mostrou ("[cartão de mapa: Iconha, Espírito Santo]"), para o
  // modelo e as rotas entenderem "e o clima lá?"
  const conversa = (Array.isArray(conversaCrua) ? conversaCrua : []).map((m) => (typeof m?.content === 'string' && /```(calendario|clima|mapa|compras)\n/.test(m.content) ? { ...m, content: m.content.replace(/\n*```(calendario|clima|mapa|compras)\n([\s\S]*?)```/g, (_, tipo, json) => `\n${lugares.rastroDoCartao(tipo, json)}`) } : m));
  // prova com várias questões (18/10): ~700 tokens por questão resolvida; o
  // padrão de 3.072 cortava a resposta na 4ª de 10
  const questoes = new Set((String(objetivo).match(/\b(?:quest(?:ão|ao)|pergunta|exerc[ií]cio)\s*(\d+)/gi) || []).map((q) => q.replace(/\D/g, ''))).size;
  // página interativa (bloco visual, item 4): o HTML inteiro não cabe em 3.072 (18/10: a animação foi cortada no meio)
  const limiteDaEscrita = Math.max(Number(this.config.numPredictResposta) || 3072, Math.min(12000, questoes * 700), nucleo.pedeVisual(objetivo) ? 8000 : 0);
  const inicio = Date.now();
  const cfg = this.config;
  // imagens anexadas: lidas da pasta de trabalho; com o Tesseract instalado, o texto delas vai junto (OCR)
  const ocr = this.userDataPath ? new Tesseract(path.join(this.userDataPath, 'componentes')) : null;
  const imagensDoPedido = [];
  for (const rel of anexadas) {
    try {
      const arquivo = new Sandbox(cfg.workspace).resolve(rel);
      if (fs.statSync(arquivo).size > 20 * 1024 * 1024) continue;
      const texto = ocr?.instalado() ? await ocr.lerTexto(arquivo).catch(() => '') : '';
      imagensDoPedido.push({ nome: path.basename(rel), arquivo, base64: imagemParaOModelo(arquivo), texto });
    } catch {
      /* imagem que não abre: segue sem ela */
    }
  }
  // o especialista do tipo de pedido (19/11, Ajustes → Especialistas): prova, imagem anexada…; vazio = o modelo do topo
  const especialista = await escolherEspecialista({ objetivo, imagens: imagensDoPedido, conversa, config: cfg, listar: async () => (await ollama.listModels(cfg.host)).map((m) => m.name) }).catch(() => null);
  if (especialista?.faltando) this.emit('aviso', { texto: `especialista de ${especialista.nome.toLowerCase()}: o modelo "${especialista.faltando}" não está instalado — segue com o modelo principal` });
  else if (especialista?.modelo) this.emit('aviso', { texto: `especialista de ${especialista.nome.toLowerCase()}: ${especialista.modelo}` });
  const modelo = especialista?.modelo || cfg.model;
  // um Tev1 só, escolhido pela placa (24/11, src/agent/tev1-da-placa.js): o do tipo de fonte é o mesmo do roteador
  const tev1 = await tev1DaPlaca({ config: cfg, ...doOllama(ollama, cfg.host), principal: modelo, principalNoLlamaCpp: Boolean(require('../llm/llamacpp').doLlamaCpp(modelo)) }).catch(() => ({ tipos: '' }));
  const signal = this.controller.signal;
  const ctxWeb = {
    estado: {},
    config: cfg,
    emit: (e, d) => this.emit(e, d || {}),
    render: this.render,
    retomada: this.retomada,
    dirCachePaginas: this.userDataPath ? path.join(this.userDataPath, 'cache-paginas') : null,
  };
  const ingles = (q) => /\b(the|best|for|with|vs|review|reddit|how|what|which)\b/i.test(q) && !/[ãõçáéíóúâêà]/i.test(q);
  let escreveu = false;
  // quanto levou cada parte (29/10, análise do projeto: "medir antes de otimizar") — o núcleo anota as etapas,
  // aqui entram os buscadores; vai no 'nucleo-fim' e fica no registro da execução
  const tempos = { etapas: {}, somas: {}, buscadores: {}, combinacoes: {}, falhas: {}, sites: {} };
  let avisouSearxng = false;
  const anotarBusca = (x) => {
    for (const [nome, ms] of Object.entries(x?.tempos || {})) {
      const b = (tempos.buscadores[nome] ||= { vezes: 0, ms: 0 });
      b.vezes += 1;
      b.ms += ms;
    }
    if (x?.provedor) tempos.combinacoes[x.provedor] = (tempos.combinacoes[x.provedor] || 0) + 1;
    // por que um buscador ficou de fora (29/10: "ollama: HTTP 429", "jina: pulado (falhou há pouco)")
    for (const f of x?.falhas || []) {
      const [nome, ...resto] = String(f).split(':');
      const motivo = resto.join(':').trim();
      if (motivo === 'sem resultados') continue;
      const q = (tempos.falhas[nome] ||= { vezes: 0, motivo: '' });
      q.vezes += 1;
      if (!/^pulado/.test(motivo) || !q.motivo) q.motivo = motivo.slice(0, 120);
      // 08/12: com "Só o SearXNG" não há reserva — sem este aviso, a pesquisa ficava vazia sem dizer por quê
      if (nome === 'searxng' && cfg.soSearxng && !avisouSearxng) {
        avisouSearxng = true;
        this.emit('aviso', { texto: `O SearXNG não respondeu (${motivo.slice(0, 80)}). Com "Só o SearXNG" ligado, os outros buscadores ficam de fora — desligue em Ajustes → Pesquisa para usá-los enquanto ele não volta.` });
      }
    }
    return x;
  };
  // a mesma busca uma vez só por pergunta (07/12, Davi: "faz todas"): na pergunta da Sound Blaster G6, "Sound Blaster G6"
  // e "Sound Blaster G6 review" foram ao SearXNG duas vezes cada — vinham de caminhos diferentes (critérios, comunidade,
  // preço). Mesma consulta e mesmas opções → o mesmo resultado; consultas só parecidas continuam separadas
  const buscasDaPergunta = new Map();
  const buscarUmaVez = (q, opcoes) => {
    const chave = chaveDaBusca(q, opcoes);
    if (!buscasDaPergunta.has(chave)) buscasDaPergunta.set(chave, search.buscar(q, opcoes).then(anotarBusca));
    return buscasDaPergunta.get(chave);
  };
  const deps = {
    tempos,
    signal,
    emit: (evento, dados) => this.emit(evento, dados),
    chamar: async (messages, { tools, json, numPredict } = {}) => {
      const r = await ollama.chat({ host: cfg.host, model: modelo, messages, tools, json, temperature: 0.3, numCtx: 16384, numPredict: numPredict || 800, manterVivo: cfg.manterModeloVivo, signal });
      if (r.pensamento) this.emit('pensamento-vivo', { texto: r.pensamento, bloco: true }); // o raciocínio do modelo, na tela
      this.contabilizar({ promptTokens: r.promptTokens, completionTokens: r.completionTokens }, { tipo: tools ? 'decisao' : 'entendimento', duracaoMs: r.durationMs });
      return r;
    },
    // o modelo da redação (Ajustes) também vale na pesquisa (12/11: só o caminho antigo das tarefas o usava) —
    // o modelo principal pesquisa e decide, o da redação escreve a resposta
    escrever: async (messages, onToken) => {
      const r = await ollama.chatStream({ host: cfg.host, model: especialista?.modelo || cfg.modelRedacao || modelo, messages, temperature: 0.4, numCtx: 16384, numPredict: limiteDaEscrita, manterVivo: cfg.manterModeloVivo, signal, onPensamento: (p) => this.emit('pensamento-vivo', { texto: p }), onToken: (p) => {
        escreveu = true;
        // 29/10: o tempo até a primeira palavra da resposta — o que se sente esperando
        if (!tempos.primeiraPalavraMs) tempos.primeiraPalavraMs = Date.now() - inicio;
        onToken(p);
      } });
      this.contabilizar({ promptTokens: r.promptTokens, completionTokens: r.completionTokens }, { tipo: 'redacao', duracaoMs: r.durationMs });
      return r.content;
    },
    // pergunta que muda com o tempo (18/10): notícias e web do último mês (as notícias na frente,
    // marcadas como recentes); com menos de 3 resultados, a busca de sempre
    buscar: async (q, { recente = false } = {}) => {
      const opcoes = { searxngUrl: cfg.searxngUrl, marginaliaKey: cfg.marginaliaKey, jinaKey: cfg.jinaKey, ollamaKey: cfg.ollamaKey, idioma: ingles(q) ? 'all' : 'pt-BR' };
      if (recente) {
        const soSearxng = { ...opcoes, periodo: 'month', pular: search.CADEIA.map((p) => p.nome).filter((n) => n !== 'searxng') };
        const [noticias, web] = await Promise.all([
          buscarUmaVez(q, { ...soSearxng, categoria: 'news' }).then((x) => x.resultados.map((r) => ({ ...r, recente: true }))).catch(() => []),
          buscarUmaVez(q, opcoes).then((x) => x.resultados).catch(() => []),
        ]);
        const vistos = new Set();
        const juntos = [...noticias.slice(0, 6), ...web].filter((r) => !vistos.has(r.url) && vistos.add(r.url));
        if (juntos.length >= 3) return juntos;
      }
      return (await buscarUmaVez(q, opcoes)).resultados;
    },
    // "meu computador" (18/10): a máquina do usuário (a memória central vai em toda resposta, por `preferencias`)
    sobreOUsuario: async () => {
      const partes = [];
      const pc = await (this._computador ||= require('../verificador-de-hardware').verificarComputador().catch(() => null));
      // a memória de vídeo escrita por extenso (18/10: "RTX 3060 Ti (8 GB)" virou "8 GB de RAM" na resposta)
      if (pc) partes.push(`Computador do usuário: ${pc.gpus?.length ? `placa de vídeo ${pc.gpus.map((g) => `${g.nome}${g.vramGB ? ` com ${g.vramGB} GB de memória de vídeo (VRAM)` : ''}`).join(' + ')}; ` : ''}processador ${pc.cpu} (${pc.nucleos} núcleos); memória RAM do sistema: ${pc.ramTotalGB} GB; ${pc.sistema}.`);
      return partes.join('\n');
    },
    // o que o usuário pediu para guardar ("lembre que…", 22/10): vai para o escritor em toda resposta
    // instrução por assunto (27/10): só as do assunto da pergunta (o modelo decide numa chamada curta)
    preferencias: (pergunta) => preferenciasDaPergunta(this.userDataPath, cfg, { pergunta, chamar: (m, o) => deps.chamar(m, o) }),
    // o idioma das telas (22/10): 'en' faz o escritor responder em inglês
    idioma: cfg.idiomaEfetivo === 'en' ? 'en' : 'pt',
    // conferir as afirmações com as fontes (27/10, Ajustes → Pesquisa; ligado por padrão desde 25/11)
    conferirAfirmacoes: cfg.conferirAfirmacoes !== false,
    // 25/11: o método (o teste mede o que promete?) na mesma conferência — em medição; liga com "conferirMetodo": true
    conferirMetodo: cfg.conferirMetodo === true,
    // a pauta antes da escrita (12/11): DESLIGADA por padrão — na régua, com o qwen3.5:9b, não melhorou (notas iguais,
    // 5 a 9 dicas de 12 com ou sem) e custa 3–5 s; com o gpt-oss, respostas mais completas. Liga com "pautaDaEscrita": true
    // 27/11 (régua, gpt-oss:20b, 10 perguntas × 4 rodadas): com a pauta, gabarito 68% → 75% e a pior rodada 50% → 62%, nota
    // igual (9,5), +5 s; quem escreve com o gpt-oss liga sozinho ("pautaDaEscrita": false desliga)
    pautaDaEscrita: cfg.pautaDaEscrita === true || (cfg.pautaDaEscrita !== false && /gpt-oss/i.test(especialista?.modelo || cfg.modelRedacao || modelo)),
    // 12/11 (régua, 5 guias × 2 rodadas, 9B): cobertura do gabarito 60% → 68%, +5 s; desliga com "notasPorPagina": false
    notasPorPagina: cfg.notasPorPagina !== false,
    // 13/11: cruzamento das fontes (sites que confirmam cada ponto, divergências). Régua, 14 perguntas com gabarito, 9B:
    // cobertura 63% → 71% / 68% (2 × 2 rodadas), mas nota 9.3 → 9.1 / 8.6; com "inclua também" os pontos de um site só,
    // 67% e 8.4. Sem ganho claro: fica desligado; liga com "cruzarFontes": true
    cruzarFontes: cfg.cruzarFontes === true,
    // 14/11: a página pelo tipo (lista de afiliado desce, teste e comunidade sobem — search.tipoDaPagina); desliga com false
    paginasPorTipo: cfg.paginasPorTipo !== false,
    // 14/11: critérios do uso antes dos produtos (busca na comunidade, 3–5 critérios para o escritor); desliga com false
    criteriosAntes: cfg.criteriosAntes !== false,
    // 15/11: o escritor enxuto (6 regras no lugar de ~25; o modelo organiza a resposta) fora de produto — régua, 6 perguntas
    // × 2 rodadas: explicação, guias e comparações com 40–60% mais texto, gabarito 61% → 70%, notas iguais ou maiores;
    // em produto caiu (9,2 → 7,0: abriu com a data, sem fontes) e o produto segue com o formato de recomendação.
    // Desliga com "escritorEnxuto": false
    escritorEnxuto: cfg.escritorEnxuto !== false,
    // 08/12 (Davi: "o gpt-oss responde muito usando topicos… mais natural, corrida em texto"): só ele, que vira tudo em lista
    textoCorrido: /gpt-oss/i.test(cfg.modelRedacao || modelo),
    // 16/11: o modelo de decisão do Ollama ("Jev": tev1 4B, 0,2 s na placa) decide o caminho junto com o entendimento.
    // Nos 215 pedidos de outubro decidia melhor que o 9B (produto 98% × 89%); na régua de 16/11 (8 perguntas) mudou 1
    // caminho (a impressora 3D virou produto: 26 → 55 s, nota igual) — desligado; liga com "decisorDoNucleo": "tev1"
    decisorDoNucleo: String(cfg.decisorDoNucleo || '').trim(),
    decidir: (o) => ollama.decidir({ host: cfg.host, keepAlive: '30m', ...o }),
    // o tipo de cada fonte lida (24/11, fase 1): o Tev1 da placa (src/agent/tev1-da-placa.js); '' = as regras
    modeloTipoDeFonte: tev1.tipos,
    tipoDeFonteNaCpu: tev1.naCpu === true,
    // 07/12 (Davi: "paralelizar… no modelo principal"): no llama.cpp o modelo atende 4 pedidos juntos (slots) — 12 fontes
    // julgadas pelo Gemma 4 12B: em série 1,4 s, 4 de cada vez 0,67 s. No Ollama, o mesmo modelo atende em fila: uma por vez
    // o veredito de cada página guardado (08/12): a mesma página não é julgada de novo
    arquivoTiposDeFonte: this.userDataPath ? path.join(this.userDataPath, 'tipos-de-fonte.json') : '',
    tipoDeFonteParalelo: require('../llm/llamacpp').doLlamaCpp(modelo) ? 4 : 1,
    // 25/11 (o padrão, Ajustes → Pesquisa): o modelo principal julga cada fonte, uma por vez (src/agent/tipo-de-fonte.js)
    julgarFonte: tev1.principal
      ? async (prompt, { timeoutMs = 6000 } = {}) => {
          const r = await ollama.chat({ host: cfg.host, model: modelo, messages: [{ role: 'user', content: prompt }], json: true, pensar: false, temperature: 0, numCtx: 16384, numPredict: 24, manterVivo: cfg.manterModeloVivo, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
          return r.content;
        }
      : null,
    // em notícia (pergunta que muda com o tempo), com a data de cada fonte: 5 perguntas × 4 rodadas, nota 8.9 → 9.6
    // (midterms 5.7 → 8.8, as outras iguais), +5 s; desliga com "cruzarNoticias": false
    cruzarNoticias: cfg.cruzarNoticias !== false,
    // 30/10: quanto cada site levou para abrir (no relatório: os que sempre demoram ficam visíveis)
    lerPagina: async (url) => {
      const t = Date.now();
      let ok = false;
      let site = '';
      try {
        site = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        // endereço inválido: não conta
      }
      if (sitePulado(site)) return null;
      try {
        const p = await lerComCache(url, ctxWeb);
        ok = Boolean(p?.texto);
        return p;
      } finally {
        if (site) {
          const s = (tempos.sites[site] ||= { vezes: 0, ms: 0, falhas: 0 });
          s.vezes += 1;
          s.ms += Date.now() - t;
          if (!ok) s.falhas += 1;
          anotarLeitura(site, ok);
        }
      }
    },
    // olhar a tela (27/10): o pedido é sobre a tela e não veio imagem — o app fotografa (só o agente da
    // conversa aberta tem; a fila em segundo plano e a agenda não fotografam a tela sozinhas)
    capturarTela: typeof this.capturarTela === 'function'
      ? async () => {
        const rel = await this.capturarTela();
        if (!rel) return null;
        const arquivo = new Sandbox(cfg.workspace).resolve(rel);
        const texto = ocr?.instalado() ? await ocr.lerTexto(arquivo).catch(() => '') : '';
        return { nome: path.basename(rel), arquivo, base64: imagemParaOModelo(arquivo), texto };
      }
      : null,
    // 22/11: as páginas com o embedding delas (embeddinggemma; a memória segue no embedModel) e o reranker, se instalado
    embed: await embedDasPaginas(cfg, { signal, reranker: rerankerDe(this.userDataPath) }),
    // Reddit e fóruns cadastrados (dados/fontes-da-comunidade.json): "site:reddit.com …", "site:clubedohardware.com.br …"
    forumEmIngles: (texto) => forumEmInglesDoAssunto(texto, cfg),
    buscarNaComunidade: async (q) => {
      // 16/11: 4 fontes (a especializada no assunto vem primeiro e não tira os fóruns brasileiros); a busca que o modelo já
      // escreveu em inglês vai assim às fontes em inglês
      const ingles = !/[ãõçáéíóúâêàü]/i.test(q) && /\b(best|for|the|with|vs|review|good|budget|gaming|which|recommend\w*)\b/i.test(q);
      const lista = consultasNaComunidade(q, { config: cfg, maximo: 4, emIngles: ingles ? q : '' });
      const achados = await Promise.all(lista.map((c) => buscarUmaVez(c.consulta, { searxngUrl: cfg.searxngUrl, marginaliaKey: cfg.marginaliaKey, jinaKey: cfg.jinaKey, ollamaKey: cfg.ollamaKey, idioma: c.idioma }).then((x) => x.resultados).catch(() => [])));
      return achados.flat();
    },
  };
  // modelo sem visão (17/10, Llama 3.2 3B): nada de mandar imagem para ele
  const capacidades = await ollama.capacidades(cfg.host, modelo).catch(() => []);
  const enxerga = !capacidades.length || capacidades.includes('vision'); // sem a lista (Ollama antigo): tenta
  if (!enxerga) {
    deps.semVisao = `O modelo em uso (**${modelo}**) não enxerga imagens. Para perguntar sobre fotos, escolha um **Qwen 3.5** no seletor de modelo do topo — até o de 2B enxerga. Para ler o texto de prints e documentos, instale o **Tesseract** em Ajustes → Componentes.`;
  }
  // peças para impressão 3D (27/11, nucleo/peca-3d.js): o OpenSCAD gera numa pasta de rascunho; a peça final vai para
  // <pasta de trabalho>/pecas-3d/<nome>-<hora>/ e a foto e o STL para a pasta de imagens do app (o visualizador do chat)
  const openscad = openscadDe(this.userDataPath);
  if (openscad?.instalado()) {
    const rascunho = path.join(this.userDataPath, 'pecas-3d-rascunho', String(Date.now()));
    let versao = 0;
    deps.modeloDaPeca = modelo;
    deps.compilarPeca = async ({ codigo }) => {
      versao += 1;
      const r = await openscad.compilar({ codigo, pasta: rascunho, nome: `peca-${versao}` });
      return r.ok ? { ...r, fotosBase64: r.fotos.map((f) => fs.readFileSync(f).toString('base64')) } : r;
    };
    deps.lerPecaAnterior = async (rel) => fs.readFileSync(new Sandbox(cfg.workspace).resolve(rel), 'utf8');
    deps.guardarPeca = async ({ codigo, compilado, nome }) => {
      const base = String(nome).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'peca';
      const rel = `pecas-3d/${base}-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}`;
      const pasta = path.join(cfg.workspace, ...rel.split('/'));
      fs.mkdirSync(pasta, { recursive: true });
      fs.writeFileSync(path.join(pasta, `${base}.scad`), codigo);
      fs.copyFileSync(compilado.stl, path.join(pasta, `${base}.stl`));
      if (compilado.tresmf) fs.copyFileSync(compilado.tresmf, path.join(pasta, `${base}.3mf`));
      if (compilado.fotos[0]) fs.copyFileSync(compilado.fotos[0], path.join(pasta, `${base}.png`));
      fs.mkdirSync(this.dirImagens(), { recursive: true });
      const foto = nomeAleatorio('png');
      const stl = nomeAleatorio('stl');
      if (compilado.fotos[0]) fs.copyFileSync(compilado.fotos[0], path.join(this.dirImagens(), foto));
      fs.copyFileSync(compilado.stl, path.join(this.dirImagens(), stl));
      fs.rmSync(rascunho, { recursive: true, force: true });
      return { nome, foto: `augpt-img://${foto}`, stl, caminhos: { stl: `${rel}/${base}.stl`, tresmf: compilado.tresmf ? `${rel}/${base}.3mf` : null, scad: `${rel}/${base}.scad` } };
    };
  } else if (openscad) {
    deps.semOpenscad = 'Para criar peças para impressão 3D, o AuGPT usa o **OpenSCAD**, que roda no seu computador. Ele ainda não está instalado: em **Ajustes → Componentes → Peças 3D** é um clique (71 MB).';
  }
  // Fase 5: criar imagens com o FLUX.2 Klein (Ajustes → Componentes)
  // WebP da web (16/11): o ffmpeg do AuGPT converte para comparar e mostrar ao modelo
  if (this.userDataPath) imagens.definirFfmpeg(path.join(this.userDataPath, 'componentes', 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));
  const gerador = this.userDataPath ? new GeradorDeImagens(pastaPadrao(this.userDataPath)) : null;
  if (gerador?.instalado()) {
    // revisar e escolher a foto de referência pedem visão
    deps.revisoesDeImagem = cfg.revisarImagensCriadas === false || !enxerga ? 0 : 2;
    deps.ajustesDeImagem = { estilo: cfg.imagemEstilo, formato: cfg.imagemFormato, qualidade: cfg.imagemQualidade, semente: cfg.imagemSemente };
    deps.gerarImagem = async ({ prompt, largura, altura, semente, passos, referencias = [], legenda }) => {
      // o FLUX usa ~7 GB da placa: os modelos do Ollama saem antes (voltam sozinhos no próximo pedido)
      for (const m of await ollama.psModels(cfg.host).catch(() => [])) await ollama.unloadModel(cfg.host, m.name).catch(() => {});
      for (let i = 0; i < 20 && (await ollama.psModels(cfg.host).catch(() => [])).length; i += 1) await new Promise((ok) => setTimeout(ok, 250));
      // edição sem tamanho escolhido: o da imagem anexada, até 1024 no lado maior, múltiplo de 16
      if ((!largura || !altura) && referencias[0]) {
        try {
          const { width, height } = require('electron').nativeImage.createFromPath(referencias[0]).getSize();
          const escala = Math.min(1, 1024 / Math.max(width, height));
          [largura, altura] = [width, height].map((x) => Math.max(256, Math.round((x * escala) / 16) * 16));
        } catch {
          [largura, altura] = [1024, 1024];
        }
      }
      const nome = `${Array.from({ length: 32 }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]).join('')}.png`;
      const saida = path.join(this.dirImagens(), nome);
      fs.mkdirSync(this.dirImagens(), { recursive: true });
      const r = await gerador.gerar({ prompt, saida, largura: largura || 1024, altura: altura || 1024, semente, passos, referencias });
      // uma cópia na pasta de trabalho, para o usuário achar e usar
      let caminho = null;
      try {
        const pasta = path.join(cfg.workspace, 'imagens-criadas');
        fs.mkdirSync(pasta, { recursive: true });
        const base = String(legenda || 'imagem').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'imagem';
        caminho = path.join('imagens-criadas', `${base}-${Date.now()}.png`);
        fs.copyFileSync(saida, path.join(cfg.workspace, caminho));
      } catch {
        caminho = null;
      }
      return { uri: `augpt-img://${nome}`, base64: fs.readFileSync(saida).toString('base64'), ms: r.ms, caminho };
    };
    // fotos reais de referência: versão grande da busca de imagens; miniatura (menos de 300 px) fica de fora
    if (cfg.searxngUrl && enxerga) {
      deps.buscarReferencias = async (q) => {
        const candidatas = (await imagens.buscarImagens(q, { config: cfg, maximo: 12, grande: true })).slice(0, 8);
        const uris = await Promise.all(candidatas.map((c) => imagens.guardarImagem(c.url, { pagina: c.pagina, dir: this.dirImagens(), config: cfg }).catch(() => null)));
        const prontas = [];
        for (const [i, uri] of uris.entries()) {
          if (!uri || prontas.length >= 4) continue;
          const arquivo = path.join(this.dirImagens(), uri.replace(/^augpt-img:\/\//, ''));
          try {
            const { width, height } = require('electron').nativeImage.createFromPath(arquivo).getSize();
            if (Math.min(width, height) < 300) continue;
          } catch {
            if (fs.statSync(arquivo).size < 20000) continue; // fora do Electron: pelo tamanho do arquivo
          }
          prontas.push({ ...candidatas[i], arquivo, base64: imagemParaOModelo(arquivo) });
        }
        return prontas;
      };
    }
  } else if (gerador) {
    deps.semGerador = 'Para criar imagens, o AuGPT usa o FLUX.2 Klein, que roda no seu computador. Ele ainda não está instalado: em **Ajustes → Componentes → Criar imagens** dá para ver se a sua placa de vídeo comporta e instalar com um clique (cerca de 6 GB).';
  }
  // Fase 4: o pesquisador olha imagens da web (a busca de imagens é a do SearXNG)
  if (cfg.searxngUrl && cfg.imagensNasRespostas !== false && enxerga) {
    deps.buscarImagensParaVer = async (q) => {
      const candidatas = (await imagens.buscarImagens(q, { config: cfg, maximo: 8 })).slice(0, 6);
      const uris = await Promise.all(candidatas.map((c) => imagens.guardarImagem(c.url, { pagina: c.pagina, dir: this.dirImagens(), config: cfg }).catch(() => null)));
      return candidatas
        .map((c, i) => (uris[i] ? { ...c, base64: fs.readFileSync(path.join(this.dirImagens(), uris[i].replace(/^augpt-img:\/\//, ''))).toString('base64') } : null))
        .filter(Boolean)
        .slice(0, 3);
    };
  }
  // YouTube (Fase 3): só com o yt-dlp instalado em Ajustes → Componentes (ou na boas-vindas)
  const yt = this.userDataPath ? new YtDlp(path.join(this.userDataPath, 'componentes')) : null;
  if (yt?.instalado()) {
    deps.buscarNoYoutube = (q) => yt.buscarVideos(q, 5);
    deps.verVideo = (url) =>
      yt.verVideo(url).catch((err) => {
        throw Object.assign(err, { mudancaDoYouTube: pareceMudancaDoYouTube(err.stderr || err.message) });
      });
  }
  try {
    this.emit('inicio-rapido', { objetivo });
    // profundidade: seletor da tela inicial / painel ("Resposta direta" antigo = rápido)
    const modo = cfg.respostaDireta === true ? 'rapido' : cfg.modoDePesquisa || 'automatico';
    // imagens de referência dos ASSUNTOS que o modelo apontou no entendimento (pessoa, lugar,
    // produto, objeto…), buscadas em paralelo com a pesquisa — 15/10: antes era o texto da
    // pergunta, e "Esse fone é bom para jogar pubg?" buscava imagem de "Esse fone é bom…"
    let figuras = Promise.resolve([]);
    const emitirOriginal = deps.emit;
    deps.emit = (evento, dados) => {
      // 18/10: só os assuntos concretos que o entendimento escolheu (antes, sem assunto, a busca de
      // imagem ia pelo texto da pergunta e vinham fotos de "presidente" e "login no site"); até 3 no total
      if (evento === 'nucleo-entendimento' && dados?.precisaBuscar && dados.fotos?.length) {
        const lista = dados.fotos;
        const n = Math.max(1, Math.floor(3 / lista.length));
        figuras = imagens.comLimite(Promise.all(lista.map((a) => imagens.imagensDeReferencia(a, { config: cfg, dir: this.dirImagens(), n }).then((imgs) => (imgs.length ? { nome: a, imgs } : null)).catch(() => null))), 25000, []);
      }
      emitirOriginal(evento, dados);
    };
    // investigação com tempo (17/10): o usuário dá os minutos; o código pesquisa por partes até o tempo acabar
    const investigando = modo === 'investigacao' && !imagensDoPedido.length;
    // teste de rede (18/10): "teste minha internet", "mede meu ping" — o código mede, o modelo explica
    // as ações que o AuGPT executa (capacidades.js): pelo entendimento do modelo, pelo "sim" à oferta
    // da resposta anterior ou, como reserva, pelas palavras do pedido
    const normalizado = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const jogoDaConversa = () => jogoDoTexto(normalizado(`${objetivo} ${conversa.slice(-4).map((m) => m.content).join(' ')}`)) || 'aws';
    // as rotas que o código responde (rotas-do-codigo.js): a ordem da lista é a prioridade
    // tela em inglês (23/10): as rotas entendem e escrevem português. O pedido em inglês vira
    // português para a rota, e o texto dela não vai direto para a tela: sai traduzido no fim
    const emIngles = cfg.idiomaEfetivo === 'en';
    // o que as rotas viram e não responderam (5/11: as lojas sem o modelo exato) — o objeto vai por referência
    deps.diagnostico = {};
    // (a lista de utilitários já escreve em inglês: mostra na hora, ver noIdioma)
    const depsDasRotas = emIngles ? { ...deps, emit: (e, d) => (e === 'resposta-token' && !d?.noIdioma ? undefined : deps.emit(e, d)) } : deps;
    const emPortugues = async (texto) => (emIngles && traducao.pareceIngles(texto) ? (await traducao.paraPortugues(texto, deps.chamar)) || texto : texto);
    const contexto = (extra = {}) => ({ objetivo, conversa, deps: depsDasRotas, signal, pasta: this.userDataPath, jogo: jogoDaConversa(), dirImagens: this.dirImagens(), config: cfg, ...extra });
    // `ent` (23/10): o que o entendimento leu — os lugares servem de reserva ao mapa e ao clima
    // comoFerramenta (11/11): a leitura não vira a resposta — sem texto na tela e sem a explicação curta do utilitário
    // (o progresso "lendo…" continua aparecendo); o que foi lido volta em .texto para o escritor montar a resposta
    const depsDeFerramenta = { ...depsDasRotas, chamar: undefined, escrever: async () => '', emit: (e, d) => (e === 'resposta-token' ? undefined : deps.emit(e, d)) };
    deps.executarAcao = async (id, { pergunta, modo: modoDoTeste = null, confirmado = false, ent = null, comoFerramenta = false } = {}) => rotas.executar(id, contexto({ objetivo: await emPortugues(pergunta), modo: modoDoTeste, confirmado, ent, ...(comoFerramenta ? { deps: depsDeFerramenta } : {}) }));
    const aceitou = !investigando && !imagensDoPedido.length && catalogo.aceitouOferta(objetivo, conversa);
    // questão de prova (30/10): nenhuma rota do código — a prova colada tem palavra de tudo (espaço, cidade, preço)
    const prova = nucleo.questaoDeProva(objetivo);
    let escolha = !investigando && !aceitou && !imagensDoPedido.length && !prova ? rotas.escolherRota(contexto()) : null;
    let objetivoDaRota = objetivo;
    if (emIngles && !escolha && !investigando && !aceitou && !imagensDoPedido.length && traducao.pareceIngles(objetivo)) {
      const pt = await emPortugues(objetivo);
      const achada = pt !== objetivo && rotas.escolherRota(contexto({ objetivo: pt }));
      if (achada) [escolha, objetivoDaRota] = [achada, pt];
    }
    // a intenção que o código reconhece sem montar o pedido (23/10): o entendimento completa os lugares
    // (também quando a rota reconheceu e não achou: a segunda tentativa leva os lugares do modelo)
    deps.intencaoDoCodigo = !investigando && !aceitou && !prova ? rotas.intencao(objetivoDaRota) : null;
    // a ação que o entendimento escolheu dentro da pesquisa (23/10: "onde fica iconha?" → mapa) fica com o nome dela no registro
    // identificar a imagem anexada e buscar parecidas (16/11, Davi: "buscar na web com exatidão a imagem e me dizer
    // o que ela é", "envio uma imagem e o modelo busca por similares, como o Google") — ver identificar-imagem.js
    const fotoAnexada = imagensDoPedido.find((i) => i.base64);
    // com muito texto lido pelo OCR, é print ou documento: a visão de sempre (com o OCR) responde
    const muitoTexto = String(fotoAnexada?.texto || '').replace(/\s+/g, ' ').trim().length > 160;
    const identificar = !deps.semVisao && !muitoTexto && identificarImagem.pedidoDeIdentificacao(objetivo, Boolean(fotoAnexada));
    const comParecidas = identificar
      ? await identificarImagem.identificarImagem({ pergunta: objetivo, imagem: fotoAnexada, parecidas: identificar.parecidas, deps: depsDasRotas, dir: this.dirImagens(), config: cfg }).catch(() => null)
      : null;
    const pelaPesquisa = async () => ({ rota: 'pesquisa', ...(await nucleo.responder({ pergunta: aceitou?.id === 'pesquisa' ? aceitou.pergunta : objetivo, conversa, modo, tamanho: cfg.modoResposta || 'normal', deps, imagens: imagensDoPedido })) });
    const r = comParecidas
      ? comParecidas
      : aceitou && aceitou.id !== 'pesquisa'
      ? (await deps.executarAcao(aceitou.id, { pergunta: aceitou.pergunta || objetivo, modo: aceitou.modo, confirmado: true })) || (await pelaPesquisa())
      : investigando
      ? { ...(await investigar({ pergunta: objetivo, conversa, minutos: Number(cfg.minutosDeInvestigacao) || 10, tamanho: cfg.modoResposta || 'normal', deps })), rota: 'investigacao' }
      : escolha
      ? (await rotas.responderPelaRota(contexto({ objetivo: objetivoDaRota }), escolha)) || (await pelaPesquisa())
      : await pelaPesquisa();
    // o relatório completo vira PDF na pasta de trabalho, anexado à resposta
    let relatorioPdf = null;
    if (r.relatorio) {
      try {
        const data = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        const base = String(r.relatorio.titulo || 'investigacao').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'investigacao';
        relatorioPdf = path.join('investigacoes', `${base}-${data}.pdf`);
        // o gerador de PDF já põe o título no topo: o "# título" do relatório sai
        const buffer = gerarPdf({ conteudo: r.relatorio.markdown.replace(/^# .*\n+/, ''), titulo: r.relatorio.titulo });
        const alvo = new Sandbox(cfg.workspace).resolve(relatorioPdf);
        fs.mkdirSync(path.dirname(alvo), { recursive: true });
        fs.writeFileSync(alvo, buffer);
        this.emit('arquivo-criado', { nome: path.basename(alvo), relativo: relatorioPdf, bytes: buffer.length });
      } catch (err) {
        relatorioPdf = null;
        this.emit('aviso', { texto: `Não consegui gravar o relatório em PDF: ${err.message}` });
      }
    }
    if (!r.texto) throw new Error('a escrita veio vazia');
    // o texto montado pelo código (as rotas) sai em inglês, em streaming; a investigação já escreve no idioma
    if (emIngles && r.doCodigo && !r.noIdioma) {
      const ofertasDePesquisa = [...r.texto.matchAll(/Quer que eu pesquise \*\*(.+?)\*\*\? É só responder \*\*"sim"\*\*\./g)].map((m) => [m[0], catalogo.ofertaDePesquisa(m[1], 'en')]);
      r.texto = await traducao.paraIngles(r.texto, {
        escrever: deps.escrever,
        fixos: [...catalogo.ofertasBilingues(), ...ofertasDePesquisa],
        traduzirFixo: require('./i18n-do-app').emIngles, // títulos e séries dos gráficos
        onPedaco: (pedaco) => deps.emit('resposta-token', { pedaco }),
        onFalha: (motivo) => this.emit('aviso', { texto: motivo }),
      });
    }
    // trava de promessa: o AuGPT não oferece o que não faz (capacidades.js)
    // 21/10: o modelo pequeno escreveu "### #### 1. Setup Híbrido" — o título duplo não virava cartão (sem cartão, sem foto)
    if (r.produto) r.texto = r.texto.replace(/^#{1,3}\s+(?=#### \d+\.\s)/gm, '');
    // o que o modelo escreveu (não as rotas): sem abertura de enchimento e sem negar o que o AuGPT faz (23/10)
    if (!r.doCodigo) {
      r.texto = catalogo.semEnchimento(r.texto);
      const negacoes = catalogo.conferirNegacoes(r.texto, emIngles ? 'en' : 'pt');
      if (negacoes.tiradas.length) {
        r.texto = negacoes.texto;
        this.emit('aviso', { texto: `negação de um recurso do AuGPT, tirada da resposta: ${negacoes.tiradas.join(' | ').slice(0, 300)}` });
      }
    }
    r.texto = semPalavrao(r.texto, objetivo);
    const promessas = catalogo.conferirPromessas(r.texto);
    if (promessas.tiradas.length) {
      r.texto = promessas.texto;
      this.emit('aviso', { texto: `promessa fora do que o AuGPT faz, tirada da resposta: ${promessas.tiradas.join(' | ').slice(0, 300)}` });
    }
    // produto: uma foto em cada cartão "#### N. Nome"; o resto: a imagem de cada assunto no topo
    const limparNome = (t) => String(t).replace(/[*_[\]]/g, '').trim();
    const nomes = r.produto ? [...r.texto.matchAll(/^#### \d+\. (.+)$/gm)].map((m) => limparNome(m[1])) : [];
    // fotos e "onde comprar" (17/10) ao mesmo tempo: o preço de hoje vem da página de cada loja
    const lojasDosProdutos = nomes.length && cfg.ondeComprar !== false
      ? imagens.comLimite(Promise.all(nomes.slice(0, 6).map((n) => ondeComprar(n, { ler: (url) => lerComCache(url, ctxWeb) }).catch(() => []))), 35000, [])
      : Promise.resolve([]);
    // o assunto vai junto na busca da foto ("Clean Minimalist White Build" sozinho trazia um prédio)
    const contextoDasFotos = (r.assuntos || []).slice(0, 2).join(' ') || r.entendimento?.pergunta || objetivo;
    const fotos = nomes.length ? await imagens.comLimite(imagens.imagensDosProdutos(nomes, { config: cfg, dir: this.dirImagens(), contexto: String(contextoDasFotos).slice(0, 60) }), 20000, new Map()) : new Map();
    const precosNasLojas = new Map((await lojasDosProdutos).map((achados, i) => [nomes[i], achados]));
    // pergunta de preço de UM produto, sem cartões (18/10: "melhor preço para a rtx 5080" saiu com
    // preços inventados e sem link): o preço de hoje nas lojas vai no topo, pelo assunto entendido
    const pedePreco = /\b(pre[çc]os?|quanto custa|onde comprar|link de compra|mais barat\w*|comprar)\b/i.test(objetivo);
    // e no veredito de um produto ("X é bom para Y?", 23/11): o preço de hoje dele, sem cartão
    const doAssunto = r.avaliado ? [r.avaliado] : r.assuntos || [];
    const achadosDoAssunto = !nomes.length && (pedePreco || r.avaliado) && cfg.ondeComprar !== false && doAssunto.length
      ? (await imagens.comLimite(Promise.all(doAssunto.slice(0, 2).map((a) => ondeComprar(a, { ler: (url) => lerComCache(url, ctxWeb) }).catch(() => []))), 30000, [])).find((x) => x.length) || []
      : [];
    const linhaDoAssunto = linhaOndeComprar(achadosDoAssunto);
    // o "atual" do texto bem abaixo do preço de hoje nas lojas: as páginas lidas eram antigas (2/11)
    const precoAntigo = avisoDePrecoAntigo(r.texto, achadosDoAssunto);
    if (precoAntigo) r.texto = `${r.texto.trim()}\n\n${precoAntigo}`;
    // 5/11 (no app): as lojas não tinham o modelo e a pesquisa também ficou sem preço — o motivo aparece
    if (deps.diagnostico?.lojas && r.rota === 'pesquisa' && !/R\$\s?\d/.test(r.texto)) r.texto = `${r.texto.trim()}\n\n${notaSemNasLojas(deps.diagnostico.lojas, emIngles)}`;
    // a mesma resposta da vez anterior (4/11: "qual o preço hoje dessa fonte?" abriu igual à anterior): só o aviso
    const anterior = [...conversa].reverse().find((m) => m.role === 'assistant')?.content;
    // peça 3D ajustada (27/11): a mesma peça com uma fresta tem as mesmas medidas e quase o mesmo código — não é repetição
    if (r.rota === 'pesquisa' && r.modo !== 'peca3d' && mesmaResposta(anterior, r.texto)) {
      r.texto = emIngles
        ? '*I searched again and found nothing new: my previous answer still stands. Try other words — the exact model, a store or a site.*'
        : '*Pesquisei de novo e não apareceu nada novo: a resposta anterior continua valendo. Tente com outras palavras — o modelo exato, uma loja ou um site.*';
    }
    // 21/10: resposta visual que não é de produto ("os 5 setups mais bonitos", "lugares para visitar"):
    // com itens numerados e o entendimento dizendo que imagem ajuda, cada item ganha a sua foto
    const RE_ITEM = /^(#{2,4})\s+(\d+)\.\s+(.+)$/gm;
    const pedidoVisual = r.entendimento?.imagemAjuda || /\b(bonit\w*|lind\w*|inspira\w*|refer[eê]ncias?|decora\w*|apar[eê]ncia|estilos?|design|visual|lugares|paisage\w*|destinos?|setups?)\b/i.test(objetivo);
    const itensVisuais = !nomes.length && pedidoVisual && cfg.imagensNasRespostas !== false ? [...r.texto.matchAll(RE_ITEM)].map((m) => limparNome(m[3]).replace(/\s*[—–:].*$/, '')) : [];
    const fotosDosItens = itensVisuais.length >= 2
      ? await imagens.comLimite(imagens.imagensDosItens(itensVisuais.slice(0, 6), { config: cfg, dir: this.dirImagens(), contexto: String(contextoDasFotos).slice(0, 60) }), 25000, new Map())
      : new Map();
    const comItens = fotosDosItens.size
      ? r.texto.replace(RE_ITEM, (linha, h, n, nome) => {
          const img = fotosDosItens.get(limparNome(nome).replace(/\s*[—–:].*$/, ''));
          return img ? `${linha}\n${imagens.marcacao(limparNome(nome), img)}\n` : linha;
        })
      : r.texto;
    const doTopo = r.buscou && !nomes.length && !fotosDosItens.size ? (await figuras).filter(Boolean) : [];
    const comCartoes = nomes.length
      ? r.texto.replace(/^#### \d+\. (.+)$/gm, (linha, nome) => {
          const img = fotos.get(limparNome(nome));
          const lojas = linhaOndeComprar(precosNasLojas.get(limparNome(nome)) || []);
          return `${linha}${img ? `\n${imagens.marcacao(limparNome(nome), img)}\n` : ''}${lojas ? `\n${lojas}\n` : ''}`;
        }).split(/(?=^#### \d+\. )/m).map(semPrecoComLoja).join('')
      : comItens;
    // gráfico protegido: o link das citações e o glossário não entram no JSON dele
    const corpo = protegerGraficos(linhaDoAssunto ? `${linhaDoAssunto}\n\n${comCartoes}` : comCartoes, (t) => explicarTermos(comLinks(t, r.fontes)));
    // as imagens de todos os assuntos numa linha só: o renderer monta o carrossel (md.js)
    const marcas = doTopo.flatMap((x) => x.imgs.map((img) => imagens.marcacao(x.nome, img)));
    const comFoto = marcas.length ? `${marcas.join(' ')}\n\n${corpo}` : corpo;
    // vídeos que a pesquisa assistiu: miniatura que vira o player no clique (md.js, "{yt:ID}")
    const assistidos = r.fontes.filter((f) => f.video && f.lido).slice(0, 3);
    const miniaturas = await imagens.comLimite(
      Promise.all(assistidos.map((f) => imagens.guardarImagem(`https://i.ytimg.com/vi/${idDoVideo(f.url)}/hqdefault.jpg`, { dir: this.dirImagens(), config: cfg }).catch(() => null))),
      15000,
      []
    );
    const videos = assistidos.length
      ? `\n\n**${cfg.idiomaEfetivo === 'en' ? 'Videos' : 'Vídeos'}**\n${assistidos
          .map((f, i) => (miniaturas[i] ? `${imagens.marcacao(`▶ ${f.titulo}`, miniaturas[i])}{yt:${idDoVideo(f.url)}}` : `- [▶ ${String(f.titulo).replace(/[[\]]/g, '')}](${f.url})`))
          .join('\n')}`
      : '';
    const comVideos = `${comFoto}${videos}`;
    const comRelatorio = r.relatorio
      ? `${comVideos}\n\n${relatorioPdf ? `**Relatório completo em PDF:** \`${relatorioPdf}\` — ${r.secoes.length} partes, ${r.fontes.length} fontes, ${Math.max(1, Math.round(r.gastoS / 60))} min de pesquisa${r.interrompida ? ' (interrompida antes do fim)' : ''}.` : ''}`
      : comVideos;
    // 23/10 (agenda): pesquisa sobre algo que ainda vai acontecer ("quando sai a RTX 60?") termina
    // oferecendo acompanhar; o "sim" vira um item da agenda (aceitouOferta → rota agenda)
    const assuntoDoEvento = (r.rota || 'pesquisa') === 'pesquisa' && agendaNoChat.pedeAcompanhar(objetivo) ? (r.assuntos || r.entendimento?.assuntos || [])[0] : null;
    const comOferta = assuntoDoEvento ? `${comRelatorio}\n\n${agendaNoChat.ofertaDeAcompanhar(assuntoDoEvento, emIngles ? 'en' : 'pt')}` : comRelatorio;
    const final = r.fontes.length ? `${comOferta}\n\n---\n**${cfg.idiomaEfetivo === 'en' ? 'Sources' : 'Fontes'}**\n${r.fontes.map((f) => `${f.n}. [${String(f.titulo || f.url).replace(/[[\]]/g, '')}](${f.url})`).join('\n')}` : comOferta;
    this.emit('nucleo-fim', { modo, rota: r.rota || 'pesquisa', ms: Date.now() - inicio, fontes: r.fontes.length, entendimento: r.entendimento, tempos });
    await this.fotografarModelos();
    this.emit('concluido', { resumo: final, resposta: true, iteracoes: 0, uso: this.uso, verificacao: null, confianca: null });
    this.rodando = false;
    return { ok: true, resumo: final };
  } catch (err) {
    if (signal.aborted) {
      this.rodando = false;
      this.emit('interrompido', { iteracoes: 0, uso: this.uso });
      return { ok: false, motivo: 'interrompido' };
    }
    if (escreveu) this.emit('resposta-reinicia', { motivo: 'o núcleo de pesquisa falhou — seguindo pelo caminho antigo' });
    this.emit('aviso', { texto: `Núcleo de pesquisa falhou: ${err.message}. Seguindo pelo caminho antigo.` });
    return null;
  }
}

module.exports = { responderPeloNucleo, chaveDaBusca, sitePulado, anotarLeitura };
