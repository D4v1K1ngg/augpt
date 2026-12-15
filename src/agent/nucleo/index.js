'use strict';

/**
 * Núcleo de pesquisa (15/10) — substitui o caminho de pesquisa antigo (regras
 * de rota, níveis do automático, motor de pesquisa, montador de resposta).
 * Desenho tirado dos projetos de referência lidos em 14–15/10:
 *   1. ENTENDER (Perplexica, Open WebUI): uma chamada diz se precisa buscar e
 *      reescreve a pergunta para fazer sentido sozinha ("e ele?" → "e o Tesla?").
 *      Na dúvida, busca.
 *   2. PESQUISAR (Perplexica, Local Deep Research): o MODELO conduz com
 *      ferramentas nativas do Ollama — buscar_na_web (até 3 buscas por vez),
 *      ler_pagina (com um foco) e pronto. O código só executa. Rodadas: 2
 *      (rápido), 6 (normal), 12 (profundo).
 *   3. SELECIONAR (GPT Researcher, Open WebUI): trechos escolhidos por palavra
 *      exata + semelhança de significado (ranking.js), sem chamar o modelo
 *      para cada página.
 *   4. ESCREVER (GPT Researcher, Perplexica): UMA chamada, com as fontes
 *      numeradas, livre na forma; nada de reescrita depois.
 * Tudo que fala com rede ou modelo vem por `deps` — a bancada usa dublês.
 */

const { pedacos, pedacosComSecao, ordenar, normalizar: normalizarTermos } = require('./ranking');
const peca3d = require('./peca-3d');
const { produtosDoPedido } = require('../serie-de-precos');
const { idDoVideo } = require('../../ytdlp');
const { qualidadeDoDominio, tipoDaPagina } = require('../../tools/search');

/*
 * Credibilidade no núcleo (19/10, revisão da pesquisa): a tabela de 742 domínios (portais de
 * notícia falsa do corpus Fake.br/USP, sátira, bloqueados) e o peso por tipo de site (órgão
 * oficial > universidade > imprensa > blog, rede social) só valiam no caminho antigo; o núcleo
 * escolhia o que ler só pela semelhança com a pergunta. Agora a relevância continua mandando, a
 * qualidade do site desempata e soma, notícia falsa e domínio bloqueado não entram, e um site só
 * ocupa 2 lugares da lista. Na busca da comunidade, fórum e rede social não perdem ponto: ali
 * eles são o que se procura.
 */
const RISCO_FORA = new Set(['alto', 'bloqueado']);
// 07/12 (1.450 leituras dos registros: metade abre em 0,9 s, 75% em 2,2 s, 90% em 4,6 s): 8 s → 6 s e a folga 3 s → 2 s. A
// página atrasada continua por trás e entra na escrita se chegar antes dela
const PRAZO_DA_PAGINA_MS = 6000;
// depois que uma página da rodada fica pronta, quanto as outras ainda podem demorar (27/10)
const FOLGA_DA_RODADA_MS = 2000;
function comCredibilidade(ordenados, { comunidade = false, maximo = 8, porSite = 2, jaVistos = [], oficiais = [], recomendacao = false, porTipo = true } = {}) {
  const contagem = new Map();
  for (const f of jaVistos) contagem.set(dominio(f.url), (contagem.get(dominio(f.url)) || 0) + 1);
  return ordenados
    .map((r) => {
      const q = qualidadeDoDominio(r.url);
      const peso = comunidade && /fórum|rede social|blog/.test(q.tipo) ? 3 : q.peso;
      // 30/10: a pergunta cita a marca ou o órgão — o site oficial dele passa na frente ("fone da Bose" → bose.com)
      const oficial = doSiteOficial(r.url, oficiais);
      // 14/11: o tipo da página — lista de afiliado desce, teste próprio sobe, comunidade sobe em produto (search.tipoDaPagina)
      const pagina = tipoDaPagina({ url: r.url, titulo: r.titulo || r.f?.titulo || '', resumo: r.resumo || r.f?.resumo || '' }, { recomendacao: recomendacao || comunidade });
      if (!porTipo) pagina.ajuste = 0;
      const tipo = [oficial ? `${q.tipo} · site oficial` : q.tipo, pagina.tipo].filter(Boolean).join(' · ');
      return { ...r, qualidade: tipo, alerta: q.alerta || null, notaFinal: (r.nota || 0) + (peso - 3) * 0.03 + (oficial ? 0.2 : 0) + pagina.ajuste };
    })
    .filter((r) => !RISCO_FORA.has(r.alerta?.risco))
    .sort((a, b) => b.notaFinal - a.notaFinal)
    .filter((r) => {
      const d = dominio(r.url);
      const n = contagem.get(d) || 0;
      if (n >= porSite) return false;
      contagem.set(d, n + 1);
      return true;
    })
    .slice(0, maximo);
}
const { tituloCita } = require('../../tools/imagens');
const { oficiaisDaPergunta, doSiteOficial } = require('../../tools/imitacao');
const { separarGraficos, recolocarGraficos, graficoDoTexto, pedeGrafico, INSTRUCAO_DE_GRAFICO, INSTRUCAO_DE_VISUAL } = require('./graficos');
const capacidades = require('../capacidades');
const { pareceIngles } = require('../traducao');
const { classificarFontes } = require('../tipo-de-fonte');
const { ondeOsEntusiastas } = require('../../tools/comunidade');

/**
 * Profundidade da pesquisa (15/10, a partir do Perplexica — modo qualidade:
 * "nunca pare antes de 5–6 rodadas", ângulos definidos — e do Local Deep
 * Research — várias leituras por tema). `minBuscas`: o código não aceita
 * "pronto" antes disso; `leituras`: teto de páginas lidas; `comunidade`:
 * tópicos da comunidade lidos em pedido de produto. `minLeituras` (Fase 2,
 * 16/10): páginas lidas de verdade antes da escrita — o resumo do buscador
 * tem 2 linhas e a resposta saía apoiada nele; o que o modelo não ler, o
 * código lê.
 */
const MODOS = {
  rapido: { rodadas: 2, minBuscas: 0, leituras: 2, minLeituras: 0, comunidade: 1 },
  normal: { rodadas: 6, minBuscas: 2, leituras: 5, minLeituras: 3, comunidade: 2 },
  profundo: { rodadas: 12, minBuscas: 5, leituras: 10, minLeituras: 6, comunidade: 3 },
};
const RODADAS = Object.fromEntries(Object.entries(MODOS).map(([k, v]) => [k, v.rodadas]));
// os ângulos do modo profundo (Perplexica, research_strategy)
const ANGULOS = 'o que é e visão geral; especificações e dados técnicos; comparação com alternativas; novidades recentes; opinião de especialistas e reviews; experiência de quem usa; limitações e críticas; preço';
const dominio = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

/* ------------------------------ 1. entender ------------------------------ */

function pedidoDeEntendimento({ pergunta, conversa = [], hoje }) {
  const historico = conversa
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'Usuário' : 'Assistente'}: ${String(m.content || '').slice(0, 400)}`)
    .join('\n');
  // "será que ELA vai ficar com qual valor?" (2/11, conversa real: o dólar no começo, a RTX 5070 Ti logo antes —
  // o "ela" foi lido como o dólar e as 8 buscas foram de câmbio): o pronome é do assunto MAIS RECENTE
  const anterior = [...conversa].reverse().find((m) => m.role === 'user')?.content;
  const temPronome = /\b(ela|ele|elas|eles|dela|dele|delas|deles|nela|nele|isso|isto|essa|esse|essas|esses|este|esta|aquela|aquele|o mesmo|a mesma|it|its|this|that|they|them)\b/i.test(String(pergunta || ''));
  const dicaDoPronome = anterior && temPronome ? `\nATENÇÃO: a última mensagem usa pronome ("ela", "dele", "isso"…). Ele se refere ao assunto da mensagem MAIS RECENTE do usuário antes desta — "${String(anterior).slice(0, 200)}" —, não ao começo da conversa. Use esse assunto na "pergunta" reescrita e nas "buscas".\n` : '';
  // 10/11: as regras fixas vêm PRIMEIRO e o que muda (data, conversa, mensagem) no FIM — o Ollama reaproveita o
  // começo igual entre uma pergunta e outra (antes a mensagem entrava na posição 85 de 10.500: 1% reaproveitado)
  // 14/12: "como otimizar o Windows" sai com precisa_buscar false e sem "buscas" (o código pesquisa do mesmo jeito). NÃO
  // "corrigir" só isto: pedindo as buscas a etapa acertou 60 de 60, mas a resposta piorou — gabarito 77 → 64 de 122, e
  // 119 → 101 de 182 sem o atalho da leitura —, porque o pesquisador faz menos rodadas (Gemma 4 12B, 56 pesquisas)
  return `Você vai ler uma conversa e a ÚLTIMA MENSAGEM do usuário (elas vêm no fim, depois das regras).

Responda SÓ com um JSON:
{"precisa_buscar": true ou false, "conversa": true ou false, "produto": true ou false, "criar_imagem": true ou false, "muda_com_o_tempo": true ou false, "sobre_o_usuario": true ou false, "sobre_a_tela": true ou false, "imagem_ajuda": true ou false, "acao": "", "sugerir": "", "assuntos": ["..."], "lugares": ["..."], "buscas": ["..."], "partes": ["..."], "pergunta": "a última mensagem reescrita para fazer sentido sozinha, sem depender da conversa"}

- O AuGPT roda no computador do usuário e EXECUTA estas ações:
${capacidades.listaParaEntender()}
- "acao": o nome de uma dessas ações quando o usuário pede que o AuGPT a faça agora, mesmo como pergunta ("você consegue ver como está a minha internet?", "mede meu ping no PUBG", "o que está usando minha rede?"). Senão, "".
- "sugerir": quando o usuário NÃO pediu a ação, mas ela ajudaria muito no que ele quer (ex.: "como melhorar minha internet para jogar?" → "teste_de_rede"), o nome dela. Senão, "".
- "calendario", "clima" e "mapa" respondem a pergunta com um cartão: data ou feriado → "acao": "calendario"; tempo, chuva ou temperatura de uma cidade → "acao": "clima"; onde fica um lugar, distância, rota ou quanto tempo leva de um lugar a outro → "acao": "mapa" (ex.: "onde fica iconha?" → "mapa"; "e amanhã, chove lá?" depois de falar de Recife → "clima").
- "lugares": as cidades, países, endereços e pontos citados ou que a conversa deixou claros, com o estado ou país quando o usuário disse, na ordem em que aparecem (origem antes do destino), já resolvidos: o nome do lugar em si, nunca a descrição. Ex.: "onde fica a cidade de Iconha-ES?" → ["Iconha, ES"]; "quanto tempo de Campinas até Santos?" → ["Campinas", "Santos"]; "onde fica a capital da Bahia?" → ["Salvador, BA"] (não "Bahia"); "e o clima lá?" depois de falar de Recife → ["Recife"]. Sem lugar, [].

- "muda_com_o_tempo" é true quando a resposta certa hoje pode ser diferente da de alguns meses atrás: notícia, resultado, placar, eleição, cotação, preço, previsão, lançamento, versão mais nova, quem ocupa um cargo, situação atual de algo. Fato histórico, definição, ciência e como algo funciona: false.
- "sobre_o_usuario" é true quando a resposta depende de algo do próprio usuário: o computador, o celular, o carro, a cidade, o curso, a rotina ou o que ele já tem ("meu PC", "no meu celular", "pra minha cidade").
- "sobre_a_tela" é true quando o usuário pede para você olhar o que está na tela do computador dele AGORA, com quaisquer palavras ("o que é isso na minha tela?", "dá uma olhada aqui", "o que estou vendo?", "que erro é esse que apareceu?", "me ajuda com isso que está aberto"). É false para perguntas sobre telas em geral ("o que é a tela azul?", "melhor tela para jogos", "trocar a tela do celular").
- "imagem_ajuda" é true quando ver uma foto ajuda a entender a resposta (um produto, um lugar, um animal, um objeto, uma pessoa conhecida, uma obra). Notícia, política, conta, conceito, passo a passo e pedido sobre um site: false.

- "criar_imagem" é true quando o usuário pede para CRIAR, gerar, desenhar, ilustrar ou editar uma imagem (logo, desenho, foto artística, transformar a foto anexada). Pedir para MOSTRAR ou achar uma foto que já existe ("mostre uma foto da Torre Eiffel") é false.

- "assuntos": de 0 a 4 coisas concretas de que a pergunta trata e que têm uma imagem — pessoa, lugar, produto ou modelo, objeto, animal, obra, veículo — com o nome completo e já resolvido pela conversa (com o nome que o usuário usou). Ideia abstrata, conta ou assunto genérico ("inflação", "como funciona") não entra; país, cidade ou empresa citados só como contexto ("no Brasil", "da Nvidia") também não.

- "produto" é true quando o usuário quer escolher, comparar, avaliar ou conhecer produtos ou itens para comprar ou usar (fone, mouse, celular, geladeira, carro, um modelo específico…). Para explicação, notícia, pessoa, história ou como algo funciona, false.

- "conversa" é true quando o usuário quer CONVERSAR com você, não saber um dado: sua opinião ("você acha que vale a pena aprender violão depois dos 30?"), como ele se sente ("estou cansado hoje"), um conselho pessoal, ajuda para pensar ou decidir algo da vida dele, ideias, piada, papo. Pedido de fato, número, notícia, produto ou de algo atual: false. Com "conversa" true, "precisa_buscar" é false.
- "precisa_buscar" é true para pedido de informação que você pode não ter ou que pode ter mudado: produto, preço, recomendação, notícia, pessoa, lugar, história, dado ou número. Seu conhecimento pode estar desatualizado, então isso vale conferir. (A explicação de um conceito estável é a exceção — veja abaixo.)
- "partes": quando "precisa_buscar" é true, as coisas que a resposta precisa trazer para responder TUDO o que foi pedido, de 1 a 4, curtas e concretas (ex.: "faz uma análise do preço da RTX 5070 Ti desde o lançamento e estime o da Black Friday" → ["preço de lançamento da RTX 5070 Ti", "preço de hoje da RTX 5070 Ti", "estimativa de preço da RTX 5070 Ti na Black Friday"]). Pergunta de uma coisa só: uma parte. Senão, []. Só o que o usuário PEDIU: não acrescente assunto vizinho que ele não citou (ex.: "como otimizar o Windows para jogos" é UMA parte — não acrescente internet, ping ou trocar peças).
- "buscas": quando "precisa_buscar" é true, de 1 a 3 buscas curtas para a web (como alguém digitaria no Google), de ângulos diferentes, com as condições que o usuário deu (modelo, ano, país, orçamento); para tecnologia e produtos, uma delas em inglês. Senão, [].
- "precisa_buscar" é false SÓ para: conversa, saudação ou agradecimento, conta de matemática, tradução ou revisão de um texto que o usuário mandou, escrever um texto criativo, algo que a própria conversa já respondeu, ou a EXPLICAÇÃO de um conceito que não muda com o tempo e que você conhece bem — como algo funciona em geral ("como funciona um SSD?", "como funciona o Wi-Fi?"), o que é uma coisa ("o que é uma tela AMOLED?"), por que algo acontece ("por que o céu é azul?"). Continua true se a explicação depende de um produto ou modelo específico, de algo lançado ou mudado nos últimos anos, de datas, números ou pessoas, ou se você não tem certeza. Na dúvida, true.
- Em "pergunta", troque "ele", "isso", "o outro" pelo que eles são na conversa e traga o que a conversa já disse: por exemplo, depois de "qual o melhor <tipo de produto> para <uso>?", a mensagem "e quanto ao <modelo>?" vira "o <modelo> é bom como <tipo de produto> para <uso>, e quanto custa?" (use os nomes reais da conversa, nunca os deste exemplo). Mantenha o resto como o usuário escreveu.
- Se a ÚLTIMA MENSAGEM for longa (mais de 400 letras: um texto ou uma prova colada), devolva "pergunta": "" — o AuGPT usa a mensagem como veio (reescrever um texto longo não cabe na resposta).

Hoje é ${hoje}.
${historico ? `\nCONVERSA ATÉ AGORA:\n${historico}\n` : ''}${dicaDoPronome}
ÚLTIMA MENSAGEM: ${String(pergunta).slice(0, 1500)}

Responda SÓ com o JSON.`;
}

// o que pode ficar sem pesquisa: saudação, agradecimento, conta, tradução/revisão de texto, texto criativo
const SEM_BUSCA = /^\s*(oi|ol[aá]|bom dia|boa (tarde|noite)|e a[ií]|obrigad[oa]|valeu|vlw|tchau|ok|beleza|blz|show|legal|perfeito)\b[\s!.?]*$|^[\d\s.,+\-*/x×÷^%()=?]+$|\b(traduz|traduza|tradu[cç][aã]o|revise|revisar|corrija|reescreva|resuma este|resuma o texto|escreva um (poema|texto|conto|e-?mail|mensagem)|crie uma (hist[oó]ria|poesia|piada))\b/i;
// questão de exatas com a conta inteira no enunciado (18/10: a prova de 10
// questões pesquisou "Questão 6 matemática vestibular" e listou como fonte um
// editor de PDF e um app de formulários): resolve, não pesquisa
// questão de prova com alternativas, de qualquer matéria (30/10, registros do Davi: uma prova da OAB colada caiu
// em "consultar o PC") — não usa rota do código. Pesquisar continua: sem fontes, o modelo citou artigo de lei
// que parecia inventado; só a de exatas (a conta está no enunciado) responde sem pesquisa.
// "a)", "(a)" e também "a." (18/11: a prova do Davi vinha com "a. \tRealizar a comunicação…" e não era reconhecida)
const ALTERNATIVAS = /(?:^|\n)\s*[•\-*]?\s*\(?[A-Ea-e][).]\s+\S/;
// (número de lei, decreto ou resolução — "Lei nº 8.906/94" — não é conta)
const SEM_NUMERO_DE_LEI = (t) => String(t).replace(/\b(lei|decreto|resolu[cç][aã]o|portaria|medida provis[oó]ria|mp|s[uú]mula|art(igo)?s?\.?)\s*(complementar\s*)?(n[ºo°.]*\s*)?[\d.\/-]+/gi, ' ');
const QUESTAO_DE_EXATAS = (t) => /\bquest[aã]o\s*\d/i.test(t) && /\\\(|\\\[|\\frac|\^|\b\d+\s*[=+*/x×]\s*\d|\b[a-z]\s*[=+]\s*\d|\bf\(x\)|\blog_?\d|\bmatriz\b/i.test(SEM_NUMERO_DE_LEI(t));
// "Questão 1", "Pergunta 1", "Exercício 1" (18/11: "Pergunta 1 … a. b. c." caiu nos ajustes da placa de rede)
const QUESTAO_DE_PROVA = (t) => QUESTAO_DE_EXATAS(t) || (/\b(quest[aã]o|pergunta|exerc[ií]cio)\s*\d/i.test(t) && ALTERNATIVAS.test(t));
// sobre o próprio AuGPT e conta direta (23/10, histórico: "Quem é você?" fez 6 buscas e citou a Wikipédia)
const SOBRE_O_AUGPT = /^\s*(quem (é|e) (voc[eê]|vc|o augpt)|o que (voc[eê]|vc) (é|e)(?![a-zà-ú])|como (voc[eê]|vc) funciona|quem (te|o) (criou|fez|desenvolveu)|qual (é |e )?(o )?seu nome|voc[eê] (é|e) (uma )?(ia|intelig|rob[oô]))/i;
const CONTA_DIRETA = /^\s*(resolva|calcule|quanto (é|e|da|dá)|derive|integre|simplifique|fatore)(?![a-zà-ú])[^?]*[\d=+\-*/^√]/i;
const PERGUNTA_DE_SUPORTE = /(?<![a-zà-ú])(como (atualizar|configurar|ativar|desativar|instalar|desinstalar|resolver|consertar|corrigir|arrumar|habilitar|desabilitar|mudar|trocar|tirar|remover|limpar)|(é|e) poss[ií]vel (usar|ativar|fazer|instalar|configurar)|n[ãa]o (tenho|aparece|acho|encontro) (a )?op[çc][ãa]o|n[ãa]o (funciona|liga|abre|conecta|reconhece)|(d[áa]|deu|est[áa] dando) erro|travando|com (lag|problema|defeito))\b/i;
// só cumprimento (27/10, análise do Davi: "E aí" pesquisava na web — 15 s, 2 páginas lidas): o \b do
// SEM_BUSCA não fecha depois de letra acentuada ("e aí", "olá"); aqui o texto vem sem acento. Depois do
// cumprimento, só conversa ("tudo bem", "como vai", o nome) — "e aí, quem ganhou o jogo?" continua buscando.
// 30/10: "está aí?", "tá me ouvindo?" — conferir se o Jarvis está lá também é só conversa
const SO_CUMPRIMENTO = /^(oi+|ola|opa|eae|e ai|eai|hey|ei|alo|(?:voce |vc )?(?:esta|ta) (?:ai|ainda ai|me ouvindo|me escutando)|bom dia|boa tarde|boa noite|tudo bem|tudo bom|como vai|como voce esta|obrigad[oa]|muito obrigad[oa]|valeu|vlw|blz|beleza|show|perfeito|otimo|legal|massa|top|entendi|ok|okay|certo|tchau|ate mais|falou)( ?,? ?(?:me |isso )?(?:ajudou|ajudaram)(?: (?:muito|bastante|demais|mesmo))?)?( (e )?(tudo bem|tudo bom|tudo certo|como vai|como voce esta|como vc ta|como vc esta|beleza|blz|augpt|gpt|jarvis|amigo|cara|mano|pessoal|meu (amigo|chapa)))*$/;
// o que o AuGPT sabe de você (27/10, teste de abertura: "qual é o meu nome?" às vezes pesquisava na web e
// respondia sem o nome guardado) — a resposta está na memória, não na internet
const SOBRE_MIM = /^\s*(qual (é|e) o meu nome|como (é que )?(eu )?me chamo|quem sou eu|voc[eê] sabe (o )?meu nome|voc[eê] lembra (do )?meu nome|what'?s my name)\s*[?!.]*\s*$/i;
const soCumprimento = (pergunta) => {
  // sem o ponto final ("Está aí.") e sem o nome do assistente na frente ("Jarvis, está aí?")
  const t = require('../tipo-de-pedido').normalizarPedido(pergunta).replace(/[.!…]+$/, '').replace(/^(?:(?:ei|hey|ok|oi) )?(?:jarvis|gpt|augpt|chatgpt)\s+/, '').trim();
  return t.length > 0 && t.length <= 60 && SO_CUMPRIMENTO.test(t);
};
// conversa (28/10, pedido do Davi: "sinto falta de conversar diretamente com o modelo" — opinião, desabafo e
// conselho viravam pesquisa na web). O modelo decide pelo sentido ("conversa"); estas frases são a reserva do
// código. Produto, o que muda com o tempo e o pedido explícito de pesquisa continuam pesquisando.
const CONVERSA = /(?<![a-zà-ú])(voc[eê] acha|o que voc[eê] (acha|pensa)|na sua opini[aã]o|qual (é |e )?a sua opini[aã]o|me (d[aáê]|de) (um )?conselho|me aconselh\w*|me ajud[ae] a (decidir|pensar|escolher)|(estou|t[oô]|ando|me sinto) (meio |muito |um pouco |t[aã]o |bem )?(cansad|trist|feliz|ansios|estressad|desanimad|entediad|sozinh|preocupad|nervos|chatead|animad)\w*|vamos conversar|quero conversar|bora conversar|s[oó] (quero )?conversar|me conta (uma piada|uma hist[oó]ria)|me d[eêá] (umas? )?ideias?)/i;
const PEDE_PESQUISA = /(?<![a-zà-ú])(pesquis\w*|procur\w*|busqu\w*|busca\w*|na internet|na web|no google|search)(?![a-zà-ú])/i;
// ("estou cansado hoje" é conversa: "hoje" e "agora" sozinhos não fazem a pergunta ser sobre o que é atual)
// pedido de guia nunca é conversa (12/11, régua: "como faço para a bateria do meu android durar mais?" e "quais as melhores
// táticas de PUBG?" saíram como bate-papo de 2 frases, sem pesquisa, numa rodada — e com nota 10 na outra)
const PEDE_GUIA = /(?<![a-zà-ú])(como (fa[cç]o|fazer|posso|devo|melhorar|deixar|aumentar|diminuir|reduzir|otimizar|economizar|evitar|escolher|cuidar|configurar|instalar|limpar)|quais (s[aã]o )?(os |as )?(cuidados|dicas|t[aá]ticas|passos|melhores (formas|maneiras|jeitos|t[aá]ticas|dicas|pr[aá]ticas))|dicas?|t[aá]ticas?|passo a passo|cuidados|como [a-zà-ú]+(?:ar|er|ir) (?:o|a|os|as|meu|minha|melhor)|o que (?:eu )?(?:posso|devo|d[aá] (?:pra|para)) fazer|(?:devo|vale a pena|compensa) (?:usar|ativar|ligar|desligar|desativar|deixar)|(?:melhora|aumenta|ganh)[a-zà-ú]* [^?]{0,25}(?:desempenho|fps|performance))(?![a-zà-ú])/i;
// 15/11 (Davi: "qual é melhor, impressora 3D de filamento ou de resina?" virou 4 frases e uma pergunta de volta; o
// Qwen sozinho, no Ollama, deu a comparação completa): o "conversa" do 9B só vale para o que não é pergunta sobre um
// assunto — a opinião pessoal ("você acha que…", "me aconselha…") quem reconhece é a regra CONVERSA
const PERGUNTA_SOBRE_ASSUNTO = /\?|^\s*(?:e\s+)?(?:qual|quais|como|quanto|quantos|quantas|onde|quando|por\s*que|porque|o que|existe|vale|devo|compensa|é melhor|e melhor|diferen[cç]a|me (?:explica|diz|fala))\b/i;
const ehConversa = (pergunta, j = {}) => ((j.conversa === true && !PERGUNTA_SOBRE_ASSUNTO.test(String(pergunta || ''))) || CONVERSA.test(String(pergunta || ''))) && !PEDE_GUIA.test(String(pergunta || '')) && j.produto !== true && !PISTA_DE_ATUAL.test(String(pergunta || '').replace(/(?<![a-zà-ú])(hoje|agora)(?![a-zà-ú])/gi, '')) && !PEDE_PESQUISA.test(String(pergunta || '')) && !/(?<![a-zà-ú])(not[ií]cias?|jornal|aconteceu|acontecendo|elei[cç][aã]o|jogo de ontem)(?![a-zà-ú])/i.test(String(pergunta || ''));
// conversa que o código reconhece sozinho (cumprimento ou as frases de conversa), sem perguntar ao modelo
// — sem o modelo, quem barra produto é o código: nome com número (RTX 5070, S25, EM6L, iPhone 16) ou palavra de
// compra ("você acha que a RTX 5070 vale a pena?" pesquisa)
const NOME_DE_MODELO = /(?:\b\w*[A-Z]\w*\s\d{1,4}\b)|(?:\b(?=\w*\d)(?=\w*[A-Za-z])\w{2,}\b)|\b\d{3,}\b/;
const PALAVRA_DE_COMPRA = /(?<![a-zà-ú])(compr\w*|pre[cç]os?|custa\w*|loja\w*|promo[cç]\w*|ofertas?|marca|modelo)(?![a-zà-ú])/i;
const conversaPeloCodigo = (pergunta) => {
  const t = String(pergunta || '');
  if (soCumprimento(t)) return true;
  return CONVERSA.test(t) && ehConversa(t, {}) && !NOME_DE_MODELO.test(t) && !PALAVRA_DE_COMPRA.test(t);
};
// explicação de conceito estável (5/11): "como funciona um SSD?", "o que é uma tela AMOLED?", "por que o céu é azul?"
// 9/11 (régua): "Eu queria saber como funciona exatamente um processador?" não era explicação — virou conversa
// (4 frases, "trilhões de transistores") — o pedido pode vir depois de "eu queria saber", "você sabe", "me diz"
const EXPLICACAO = /^(?:(?:oi|ol[aá]|bom dia|boa tarde|boa noite|ei|jarvis)[,!.\s]+)?(?:(?:eu\s+)?(?:queria|quero|gostaria\s+de|preciso)\s+(?:saber|entender|aprender)\s+|(?:voc[eê]|vc)\s+(?:sabe|pode\s+(?:me\s+)?(?:explicar|dizer))\s+|me\s+(?:diz|diga|conta|conte|fala|fale)\s+|sabe\s+)?(?:e\s+|mas\s+|me\s+)?(?:como\s+(?:exatamente\s+)?funciona[m]?|como\s+[eé]\s+que\s+funciona|o\s+que\s+(?:[eé]|s[aã]o|significa)|pra\s+que\s+serve|para\s+que\s+serve[m]?|por\s*qu[eê]|qual\s+a\s+diferen[cç]a\s+entre|explica|explique|me\s+explica|como\s+(?:um|uma|o|a|os|as)\s+[^?]{2,40}?\s+(?:funciona[m]?|(?:[eé]|s[aã]o)\s+(?:feit|fabricad|produzid|formad|montad|constru[ií]d)[oa]s?))(?![a-zà-ú])/i;
const TIPO_DE_PRODUTO = /(?<![a-zà-ú])(fones?|headsets?|mouses?|teclados?|monitor(es)?|placas? de (v[ií]deo|som|rede)|celular(es)?|smartphones?|notebooks?|tablets?|consoles?|carros?|motos?|t[eê]nis|c[aâ]meras?|rel[oó]gios?|smartwatch|caixas? de som|cadeiras?|apps?|aplicativos?|sites?|empresas?|marcas?|filmes?|s[eé]ries?|animes?|livros?|bandas?|cantor(a|es)?|jogos?|games?|modelos?|vers[aã]o|lan[cç]amento)(?![a-zà-ú])/i;
function explicacaoEstavel(pergunta, j = {}, comImagem = false) {
  const t = String(pergunta || '').trim();
  // medido em 5/11: o 9B marca precisa_buscar e muda_com_o_tempo true até em "por que o céu é azul?" — quem decide é o
  // código; o modelo só barra marcando produto. O que muda com o tempo o código pega pelas palavras (atual, ano, modelo)
  // nome próprio de produto sem número também pesquisa (15/10: sem busca, o "Dunu Titan S" "não existia"):
  // tipo de produto, duas palavras com maiúscula seguidas, letra solta de modelo ("titan s")
  const depoisDaPrimeira = t.replace(/^\S+\s*/, '');
  // 10/11 (registros: "Como uma placa de vídeo é montada?" virou produto, 118 s): tipo de produto com artigo indefinido
  // ("um fone", "uma placa de vídeo") é a CATEGORIA, não um produto — explicação; "o fone Dunu Titan S" continua pesquisa
  const tipo = TIPO_DE_PRODUTO.exec(t);
  const indefinido = /\b(?:um|uma|uns|umas)\s+[a-zà-ú]/i.test(t);
  const categoria = indefinido && (!tipo || /(?:^|\s)(?:um|uma|uns|umas)\s+$/i.test(t.slice(0, tipo.index)));
  if ((tipo && !categoria) || /[A-ZÀ-Ú][a-zà-ú]+\s+[A-ZÀ-Ú][a-zà-ú]+/.test(depoisDaPrimeira) || /(?<![a-zà-ú-])(?![aeoy]\b)[a-z](?![a-zà-ú-])/i.test(depoisDaPrimeira.replace(/[?!.,]/g, ' '))) return false;
  return !comImagem && EXPLICACAO.test(t) && (j.produto !== true || categoria) && !PISTA_DO_USUARIO.test(t)
    && !NOME_DE_MODELO.test(t) && !PISTA_DE_ATUAL.test(t) && !PEDE_PESQUISA.test(t) && !/\b(19|20)\d\d\b/.test(t) && !/https?:\/\//.test(t);
}
const podeFicarSemBusca = (pergunta) => {
  const t = String(pergunta || '').trim();
  return SEM_BUSCA.test(t) || soCumprimento(t) || SOBRE_MIM.test(t) || QUESTAO_DE_EXATAS(t) || SOBRE_O_AUGPT.test(t) || CONTA_DIRETA.test(t);
};

// Travas do código para o modelo pequeno que erra os campos do entendimento (18/10): palavras que
// dizem "depende de quando" e "é sobre o usuário" valem em qualquer tema
const PISTA_DE_ATUAL = /\b(hoje|agora|atual|atualmente|atuais|recentes?|recentemente|[uú]ltim[oa]s? (not[ií]cias?|resultados?|vers[aã]o|semana|m[eê]s|dias)|mais (nov[oa]s?|recentes?)|vers[aã]o atual|esta semana|este (m[eê]s|ano)|neste momento|ainda (est[aá]|tem|existe|vale)|novidades?|cota[cç][aã]o|previs[aã]o|placar|resultado|vai (ganhar|vencer|sair|lan[cç]ar)|quem (ganhou|venceu|est[aá] na frente)|j[aá] (saiu|lan[cç]ou|foi lan[cç]ad))\b/i;
// 11/11: "como otimizar o Windows para ter mais fps?" é sobre o PC de quem pergunta, mesmo sem "meu"
const PISTA_DO_USUARIO = /\b(meu|minha|meus|minhas|comigo|aqui em casa)\b|\b(otimiz\w*|aceler\w*|desempenho|performance|fps|travando|lento|lenta)\b[^.?!]*\b(windows|pc|computador|notebook|jogos?|games?)\b|\b(windows|pc|computador|notebook)\b[^.?!]*\b(otimiz\w*|mais r[áa]pido|desempenho|performance|fps|travando|lento)\b/i;
// a ação que o modelo escolher precisa ter a ver com a pergunta (trava para o modelo pequeno)
const PISTA_DA_ACAO = {
  // 19/11: a cotação também é escolhida pelo modelo
  cotacao: /cota[çc][ãa]o|c[âa]mbio|d[óo]lar|euro|libra|iene|yuan|peso|franco|bitcoin|\bbtc\b|ethereum|cripto|moeda|exchange rate|dollar/i,
  teste_de_rede: /internet|conex|wi-?fi|\brede\b|ping|lag|lat[eê]ncia|velocidade|download|upload|banda|roteador|operadora|provedor|fibra/i,
  rota_de_jogo: /\b(jogo|jogos|jogar|game|games|ping|lag|servidor|servidores|pubg|fortnite|cs ?2|counter|dota|valorant|lol|league)\b/i,
  trafego_de_rede: /internet|\brede\b|banda|consum|programa|aplicativo|conex|lent/i,
  consultar_pc: /computador|\bpc\b|notebook|disco|\bhd\b|ssd|espa[çc]o|configura[çc]|driver|windows|mouse|teclado|monitor|placa|som|[áa]udio|fotos|v[íi]deos|m[úu]sicas|programa|instalad|arquivos|mem[óo]ria|\bram\b|processador|cpu|bateria|inicializa/i,
  buscar_imagens: /fotos?|imagens?|ver como|aparencia|aparência/i,
  // 11/11 (no app): "otimiz" sozinho validava a ação em "como otimizar o Windows para jogos?" — o pedido tem de falar da rede
  ajustes_de_rede: /\bdns\b|placa de rede|adaptador de rede|economia de energia|5 ?ghz|\brede\b|internet|conex|wi-?fi|ethernet/i,
  diagnostico_da_rede: /roteador|modem|wi-?fi|\brede\b|cabo|aparelho|dispositivo|ipconfig|\bdns\b|gateway|sinal|conex|internet|lag|ping/i,
  agenda: /lembr|agenda|avis[ae]|anot|compromisso|marqu?e|agend|lembrete|remind|notify|schedule|let me know/i,
  // 10/11 (no app): "estou pensando em comprar um ar-condicionado Gree, não sei se de 24 ou 27 mil BTUs" virou cartões de
  // preço — "comprar" sozinho é dúvida de escolha, não pedido de preço. A ação vale para quem pede o preço ou onde comprar.
  compras: /pre[çc]o|quanto (custa|est[áa]|t[áa]|sai|vale|[ée])|custa|barat|ofertas?|promo[çc]|onde (comprar|compro|acho|encontro|vende)|price|cost|where to buy|cheap|deal/i,
  calendario: /\b(dia|data|datas|feriados?|calend[áa]rio|semana|m[eê]s|ano|faltam?|hoje|amanh[ãa]|ontem|cai|caiu|today|date|holidays?|calendar|weekday|days? until)\b/i,
  clima: /clima|tempo|chov|chuv|temperatura|graus|frio|calor|quente|\bsol\b|previs|umidade|vento|weather|rain|forecast|temperature|hot|cold|sunny/i,
  mapa: /onde fica|onde est[áa]|onde (é|e) (a|o)|mapa|globo|localiza|rota|dist[âa]ncia|quanto tempo|chegar|chego|caminho|trajeto|\bkm\b|quil[ôo]metros|fica (em|no|na)|where|map|route|distance|how (far|long)|directions/i,
};
// estes respondem a pergunta (o cartão é a resposta): "sugerir" também vale como "acao"
const RESPONDEM = new Set(capacidades.CAPACIDADES.filter((c) => c.responde).map((c) => c.id));
const acaoValida = (id, texto) => (capacidades.EXECUTAVEIS.includes(id) && PISTA_DA_ACAO[id]?.test(String(texto || '')) ? id : null);
// a mensagem pede que o AuGPT FAÇA algo (18/10, 4B: "você consegue ver como está a qualidade da minha
// conexão?" veio como "sugerir", não "acao" — e virou pesquisa): aí a capacidade apontada é a ação
// ("o que você pode me dizer sobre…" é pergunta: "pode/consegue" só vale seguido de um verbo de fazer)
const VERBO_DE_FAZER = '(ver|medir|testar|verificar|checar|analisar|olhar|mostrar|fazer|rodar|realizar|conferir|descobrir|avaliar|monitorar)';
const PEDE_QUE_FACA = new RegExp(`\\b(consegue|consegues|pode|poderia|podes|d[áa] (pra|para)|tem como|sabe)\\b(\\s+[\\wà-ú]+){0,2}\\s+${VERBO_DE_FAZER}\\b|^\\s*(fa[çc]a|faz|realiz\\w*|verifi\\w*|test\\w*|me[çc]a|mede|medir|mostr\\w*|veja|analis\\w*|confir\\w*|cheq\\w*)\\b`, 'i');

// criar imagem (Fase 5): a regra do código cobre o que o modelo deixar passar
const PEDE_IMAGEM = /\b(crie|cria|criar|gere|gera|gerar|fa[çc]a|desenhe|desenha|desenhar|ilustre|pinte|edite|transforme|transformar)\b[^.?!]{0,50}\b(imagem|imagens|foto|desenho|ilustra[çc][ãa]o|arte|logo|logotipo|wallpaper|papel de parede|pintura|figura|capa|banner|mascote|cartaz|ícone)\b/i;
const pedeImagem = (pergunta) => PEDE_IMAGEM.test(String(pergunta || ''));

// 11/11 (pedido do Davi): utilitário é FERRAMENTA. Numa pergunta aberta ("como…", "por que…", "dicas", "o que pode
// ser") a leitura do PC ou da rede não é a resposta: o que foi lido vai para o escritor, que responde à pergunta inteira.
// Pedido direto ("quanto espaço livre tem?", "consegue ver como está minha rede?") continua com a resposta do utilitário.
// Só leituras rápidas: o teste de velocidade (gasta dados) e os ajustes (mudam o PC) nunca rodam assim.
const FERRAMENTAS_DE_LEITURA = ['consultar_pc', 'diagnostico_da_rede', 'trafego_de_rede'];
const PERGUNTA_ABERTA = /\b(como|por ?qu[eê]|dicas?|o que (eu )?(fa[çc]o|fazer|posso fazer|pode ser|devo)|vale a pena|devo|deveria|melhor (forma|jeito|maneira)|how (to|do|can)|why|tips)\b/i;
const COMO_ESTA = /\bcomo (est[áa]o?|andam?|vai|ficou)\s/i;
const usaComoFerramenta = (id, pergunta) => {
  const t = String(pergunta || '');
  return FERRAMENTAS_DE_LEITURA.includes(id) && PERGUNTA_ABERTA.test(t) && !PEDE_QUE_FACA.test(t) && !COMO_ESTA.test(t);
};

/**
 * 19/11 (Davi: "analisar PC, internet, clima, localização… não deveriam ser acionados por código, mas pelo modelo; e a
 * resposta fixa deveria mudar: o modelo analisa os dados e apresenta da sua forma"): estes utilitários, escolhidos pelo
 * entendimento, só LEEM; o que leram vai para o escritor. Fora daqui (resposta própria): o teste de velocidade (gasta
 * dados, pede confirmação) e os ajustes de rede (mudam o PC, pedem aprovação).
 */
// 25/11 (régua): o dólar abriu com "os dados consultados para o seu computador (Windows NT 10.0.26200…)" e as táticas de PUBG
// diziam que, com o processador dele, dá para usar "sensibilidade mais alta"
const PISTA_DO_PC = /(?<![a-zà-ú])(pc|computador|notebook|laptop|windows|linux|mac|jogos?|games?|fps|desempenho|performance|placa|gpu|processador|cpu|mem[óo]ria|ram|ssd|hd|disco|programas?|apps?|instal\w*|drivers?|rodar|roda|rodaria|aguenta|upgrade|setup|ia local|modelos? de ia)(?![a-zà-ú])/i;
const SO_O_QUE_MUDA = 'Use cada dado só onde ele muda a resposta; o que não muda nada para esta pergunta (o sistema, a data, uma peça que não importa aqui) não cite, nem invente uma ligação.';
const LEITURAS_DO_APP = ['consultar_pc', 'diagnostico_da_rede', 'trafego_de_rede', 'rota_de_jogo', 'clima', 'mapa', 'calendario', 'cotacao', 'compras'];
// as leituras que não são do computador do usuário: sem a ficha do PC junto
const LEITURAS_DE_FORA = ['clima', 'mapa', 'calendario', 'cotacao', 'compras'];
/** As ofertas do cartão das lojas, em linhas, para o modelo comentar (07/12, Davi: preços nas lojas como ferramenta). */
function ofertasParaOModelo(cartoes) {
  try {
    const b = JSON.parse((String(cartoes).match(/```compras\s*\n?([\s\S]*?)```/) || [])[1] || 'null');
    const linhas = (b?.ofertas || []).filter((o) => o.exato).slice(0, 15).map((o) => `- ${o.loja}: R$ ${Number(o.preco).toLocaleString('pt-BR')}${o.parcelas ? ` (${o.parcelas})` : ''} — ${o.nome}${o.usado ? ' (usado)' : ''}${o.suspeito ? ' (preço suspeito, muito abaixo dos outros)' : ''}`);
    return linhas.length ? `\n\nAs ofertas (o cartão com fotos e links já aparece na tela, acima do seu texto):\n${linhas.join('\n')}` : '';
  } catch {
    return '';
  }
}
const CARTOES_DO_APP = /```(clima|mapa|calendario|timer|compras|midia|arquivos)\s*\n?[\s\S]*?```/g;
/** Os cartões (vão para a tela como estão) e o resto (os dados, para o escritor). */
function separarCartoes(texto) {
  const cartoes = String(texto || '').match(CARTOES_DO_APP) || [];
  return { cartoes: cartoes.join('\n\n'), resto: String(texto || '').replace(CARTOES_DO_APP, '').replace(/\n{3,}/g, '\n\n').trim() };
}

// criar algo interativo (item 4, 18/10): a resposta é uma página no bloco ```visual, que roda no chat
// 18/11: sem "quiz" — quiz agora é o questionário no chat (renderer/questionario.js), não uma página HTML
const PEDE_VISUAL = /\b(crie|cria|criar|monte|monta|montar|fa[çc]a|faz|gere|gera|desenvolva|programe|construa)\b[^.?!]{0,60}\b(calculadora|simula[çc][ãa]o|simulador|anima[çc][ãa]o|jogo|joguinho|painel|dashboard|p[áa]gina|visualiza[çc][ãa]o|interativ\w*|linha do tempo|cron[ôo]metro|rel[óo]gio|conversor|planilha interativa)\b/i;
const pedeVisual = (pergunta) => PEDE_VISUAL.test(String(pergunta || '')) && !pedeGrafico(pergunta);
/** Página completa num ```html (18/10: o 2B escreveu a calculadora certa, mas como código): vira ```visual. */
const comoVisual = (texto) => (/```visual/.test(texto) ? texto : String(texto).replace(/```html\s*\n([\s\S]*?<(?:script|body|canvas|button)[\s\S]*?)```/i, '```visual\n$1```'));

// pergunta só SOBRE a imagem anexada (26/10, no app: "O que que tem na minha tela?" pesquisou na web por
// 85 s): descrever, ler, traduzir — a resposta vem de olhar a imagem. "Que erro é esse?" continua buscando.
const SOBRE_A_IMAGEM = /\b(o que (que )?(tem|h[áa]|[ée]|est[áa]|aparece|mostra)|descrev\w*|traduz\w*|leia|l[êe] (pra|para) mim|o que (est[áa] )?escrito|transcrev\w*)\b[^?]{0,40}\b(tela|imagem|foto|captura|print|isso|isto|aqui)\b|^\s*(o que [ée] isso|descreva|traduz\w*|leia)\b|\bwhat'?s? (is )?(on|in) (my|the|this) (screen|image|picture|photo)\b/i;
const soSobreAImagem = (pergunta) => SOBRE_A_IMAGEM.test(String(pergunta || ''));

// o pedido é para olhar a tela do usuário (27/10, relato do Davi: "o que é isso na minha tela?" digitado
// pesquisou na web as peças do PC dele e respondeu "não consigo ver sua tela"). O modelo decide pelo sentido
// ("sobre_a_tela"); estas frases são a reserva do código, e as de tela em geral nunca contam.
const PEDE_A_TELA = /\b(na|nessa|nesta|minha|desta|dessa|aqui na)\s+tela\b|\bo que (eu )?(estou|to|tô) vendo\b|\bo que (est[aá]|t[aá]) aberto\b|\b(d[aáê]|de) uma olhada (aqui|nisso|nessa|nesta|na minha|no que)\b|\bolha (isso|aqui|s[oó] isso)\b|\bconsegue ver (o que|a minha|minha|isso)\b|\b(on|at) my screen\b|\bwhat am i looking at\b/i;
const TELA_EM_GERAL = /\btela (azul|preta|branca|do celular|do notebook|do monitor|de bloqueio|de carregamento|cheia|dividida|touch|de \d)|\btela d[oa] (meu |minha |seu |sua )?(celular|notebook|monitor|tv|televis|tablet|carro)|\b(melhor|trocar|troca|comprar|consertar|limpar|protetor de|pel[ií]cula d[ae])\s+(a |uma |de )?tela\b|\bprint ?screen\b/i;
// olhar a tela e pedir solução ("que erro é esse?", "como resolvo isso?") pesquisa; só olhar ("dá uma
// olhada aqui, o que você acha?") responde pelo que se vê (27/10: buscou na web e citou site sem relação)
/*
 * Análise de preço (2/11, conversa real: "faz uma análise do preço da RTX 5070 Ti desde o lançamento" e "você
 * estimaria que ela fique em qual faixa na Black Friday?" viraram cartões de compra — "#### 1. Palit…, Onde comprar,
 * Pontos fortes" — e a estimativa usou o preço da RTX 5070, sem o Ti). O histórico, a evolução e a previsão do
 * preço de UM produto são análise: texto com a linha do tempo, a média e a faixa estimada, não a lista de opções.
 */
const ANALISE_DE_PRECO = /\b(analis\w*|hist[oó]ric\w*|evolu[cç][aã]o|varia[cç][aã]o|desde (o|seu|a) lan[cç]amento|ao longo d[oa]s? (tempo|meses|anos)|tend[eê]ncia|previs[aã]o|estimativ\w*|estimaria|estime|projec?[cç][aã]o|m[eé]dia de pre[cç]o)\b[\s\S]{0,80}\b(pre[cç]os?|valor(es)?|custo)\b|\b(pre[cç]os?|valor(es)?)\b[\s\S]{0,80}\b(desde o lan[cç]amento|hist[oó]ric\w*|evolu[cç][aã]o|vai (ficar|cair|baixar|subir)|deve (ficar|cair|baixar)|na black friday|previs[aã]o|estimativ\w*)\b|\b(vai|deve|tende a) (ficar|cair|baixar|custar)\b[\s\S]{0,60}\bblack friday\b/i;
const ehAnaliseDePreco = (pergunta) => ANALISE_DE_PRECO.test(String(pergunta || ''));

// quantas opções o usuário pediu (5/11: "top 5 melhores fones" saiu com 3 depois do limite de 3 opções) → número ou null
const POR_EXTENSO = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10 };
function opcoesPedidas(pergunta) {
  const t = String(pergunta || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const m = /\btop\s*(\d{1,2}|[a-z]+)\b/.exec(t)
    || /\b(\d{1,2}|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez)\s+(?:melhores|opcoes|modelos|sugestoes|indicacoes|alternativas|produtos|fones|mouses|teclados|monitores|headsets|placas|celulares|notebooks|iems|jogos|cadeiras|ssds)\b/.exec(t);
  const n = m ? Number(m[1]) || POR_EXTENSO[m[1]] : null;
  return n >= 1 && n <= 15 ? n : null;
}

const PEDE_SOLUCAO = /\b(erro|error|problema|bug|falha|travou|como (resolvo|resolver|conserto|consertar|corrijo|corrigir|arrumo|arrumar|fa[cç]o)|por que|porque|pesquis\w*|procur\w*|busqu\w*|pre[cç]o|quanto custa)\b/i;
const pedeATela = (pergunta) => PEDE_A_TELA.test(String(pergunta || '')) && !TELA_EM_GERAL.test(String(pergunta || ''));

/*
 * O modelo de decisão no núcleo (16/11, "Jev" — os modelos de decisão do Ollama, endpoint /v1/systemone): nos 215
 * pedidos reais rotulados, o tev1 4B (+ regras) acertou "é produto?" 98% e "é explicação?" 97%, contra 89% e 88% do
 * entendimento do 9B; "precisa de web?" 87% contra 75%. Ele roda em paralelo com o entendimento e, quando confiante,
 * decide o caminho; o 9B continua montando as buscas. As perguntas são as da avaliação (avaliacao/decisores.js).
 */
const PERGUNTAS_DO_DECISOR = {
  rota: {
    type: 'choice',
    instructions: 'The state is a message (in Portuguese) sent by a user to an AI assistant. Which kind of request is it?',
    criteria: {
      produto: 'Choose, compare, evaluate or get a recommendation about products to buy (best headphones for a game, A vs B, is product X good for Y, tell me about product X)',
      guia: 'How to get better at something: practical tips, tactics, strategy, training, step-by-step tutorial',
      explicacao: 'Explain a concept, how something works, why something happens, a story, history or biography',
      site: 'Act on a specific website: log in, click buttons, fill a form, download something from the page',
      tarefa: 'Anything else: prices or price history, news and game updates, weather, exam questions to solve, create or read files and documents, opinions, analysis, follow-up requests',
    },
  },
  precisa_web: {
    type: 'noul',
    instructions: 'Does answering this message require up-to-date or very specific information from the internet that a small offline language model would not reliably know?',
  },
};

async function decisaoDoDecisor(pergunta, { decidir, modelo, signal } = {}) {
  if (typeof decidir !== 'function' || !modelo) return null;
  try {
    const a = await decidir({ model: modelo, state: `Mensagem do usuário para um assistente de IA:\n"${String(pergunta || '').slice(0, 1500)}"`, questions: PERGUNTAS_DO_DECISOR, timeout: 6000, signal });
    return {
      rota: typeof a?.rota?.choice === 'string' ? a.rota.choice : null,
      rotaConf: typeof a?.rota?.confidence === 'number' ? a.rota.confidence : 0,
      web: typeof a?.precisa_web?.noul === 'number' ? a.precisa_web.noul : null,
    };
  } catch {
    return null;
  }
}

/** A decisão confiante do decisor sobre o entendimento do 9B. Devolve { ent, mudou: [o que mudou] }. */
function comDecisao(ent, d, { limiar = 0.6, webSim = 0.8, webNao = 0.2 } = {}) {
  if (!d || !ent) return { ent, mudou: [] };
  const novo = { ...ent };
  const mudou = [];
  if (d.rota && d.rotaConf >= limiar && d.rota !== 'site') {
    const produto = d.rota === 'produto';
    if (produto !== Boolean(novo.produto)) {
      novo.produto = produto;
      mudou.push(`produto: ${produto ? 'sim' : 'não'}`);
    }
    if (['produto', 'guia', 'explicacao'].includes(d.rota) && novo.conversa) {
      novo.conversa = false;
      mudou.push('não é conversa');
    }
  }
  if (typeof d.web === 'number' && !novo.conversa) {
    const buscar = d.web >= webSim ? true : d.web <= webNao && !novo.produto && !novo.atual ? false : null;
    if (buscar !== null && buscar !== Boolean(novo.precisaBuscar)) {
      novo.precisaBuscar = buscar;
      mudou.push(buscar ? 'pesquisa' : 'sem pesquisa');
    }
  }
  return { ent: novo, mudou };
}

// 14/12: "quais cuidados ter antes de comprar um carro usado?" é guia, não escolha de produto — como produto, a pesquisa ia
// atrás de opções, fóruns e listas de venda (e trazia até tópico de PC usado)
const CUIDADOS_DE_COMPRA = /(?<![a-zà-ú])(cuidados?|checklist|o que (eu )?(devo |preciso |tenho que )?(olhar|verificar|conferir|checar|observar|avaliar|analisar)|como (evitar|n[ãa]o cair em) (golpes?|fraudes?|problemas?))(?![a-zà-ú])/i;
const PEDE_ESCOLHA = /(?<![a-zà-ú])(melhor(es)?|recomend[a-zà-ú]*|indi(que|ca|car)|sug(ere|ira|erir|est[ãa]o|est[õo]es)|top \d+|onde comprar|qual (comprar|escolher|modelo|marca)|quais (comprar|escolher|modelos|marcas)|at[ée] (r\$|\d))(?![a-zà-ú])/i;
const cuidadosDeCompra = (pergunta) => CUIDADOS_DE_COMPRA.test(String(pergunta || '')) && !PEDE_ESCOLHA.test(String(pergunta || ''));

function lerEntendimento(texto, pergunta, { comImagem = false } = {}) {
    // questão de prova de direito pesquisa sempre (30/10: sem fontes, o modelo citou artigo de lei que parecia inventado)
    const provaDeDireito = QUESTAO_DE_PROVA(String(pergunta || '')) && /\b(lei|leis|art(igo)?s?\.?\s*\d|estatuto|oab|c[oó]digo (civil|penal|de processo|de defesa)|constitui[cç][aã]o|jurisprud\w*|s[uú]mula|stf|stj)\b/i.test(String(pergunta || ''));
  try {
    const j = JSON.parse(String(texto).slice(String(texto).indexOf('{'), String(texto).lastIndexOf('}') + 1));
    // produto sempre busca (15/10: "fone de ouvido dunu titan s" saiu sem busca e o modelo disse que ele "não existe")
    const assuntos = (Array.isArray(j.assuntos) ? j.assuntos : []).map((a) => String(a || '').trim()).filter((a) => a.length >= 2 && a.length <= 80).slice(0, 4);
    // o modelo só decide "sem busca" no que é claramente conversa; um nome solto ("Dragon Ball Super Beerus") pesquisa
    const exatas = QUESTAO_DE_EXATAS(String(pergunta || ''));
    // 5/11 (o usuário: "ele sempre tenta pesquisar"): explicação de conceito estável sai de memória, como uma
    // pessoa que entende do assunto explicaria — quem decide é o código (o 9B marca busca até em "céu azul")
    const explicacao = explicacaoEstavel(pergunta, j, comImagem);
    // e não é conversa: o 9B marca "conversa" em "o que é um buraco negro?", e o modo conversa (2 a 5 frases,
    // terminando com pergunta) tirava a explicação — o buraco negro saiu sem o horizonte de eventos
    // e pedido com forma de explicação nunca é conversa (9/11: "me explique a relatividade de Albert Einstein" — o
    // nome próprio barrou a explicação de memória e o modo conversa respondeu com 4 frases): ou explicação, ou pesquisa
    const conversa = !explicacao && !EXPLICACAO.test(String(pergunta || '').trim()) && !comImagem && (ehConversa(pergunta, j) || soCumprimento(pergunta));
    const semBusca = explicacao || exatas || conversa || soCumprimento(pergunta) || SOBRE_MIM.test(String(pergunta || '')) || SOBRE_O_AUGPT.test(String(pergunta || '')) || CONTA_DIRETA.test(String(pergunta || '')) || (comImagem && (soSobreAImagem(pergunta) || (pedeATela(pergunta) && !PEDE_SOLUCAO.test(String(pergunta || '')))));
    // (vale antes do "sem busca": "Lei nº 8.906/94" tem "906/94", que a regra de exatas lê como conta)
    const precisaBuscar = provaDeDireito || (!semBusca && (j.precisa_buscar !== false || j.produto === true || (!comImagem && !podeFicarSemBusca(pergunta))));
    return {
      precisaBuscar,
      conversa,
      explicacao,
      // análise e previsão de preço não é pedido de produto (2/11): sem os cartões de compra
      produto: j.produto === true && !ehAnaliseDePreco(pergunta) && !cuidadosDeCompra(pergunta),
      criarImagem: (j.criar_imagem === true && !pedeVisual(pergunta) && !pedeGrafico(pergunta)) || pedeImagem(pergunta),
      atual: precisaBuscar && (j.muda_com_o_tempo === true || PISTA_DE_ATUAL.test(pergunta)),
      sobreOUsuario: j.sobre_o_usuario === true || PISTA_DO_USUARIO.test(pergunta),
      sobreATela: !comImagem && !TELA_EM_GERAL.test(String(pergunta || '')) && (j.sobre_a_tela === true || pedeATela(pergunta)),
      // as primeiras buscas (27/10): o código as faz antes da 1ª rodada do pesquisador (uma decisão a menos)
      buscas: (Array.isArray(j.buscas) ? j.buscas : []).map((b) => String(b || '').trim()).filter((b) => b.length >= 3 && b.length <= 120).slice(0, 3),
      // as partes que a resposta precisa trazer (2/11): o pesquisador confere, antes de parar, se alguma ficou sem material
      partes: (Array.isArray(j.partes) ? j.partes : []).map((b) => String(b || '').trim()).filter((b) => b.length >= 3 && b.length <= 140).slice(0, 4),
      imagemAjuda: !exatas && j.imagem_ajuda !== false,
      acao: acaoValida(j.acao, pergunta) || ((PEDE_QUE_FACA.test(String(pergunta || '')) || RESPONDEM.has(j.sugerir)) ? acaoValida(j.sugerir, pergunta) : null),
      sugerir: acaoValida(j.acao, pergunta) || PEDE_QUE_FACA.test(String(pergunta || '')) || RESPONDEM.has(j.sugerir) ? null : acaoValida(j.sugerir, pergunta),
      assuntos,
      // os lugares que o modelo leu (23/10): reserva do mapa e do clima quando os padrões não acham
      lugares: (Array.isArray(j.lugares) ? j.lugares : []).map((l) => String(l || '').trim()).filter((l) => l.length >= 2 && l.length <= 80).slice(0, 4),
      pergunta: String(j.pergunta || '').trim() || pergunta,
    };
  } catch {
    // JSON quebrado: busca, com a pergunta como veio
    // 23/10: a reserva pesquisava sempre — a prova de 10 questões (JSON longo, ilegível) fez 7 buscas
    return { precisaBuscar: provaDeDireito || !podeFicarSemBusca(pergunta), produto: false, criarImagem: pedeImagem(pergunta), atual: PISTA_DE_ATUAL.test(pergunta), sobreOUsuario: PISTA_DO_USUARIO.test(pergunta), sobreATela: !comImagem && pedeATela(pergunta), imagemAjuda: false, assuntos: [], pergunta };
  }
}

/**
 * Trava do código no entendimento (17/10, Llama 3.2 3B): o modelo pequeno
 * copiou o exemplo das instruções e reescreveu "top 5 fones para PUBG" como
 * "Chevrolet Vectra 2.0". Pergunta reescrita ou assunto sem nenhuma palavra do
 * que o usuário escreveu (na mensagem ou na conversa) não vale.
 */
// pistas de pedido de produto (17/10: o 3B marcou "como o acidente de Chernobyl aconteceu?" como produto
// e a resposta virou um cartão com "faixa de preço"): intenção de escolha ou compra, categoria de
// produto, ou um nome de modelo com letras e números (QC20, G502, RTX 5080)
const PISTA_DE_PRODUTO = /\b(melhor(es)?|recomend\w*|indica\w*|sugest\w*|compr\w*|pre[çc]o|custa|vale a pena|review|an[áa]lise|compar\w*|versus|vs\.?|top \d+|qual (escolher|pegar)|custo[- ]benef[íi]cio|fones?|headsets?|iems?|earbuds?|mouses?|teclados?|monitor(es)?|celular(es)?|smartphones?|notebooks?|laptops?|tablets?|tvs?|televis\w+|placas? de v[íi]deo|gpus?|processador(es)?|ssds?|hds?|roteador(es)?|c[âa]meras?|caixas? de som|soundbars?|geladeiras?|fog[õo]es?|micro-?ondas|m[áa]quinas? de lavar|ar[- ]condicionado|carros?|motos?|bicicletas?|t[êe]nis|rel[óo]gios?|smartwatch\w*|consoles?|cadeiras?|perfumes?)\b|\b(?=[a-z]*\d)(?=\d*[a-z])[a-z\d-]{2,}\b/i;
// nome solto e curto ("dunu titan s") sem palavra de pergunta também vale: aí o modelo decide
const PALAVRA_DE_PERGUNTA = /(^|[^a-z])(como|por ?que|porque|quem|quando|onde|o que|qual a|quais)([^a-z]|$)/i;
const temPistaDeProduto = (t) => {
  const texto = String(t || '').trim();
  return PISTA_DE_PRODUTO.test(texto) || (texto.split(/\s+/).length <= 5 && !PALAVRA_DE_PERGUNTA.test(texto));
};

/**
 * Assunto que rende foto (18/10: "presidente", "Brasil" e "login no site" viraram 12 fotos no topo):
 * tem número ("RTX 5080", "SR-71") ou uma palavra escrita com maiúscula pelo usuário no meio da
 * frase (nome próprio). Vale para qualquer tema — é a forma do nome, não o assunto.
 */
function assuntoConcreto(assunto, textoDoUsuario) {
  if (/\d/.test(assunto)) return true;
  const proprios = new Set(
    [...String(textoDoUsuario || '').matchAll(/(?<=[\p{Ll}\d,;:)'"]\s+)(\p{Lu}[\p{L}\d-]{2,})/gu)].map((m) => palavrasDe(m[1])[0]).filter(Boolean)
  );
  return palavrasDe(assunto).some((w) => proprios.has(w));
}

function conferirEntendimento(ent, { pergunta, conversa = [] }) {
  const doUsuario = new Set(palavrasDe(`${pergunta} ${conversa.map((m) => m.content).join(' ')}`));
  const tem = (t) => palavrasDe(t).some((w) => doUsuario.has(w));
  const pedidosDoUsuario = `${pergunta} ${conversa.filter((m) => m.role === 'user').slice(-3).map((m) => m.content).join(' ')}`;
  const assuntos = (ent.assuntos || []).filter(tem);
  // 23/10: "Quais evidências sustentam sua previsão? Separe fatos e rumores", depois de uma conversa de
  // produto, virou produto (fotos e "Onde comprar"). Pergunta analítica sem intenção de compra não é.
  const analitica = /\b(evid[eê]ncias?|separe|fatos?|rumores?|infer[eê]ncias?|diferen[cç]a entre|como funciona|por que|porque|explique|o que (é|e|significa)|hist[oó]ria)\b/i.test(String(pergunta || ''));
  const querComprar = /\b(comprar|compro|pre[cç]os?|custa|vale a pena|melhor(es)?|recomend\w*|qual (escolher|devo|comprar)|onde (comprar|encontrar)|barat\w*|promo[cç]\w*|black friday|review)\b/i.test(String(pergunta || ''));
  const produto = ent.produto === true && temPistaDeProduto(pedidosDoUsuario) && !(analitica && !querComprar);
  return {
    ...ent,
    produto,
    pergunta: tem(ent.pergunta) ? ent.pergunta : pergunta,
    assuntos,
    // as fotos do topo: no máximo 3 assuntos, só os concretos, e só quando ver ajuda
    // (18/10, 2B: "me fale da Torre Eiffel" veio com imagem_ajuda false); nome de uma palavra só
    // ("Brasil", "Lula") segue o que o modelo disse
    // pedido de gráfico não leva foto (18/10, no app: o carrossel da RTX 5080 em cima do gráfico pedido)
    // 23/10 (histórico): "como atualizar o chipset?", "é possível usar o loudness na minha G6?" vinham
    // com 3 fotos do produto, que não ajudam a resolver nada — pergunta de suporte vai sem foto no topo
    fotos: (pedeGrafico(pergunta) || PERGUNTA_DE_SUPORTE.test(String(pergunta || '')) ? [] : assuntos)
      .filter((a) => produto || assuntoConcreto(a, pedidosDoUsuario))
      .filter((a) => ent.imagemAjuda !== false || produto || /\d/.test(a) || palavrasDe(a).length >= 2)
      .slice(0, 3),
  };
}

/* ------------------------------ 2. pesquisar ------------------------------ */

const FERRAMENTA_DA_COMUNIDADE = {
  type: 'function',
  function: {
    name: 'buscar_na_comunidade',
    description: 'Busca no Reddit e em fóruns (Clube do Hardware, Adrenaline) o que quem usa recomenda, elogia e critica. Até 3 buscas por vez, só o assunto (sem "reddit" nem "site:"); para o Reddit, de preferência em inglês.',
    parameters: {
      type: 'object',
      properties: { buscas: { type: 'array', items: { type: 'string' }, description: 'de 1 a 3 assuntos' } },
      required: ['buscas'],
    },
  },
};

// Fase 3 (16/10): YouTube pelo yt-dlp — legenda e comentários, sem baixar o vídeo
const FERRAMENTAS_DO_YOUTUBE = [
  {
    type: 'function',
    function: {
      name: 'buscar_no_youtube',
      description: 'Busca vídeos no YouTube (review, teste, tutorial, como fazer). Até 2 buscas por vez, em palavras-chave; para tecnologia e produtos, de preferência em inglês.',
      parameters: {
        type: 'object',
        properties: { buscas: { type: 'array', items: { type: 'string' }, description: 'de 1 a 2 buscas' } },
        required: ['buscas'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ver_video',
      description: 'Lê um vídeo dos resultados: o que é falado (pela legenda) e os comentários mais curtidos. Diga o foco: o que você quer descobrir nele.',
      parameters: {
        type: 'object',
        properties: {
          fonte: { type: 'number', description: 'o número [n] do vídeo nos resultados' },
          foco: { type: 'string', description: 'o que procurar no vídeo' },
        },
        required: ['fonte', 'foco'],
      },
    },
  },
];

// Fase 4 (16/10): olhar imagens achadas na web quando a aparência importa
const FERRAMENTA_DE_IMAGENS = {
  type: 'function',
  function: {
    name: 'ver_imagens',
    description: 'Busca imagens e olha as primeiras, quando a aparência importa: como algo é, cor, design, onde fica uma peça ou botão, diferença visual entre versões.',
    parameters: {
      type: 'object',
      properties: {
        busca: { type: 'string', description: 'o que buscar nas imagens, em palavras-chave' },
        pergunta: { type: 'string', description: 'o que você quer descobrir olhando as imagens' },
      },
      required: ['busca', 'pergunta'],
    },
  },
};

const FERRAMENTAS = [
  {
    type: 'function',
    function: {
      name: 'buscar_na_web',
      description: 'Busca na web. Até 3 buscas por vez, curtas, em palavras-chave (não frases), de ângulos diferentes.',
      parameters: {
        type: 'object',
        properties: { buscas: { type: 'array', items: { type: 'string' }, description: 'de 1 a 3 buscas' } },
        required: ['buscas'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ler_pagina',
      description: 'Lê uma página dos resultados quando o resumo não basta. Diga o foco: o que você quer descobrir nela.',
      parameters: {
        type: 'object',
        properties: {
          fonte: { type: 'number', description: 'o número [n] da página nos resultados' },
          foco: { type: 'string', description: 'o que procurar na página' },
        },
        required: ['fonte', 'foco'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pronto',
      description: 'Chame quando já tiver informação suficiente para responder bem à pergunta.',
      parameters: { type: 'object', properties: {} },
    },
  },
];

/** Regras do modo, mais as de pergunta que muda com o tempo (lê pelo menos 2 páginas até no rápido). */
function regrasDoModo(modo, atual = false) {
  const base = MODOS[modo] || MODOS.normal;
  return atual ? { ...base, minLeituras: Math.max(2, base.minLeituras), leituras: Math.max(3, base.leituras), minBuscas: Math.max(1, base.minBuscas) } : base;
}

function sistemaDoPesquisador({ hoje, rodada, total, produto = false, modo = 'normal', youtube = false, verImagens = false, atual = false }) {
  const regras = regrasDoModo(modo, atual);
  return `Você é o pesquisador do AuGPT. Hoje é ${hoje}. Seu trabalho é juntar, com as ferramentas, a informação para responder muito bem à pergunta do usuário. Você não escreve a resposta: quando tiver o suficiente, chame "pronto".

- Seu conhecimento pode estar desatualizado: pesquise mesmo o que parece básico.
- Mantenha nas buscas as condições que o pedido deu: plataforma, tipo, versão, ano, orçamento, país. Busque exatamente o que a pergunta e a conversa falam — não troque por outro produto nem por outra categoria.
- Em buscar_na_web, mande até 3 buscas curtas por vez, de ângulos diferentes. Para tecnologia e produtos, inclua buscas em inglês, onde há mais material.
- Quando a pergunta pede opinião, experiência de uso ou recomendação, inclua buscas que tragam quem usa (por exemplo com "reddit" ou "fórum").
- Use ler_pagina nas páginas mais promissoras quando o resumo não basta, sempre com um foco. Peça 2 ou 3 de uma vez, de sites diferentes: são lidas ao mesmo tempo.
${youtube ? '- Vídeos ajudam em review de produto, teste, tutorial e "como fazer": use buscar_no_youtube e ver_video (traz o que é falado e os comentários). Vídeo sem legenda só tem a descrição e os comentários.\n' : ''}${verImagens ? '- Quando a aparência importa (como algo é, cor, design, onde fica uma peça, diferença visual entre versões), use ver_imagens.\n' : ''}- Comece amplo e aprofunde no que os resultados mostrarem. Se 2 ou 3 buscas não acham algo, provavelmente não existe: siga em frente.
${produto ? `- Este pedido é sobre produtos: use buscar_na_comunidade pelo menos uma vez e leia com ler_pagina pelo menos ${regras.comunidade} tópico(s) da comunidade, para saber o que quem usa recomenda, elogia e critica. Busque também preço atual e especificações.\n` : ''}${
    modo === 'profundo'
      ? `- Esta é uma PESQUISA PROFUNDA: cubra vários ângulos (${ANGULOS}), faça pelo menos ${regras.minBuscas} buscas e leia de ${regras.minLeituras} a ${regras.leituras} páginas, cruzando o que uma fonte diz com as outras. Não pare cedo.\n`
      : modo === 'rapido'
        ? `- Esta é uma pesquisa RÁPIDA: uma ou duas buscas certeiras${atual ? ` e leia ${regras.minLeituras} páginas` : ''} e pronto.\n`
        : `- Faça pelo menos ${regras.minBuscas} buscas e leia de ${regras.minLeituras} a ${regras.leituras} páginas.\n`
  }${atual ? `- A resposta desta pergunta MUDA COM O TEMPO: busque o que aconteceu até hoje (${hoje}) — se puser ano na busca, use ${String(hoje).slice(-4)}, nunca um ano que ainda não chegou. Prefira as notícias do último mês e as páginas com data recente (aparece junto de cada resultado) e desconfie de página antiga falando como se fosse hoje.\n` : ''}- Você tem até ${total} rodadas de ferramentas.`;
}

/**
 * As buscas que o modelo mandou, como lista (17/10, Llama 3.2 3B): modelo
 * pequeno manda a lista como TEXTO ("[\"a\", \"b\"]") ou separada por vírgula,
 * e o núcleo buscava o texto inteiro como uma busca só — vinham sites de filme.
 */
function listaDeBuscas(valor) {
  let v = valor;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('[')) {
      try {
        v = JSON.parse(t);
      } catch {
        v = t.replace(/^\[|\]$/g, '').split(/"\s*,\s*"/);
      }
    } else v = /"\s*,\s*"/.test(t) ? t.split(/"\s*,\s*"/) : [t];
  }
  return (Array.isArray(v) ? v : [v])
    .flat()
    .map((q) => String(q ?? '').replace(/^[\s"'[\]]+|[\s"'[\]]+$/g, '').trim())
    .filter((q) => q.length >= 2);
}

const palavrasDe = (t) =>
  String(t || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4 || /\d/.test(w));

/** Os resultados como o pesquisador vê: "[n] título (domínio)\nresumo". */
const dataBr = (d) => (/^\d{4}-\d{2}-\d{2}/.test(String(d || '')) ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const quando = (f) => (f.data ? `publicado em ${dataBr(f.data)}` : f.recente ? 'notícia do último mês' : '');
// o tipo do site (órgão oficial, universidade, imprensa…) e o alerta (sátira, histórico de notícia
// falsa) vão junto: o modelo escolhe o que ler sabendo de onde vem
const tipoParaOModelo = (f) => (f.qualidade && !/^(site|desconhecido)$/.test(f.qualidade) ? `, ${f.qualidade}` : '');
const alertaParaOModelo = (f) => (f.alerta ? ` ⚠ ${f.alerta.risco === 'satira' ? 'site de sátira (humor, não é notícia)' : `cuidado: ${f.alerta.motivo || 'site com histórico de informação falsa'}`}` : '');
const listaParaOModelo = (fontes) => fontes.map((f) => `[${f.n}] ${f.titulo || dominio(f.url)} (${dominio(f.url)}${quando(f) ? `, ${quando(f)}` : ''}${f.comunidade ? ', comunidade' : ''}${f.video ? ', vídeo' : ''}${tipoParaOModelo(f)})${alertaParaOModelo(f)}\n${String(f.resumo || '').slice(0, 300)}`).join('\n\n');

/**
 * O laço do pesquisador. Devolve as fontes juntadas (numeradas, com resumo e,
 * quando lidas, os trechos escolhidos da página).
 */
const PEDE_APARENCIA = /\b(apar[eê]ncia|aparenta|visual|design|cor|cores|bonit\w*|feio|feia|formato|estilo|layout|como (é|e|são|sao|fica|ficou) (o|a|os|as) (visual|design|cor|traseira|frente|dianteira|lateral|interior|painel|cara|parte de tr[aá]s)|onde fica (o|a) (bot[aã]o|porta|entrada|sa[ií]da|pe[cç]a|conector|tecla)|diferen[cç]a visual|parece com|fotos?|imagens?|como ele é|como ela é)\b/i;

/**
 * A busca que acha o anúncio de um link de loja que não abriu, pelos números dele (19/11): Shopee
 * (product/LOJA/ITEM ou i.LOJA.ITEM), Mercado Livre (MLB…), Amazon (/dp/…); nas outras, as palavras do endereço.
 */
function buscaPeloLink(url) {
  const u = String(url || '');
  const shopee = /shopee\.[a-z.]+\/(?:product\/(\d+)\/(\d+)|.*?-i\.(\d+)\.(\d+))/i.exec(u);
  if (shopee) return `shopee "${shopee[1] || shopee[3]}.${shopee[2] || shopee[4]}"`;
  const ml = /\b(MLB-?\d{6,})/i.exec(u);
  if (ml) return `mercado livre ${ml[1].replace('-', '')}`;
  const amazon = /amazon\.[a-z.]+\/(?:.*\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})/i.exec(u);
  if (amazon) return `amazon ${amazon[1]}`;
  try {
    const palavras = decodeURIComponent(new URL(u).pathname).split(/[^\p{L}\p{N}]+/u).filter((p) => p.length > 2 && !/^\d+$/.test(p));
    return palavras.length >= 2 ? palavras.slice(0, 10).join(' ') : '';
  } catch {
    return '';
  }
}

async function pesquisar({ pergunta, modo = 'normal', deps, hoje, produto = false, recomendacao = produto, avaliado = null, assuntos = [], conversa = [], imagemAnexada = '', atual = false, sobreOUsuario = '', linksDoUsuario = [], buscasIniciais = [], partes = [] }) {
  const { chamar, buscar, lerPagina, embed, emit = () => {}, signal, buscarNaComunidade } = deps;
  const oficiais = oficiaisDaPergunta(pergunta);
  // comunidade (15/10, pedido do Davi): em pedido de produto, Reddit e fóruns entram sempre
  const comComunidade = produto && typeof buscarNaComunidade === 'function';
  const comYoutube = typeof deps.buscarNoYoutube === 'function' && typeof deps.verVideo === 'function' && modo !== 'rapido';
  // ver imagens só quando a aparência importa ou veio uma imagem (27/10: em "quanto tempo um gato vive?" o
  // pesquisador olhou fotos — 9,2 s de modelo de visão, disputando a placa com o resto da pesquisa)
  const comImagens = typeof deps.buscarImagensParaVer === 'function' && modo !== 'rapido' && (Boolean(imagemAnexada) || PEDE_APARENCIA.test(String(pergunta || '')));
  const ferramentas = [...(comComunidade ? [FERRAMENTA_DA_COMUNIDADE] : []), ...FERRAMENTAS, ...(comYoutube ? FERRAMENTAS_DO_YOUTUBE : []), ...(comImagens ? [FERRAMENTA_DE_IMAGENS] : [])];
  // com o link na pergunta, o material principal já vem dele: sem mínimo de buscas e leituras (25/10: um
  // "resumo desse vídeo" levava 176 s cumprindo 2 buscas obrigatórias na web)
  const regras = linksDoUsuario.length ? { ...regrasDoModo(modo, atual), minBuscas: 0, minLeituras: 0 } : regrasDoModo(modo, atual);
  const total = regras.rodadas;
  let buscasFeitas = 0;
  let leiturasFeitas = 0;
  // 22/11 (Davi, 6 modelos na pergunta do fone para PUBG): em produto, as leituras do código (as mais ligadas, a
  // comunidade, os critérios) gastavam as 10 do modo antes da 1ª rodada — "leituras esgotaram na rodada 1" e o modelo,
  // que já buscava "IEM for FPS gaming footsteps reddit", não lia nada. Uma parte fica para as páginas que ELE escolhe.
  let leiturasDoModelo = 0;
  const reservaDoModelo = produto ? Math.ceil(regras.leituras / 3) : 0;
  const leiturasEsgotadas = () => leiturasFeitas >= regras.leituras && leiturasDoModelo >= reservaDoModelo;
  let pediuLeitura = false;
  const fontes = [];
  const lidas = () => fontes.filter((f) => f.trechos.length && !f.imagem).length;
  // o que o pesquisador observou no caminho ("o G502 X custa R$ 799, acima do orçamento") — vai para a escrita
  fontes.notas = [];
  const porUrl = new Map();
  const anteriores = conversa.filter((m) => m.role === 'user').slice(-3).map((m) => `- ${String(m.content || '').slice(0, 200)}`);
  const historico = [
    {
      role: 'user',
      content: `Pergunta do usuário: ${pergunta}${sobreOUsuario ? `\nO que o AuGPT sabe sobre o usuário (a pergunta depende disso — use nas buscas o que for pertinente, como o modelo da placa de vídeo):\n${sobreOUsuario.slice(0, 1200)}` : ''}${imagemAnexada ? `\nO usuário anexou uma imagem. O que se vê nela:\n${imagemAnexada.slice(0, 1500)}\nO nome de modelo que não está escrito na imagem é só provável: confirme pela aparência${typeof deps.buscarImagensParaVer === 'function' ? ' com ver_imagens, comparando os candidatos' : ' nas fontes'}.` : ''}${assuntos.length ? `\nDo que ela trata: ${assuntos.join(', ')}` : ''}${anteriores.length ? `\nO que o usuário perguntou antes nesta conversa (para entender a pergunta):\n${anteriores.join('\n')}` : ''}`,
    },
  ];
  let buscou = false;
  let atalho = false; // 10/11: o código leu as páginas de saída (pesquisa normal)

  // 17/10 (Llama 3.2 3B): busca sem o assunto ("especificações e dados técnicos", copiado das
  // instruções) ganha o assunto na frente; busca repetida não roda de novo
  const termosDoAssunto = new Set(palavrasDe(`${pergunta} ${assuntos.join(' ')}`));
  const assuntoCurto = (assuntos.length ? assuntos.slice(0, 2).join(' ') : pergunta).slice(0, 80);
  const feitas = new Set();
  // 27/10 (análise das buscas): "gato expected lifespan of a cat 2026" — o assunto em português grudado
  // numa busca em inglês, e o ano numa pergunta que não muda com o tempo
  const anoNaPergunta = /\b20\d\d\b/.test(String(pergunta || ''));
  const emIngles = (q) => /\b(the|of|for|with|how|what|which|why|best|vs|review|lifespan|price|prices|guide|today|exchange|rate|news|cheap|test|benchmark|statistics|specs|worth|buy|latest)\b/i.test(q) && !/[ãõçáéíóúâêà]/i.test(q.replace(/^[^?]*\?\s*/, ''));
  const prepararBuscas = (buscas, maximo, onde = 'web') =>
    listaDeBuscas(buscas)
      // o ano só fica quando a PERGUNTA fala de tempo ("hoje", "atual"…) ou traz um ano — o modelo marcava
      // "muda com o tempo" até no gato ("…longevidade de gatos em 2026")
      .map((q) => (anoNaPergunta || PISTA_DE_ATUAL.test(String(pergunta || '')) ? q : q.replace(/\s*\b(em\s+|de\s+)?20\d\d\b\s*/g, ' ').trim()))
      .map((q) => (palavrasDe(q).some((w) => termosDoAssunto.has(w)) || emIngles(q) ? q : `${assuntoCurto} ${q}`))
      .filter((q) => {
        const chave = `${onde}:${palavrasDe(q).sort().join(' ')}`;
        if (feitas.has(chave)) return false;
        feitas.add(chave);
        return true;
      })
      .slice(0, maximo);

  const executarBusca = async (buscas, { comunidade = false, maximo = 3, porSite = 2 } = {}) => {
    const lista = prepararBuscas(buscas, maximo, comunidade ? 'comunidade' : 'web');
    if (!lista.length) return 'Essas buscas já foram feitas. Leia as fontes mais promissoras com ler_pagina, busque outro ângulo com o nome do assunto, ou chame pronto.';
    emit('ferramenta', { nome: comunidade ? 'buscar_na_comunidade' : 'buscar_na_web', argumentos: { consulta: lista.join(' · ') }, risco: 'leitura' });
    const achados = (await Promise.all(lista.map((q) => (comunidade ? buscarNaComunidade(q) : buscar(q, { recente: atual })).catch(() => [])))).flat();
    // os sites que a busca trouxe (27/10): a Atividade mostra onde vai procurar, não só quantos achou
    const dominios = [...new Set(achados.map((r) => { try { return new URL(r.url).hostname.replace(/^www\./, ''); } catch { return ''; } }).filter(Boolean))].slice(0, 6);
    for (const q of lista) emit('fonte', { tipo: 'busca', provedor: 'web', consultas: [q], resultados: Math.round(achados.length / lista.length), dominios });
    buscou = true;
    buscasFeitas += lista.length;
    // ordena pelo que a pergunta + as buscas pedem; o pesquisador vê os 8 melhores novos
    const novos = achados.filter((r) => r?.url && !porUrl.has(r.url)).map((r) => ({ ...r, texto: `${r.titulo || ''} ${r.resumo || ''}` }));
    const relevantes = await ordenar(`${pergunta} ${lista.join(' ')}`, novos, { embed, maximo: 16 });
    const ordenados = comCredibilidade(relevantes, { comunidade, maximo: 8, porSite, jaVistos: fontes, oficiais, recomendacao: produto, porTipo: deps.paginasPorTipo !== false });
    const mostrados = [];
    for (const r of ordenados) {
      if (porUrl.has(r.url)) continue;
      const f = { n: fontes.length + 1, url: r.url, titulo: r.titulo || '', resumo: r.resumo || '', trechos: [], comunidade, qualidade: r.qualidade || null, alerta: r.alerta || null, data: /^\d{4}-\d{2}-\d{2}/.test(String(r.data || '')) ? String(r.data).slice(0, 10) : null, recente: r.recente === true };
      fontes.push(f);
      porUrl.set(r.url, f);
      mostrados.push(f);
    }
    adiantar(mostrados);
    return mostrados.length ? listaParaOModelo(mostrados) : 'Nenhum resultado novo para essas buscas.';
  };
  // 19/10 (revisão da pesquisa): enquanto o modelo decide (1,5 a 4,6 s por rodada), as 2 primeiras
  // páginas novas de cada busca já vão sendo lidas; quando ele pede, a página está pronta. Vídeo
  // fica de fora (a legenda pesa), e o total adiantado tem teto, para não baixar o que ninguém lê.
  let adiantadas = 0;
  const adiantar = (lista) => {
    // só página que cita o assunto (a mesma regra da leitura obrigatória: tópico de SSD num pedido de fone não)
    const doAssunto = (x) => !assuntos.length || assuntos.some((a) => tituloCita(`${x.titulo} ${x.resumo}`, a));
    for (const f of lista.filter((x) => !x.video && !x.alerta && !/youtube\.com|youtu\.be/.test(x.url) && doAssunto(x)).slice(0, 2)) {
      if (adiantadas >= regras.leituras + 2 || f.adiantada || signal?.aborted) continue;
      adiantadas += 1;
      f.adiantada = Promise.resolve()
        .then(() => lerPagina(f.url))
        .catch((err) => ({ erro: err }));
    }
  };

  const executarBuscaNoYoutube = async (buscas) => {
    const lista = prepararBuscas(buscas, 2, 'youtube');
    if (!lista.length) return 'Essas buscas já foram feitas.';
    emit('ferramenta', { nome: 'buscar_no_youtube', argumentos: { consulta: lista.join(' · ') }, risco: 'leitura' });
    const achados = (await Promise.all(lista.map((q) => deps.buscarNoYoutube(q).catch(() => [])))).flat();
    for (const q of lista) emit('fonte', { tipo: 'busca', provedor: 'youtube', consultas: [q], resultados: Math.round(achados.length / lista.length) });
    buscou = true;
    buscasFeitas += lista.length;
    const mostrados = [];
    for (const v of achados) {
      if (porUrl.has(v.url) || mostrados.length >= 6) continue;
      const minutos = v.duracao ? `${Math.round(v.duracao / 60)} min` : '';
      const vistas = v.visualizacoes ? `${v.visualizacoes.toLocaleString('pt-BR')} visualizações` : '';
      const f = { n: fontes.length + 1, url: v.url, titulo: v.titulo, resumo: [`vídeo de ${v.canal || 'canal desconhecido'}`, minutos, vistas].filter(Boolean).join(' · '), trechos: [], video: true };
      fontes.push(f);
      porUrl.set(v.url, f);
      mostrados.push(f);
    }
    return mostrados.length ? listaParaOModelo(mostrados) : 'Nenhum vídeo novo para essas buscas.';
  };

  // o vídeo vira "página": os trechos da legenda ligados ao foco + os comentários mais curtidos
  const lerVideo = async (f, foco) => {
    let v;
    try {
      v = await deps.verVideo(f.url);
    } catch (err) {
      if (err.mudancaDoYouTube) emit('aviso', { texto: 'O YouTube pode ter mudado e o yt-dlp não conseguiu ler o vídeo: veja se há atualização em Ajustes → Componentes.' });
      return `Não consegui ver o vídeo [${f.n}]: ${String(err.message || err).slice(0, 120)}`;
    }
    emit('fonte', { tipo: 'leitura', provedor: 'youtube', url: f.url });
    if (v.titulo) f.titulo = v.titulo;
    const falado = v.legenda
      ? (await ordenar(`${foco || ''} ${pergunta}`, pedacos(v.legenda).map((texto) => ({ texto })), { embed, maximo: 4 })).filter((m, i) => i === 0 || m.nota >= 0.2).map((m) => `No vídeo (${v.canal}): ${m.texto}`)
      : [`(Vídeo sem legenda: não dá para saber o que é falado nele, só a descrição e os comentários.) Descrição: ${v.descricao.slice(0, 800)}`];
    const comentarios = v.comentarios.slice(0, 6).map((c) => `"${c.texto.slice(0, 300)}"`);
    const trechos = [...falado, ...(comentarios.length ? [`Comentários mais curtidos de quem assistiu: ${comentarios.join(' · ')}`] : [])];
    f.trechos.push(...trechos.filter((t) => !f.trechos.includes(t)));
    return `[${f.n}] ${f.titulo} (vídeo de ${v.canal}${v.legenda ? '' : ', sem legenda'})\n${trechos.join('\n…\n').slice(0, 3000)}`;
  };

  const executarVerImagens = async ({ busca, pergunta: oQue }) => {
    const consulta = String(busca || '').trim();
    if (!consulta) return 'Diga o que buscar nas imagens.';
    emit('ferramenta', { nome: 'ver_imagens', argumentos: { consulta, foco: String(oQue || '') }, risco: 'leitura' });
    let vistas = [];
    try {
      vistas = (await deps.buscarImagensParaVer(consulta)).slice(0, 3);
    } catch {
      vistas = [];
    }
    if (!vistas.length) return `Nenhuma imagem para "${consulta}".`;
    const r = await chamar(
      [{ role: 'user', content: `Estas ${vistas.length} imagens vieram da busca de imagens por "${consulta}" (títulos: ${vistas.map((v) => v.titulo).join(' | ').slice(0, 400)}). Pergunta: ${oQue || pergunta}\nDescreva em português o que as imagens mostram sobre isso. Diga se alguma não parece ser do item buscado. Não invente o que não dá para ver.`, images: vistas.map((v) => v.base64) }],
      { tarefa: 'verImagens', numPredict: 600 }
    );
    const texto = String(r.content || '').trim();
    if (!texto) return 'Não consegui descrever as imagens.';
    // 16/10: o título "EPOS H6PRO … Racing Green" vinha na busca, mas só a descrição voltava ao pesquisador
    const titulos = vistas.map((v, i) => `${i + 1}. ${v.titulo}`).join(' | ');
    const f = { n: fontes.length + 1, url: vistas[0].pagina || vistas[0].url, titulo: `Imagens: ${consulta}`, resumo: '', trechos: [`Imagens de "${consulta}" (títulos: ${titulos}). O que se vê nelas: ${texto}`], imagem: true };
    fontes.push(f);
    emit('fonte', { tipo: 'leitura', provedor: 'imagens', url: f.url });
    return `[${f.n}] ${f.titulo}\nTítulos das imagens: ${titulos}\n${texto.slice(0, 2500)}`;
  };

  const executarLeitura = async ({ fonte, foco }, { garantia = false } = {}) => {
    const f = fontes.find((x) => x.n === Number(fonte));
    if (!f) return `Não existe a fonte [${fonte}] nos resultados.`;
    if (f.trechos.length) return `[${f.n}] já foi lida — o que ela traz:\n${f.trechos.join('\n…\n').slice(0, 1500)}\nLeia outra fonte ou chame pronto.`;
    if (leiturasEsgotadas() && !garantia) return `Limite de ${regras.leituras} páginas lidas nesta pesquisa: use o que já tem ou chame pronto.`;
    leiturasFeitas += 1;
    if (!garantia) leiturasDoModelo += 1;
    if (f.video && comYoutube) {
      emit('ferramenta', { nome: 'ver_video', argumentos: { url: f.url, foco: String(foco || '') }, risco: 'leitura' });
      return lerVideo(f, foco);
    }
    emit('ferramenta', { nome: 'ler_pagina', argumentos: { url: f.url, foco: String(foco || '') }, risco: 'leitura' });
    let pagina;
    try {
      // 19/10: prazo de 8 s por página — um site lento (12,7 s, medido) segurava a rodada inteira; a
      // leitura segue em segundo plano (vai para o cache) e o modelo continua com as outras
      if (!f.adiantada) f.adiantada = Promise.resolve().then(() => lerPagina(f.url)).catch((err) => ({ erro: err }));
      let relogio;
      // 27/10 (medido: leitura direta < 2 s, pelo intermediário 3–12 s): a rodada não espera a mais lenta —
      // quando uma página da rodada fica pronta, as outras têm mais FOLGA_DA_RODADA_MS
      const rodada = leituraDaRodada;
      const pronta = await Promise.race([
        f.adiantada.then((p) => (p?.texto && rodada?.avisar(), p)),
        new Promise((ok) => (relogio = setTimeout(() => ok({ demorou: true }), deps.prazoDaPaginaMs ?? PRAZO_DA_PAGINA_MS))),
        ...(rodada ? [rodada.pronta.then(() => new Promise((ok) => setTimeout(() => ok({ demorou: true }), deps.folgaDaRodadaMs ?? FOLGA_DA_RODADA_MS)))] : []),
      ]);
      clearTimeout(relogio);
      if (pronta?.demorou) {
        leiturasFeitas -= 1;
        if (!garantia) leiturasDoModelo -= 1;
        // chegou depois? os trechos ainda entram na escrita, se ela não começou
        f.adiantada.then((p) => (p?.texto && !f.trechos.length && !escrevendo ? aproveitar(f, p, foco) : null)).catch(() => {});
        return `A página [${f.n}] está demorando para abrir: leia outra fonte.`;
      }
      if (pronta?.erro) throw pronta.erro;
      pagina = pronta;
    } catch (err) {
      return `Não consegui ler [${f.n}]: ${String(err.message || err).slice(0, 120)}`;
    }
    if (!pagina?.texto) return `A página [${f.n}] não trouxe texto.`;
    return aproveitar(f, pagina, foco);
  };
  /** O que a página lida traz para a fonte: até 4 trechos ligados ao foco (rodapé e menu ficam de fora). */
  const aproveitar = async (f, pagina, foco) => {
    emit('fonte', { tipo: 'leitura', provedor: pagina.via || 'web', url: f.url });
    if (pagina.titulo && !f.titulo) f.titulo = pagina.titulo;
    if (pagina.data) f.data = String(pagina.data).slice(0, 10);
    // cada trecho com o título da página › a seção (08/12, Davi: "liga os títulos aos trechos"): na régua de 31 perguntas,
    // o trecho certo entre os 5 primeiros foi de 29 para 31 sem o reranker (avaliacao/recuperacao/medir.js)
    const titulo = String(pagina.titulo || f.titulo || '').slice(0, 160);
    const melhores = (await ordenar(`${foco || ''} ${pergunta}`, pedacosComSecao(pagina.texto).map(({ texto, secao }) => ({ texto, contexto: [titulo, secao].filter(Boolean).join(' › ') })), { embed, maximo: 4 })).filter((m, i) => i === 0 || m.nota >= 0.2);
    // o que esta página trouxe (28/10): a voz narra a pesquisa ("achei…", "esse outro diz…") — renderer/fala.js
    if (melhores[0]?.texto) emit('achado', { titulo: String(f.titulo || '').slice(0, 140), site: dominio(f.url), trecho: String(melhores[0].texto).replace(/\s+/g, ' ').slice(0, 320) });
    f.trechos.push(...melhores.map((m) => m.texto).filter((t) => !f.trechos.includes(t)));
    return `[${f.n}] ${f.titulo}\n${melhores.map((m) => m.texto).join('\n…\n').slice(0, 3000)}`;
  };
  // a rodada em andamento: a 1ª página pronta avisa (ver executarLeitura); `escrevendo` fecha as que chegam tarde
  let leituraDaRodada = null;
  let escrevendo = false;
  const novaRodadaDeLeitura = () => {
    let avisar;
    const pronta = new Promise((ok) => (avisar = ok));
    leituraDaRodada = { pronta, avisar };
  };

  // o modelo quis parar: falta busca (pede sempre) ou falta leitura (pede uma vez; o resto o código lê no fim)
  const aindaECedo = (rodada) => {
    if (rodada >= total) return null;
    if (buscasFeitas < regras.minBuscas) return `Ainda é cedo para parar: foram ${buscasFeitas} busca(s), o mínimo desta pesquisa é ${regras.minBuscas}. Pesquise ângulos que ainda faltam (${ANGULOS}) e leia as páginas mais promissoras.`;
    if (lidas() < regras.minLeituras && !pediuLeitura) {
      pediuLeitura = true;
      const sugestoes = fontes.filter((f) => !f.trechos.length).slice(0, 6).map((f) => `[${f.n}]`).join(' ');
      return `Ainda é cedo para parar: você leu ${lidas()} página(s), o mínimo desta pesquisa é ${regras.minLeituras}. O resumo do buscador não basta — leia com ler_pagina as fontes mais promissoras${sugestoes ? ` (ex.: ${sugestoes})` : ''}, de sites diferentes.`;
    }
    return null;
  };

  // 23/10 (histórico): 61 de 84 pesquisas normais foram até a 6ª rodada e 19 de 39 profundas até a 12ª —
  // o modelo quase nunca chama "pronto". Cumpridos os mínimos, o código para quando as leituras se
  // esgotam ou quando uma rodada inteira não trouxe fonte nem leitura nova.
  let semNovidade = 0;
  let rodadaDosMinimos = null;
  // 25/10 (no app): o link que o usuário colou ("resumo desse vídeo https://youtube.com/shorts/…") nunca
  // era lido — o pesquisador só lê o que veio de uma busca, e o Shorts não aparecia em nenhuma. Agora ele
  // vira a fonte [1] e é lido antes de tudo (vídeo pelo yt-dlp, página pelo leitor).
  for (const endereco of linksDoUsuario.slice(0, 2)) {
    const id = idDoVideo(endereco);
    const url = id ? `https://www.youtube.com/watch?v=${id}` : endereco;
    if (porUrl.has(url) || (id && !comYoutube)) continue;
    const f = { n: fontes.length + 1, url, titulo: id ? 'o vídeo do link' : url, resumo: 'o link que o usuário mandou', trechos: [], video: Boolean(id), doUsuario: true };
    fontes.push(f);
    porUrl.set(url, f);
    const lido = await executarLeitura({ fonte: f.n, foco: pergunta }, { garantia: true });
    if (f.trechos.length || f.video) {
      historico.push({ role: 'user', content: `O usuário mandou este link na pergunta e ele já foi lido (é a fonte [${f.n}]):\n${String(lido).slice(0, 3500)}` });
      continue;
    }
    // 19/11 (Davi, um link da Shopee): a loja não abre para leitura automática, e o modelo chutou "eletrônico" pelo número
    // do produto (era um óleo cicatrizante). O link não lido sai das fontes; o código busca pelos números do anúncio (a
    // busca seguinte achou o anúncio exato com eles) e o escritor é avisado de que o link não abriu
    // o link que não abriu sai das fontes: não pode ser citado (19/11, no teste: "baseado no anúncio [1]" com um produto inventado)
    fontes.splice(fontes.indexOf(f), 1);
    porUrl.delete(url);
    fontes.linkNaoAbriu = url;
    const busca = buscaPeloLink(url);
    const achado = busca ? await executarBusca([busca], { maximo: 4 }).catch(() => '') : '';
    // o mesmo anúncio (os mesmos números no endereço) o código lê — não fica a cargo do modelo escolher
    const numeros = (/"([\d.]+)"/.exec(busca || '')?.[1] || /(MLB\d+|[A-Z0-9]{10})$/.exec(busca || '')?.[1] || '').split('.').filter(Boolean);
    const mesmo = numeros.length ? fontes.find((x) => !x.trechos.length && numeros.every((n) => String(x.url).replace(/-/g, '').includes(n))) : null;
    if (mesmo) {
      await executarLeitura({ fonte: mesmo.n, foco: pergunta }, { garantia: true });
      if (mesmo.trechos.length) fontes.linkNaoAbriu = '';
    }
    historico.push({ role: 'user', content: `O usuário mandou este link, mas a página NÃO abriu (a loja bloqueia a leitura automática): ${url}\nNÃO deduza o produto pelo número nem pelo endereço.${mesmo?.trechos.length ? ` Achei o mesmo anúncio por outro endereço e já li: é a fonte [${mesmo.n}].` : achado ? ` Busquei pelos números do anúncio (${busca}):\n${achado}\nSó use um resultado se for o mesmo anúncio (os mesmos números no endereço).` : ' Busque pelo nome do produto, se a pergunta trouxer.'}` });
  }

  // a fonte fala de algum assunto da pergunta? (16/10: o fórum devolveu "Adata é uma marca confiável?
  // Esse SSD vale a pena?" para o Dunu Titan S, a garantia leu, e a resposta comentou o tópico de SSD)
  const citaAssunto = (f) => !assuntos.length || assuntos.some((a) => tituloCita(`${f.titulo} ${f.resumo}`, a));
  // garantia: pedido de produto sem a comunidade lida — o código busca e lê os tópicos que faltam
  // 16/11 (Davi, 11 rodadas da mesma pergunta de fone: as boas leram um tópico de fórum, as ruins só listas): a busca
  // na comunidade usa a consulta curta (a pergunta inteira, com "poderia me recomendar…", achava pouco), e se depois
  // das leituras faltar tópico lido, busca de novo e lê mais — uma vez
  // sobre UM produto (16/11: "o nome desse fone que eu mandei é o simgot supermix 4" buscava "nome desse fone mandei simgot…"):
  // a busca curta é o assunto entendido ("Simgot SuperMix 4"); a frase do usuário serve para os pedidos de escolha
  // no veredito ("X é bom para Y?", 23/11), a comunidade busca pelo produto: "Simgot EM6L review"
  const curta = avaliado ? String(avaliado).slice(0, 80) : !recomendacao && assuntos.length ? String(assuntos[0]).slice(0, 80) : consultaCurta(pergunta);
  const lerComunidade = async () => {
    const lidos = fontes.filter((f) => f.comunidade && f.trechos.length).length;
    const faltam = fontes.filter((x) => x.comunidade && !x.trechos.length && citaAssunto(x)).slice(0, Math.max(0, regras.comunidade - lidos));
    await Promise.all(faltam.map((f) => executarLeitura({ fonte: f.n, foco: 'o que quem usa recomenda, elogia e critica' }, { garantia: true })));
  };
  let comunidadeDeNovo = false;
  const garantirComunidade = async () => {
    if (!comComunidade || signal?.aborted) return;
    if (!fontes.some((f) => f.comunidade)) await executarBusca([curta], { comunidade: true });
    await lerComunidade();
    const lidos = fontes.filter((f) => f.comunidade && f.trechos.length).length;
    if (lidos < regras.comunidade && !comunidadeDeNovo && !signal?.aborted) {
      comunidadeDeNovo = true;
      await executarBusca([recomendacao && !avaliado ? `${curta} recomendação` : `${curta} review`, curta.split(' ').slice(0, 5).join(' ')], { comunidade: true, porSite: 6 });
      await lerComunidade();
    }
  };
  /*
   * Critérios antes dos produtos (14/11, comparação com o ChatGPT no "melhor fone para PUBG competitivo": ele começou
   * pelo que importa — passos, direção, separação, sem graves exagerados — e escolheu por isso; o AuGPT escolheu o KZ
   * EDX Pro "pelos graves potentes" lendo listas de afiliado). Em qualquer pedido de produto: duas buscas na comunidade
   * sobre o que torna um produto bom PARA ESSE USO (sem marca nem modelo), as 2 páginas lidas, e uma chamada curta tira
   * de 3 a 5 critérios com o porquê e o que evitar. O escritor recebe só essa lista (responder).
   */
  let criteriosDoUso = [];
  let sinaisDeEvitar = [];
  let recomendadosPelaComunidade = [];
  /*
   * O candidato é do TIPO pedido? (22/11, Davi: "ele ainda traz nomes estranhos" — num pedido de fone intra-auricular
   * vinham HyperX Stinger e Redragon H801, que são headsets, e o ATH-M40x, fone de cabeça). Uma busca pelo nome de cada
   * candidato (só os títulos e resumos, sem ler páginas) e uma chamada curta: o que não é do tipo pedido sai. Na dúvida
   * fica; falhou, ficam todos. Cada nome é conferido uma vez por pesquisa.
   */
  const categoriaDe = new Map();
  const daCategoria = async (nomes) => {
    const novos = nomes.filter((n) => !categoriaDe.has(n.toLowerCase())).slice(0, 6);
    if (novos.length && typeof buscar === 'function' && typeof chamar === 'function' && deps.conferirCategoria !== false && !signal?.aborted) {
      const achados = await Promise.all(novos.map((n) => Promise.resolve().then(() => buscar(n, {})).then((r) => (Array.isArray(r) ? r.slice(0, 3) : [])).catch(() => [])));
      const lista = novos
        .map((n, i) => `${i + 1}. ${n}\n${achados[i].map((r) => `   - ${String(r.titulo || '').slice(0, 100)}: ${String(r.resumo || '').replace(/\s+/g, ' ').slice(0, 160)}`).join('\n') || '   (a busca não trouxe nada)'}`)
        .join('\n');
      try {
        const r = await chamar([{ role: 'user', content: `Pedido: ${pergunta}\n\nCandidatos citados nas fontes, cada um com o que uma busca pelo nome mostra:\n${lista}\n\nPara cada candidato, diga que produto ele é e se é do TIPO de produto que o pedido quer (ex. do formato: num pedido de fone intra-auricular, um headset ou um fone de cabeça não serve; num pedido de air fryer, um forno elétrico não serve; num pedido de mouse, um mousepad não serve). Se a busca não mostra o que é, "serve": true. Responda só com um JSON: {"candidatos": [{"n": 1, "tipo": "...", "serve": true}]}` }], { tarefa: 'categoria', json: true, numPredict: 60 + 40 * novos.length, signal });
        const bruto = String(r?.content || '');
        for (const c of safeJson(bruto.slice(bruto.indexOf('{')))?.candidatos || []) {
          const nome = novos[Number(c?.n) - 1];
          // o tipo em dúvida é "serve" (22/11: "Ninja Dual XL" saiu como "Mistura de produtos" — a busca trouxe várias coisas)
          const tipo = String(c.tipo || '').slice(0, 40);
          const emDuvida = !tipo || /mistura|v[aá]rios|incert|indefin|desconhec|amb[ií]guo|n[aã]o (sei|[eé] poss|identific|d[aá] para)|unclear|mixed|unknown/i.test(tipo);
          if (nome) categoriaDe.set(nome.toLowerCase(), { serve: c.serve !== false || emDuvida, tipo });
        }
      } catch {
        // falhou: ficam todos
      }
      const fora = novos.filter((n) => categoriaDe.get(n.toLowerCase())?.serve === false);
      if (fora.length) emit('aviso', { texto: `fora do tipo pedido: ${fora.map((n) => `${n} (${categoriaDe.get(n.toLowerCase()).tipo || 'outro tipo'})`).join(' · ')}` });
      if (process.env.DEPURAR_MATERIAL) console.error(`[categoria] ${novos.map((n) => `${n}: ${JSON.stringify(categoriaDe.get(n.toLowerCase()) || null)}`).join(' · ')}`);
    }
    return nomes.filter((n) => categoriaDe.get(n.toLowerCase())?.serve !== false);
  };
  const buscarCriterios = async () => {
    if (!produto || !recomendacao || deps.criteriosAntes === false || typeof chamar !== 'function' || typeof buscarNaComunidade !== 'function' || signal?.aborted) return;
    try {
      const r1 = await chamar([{ role: 'user', content: `Pedido: ${pergunta}\n\nAntes de escolher produtos, é preciso saber o que torna um produto BOM PARA ESTE USO. Escreva 2 buscas curtas para achar isso onde quem usa conversa — uma em inglês, uma em português —, sem nome de marca nem de modelo. Use o uso que o PEDIDO diz; se ele não diz, o uso mais comum desse tipo de produto — nunca invente um uso. Exemplos só do formato: para "melhor fone para jogar CS competitivo": "what makes an IEM good for competitive FPS" e "o que importa num fone para jogos de tiro"; para "qual air fryer comprar": "what to look for when buying an air fryer" e "o que avaliar antes de comprar uma air fryer". Em "busca_produtos", uma busca em inglês, sem marca nem modelo, para achar QUAIS produtos quem usa recomenda para este uso, com o nome que os entusiastas dão à categoria (ex. do formato: "best IEM for competitive FPS"; "best air fryer for a family of four"). Responda só com um JSON: {"buscas": ["...", "..."], "busca_produtos": "..."}` }], { tarefa: 'criterios', json: true, numPredict: 160, signal });
      const bruto1 = String(r1?.content || '');
      const j1 = safeJson(bruto1.slice(bruto1.indexOf('{'))) || {};
      const buscas = (j1.buscas || []).map((b) => String(b || '').trim().slice(0, 120)).filter((b) => b.length >= 8).slice(0, 2);
      if (process.env.DEPURAR_MATERIAL) console.error(`[critérios] buscas ${JSON.stringify(buscas)} · bruto ${bruto1.slice(0, 120)}`);
      if (!buscas.length || signal?.aborted) return;
      // 22/11 (Davi: só o Gemma escolheu o Simgot EM6L — foi o único que buscou em inglês e leu o r/inearfidelity; os
      // outros leram listas de afiliado em português e escolheram HyperX e JBL): os tópicos em inglês de quem usa, pelos
      // produtos, são lidos sempre. Em paralelo com os critérios; o "quem usa cita" sai deles.
      const buscaProdutos = String(j1.busca_produtos || '').trim().slice(0, 100);
      const tiposDe = (f) => tipoDaFonte(f);
      // 22/11 (item 4): onde os entusiastas da categoria conversam (dados/comunidades.json, porCategoria) — o tópico do
      // subreddit da categoria (r/iems, r/MouseReview) vem antes dos outros, e o site que mede (RTINGS, TechPowerUp) ganha
      // uma busca "site:" e uma página lida
      const onde = ondeOsEntusiastas(`${pergunta} ${assuntos.join(' ')}`);
      const doSubreddit = (f) => onde.subreddits.some((s) => new RegExp(`/r/${s}/`, 'i').test(String(f.url)));
      const doTeste = (f) => onde.testes.some((d) => dominio(f.url) === d || dominio(f.url).endsWith(`.${d}`));
      const lerProdutosEmIngles = buscaProdutos.length >= 8 && !pareceIngles(pergunta)
        ? executarBusca([/reddit/i.test(buscaProdutos) ? buscaProdutos : `${buscaProdutos} reddit`, ...onde.testes.slice(0, 1).map((d) => `site:${d} ${buscaProdutos}`)], { porSite: 6 }).then((lista) => {
          if (process.env.DEPURAR_MATERIAL) console.error(`[em inglês] ${onde.categorias.join(',') || 'sem categoria'} · ${String(lista).split('\n').filter((l) => /^\[\d+\]/.test(l)).map((l) => { const f = fontes.find((x) => x.n === Number(/^\[(\d+)\]/.exec(l)[1])); return `${f?.url} (${f && tiposDe(f)}${f?.trechos.length ? ', lida' : ''})`; }).join(' | ')}`);
          const daBusca = [...String(lista).matchAll(/^\[(\d+)\]/gm)].map((m) => fontes.find((f) => f.n === Number(m[1]))).filter((f) => f && !f.trechos.length);
          const topicos = daBusca.filter((f) => tiposDe(f) === 'comunidade').sort((a, b) => doSubreddit(b) - doSubreddit(a)).slice(0, 2);
          const teste = daBusca.find((f) => doTeste(f) && !topicos.includes(f));
          return Promise.all([
            ...topicos.map((f) => ((f.comunidade = true), executarLeitura({ fonte: f.n, foco: 'o que quem usa recomenda, elogia e critica' }, { garantia: true }))),
            ...(teste ? [executarLeitura({ fonte: teste.n, foco: 'os produtos que o teste recomenda para este uso e por quê' }, { garantia: true })] : []),
          ]);
        }).catch(() => {})
        : Promise.resolve();
      const antes = fontes.length;
      // tópicos diferentes do mesmo fórum são o que importa aqui (a comunidade do pedido, em paralelo, já conta 2 do Reddit)
      // a de inglês vai ao Reddit ("site:reddit.com what makes an IEM good for competitive FPS" trouxe 6 tópicos do r/iems);
      // a busca da comunidade mandava aos fóruns brasileiros cadastrados e voltavam tópicos de 2017 sobre outra coisa
      // 16/11: o fórum especializado que deixa ler (fone → Audio Science Review) no lugar do Reddit, que bloqueia a leitura
      const forum = deps.forumEmIngles?.(`${pergunta} ${assuntos.join(' ')}`) || 'reddit.com';
      const lista = await executarBusca(buscas.map((b, i) => (i === 0 && !/\bsite:/.test(b) ? `site:${forum} ${b}` : b)), { porSite: 6 });
      // só as páginas DESTA busca (a lista devolvida, na ordem da relevância): as buscas em paralelo também somam fontes
      const daBusca = [...String(lista).matchAll(/^\[(\d+)\]/gm)].map((m) => fontes.find((f) => f.n === Number(m[1]))).filter(Boolean);
      // quem usa primeiro (Reddit, fórum), lista de afiliado nunca: a busca em português trouxe o "top opções para comprar" do TechTudo
      const tipo = (f) => tipoDaFonte(f);
      const novas = daBusca
        .filter((f) => !f.trechos.length && tipo(f) !== 'lista de afiliado')
        .sort((a, b) => (tipo(b) === 'comunidade') - (tipo(a) === 'comunidade'))
        .slice(0, 2);
      await Promise.all([lerProdutosEmIngles, ...novas.map((f) => executarLeitura({ fonte: f.n, foco: 'o que importa e o que evitar para este uso' }, { garantia: true }))]);
      const lidasAqui = novas.filter((f) => f.trechos.length);
      if (process.env.DEPURAR_MATERIAL) console.error(`[critérios] novas ${novas.map((f) => f.url).join(' ')} · lidas ${lidasAqui.length} · fontes ${antes}→${fontes.length}`);
      if (!lidasAqui.length || signal?.aborted) return;
      const material = lidasAqui.map((f) => `[${f.n}] ${f.titulo || dominio(f.url)}\n${f.trechos.join('\n…\n').slice(0, 3000)}`).join('\n\n');
      const r2 = await chamar([{ role: 'user', content: `Pedido: ${pergunta}\n\nO que quem usa diz:\n${material}\n\nListe de 3 a 5 critérios que decidem se um produto é bom PARA ESTE USO, segundo este material: cada um com o porquê e, se o material disser, o que evitar (sem nome de produto nos critérios). Em "sinais_de_evitar", as expressões curtas que, na descrição de um produto, mostram o que ESTE material manda evitar PARA ESTE USO (só o que ele diz; se não diz, lista vazia — ex. do formato: num pedido de fone para jogos de tiro em que o material condena grave exagerado, "bass boost"). Em "recomendados", até 4 produtos (marca e modelo) que quem usa recomenda neste material para este uso. Responda só com um JSON: {"criterios": [{"nome": "...", "porque": "...", "evitar": "...", "fontes": [n]}], "sinais_de_evitar": ["..."], "recomendados": ["..."]}` }], { tarefa: 'criterios', json: true, numPredict: 650, signal });
      const bruto2 = String(r2?.content || '');
      if (process.env.DEPURAR_MATERIAL) console.error(`[critérios] bruto2 ${bruto2.slice(0, 300)}`);
      const validas = new Set(lidasAqui.map((f) => f.n));
      const limpo = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
      const j2 = safeJson(bruto2.slice(bruto2.indexOf('{'))) || {};
      criteriosDoUso = (Array.isArray(j2.criterios) ? j2.criterios : [])
        .map((c) => ({ nome: limpo(c?.nome, 60), porque: limpo(c?.porque, 200), evitar: limpo(c?.evitar, 120), fontes: (Array.isArray(c?.fontes) ? c.fontes : []).map(Number).filter((n) => validas.has(n)) }))
        .filter((c) => c.nome.length >= 3 && c.porque.length >= 6)
        .slice(0, 5);
      if (!criteriosDoUso.length) return;
      // o que o código confere depois da escrita (semOpcoesContraOsCriterios): expressão de 2+ palavras, ou uma só bem específica
      sinaisDeEvitar = (Array.isArray(j2.sinais_de_evitar) ? j2.sinais_de_evitar : []).map((s) => limpo(s, 40).toLowerCase()).filter((s) => /\S\s+\S/.test(s) ? s.length >= 6 : s.length >= 8).slice(0, 8);
      emit('aviso', { texto: `o que importa para este uso: ${criteriosDoUso.map((c) => c.nome).join(' · ')}` });
      // produtos da comunidade (14/11): os que quem usa recomenda nesses tópicos ganham um review lido cada — as listas
      // de afiliado não citam EM6L, Truthear e Simgot, o r/iems cita
      // os do código primeiro (o 9B devolveu "recomendados": [] nas rodadas medidas), depois os do modelo
      const doModelo = (Array.isArray(j2.recomendados) ? j2.recomendados : []).map((n) => limpo(n, 50)).filter(pareceModelo);
      const textosDaComunidade = fontes.filter((f) => f.trechos.length && (f.comunidade || lidasAqui.includes(f) || tipo(f) === 'comunidade')).map((f) => f.trechos.join('\n'));
      const doCodigo = modelosCitados(textosDaComunidade, { pergunta });
      const nomes = (await daCategoria([...doCodigo, ...doModelo].filter((n, i, todos) => todos.findIndex((m) => mesmoModelo(m, n)) === i))).slice(0, 3);
      if (process.env.DEPURAR_MATERIAL) console.error(`[critérios] citados na comunidade: código ${JSON.stringify(doCodigo)} · modelo ${JSON.stringify(doModelo)}`);
      recomendadosPelaComunidade = nomes;
      if (!nomes.length || signal?.aborted) return;
      // reviews de modelos diferentes no mesmo site (RTINGS, headphones.com) valem: limite próprio por site
      const listaDosRecomendados = await executarBusca(nomes.map((n) => `${n} review`), { maximo: nomes.length, porSite: 6 });
      const achados = [...String(listaDosRecomendados).matchAll(/^\[(\d+)\]/gm)].map((m) => fontes.find((f) => f.n === Number(m[1]))).filter((f) => f && !f.trechos.length && tipo(f) !== 'lista de afiliado');
      const umPorNome = nomes.map((n) => achados.find((f) => tituloCita(`${f.titulo} ${f.resumo}`, n))).filter(Boolean);
      await Promise.all([...new Set(umPorNome)].map((f) => executarLeitura({ fonte: f.n, foco: 'o que quem testou diz deste produto para este uso' }, { garantia: true })));
    } catch (err) {
      if (process.env.DEPURAR_MATERIAL) console.error(`[critérios] erro ${err.message}`);
      criteriosDoUso = [];
    }
  };
  // garantia de leitura: o código lê as fontes mais ligadas à pergunta, um site por vez, até o mínimo
  // (página que não abre não conta; no máximo o dobro das que faltam, para não travar em site fora do ar)
  const lerAsMaisLigadas = async () => {
    if (lidas() >= regras.minLeituras || signal?.aborted) return;
    const faltam = regras.minLeituras - lidas();
    const naoLidas = fontes.filter((f) => !f.trechos.length && !f.alerta).map((f) => ({ f, url: f.url, texto: `${f.titulo} ${f.resumo}` }));
    const ordenadas = comCredibilidade(await ordenar(pergunta, naoLidas, { embed }), { comunidade: false, maximo: Infinity, porSite: Infinity, oficiais, recomendacao: produto, porTipo: deps.paginasPorTipo !== false }).map((x) => x.f);
    // só página que cita o assunto: faltando, lê menos — completar a conta com página fora do assunto
    // (17/10, um tópico de SSD num pedido de fone) piora a resposta em vez de melhorar
    const ordem = ordenadas.filter(citaAssunto);
    const sites = new Set(fontes.filter((f) => f.trechos.length).map((f) => dominio(f.url)));
    const primeiroDeCadaSite = ordem.filter((f) => !sites.has(dominio(f.url)) && sites.add(dominio(f.url)));
    const candidatas = [...new Set([...primeiroDeCadaSite, ...ordem])].slice(0, faltam * 2);
    let i = 0;
    while (i < candidatas.length && lidas() < regras.minLeituras && !signal?.aborted) {
      const lote = candidatas.slice(i, i + regras.minLeituras - lidas());
      i += lote.length;
      novaRodadaDeLeitura();
      await Promise.all(lote.map((f) => executarLeitura({ fonte: f.n, foco: pergunta }, { garantia: true })));
      leituraDaRodada = null;
    }
  };

  // as primeiras buscas vêm do entendimento (27/10, análise do Davi: a 1ª rodada do pesquisador quase
  // sempre era só "buscar" — uma decisão inteira, ~2 s com 3 mil tokens, para escolher as buscas). O
  // código já busca; o pesquisador começa decidindo o que ler, e as 2 primeiras páginas já vão sendo lidas.
  if (buscasIniciais.length && !signal?.aborted) {
    // o site do fabricante (13/11, régua: 29% dos pontos do gabarito nunca estavam nas páginas lidas; no AX73 a página
    // da TP-Link só aparecia quando o buscador colaborava): a pergunta cita a marca → uma busca "site:" junto das
    // primeiras, e a página oficial que vier é lida sempre
    const doFabricante = oficiais.length && modo !== 'rapido' ? [`site:${oficiais[0]} ${buscasIniciais[0]}`] : [];
    // em produto, uma busca feita pelo código entra sempre (16/11): a mesma em toda rodada e em todo modelo — as do
    // entendimento mudam a cada vez, e com elas as páginas
    const fixa = produto && curta && !buscasIniciais.some((b) => b.toLowerCase() === curta.toLowerCase()) ? [curta] : [];
    const resultado = await executarBusca([...buscasIniciais, ...fixa, ...doFabricante], { maximo: 3 + fixa.length + doFabricante.length });
    const oficial = doFabricante.length ? fontes.find((f) => doSiteOficial(f.url, oficiais) && !f.trechos.length) : null;
    if (oficial && !signal?.aborted) await executarLeitura({ fonte: oficial.n, foco: pergunta }, { garantia: true });
    // 5/11 (registros: produto levava 5 rodadas e a 1ª palavra saía entre 38 e 59 s): em pedido de produto o
    // código já lê, em paralelo, as páginas mais ligadas à pergunta e os tópicos da comunidade — o que antes só
    // fazia no fim, para completar o mínimo. O pesquisador começa com o material lido e só completa os ângulos.
    let jaLidas = '';
    // 10/11 (registros da placa nova: com 1 rodada do pesquisador a 1ª palavra saía em 7–8 s; com 2 ou 3, em 13–25 s):
    // na pesquisa normal o código também lê de saída as páginas mais ligadas à pergunta — e, cumpridos os mínimos,
    // a escrita começa sem nenhuma rodada do pesquisador (o "atalho", na regra de parada do laço)
    // (pergunta que depende de QUANDO fica com o pesquisador: ele escolhe as páginas recentes — as eleições caíram de 7,5 para 6,3)
    if (!produto && !atual && modo === 'normal' && !signal?.aborted) {
      await lerAsMaisLigadas();
      atalho = true;
      jaLidas = fontes.filter((f) => f.trechos.length).map((f) => `[${f.n}] ${f.titulo || f.url}`).join(' · ');
    }
    if (produto && !signal?.aborted) {
      await Promise.all([lerAsMaisLigadas(), garantirComunidade(), buscarCriterios()]);
      jaLidas = fontes.filter((f) => f.trechos.length).map((f) => `[${f.n}] ${f.titulo || f.url}`).join(' · ');
    }
    historico.push({ role: 'user', content: `Primeiras buscas, já feitas (${buscasIniciais.join(' · ')}):\n${resultado}\n\n${jaLidas ? `Já lidas pelo código: ${jaLidas}. Leia outra só se faltar ${produto ? "um ângulo (preço de hoje, opinião de quem usa, comparação)" : "algo para responder à pergunta inteira"}, busque o que falta, ou chame pronto.` : 'Continue: leia com ler_pagina as páginas mais promissoras (2 ou 3 de uma vez, de sites diferentes), busque um ângulo que falte, ou chame pronto.'}` });
  }

  /*
   * "O que falta?" (2/11, plano de chegar perto do ChatGPT na pesquisa): antes de parar, uma vez, uma chamada curta
   * confere quais PARTES da pergunta (listadas no entendimento) ainda não têm nada no material lido. Faltando,
   * uma busca por elas e mais uma rodada para ler. Só em pergunta de 2+ partes, e só se sobrar rodada.
   */
  let conferiuPartes = false;
  let lacunaAberta = false;
  async function antesDeParar(rodada) {
    if (conferiuPartes || partes.length < 2 || rodada >= total || signal?.aborted) return false;
    conferiuPartes = true;
    const material = fontes
      .filter((f) => !f.imagem)
      .slice(0, 12)
      .map((f) => `[${f.n}] ${f.titulo || ''}: ${(f.trechos.length ? f.trechos.join(' … ') : f.resumo || '').replace(/\s+/g, ' ').slice(0, 350)}`)
      .join('\n');
    let faltam = [];
    try {
      const r = await chamar([{ role: 'user', content: `Pergunta: ${pergunta}\n\nPartes que a resposta precisa trazer:\n${partes.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\nMaterial lido até agora:\n${material.slice(0, 4500)}\n\nQuais partes AINDA NÃO têm nenhuma informação nesse material? Responda só com um JSON: {"faltam": [números das partes]}. Se todas têm algo, {"faltam": []}.` }], { tarefa: 'partes', json: true, numPredict: 60 });
      const j = safeJson(String(r?.content || '').slice(String(r?.content || '').indexOf('{')));
      faltam = (Array.isArray(j?.faltam) ? j.faltam : []).map((n) => partes[Number(n) - 1]).filter(Boolean).slice(0, 2);
    } catch {
      return false;
    }
    if (!faltam.length) return false;
    emit('aviso', { texto: `ainda faltava: ${faltam.join(' · ')} — mais uma busca` });
    const resultado = await executarBusca(faltam);
    historico.push({ role: 'user', content: `Ainda falta material sobre: ${faltam.join('; ')}. Resultados de uma busca por isso:\n${resultado}\n\nLeia com ler_pagina 1 ou 2 páginas que tragam isso (se nenhuma trouxer, chame pronto).` });
    lacunaAberta = true;
    return true;
  }

  for (let rodada = 1; rodada <= total; rodada += 1) {
    if (signal?.aborted) break;
    const minimos = buscasFeitas >= regras.minBuscas && lidas() >= regras.minLeituras && fontes.length > 0;
    if (minimos && rodadaDosMinimos === null) rodadaDosMinimos = rodada;
    // cumpridos os mínimos, mais uma rodada no máximo (o modelo que nunca chama pronto não segue até o limite)
    // 27/10 (análise do Davi): na pesquisa normal, mínimos cumpridos com leitura de 2+ sites já basta — a
    // rodada a mais quase sempre era só o modelo dizendo "pronto" (15 tokens, 1,4–1,9 s)
    const sitesLidos = new Set(fontes.filter((f) => f.trechos.length).map((f) => dominio(f.url))).size;
    const bastaNaNormal = modo !== 'profundo' && sitesLidos >= 2;
    if ((rodada > 1 || (atalho && bastaNaNormal)) && minimos && !lacunaAberta && (leiturasEsgotadas() || semNovidade >= 1 || bastaNaNormal || rodada > rodadaDosMinimos + 1) && !(await antesDeParar(rodada))) {
      emit('aviso', { texto: `pesquisa encerrada na rodada ${rodada - 1} de ${total}: ${leiturasEsgotadas() ? 'as leituras desta pesquisa se esgotaram' : semNovidade >= 1 ? 'a última rodada não trouxe nada novo' : bastaNaNormal ? 'mínimos cumpridos, com leitura de vários sites' : 'os mínimos do modo já estavam cumpridos'}` });
      break;
    }
    const antesDaRodada = { fontes: fontes.length, lidas: lidas() };
    emit('iteracao', { n: rodada, de: total });
    // o começo da conversa fica IGUAL em toda rodada: o Ollama reaproveita o que já leu (17/10, RX 580:
    // com "rodada N de 6" nas instruções, cada rodada relia o histórico inteiro — 6.337 tokens, 87 s)
    const ultima = rodada === total ? [{ role: 'user', content: 'Esta é a última rodada: se já tem o suficiente, chame pronto.' }] : [];
    const r = await chamar([{ role: 'system', content: sistemaDoPesquisador({ hoje, rodada, total, produto: comComunidade, modo, youtube: comYoutube, verImagens: comImagens, atual }) }, ...historico, ...ultima], { tarefa: 'pesquisador', tools: ferramentas });
    const chamadas = (r.chamadas || []).map((c) => ({ nome: c.function?.name, args: typeof c.function?.arguments === 'string' ? safeJson(c.function.arguments) : c.function?.arguments || {} }));
    if (r.content?.trim()) {
      emit('raciocinio', { n: rodada, pensamento: r.content.trim().slice(0, 400) });
      fontes.notas.push(r.content.trim().slice(0, 1200));
    }
    // sem ferramenta: o modelo respondeu em texto; se nem buscou ainda, busca a pergunta (Open WebUI)
    if (!chamadas.length || chamadas.every((c) => c.nome === 'pronto')) {
      if (!buscou) {
        historico.push({ role: 'user', content: `Resultados da busca pela própria pergunta:
${await executarBusca([pergunta])}

Continue a pesquisa com as ferramentas, ou chame pronto.` });
        continue;
      }
      // quis parar antes do mínimo do modo: o código pede mais ângulos (Perplexica, modo qualidade)
      const falta = aindaECedo(rodada);
      if (falta) {
        historico.push({ role: 'user', content: falta });
        continue;
      }
      if (await antesDeParar(rodada)) continue; // o que falta? (2/11)
      break;
    }
    historico.push({ role: 'assistant', content: r.content || '', tool_calls: r.chamadas });
    // 19/10: as ações da mesma rodada rodam ao mesmo tempo (antes, duas páginas pedidas juntas eram
    // lidas uma depois da outra); as respostas voltam ao histórico na ordem em que foram pedidas
    const executar = (c) => {
      if (c.nome === 'buscar_na_web') return executarBusca(c.args.buscas || c.args.consultas || c.args.query || []);
      if (c.nome === 'buscar_na_comunidade' && comComunidade) return executarBusca(c.args.buscas || c.args.consultas || c.args.query || [], { comunidade: true });
      if (c.nome === 'ler_pagina' || c.nome === 'ver_video') return executarLeitura(c.args);
      if (c.nome === 'ver_imagens' && comImagens) return executarVerImagens(c.args);
      if (c.nome === 'buscar_no_youtube' && comYoutube) return executarBuscaNoYoutube(c.args.buscas || c.args.consultas || c.args.query || []);
      if (c.nome === 'pronto') return 'ok';
      return `Ferramenta desconhecida: ${c.nome}`;
    };
    // primeiro as buscas (juntas), depois o resto (junto): a leitura pode ser de fonte que a busca da mesma rodada trouxe
    const rodar = (c) => Promise.resolve().then(() => executar(c)).catch((err) => `Falhou: ${String(err?.message || err).slice(0, 160)}`);
    const ehBusca = (c) => /^buscar_/.test(c.nome);
    const saidas = new Array(chamadas.length);
    await Promise.all(chamadas.map((c, i) => (ehBusca(c) ? rodar(c).then((x) => (saidas[i] = x)) : null)));
    novaRodadaDeLeitura();
    await Promise.all(chamadas.map((c, i) => (ehBusca(c) ? null : rodar(c).then((x) => (saidas[i] = x)))));
    leituraDaRodada = null;
    chamadas.forEach((c, i) => historico.push({ role: 'tool', tool_name: c.nome, content: saidas[i] }));
    semNovidade = fontes.length === antesDaRodada.fontes && lidas() === antesDaRodada.lidas ? semNovidade + 1 : 0;
    lacunaAberta = false; // a rodada extra do "o que falta?" já leu
    if (chamadas.some((c) => c.nome === 'pronto')) {
      const falta = aindaECedo(rodada);
      if (falta) {
        historico.push({ role: 'user', content: falta });
        continue;
      }
      if (await antesDeParar(rodada)) continue; // o que falta? (2/11)
      break;
    }
  }
  // as garantias do fim (comunidade e mínimo de leituras): o que a pesquisa ainda não leu
  await garantirComunidade();
  await lerAsMaisLigadas();
  // o tipo de cada fonte lida (24/11, fase 1): Tev1, com as regras de reserva — antes da lista da comunidade e da escrita
  if (!signal?.aborted) {
    const t0 = Date.now();
    // e as não lidas mais ligadas à pergunta (o resumo da busca delas também vai para o escritor): até 8
    const naoLidas = (await ordenar(pergunta, fontes.filter((f) => !f.trechos?.length && f.resumo && !f.imagem).map((f) => ({ f, texto: `${f.titulo || ''} ${f.resumo}` })), { embed, maximo: 8 }).catch(() => [])).map((x) => x.f);
    const tipos = await classificarFontes(fontes, { decidir: deps.decidir, modelo: deps.modeloTipoDeFonte, perguntar: typeof deps.julgarFonte === 'function' ? deps.julgarFonte : undefined, naCpu: deps.tipoDeFonteNaCpu === true, ...(deps.tipoDeFonteParalelo > 1 && typeof deps.julgarFonte === 'function' ? { paralelo: deps.tipoDeFonteParalelo } : {}), signal, naoLidas, arquivoDaMemoria: deps.arquivoTiposDeFonte || '' });
    fontes.tempoDosTipos = Date.now() - t0;
    if (tipos.classificadas) emit('aviso', { texto: `tipo das fontes (${tipos.pelo ? `${tipos.quem === 'principal' ? 'modelo principal' : 'Tev1'} em ${tipos.pelo} de ${tipos.classificadas}` : 'pelas regras'}, ${(fontes.tempoDosTipos / 1000).toFixed(1)} s): ${Object.entries(tipos.contagem).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v} ${k}`).join(' · ')}` });
    if (process.env.DEPURAR_MATERIAL) console.error(`[tipos] ${fontes.filter((f) => f.tipoFonte).map((f) => `[${f.n}] ${dominio(f.url)}=${f.tipoFonte}${f.confTipo ? `(${f.confTipo.toFixed(2)})` : `/${f.tipoPor}`}`).join(' · ')}`);
  }
  // a lista principal (16/11): os produtos citados em TODOS os tópicos de comunidade lidos (não só nos dos critérios),
  // com as fontes de cada um; os 2 mais citados sem review lido ganham um
  let citados = [];
  if (produto && recomendacao && !signal?.aborted) {
    citados = citadosNaComunidade(fontes, pergunta);
    const servem = await daCategoria(citados.map((c) => c.nome));
    citados = citados.filter((c) => servem.includes(c.nome));
    if (process.env.DEPURAR_MATERIAL) {
      const com = fontes.filter((f) => f.trechos?.length && (f.comunidade || tipoDaFonte(f) === 'comunidade'));
      console.error(`[lista] ${com.length} tópicos lidos: ${com.map((f) => `${dominio(f.url)} "${String(f.titulo).slice(0, 40)}" (${f.data || "sem data"})`).join(' | ')}`);
      for (const f of com) console.error(`[lista]   ${dominio(f.url)}: ${f.trechos.join(' ').replace(/\s+/g, ' ').slice(0, 400)}`);
      console.error(`[lista] citados: ${JSON.stringify(citados)} · todos: ${JSON.stringify(modelosCitados(com.map((f) => f.trechos.join('\n')), { pergunta }))}`);
    }
    const semReview = citados.filter((c) => !fontes.some((f) => f.trechos.length && !c.fontes.includes(f.n) && tituloCita(`${f.titulo} ${f.resumo}`, c.nome))).slice(0, 2);
    if (semReview.length) {
      const lista = await executarBusca(semReview.map((c) => `${c.nome} review`), { maximo: semReview.length, porSite: 6 });
      const achados = [...String(lista).matchAll(/^\[(\d+)\]/gm)].map((m) => fontes.find((f) => f.n === Number(m[1]))).filter((f) => f && !f.trechos.length && tipoDaFonte(f) !== 'lista de afiliado');
      const umPorNome = semReview.map((c) => achados.find((f) => tituloCita(`${f.titulo} ${f.resumo}`, c.nome))).filter(Boolean);
      await Promise.all([...new Set(umPorNome)].map((f) => executarLeitura({ fonte: f.n, foco: 'o que quem testou diz deste produto para este uso' }, { garantia: true })));
    }
    if (citados.length) emit('aviso', { texto: `quem usa cita: ${citados.map((c) => c.nome).join(' · ')}` });
  }
  escrevendo = true; // daqui em diante a escrita começa: página que chegar tarde não muda as fontes
  fontes.criteriosDoUso = criteriosDoUso; // para a escrita (responder)
  fontes.sinaisDeEvitar = sinaisDeEvitar;
  // os do código em todos os tópicos primeiro; depois os da etapa dos critérios
  fontes.citadosNaComunidade = citados;
  fontes.recomendadosPelaComunidade = [...citados.map((c) => c.nome), ...recomendadosPelaComunidade].filter((n, i, t) => t.findIndex((m) => m.toLowerCase() === n.toLowerCase()) === i).slice(0, 5);
  return fontes;
}

function safeJson(t) {
  try {
    return JSON.parse(t);
  } catch {
    return {};
  }
}

/* ------------------------------ 3–4. selecionar e escrever ------------------------------ */

/**
 * O nome do produto escrito numa fonte (25/10). Número curto ("RTX 60", "Zen 6") exige a linha junto e
 * aceita a família ("RTX 6090"), mas não "60 fps" nem "RTX 3060"; número de 3+ dígitos ("5080") basta.
 */
function padraoDoProduto(nome) {
  const partes = normalizarTermos(nome).split(' ');
  const i = partes.findIndex((p) => /\d/.test(p));
  if (i < 0) return null;
  // 4/11 (no app): "rm1000x" vira "RM 1000x" no nome e a página escreve "RM1000x" — o prefixo pode vir colado
  // ou separado; sem isso, todas as páginas certas saíam como "fora do assunto". Depois do número, o sufixo
  // pode vir colado ("RX7600XT", "RTX5070Ti"): só outro dígito encerra o modelo ("50800" não é a 5080)
  if (partes[i].replace(/\D/g, '').length >= 3) return new RegExp(i > 0 ? `(?:\\b${partes[i - 1]} ?|\\b)${partes[i]}(?!\\d)` : `\\b${partes[i]}(?!\\d)`);
  // 10/11 (no app): "sansung s26 ultra" pedia "sansung s26" nas páginas — nenhuma escreve com o erro de digitação e
  // TODAS as fontes saíam. Modelo com letra e número ("s26", "g9", "b58") identifica sozinho, sem a palavra de antes
  if (/^[a-z]+\d{2}[a-z]?$/.test(partes[i])) return new RegExp(`\\b${partes[i]}(?!\\d)`);
  return i > 0 ? new RegExp(`\\b${partes[i - 1]} ?${partes[i]}(\\d{2})?\\b`) : null;
}

/**
 * Fontes fora do assunto não vão para a escrita (25/10). A ordem do `ordenar` é relativa — a pior fonte
 * de uma lista ruim ainda entrava, e o redator citava ou comentava: "GeForce 30" e "Zen 3" na resposta
 * sobre a RTX 60, "as fontes falam de Santo André" na maior cidade do Brasil. Medido com o
 * nomic-embed-text: a fonte certa fica a até ~0,18 da melhor; Zen 3 ficou a 0,31 numa pergunta da RTX 60
 * e São Paulo a 0,16 em "o que é bufferbloat?" (sem nenhuma palavra da pergunta). Regras:
 *   - a pergunta nomeia produtos e alguma fonte cita um deles → só as que citam;
 *   - a 0,25 ou mais da melhor semelhança, ou a 0,12 sem nenhuma palavra da pergunta → fora.
 * A melhor fonte sempre fica — menos quando a pergunta nomeia um produto que nenhuma fonte cita.
 */
function semFontesForaDoAssunto(pergunta, ordenados) {
  if (ordenados.length < 2) return ordenados;
  // 25/10 (no app): "resumo desse vídeo <link>" descartava o próprio vídeo do link — a pergunta não tem
  // palavras do conteúdo. O que o usuário mandou nunca sai; e quem pede vídeos recebe os vídeos.
  const fica = (it) => it.f?.doUsuario || (it.f?.video && PEDE_VIDEOS.test(semVideoNoNome(pergunta)));
  const garantidas = ordenados.filter(fica);
  const referencia = Math.max(...ordenados.map((it) => (typeof it.semelhanca === 'number' ? it.semelhanca : -Infinity)));
  const resto = semFontesForaDoAssuntoSemGarantia(pergunta, ordenados.filter((it) => !fica(it)), garantidas.length > 0, referencia);
  return ordenados.filter((it) => garantidas.includes(it) || resto.includes(it));
}
const PEDE_VIDEOS = /\b(v[ií]deos?|youtube|shorts?)\b/i;
// 14/12: "GDDR7 e LPDDR nas placas de vídeo" contava como pedido de vídeos (a resposta abria com "não tenho como ver
// vídeos" e os do YouTube entravam nas fontes) — aqui "vídeo" é parte do nome de outra coisa
const VIDEO_NO_NOME = /(?<![a-zà-ú])(placas?|mem[óo]rias?|chips?|drivers?|cabos?|portas?|conex(ão|ões|ao|oes)|sa[íi]das?|entradas?|sinal|sinais|edi[çc](ão|ões|ao|oes)|editor(es)?|editar|chamadas?|c[âa]meras?|cart(ão|ões|ao|oes)) (\w+ )?(de |da |do )?v[íi]deos?(?![a-zà-ú])|(?<![a-zà-ú])v[íi]deo[ -]?games?(?![a-zà-ú])/gi;
const semVideoNoNome = (t) => String(t || '').replace(VIDEO_NO_NOME, ' ');

function semFontesForaDoAssuntoSemGarantia(pergunta, ordenados, temGarantidas = false, referencia = -Infinity) {
  if (!ordenados.length || (ordenados.length < 2 && !temGarantidas)) return ordenados;
  let lista = ordenados;
  const padroes = produtosDoPedido(pergunta).map((e) => padraoDoProduto(e?.nome || e)).filter(Boolean);
  if (padroes.length) {
    // nenhuma cita: as buscas não acharam o produto — melhor nenhuma fonte que a errada (no app, a
    // RTX 60 respondida com a GeForce 30 e o Zen 3); o redator é avisado em `responder`
    lista = lista.filter((it) => padroes.some((re) => re.test(normalizarTermos(`${it.f?.titulo || ''} ${it.texto}`))));
    if (!lista.length) return [];
  }
  // a melhor de TODAS as fontes (as garantidas também): uma página solta não vira "a melhor" só por sobrar
  const melhor = Math.max(referencia, ...lista.map((it) => (typeof it.semelhanca === 'number' ? it.semelhanca : -Infinity)));
  if (!Number.isFinite(melhor)) return lista; // sem embeddings: fica a regra do produto
  const perguntaEmIngles = pareceIngles(pergunta);
  return lista.filter((it) => {
    if (typeof it.semelhanca !== 'number') return true;
    // 10/11 (no app): a página "iPhone 18 Pro Max vs Galaxy S26 Ultra: Comparison" saiu pela semelhança — pergunta em
    // português, página em inglês, e o embedding mede mal entre idiomas. Fonte que cita o produto pedido fica.
    if (padroes.length) return true;
    const distancia = melhor - it.semelhanca;
    // 22/11: página em outra língua não tem as palavras da pergunta — "IEM recommendation for competitive FPS gaming
    // (footsteps?)" saía de uma pergunta em português por isso (0,14 da melhor, 0 palavras); vale só o limite maior
    const outraLingua = !perguntaEmIngles && pareceIngles(`${it.f?.titulo || ''} ${String(it.texto || '').slice(0, 600)}`);
    return !(distancia >= 0.25 || (distancia >= 0.12 && !it.palavras && !outraLingua));
  });
}

/** O material de cada fonte para a escrita: os trechos lidos, ou o resumo do buscador. Até ~`limite` caracteres no total, as mais relevantes primeiro. */
/**
 * Pauta da escrita (12/11, pedido do Davi: "na hora de me responder ele não faz da melhor forma"). Medido na pergunta
 * "como otimizar o Windows 11 para jogos": das 12 dicas de um bom guia, 11 estavam nos trechos que o escritor recebeu,
 * mas só 7 chegaram à resposta do 9B (e 4 na do gpt-oss) — o modelo recebe ~14 mil letras de pedaços soltos de 4 sites
 * e escreve com o que viu primeiro. Antes de escrever, uma chamada curta lista os pontos distintos do material, com as
 * fontes de cada um; o escritor recebe a lista e cobre todos. O embedding (nomic ou embeddinggemma) não mudou nada
 * na escolha dos trechos. Devolve o texto da pauta ou '' (falhou, ou o material não rende uma lista).
 */
/*
 * Anotações por página (12/11, passo 3 do plano): uma chamada curta por fonte lista os pontos que ELA traz para a
 * pergunta; o escritor recebe os pontos no topo e um trecho mais curto do texto (para citar e conferir). Falhou → o
 * texto fica como estava.
 */
/*
 * Em paralelo (05/12, Davi: "sim, paralelo"): eram uma página por vez — 15,9 s por pesquisa em média (66 pesquisas). O
 * llama-server atende 4 pedidos juntos; medido com o gpt-oss, 5 páginas: 56 s em série, 21 s em paralelo, os mesmos
 * 10 pontos por página. No Ollama os pedidos só entram na fila. A ordem das fontes não muda.
 */
const NOTAS_JUNTAS = 4;
async function anotarPaginas(pergunta, usadas, { chamar, signal } = {}) {
  if (typeof chamar !== 'function') return usadas;
  const anotadas = new Array(usadas.length);
  let proxima = 0;
  const trabalhar = async () => {
    while (proxima < usadas.length) {
      const i = proxima++;
      anotadas[i] = await anotarUma(pergunta, usadas[i], { chamar, signal });
    }
  };
  await Promise.all(Array.from({ length: Math.min(NOTAS_JUNTAS, usadas.length) }, trabalhar));
  return anotadas;
}

async function anotarUma(pergunta, f, { chamar, signal }) {
  if (signal?.aborted) return f;
  const pedido = `Pergunta: ${pergunta}\n\nTexto da página "${f.titulo || dominio(f.url)}":\n${String(f.conteudo || '').slice(0, 3500)}\n\nListe cada ponto DESTA página que ajuda a responder a pergunta: cada dica, passo, configuração, número ou alerta distinto vira um ponto curto e concreto, com o nome exato do que fazer ou do dado. Até 10 pontos; nada que não responda à pergunta (menu, propaganda, outro assunto). Responda só com um JSON: {"pontos": ["...", "..."]}`;
  try {
    const r = await chamar([{ role: 'user', content: pedido }], { tarefa: 'notas', json: true, numPredict: 500, signal });
    const bruto = String(r?.content || '');
    const pontos = (safeJson(bruto.slice(bruto.indexOf('{')))?.pontos || [])
      .map((p) => String(p || '').replace(/\s+/g, ' ').trim().slice(0, 220)).filter((p) => p.length >= 6).slice(0, 10);
    return pontos.length ? { ...f, pontos, conteudo: `Pontos desta página:\n${pontos.map((p) => `- ${p}`).join('\n')}\n\nTrecho da página:\n${String(f.conteudo || '').slice(0, 1500)}` } : f;
  } catch {
    return f;
  }
}

/**
 * Cruzamento das fontes (13/11, a partir da comparação com o ChatGPT): os pontos de cada página (anotarPaginas) viram
 * grupos numa chamada curta; o CÓDIGO conta em quantos sites diferentes cada ponto aparece (3 páginas do mesmo site
 * contam 1). O escritor recebe o que é confirmado, o que só um site diz e onde as fontes divergem. '' quando não rende.
 */
/**
 * Os produtos citados nos tópicos de comunidade lidos, com as fontes de cada um (16/11, a lista principal): os nomes
 * pelo código (modelosCitados, 2+ menções no conjunto), e a fonte é cada tópico que cita o nome.
 */
function citadosNaComunidade(fontes, pergunta, { hoje = new Date() } = {}) {
  // o texto lido do tópico ou, se a leitura foi bloqueada (o Reddit pede verificação anti-robô), o resumo que a busca
  // mostrou dele — muitas vezes já com os modelos citados
  const textoDe = (f) => (f.trechos?.length ? f.trechos.join('\n') : `${f.titulo || ''}\n${f.resumo || ''}`);
  const daComunidade = fontes.filter((f) => (f.comunidade || tipoDaFonte(f) === 'comunidade') && String(textoDe(f)).trim().length > 20);
  if (!daComunidade.length) return [];
  // 22/11: nos tópicos de entusiastas cada um cita um modelo diferente, uma vez — sem nenhum com 2+ menções, valem os de
  // marca conhecida citados uma vez (o consenso, abaixo, põe na frente o que aparece em mais de um site)
  const textos = daComunidade.map(textoDe);
  // e com menos de 3 (22/11: o fone saiu com uma opção só — a lista tinha só o Truthear Nova), eles completam a lista
  let nomes = modelosCitados(textos, { pergunta });
  if (nomes.length < 3) nomes = [...nomes, ...modelosCitados(textos, { pergunta, minimo: 1, soDaMarca: true }).filter((n) => !nomes.some((m) => mesmoModelo(m, n)))];
  // 22/11 (consenso): o mais citado em tópicos de SITES diferentes vem primeiro — o que só um tópico cita fica para o
  // fim (no Qwen 9B, o "Redragon Bio H801" de um tópico só virou a 1ª opção)
  // 22/11 (recência): o tópico com mais de ANOS_DE_TOPICO_RECENTE anos não conta como site do consenso (o r/gamesEcultura
  // de 2018 pesava igual ao r/inearfidelity de 2024); o produto que só os antigos citam vai para o fim, com o ano
  const antigo = (f) => idadeEmAnos(f.data, hoje) > ANOS_DE_TOPICO_RECENTE;
  return nomes
    .map((nome, ordem) => {
      const lista = daComunidade.filter((f) => compactoDoNome(textoDe(f)).includes(compactoDoNome(nome)));
      const recentes = lista.filter((f) => !antigo(f));
      const c = { nome, fontes: lista.map((f) => f.n), sites: new Set(recentes.map((f) => dominio(f.url))).size, ordem, antigos: lista.length - recentes.length };
      if (lista.length && !recentes.length) c.soAntigos = Math.max(...lista.map((f) => Number(String(f.data).slice(0, 4))));
      return c;
    })
    .filter((c) => c.fontes.length)
    .sort((a, b) => b.sites - a.sites || (b.fontes.length - b.antigos) - (a.fontes.length - a.antigos) || b.fontes.length - a.fontes.length || a.ordem - b.ordem)
    .map(({ ordem, antigos, ...c }) => c)
    .slice(0, 5);
}
// ponytail: um corte só para toda categoria; com 3, tópicos de 2023 (DeathAdder, TIN T2) já saíam — por categoria se precisar
const ANOS_DE_TOPICO_RECENTE = 4;
/** Anos desde a data ("2018-03-02"); sem data, 0 (página sem data conta como recente). */
function idadeEmAnos(data, hoje = new Date()) {
  const t = Date.parse(String(data || '').slice(0, 10));
  return Number.isFinite(t) ? (new Date(hoje).getTime() - t) / (365.25 * 24 * 3600 * 1000) : 0;
}
const compactoDoNome = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** "Technica ATH-M40x" e "Audio-Technica ATH-M40x", "Bio H801" e "Redragon Bio H801": o mesmo modelo, um com o nome cortado. */
function mesmoModelo(a, b) {
  const x = compactoDoNome(a);
  const y = compactoDoNome(b);
  return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x) || ((x.endsWith(y) || y.endsWith(x)) && Math.min(x.length, y.length) >= 5));
}
/** Nome que o modelo devolveu como "recomendado" e não é marca e modelo ("IEMs com tuning de graves baixos…", "Opções entre 20-50 dólares"). */
const pareceModelo = (n) => {
  const t = String(n || '').trim();
  return t.length >= 3 && t.length <= 40 && /\s|\d/.test(t) && !/\b(com|de|do|da|para|entre|ou|modelos?|op[cç](ao|oes|ão|ões)|tipo|with|for|and|models?|options?)\b/i.test(t);
};

/**
 * Produto não é sempre pedido de recomendação (16/11, Davi: "o nome desse fone que eu mandei é o simgot supermix 4"
 * virou "o que importa para jogos competitivos" — sem uso na pergunta, o modelo copiou o exemplo de CS da busca de
 * critérios, e a lista "quem usa cita" trouxe relógio, mouse e processador). Recomendação = pede escolha, opções,
 * comparação ou se serve para um uso; sobre UM produto (o nome, specs, review, preço) a pesquisa é sobre ele.
 */
const PEDE_RECOMENDACAO = /\b(melhor(es)?|recomend\w*|indic[ao]\w*|suger\w*|sugest\w*|op[cç](ao|oes|ão|ões)|alternativ\w*|qual (comprar|escolher|pegar|levar)|quais? .{0,40}\b(comprar|escolher|pegar)|comprar|vale a pena|compensa|custo[- ]benef\w*|at[eé] (r\$|\d)|top \d+|vs\.?|versus|compar\w*|diferen[cç]a .{0,30}\bentre|ou (o|a|um|uma) |(e|é) bom (para|pra)|serve (para|pra)|presta (para|pra)|bom (para|pra) (jogar|jogos|ouvir|musica|trabalh))/i;
function pedeRecomendacao(pergunta, conversa = []) {
  const t = String(pergunta || '').normalize('NFD').replace(/\p{M}/gu, '');
  // "para que serve esse produto?", "o que é isso?", "como usar?" (19/11): é sobre UM produto, não escolher entre opções
  if (/\b(para|pra) (que|q) serve|\bo que (e|eh) (esse|essa|este|esta|isso|isto|o|a)\b|\bcomo (se )?usa|\bcomo funciona/i.test(t)) return false;
  if (PEDE_RECOMENDACAO.test(t)) return true;
  // continuação curta de uma recomendação ("e para música?"): a resposta anterior estava no formato de produto
  const anterior = String([...conversa].reverse().find((m) => m.role === 'assistant')?.content || '');
  return /### 🎯 O que importa/.test(anterior) && t.length <= 120;
}

/*
 * "X é bom para Y?" (23/11, item 2 — o ChatGPT sobre a resposta do "o fone simgot em6l é bom para se jogar pubg?": o
 * formato de recomendação pôs um cartão "1. Simgot EM6L" sozinho e o "qual eu escolheria" vazio). Sobre UM produto e
 * se ele serve para um uso: a pesquisa é a da recomendação (critérios, quem usa, quem testa), a resposta é um veredito.
 * O nome vem do entendimento (os assuntos): o usuário escreve em minúsculas ("epz g20"), e o extrator de nomes não acha.
 */
const AVALIA_UM = /\b(e|eh)\s+(um|uma)?\s*(bom|boa|bons|boas|recomendad[oa]s?|indicad[oa]s?)\b|\bserve(m)?\s+(para|pra)\b|\bpresta(m)?\b|\bvale\s+a\s+pena\b|\bcompensa\b/;
const COMPARA_VARIOS = /\b(qual|quais|melhor(es)?|top\s*\d|op[cç](ao|oes)|alternativ\w*|compar\w*|vs\.?|versus|entre|(recomend|indic|suger)\w*\s+(um|uma|algum|alguns|outro))\b|\bou\b(?!\s+(nao|ruim))/;
function avaliaUmProduto(pergunta, assuntos = []) {
  const t = String(pergunta || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (!AVALIA_UM.test(t) || COMPARA_VARIOS.test(t) || modelosCitados([String(pergunta || '')], { minimo: 1 }).length >= 2) return null;
  const nome = String(assuntos?.[0] || '').trim();
  return nome.length >= 3 ? nome : null;
}

/** O pedido de veredito para o escritor (avaliaUmProduto). */
function formatoDoVeredito(nome) {
  return `\n\n(É sobre UM produto, o ${nome}: diga se ele serve para o uso perguntado — não monte uma lista de opções nem cartões "#### N.". Formato: na primeira frase, o veredito (serve / serve com ressalvas / não serve) e o porquê; "### 🎯 O que importa para este uso"; "### 👍 O que elogiam" e "### 👎 O que criticam", cada ponto com a fonte e dizendo se é quem usa (fórum, Reddit) ou quem testou; "### ⚠️ Para quem não é"; e, só se as fontes compararem o ${nome} com outro modelo, "### ⚖️ Comparado com…" com o que elas dizem. A ficha técnica (drivers, peso, conexão) entra como dado, nunca como prova de que é bom para o uso. Se as fontes não dizem algo, não preencha — diga que não encontrou.)`;
}

/** A lista principal para o redator (16/11): os produtos que quem usa cita, na ordem, com as fontes. */
function blocoDaComunidade(citados = []) {
  if (!Array.isArray(citados) || !citados.length) return '';
  const linhas = citados.map((c, i) => `${i + 1}. ${c.nome} ${c.fontes.map((n) => `[${n}]`).join('')}${c.soAntigos ? ` — só em tópico antigo (${c.soAntigos}): pode já ter sido substituído` : c.fontes.length === 1 ? ' — citado em um tópico só' : ''}`);
  const consenso = citados.some((c) => c.fontes.length >= 2) && citados.some((c) => c.fontes.length === 1) ? ' A 1ª opção é um dos citados em mais de um tópico; o citado em um tópico só entra depois.' : '';
  // 22/11: com 1 produto na lista, a resposta saía com uma opção só — são de 2 a 3, completando pelos testes e tópicos
  const completar = citados.length < 3 ? ` Traga de 2 a 3 opções (ou quantas o usuário pediu): se a lista não basta, complete com produto que um teste ou um tópico lido recomenda para este uso — não com produto que só uma lista de loja cita.` : '';
  return `\n\n(Os produtos que quem usa cita nos fóruns lidos — monte as opções a partir desta lista, nesta ordem, e só complete com outro produto das fontes se faltar opção:${consenso}${completar}\n${linhas.join('\n')})`;
}

/**
 * Os cartões dos produtos da comunidade vêm primeiro (16/11): mesmo que o redator ponha uma lista de afiliado em 1º,
 * o código reordena os "#### N." e renumera. Devolve o texto (igual se nada muda).
 */
function comunidadePrimeiro(texto, nomes = []) {
  const t = String(texto || '');
  if (!nomes.length) return t;
  const compacto = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const partes = t.split(/(?=^#### \d+[.)] )/m);
  const intro = /^#### \d+[.)] /.test(partes[0]) ? '' : partes.shift();
  if (partes.length < 2) return t;
  // o último bloco leva junto o que vem depois dos cartões (a comparação, a ressalva): separa
  const ultimo = partes[partes.length - 1];
  const corte = ultimo.search(/^(#{2,3} (?!#)|---\s*$)/m);
  const resto = corte > 0 ? ultimo.slice(corte) : '';
  if (corte > 0) partes[partes.length - 1] = ultimo.slice(0, corte);
  const daComunidade = (b) => {
    const nome = compacto(/^#### \d+[.)]\s*(.+)$/m.exec(b)?.[1] || '');
    return nomes.some((n) => nome.includes(compacto(n)) || (compacto(n).includes(nome) && nome.length >= 4));
  };
  const ordenados = [...partes.filter(daComunidade), ...partes.filter((b) => !daComunidade(b))];
  if (ordenados.every((b, i) => b === partes[i])) return t;
  let n = 0;
  return `${intro}${ordenados.map((b) => b.replace(/^#### \d+([.)]) /m, () => `#### ${(n += 1)}. `).replace(/\s*$/, '\n\n')).join('')}${resto}`;
}

/**
 * A pergunta sem a cortesia e as palavras vazias (16/11): "Poderia me recomendar os melhores fones intra auriculares
 * para se jogar pubg ?" → "melhores fones intra auriculares jogar pubg". Busca fixa (a mesma em toda rodada) e
 * consulta da comunidade ("site:reddit.com …" com a pergunta inteira achava pouco).
 */
const VAZIAS = new Set('a o as os um uma uns umas de do da dos das em no na nos nas para pra pro por com sem se que qual quais quanto quantos é e ou eu me mim meu minha meus minhas voce você vc seu sua isso esse essa este esta aqui ai aí poderia pode podes poderiam consegue conseguiria queria quero gostaria preciso favor recomendar recomende recomenda indicar indique indica sugerir sugira sugere dizer diga diz falar fale fala saber sabe algum alguma alguns algumas tipo coisa'.split(' '));
function consultaCurta(pergunta) {
  const palavras = String(pergunta || '').toLowerCase().replace(/[?!.,;:"“”()]/g, ' ').split(/\s+/).filter((p) => p && !VAZIAS.has(p));
  return palavras.slice(0, 10).join(' ').trim();
}

/** Os critérios do uso para o escritor (14/11, pesquisar/buscarCriterios): curto — organiza a resposta, não é mais material. */
function blocoDosCriterios(criterios, recomendados = []) {
  if (!Array.isArray(criterios) || !criterios.length) return '';
  const linhas = criterios.map((c) => `- ${c.nome}: ${c.porque}${c.evitar ? ` (evite: ${c.evitar})` : ''}${c.fontes?.length ? ` ${c.fontes.map((n) => `[${n}]`).join('')}` : ''}`);
  const daComunidade = recomendados?.length ? `\nQuem usa recomenda: ${recomendados.join(', ')} — prefira estes, se as fontes os trazem.` : '';
  return `\n\n(O que importa para este uso, segundo quem usa:\n${linhas.join('\n')}${daComunidade}\nComece a resposta por isso, em poucas linhas e citando as fontes; justifique cada opção por esses critérios; deixe de fora a opção que vai contra um deles.)`;
}

/**
 * Os produtos citados nos tópicos da comunidade, pelo código (14/11): o 9B devolvia a lista vazia. Duas regras, de
 * qualquer assunto: marca conhecida (a tabela de sites oficiais e as de áudio) + 1 a 3 palavras do modelo ("Truthear
 * Hexa", "Simgot EM6L", "Moondrop Chu 2"), ou palavra com maiúscula + código com letra e número ("Viper V3", "G Pro X2").
 * Fica o que aparece 2+ vezes, mais citado primeiro; sigla solta (PC, FPS, USB, DAC) e o que a pergunta já cita não.
 */
const MARCAS_EXTRAS = ['kz', '7hz', 'kiwi ears', 'dunu', 'tangzu', 'tripowin', 'letshuoer', 'thieaudio', 'etymotic', 'shure', 'cca', 'trn', 'qkz', 'salnotes', 'tin hifi', 'blon', 'ziigaat', 'hifiman', 'beyerdynamic', 'audio-technica', 'akg', 'zowie', 'pulsar', 'lamzu', 'finalmouse', 'endgame gear', 'vaxee', 'wooting', 'akko', 'keychron'];
const PALAVRA_COMUM = /^(os|as|o|a|um|uma|uns|umas|eu|tenho|uso|usei|comprei|meu|minha|com|para|pra|sem|mas|e|ou|se|the|my|i|and|or|but|with|for|got|have|use|using|bought|try|tried|get|also|then|if|so|is|it|this|that|any|some)$/i;
const NAO_E_MODELO =/^(pc|fps|usb|usb-c|dac|amp|iem|iems|tws|anc|eq|hz|khz|db|ps\d|xbox|cs2|pubg|rtx|gtx|wifi|wi-fi|bluetooth|reddit|edit|update|op|lol|imo|the|and|for|with|para|com)$/i;
function modelosCitados(textos = [], { pergunta = '', minimo = 2, soDaMarca = false } = {}) {
  const { OFICIAIS } = require('../../tools/imitacao');
  const marcas = [...new Set([...Object.keys(OFICIAIS), ...MARCAS_EXTRAS])].filter((m) => m.length >= 2).sort((a, b) => b.length - a.length);
  // a marca em qualquer caixa ("simgot", "Simgot", "SIMGOT"), o modelo com maiúscula ou número ("and footsteps" não é modelo)
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`).replace(/ /g, '\\s+');
  // 22/11: e "Simgot - EM6L" (lista de desejos no tópico)
  // (o modelo não continua numa outra marca: em "Simgot - EM6L Truthear Hexa" são dois)
  const outraMarca = `(?!(?:${marcas.map(esc).join('|')})\\b)`;
  const reMarca = new RegExp(`\\b(${marcas.map(esc).join('|')})(?:\\s*[-–]\\s*|\\s+)(${outraMarca}(?:[A-Z0-9][\\w-]*)(?:\\s+${outraMarca}(?:[A-Z0-9][\\w-]*|Pro|Max|Mini|Plus|Ultra|II|III|X)){0,2})`, 'g');
  // o código tem letra E número ("EM6L", "X20", "V3"): "Postado 29" (a data do post no fórum) não é modelo
  const reCodigo = /\b([A-Z][a-zA-Z]{1,15})\s+((?=[A-Za-z0-9-]*[A-Za-z])(?=[A-Za-z-]*\d)[A-Z0-9][A-Za-z0-9-]{1,10}(?:\s+(?:Pro|Max|Mini|Plus|Ultra|II|X))?)\b/g;
  const contagem = new Map();
  const somar = (nome, daMarca = false) => {
    // 22/11: a palavra do tipo no fim não é o modelo ("KZ EDX Intra-auricular" é o "KZ EDX")
    let n = nome.replace(/\s+/g, ' ').trim().replace(/(\s+(intra-?auricular(es)?|in-?ear|gamer|gaming|headset|earbuds?|iems?|wireless|sem fio))+$/i, '');
    // e o nome para antes de outra marca ou de um rótulo do tópico ("Simgot EM6L Truthear", "Simgot EA500 POST")
    const corte = n.split(' ').findIndex((p, i) => i >= 2 && (marcas.includes(p.toLowerCase()) || /^(POST|COMENT\w*|T[ÓO]PICO|EDIT|UPDATE)$/i.test(p)));
    if (corte > 0) n = n.split(' ').slice(0, corte).join(' ');
    const partes = n.split(' ');
    if (partes.length < 2 || partes.some((p) => NAO_E_MODELO.test(p) && partes.length === 2) || n.length > 40) return;
    const chave = n.toLowerCase();
    const atual = contagem.get(chave) || { nome: n, vezes: 0, daMarca: false };
    atual.vezes += 1;
    atual.daMarca ||= daMarca;
    contagem.set(chave, atual);
  };
  for (const t of textos) {
    const s = String(t || '');
    for (const m of s.matchAll(reMarca)) somar(`${m[1].replace(/^\w/, (c) => c.toUpperCase())} ${m[2]}`, true);
    // 22/11: palavra comum com maiúscula no começo da frase não é marca ("Os EM6L", "Tenho G305" nos tópicos traduzidos)
    for (const m of s.matchAll(reCodigo)) if (!marcas.includes(m[1].toLowerCase()) && !PALAVRA_COMUM.test(m[1])) somar(`${m[1]} ${m[2]}`);
  }
  const naPergunta = String(pergunta).toLowerCase();
  return [...contagem.values()]
    .filter((c) => c.vezes >= minimo && (!soDaMarca || c.daMarca) && !naPergunta.includes(c.nome.toLowerCase()))
    // "Simgot EM6L" e "Simgot EM6L Pro": fica o mais citado
    // a regra da marca é a mais segura: vem antes ("Viper V3", mouse citado num tópico de fones, fica para depois)
    .sort((a, b) => b.daMarca - a.daMarca || b.vezes - a.vezes)
    // 22/11: e o mesmo nome cortado ("Technica ATH-M40x" de "Audio-Technica ATH-M40x", "Bio H801" de "Redragon Bio H801")
    .filter((c, i, todos) => !todos.slice(0, i).some((o) => mesmoModelo(c.nome, o.nome)))
    .slice(0, 4)
    .map((c) => c.nome);
}

/**
 * Os campos do produto conferidos pelo código (14/11, fone para PUBG no formato novo): "Na comunidade:" citava a lista
 * de afiliado da Pandalargo, e "Preço: entre R$ 400 e R$ 600" vinha sem fonte. A linha "Na comunidade:" sem nenhuma
 * fonte de comunidade (Reddit, fórum) sai — atribuir à comunidade o que diz uma lista engana; o "Preço:" com valor e
 * sem citação vira "não encontrei nas fontes lidas.". Devolve { texto, semComunidade, semFonteDePreco }.
 */
function conferirCamposDoProduto(texto, fontes = []) {
  const daComunidade = new Set(fontes.filter((f) => f.comunidade || /comunidade|fórum/.test(f.qualidade || '') || tipoDaFonte(f) === 'comunidade').map((f) => f.n));
  const citadas = (linha) => [...linha.matchAll(/\[\(?(\d+)\)?\]/g)].map((m) => Number(m[1]));
  let semComunidade = 0;
  let semFonteDePreco = 0;
  const linhas = String(texto || '').split('\n').map((l) => {
    if (/^\s*\*\*Na comunidade:\*\*/.test(l) && !citadas(l).some((n) => daComunidade.has(n))) {
      semComunidade += 1;
      return null;
    }
    const preco = /^(\s*\*\*(?:Pre[çc]o|Faixa de pre[çc]o):\*\*\s*)(.*)$/.exec(l);
    if (preco && /(R\$|US\$|€)\s?\d/.test(preco[2]) && !citadas(preco[2]).length) {
      semFonteDePreco += 1;
      return `${preco[1]}não encontrei nas fontes lidas.`;
    }
    return l;
  });
  return { texto: linhas.filter((l) => l !== null).join('\n'), semComunidade, semFonteDePreco };
}

/**
 * O descarte pelo código (14/11): o 9B escreve "evite graves exagerados" e logo põe em 1º o fone "de graves potentes".
 * Sai o bloco "#### N. Nome" cujo texto (fora dos pontos fracos) elogia um sinal do que evitar; os blocos são
 * renumerados, e a frase da introdução e a linha de tabela que citam a opção tirada saem junto. Ficam ao menos 2 opções.
 * Devolve { texto, tiradas }.
 */
function semOpcoesContraOsCriterios(texto, sinais = [], { minimo = 0 } = {}) {
  const t = String(texto || '');
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  const lista = (sinais || []).map(norm).filter(Boolean);
  if (!lista.length) return { texto: t, tiradas: [] };
  const partes = t.split(/(?=^#### \d+[.)] )/m);
  const intro = /^#### \d+[.)] /.test(partes[0]) ? '' : partes.shift();
  const blocos = partes.map((b) => {
    const nome = (/^#### \d+[.)] \**([^*\n]+?)\**\s*$/m.exec(b)?.[1] || '').trim();
    // o que a resposta diz A FAVOR: tira a linha dos pontos fracos (lá, "graves exagerados" é crítica)
    // (e a de "Atenção"/"Ressalva" do formato de 14/11: "a conexão Bluetooth tem latência alta" é o cuidado, não o elogio)
    const aFavor = norm(b.split('\n').filter((l) => !/pontos fracos|contras?\b|aten[çc][ãa]o|ressalva|cuidado/i.test(l)).join('\n'));
    return { b, nome, contra: Boolean(nome) && lista.some((s) => aFavor.includes(s)) };
  });
  if (!blocos.some((x) => x.contra)) return { texto: t, tiradas: [] };
  let ficam = blocos.filter((x) => !x.contra);
  if (ficam.length < 2) return { texto: t, tiradas: [] }; // tirar deixaria a resposta sem escolha
  // o usuário pediu N opções ("top 5"): tirar deixaria menos que o pedido — a opção fica, marcada e no fim
  if (minimo && ficam.length < minimo) {
    const contra = blocos.filter((x) => x.contra);
    const marcada = (x) => {
      const s = lista.find((sinal) => norm(x.b).includes(sinal));
      return x.b.replace(/^(#### \d+[.)] [^\n]*\n)/m, `$1\n> ⚠ Vai contra o que importa para este uso${s ? ` (${s})` : ''}.\n`);
    };
    let n = 0;
    const blocosNovos = [...ficam.map((x) => x.b), ...contra.map(marcada)].map((b) => b.replace(/^#### \d+([.)]) /m, () => `#### ${(n += 1)}. `).replace(/\s*$/, '\n\n'));
    return { texto: `${intro}${blocosNovos.join('')}`, tiradas: [], marcadas: contra.map((x) => x.nome) };
  }
  const tiradas = blocos.filter((x) => x.contra).map((x) => x.nome);
  const cita = (linha) => tiradas.some((n) => norm(linha).includes(norm(n)));
  let numero = 0;
  ficam = ficam.map((x) => x.b.replace(/^#### \d+([.)]) /m, () => `#### ${(numero += 1)}. `));
  // a introdução: sai a frase que cita a opção tirada; nas tabelas e listas (de qualquer bloco), a linha
  const semAFrase = (s) => s.split(/(?<=[.!?])\s+(?=[A-ZÀ-Ú*])/).filter((f) => !cita(f)).join(' ');
  const introNova = intro.split('\n').map((l) => (/^\s*(\||[-*] )/.test(l) ? (cita(l) ? null : l) : semAFrase(l))).filter((l) => l !== null).join('\n');
  const corpo = ficam.map((b) => b.split('\n').filter((l) => !(/^\s*\|/.test(l) && cita(l))).join('\n'));
  return { texto: `${introNova}${introNova && !introNova.endsWith('\n') ? '\n\n' : ''}${corpo.join('')}`, tiradas };
}

async function cruzarFontes(pergunta, usadas, { chamar, signal, noticia = false } = {}) {
  const comPontos = usadas.filter((f) => Array.isArray(f.pontos) && f.pontos.length);
  if (typeof chamar !== 'function' || comPontos.length < 2) return '';
  const lista = comPontos.map((f) => f.pontos.map((p) => `[${f.n}] ${p}`).join('\n')).join('\n');
  const pedido = `Pergunta: ${pergunta}\n\nPontos tirados de cada fonte ([n] = número da fonte):\n${lista.slice(0, 9000)}\n\nJunte os pontos que dizem a MESMA coisa num grupo só, com todas as fontes que o trazem. Se fontes dizem coisas INCOMPATÍVEIS sobre o mesmo assunto (números diferentes, uma recomenda e outra desaconselha), registre em "divergencias". Responda só com um JSON: {"grupos": [{"ponto": "...", "fontes": [1, 3]}], "divergencias": [{"sobre": "...", "versoes": [{"diz": "...", "fontes": [2]}]}]}`;
  try {
    const r = await chamar([{ role: 'user', content: pedido }], { tarefa: 'cruzamento', json: true, numPredict: 900, signal });
    const bruto = String(r?.content || '');
    const j = safeJson(bruto.slice(bruto.indexOf('{'))) || {};
    const porN = new Map(comPontos.map((f) => [f.n, dominio(f.url)]));
    const fontesValidas = (xs) => [...new Set((Array.isArray(xs) ? xs : []).map(Number).filter((n) => porN.has(n)))];
    const sites = (ns) => new Set(ns.map((n) => porN.get(n))).size;
    // notícia (13/11): a data de cada fonte junto da citação — o escritor vê qual versão é a mais nova
    const dataDe = new Map(comPontos.map((f) => [f.n, f.data ? dataBr(f.data) : '']));
    const cita = (ns) => ns.map((n) => `[${n}]${noticia && dataDe.get(n) ? ` (${dataDe.get(n)})` : ''}`).join('');
    const limpo = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const grupos = (Array.isArray(j.grupos) ? j.grupos : [])
      .map((g) => ({ ponto: limpo(g?.ponto), fontes: fontesValidas(g?.fontes) }))
      .filter((g) => g.ponto.length >= 6 && g.fontes.length)
      .map((g) => ({ ...g, sites: sites(g.fontes) }));
    const divergencias = (Array.isArray(j.divergencias) ? j.divergencias : [])
      .map((d) => ({ sobre: limpo(d?.sobre), versoes: (Array.isArray(d?.versoes) ? d.versoes : []).map((v) => ({ diz: limpo(v?.diz), fontes: fontesValidas(v?.fontes) })).filter((v) => v.diz && v.fontes.length) }))
      // só é divergência entre sites diferentes
      .filter((d) => d.sobre && d.versoes.length >= 2 && sites(d.versoes.flatMap((v) => v.fontes)) >= 2);
    const confirmados = grupos.filter((g) => g.sites >= 2).sort((a, b) => b.sites - a.sites);
    if (!confirmados.length && !divergencias.length) return '';
    const unicos = grupos.filter((g) => g.sites < 2);
    const partes = ['(Cruzamento das fontes — feito pelo código, contando sites diferentes:'];
    if (confirmados.length) partes.push('Confirmado por mais de um site (pode afirmar):', ...confirmados.slice(0, 12).map((g) => `- ${g.ponto} ${cita(g.fontes)} — ${g.sites} sites`));
    if (unicos.length) partes.push('Só um site traz (use se ajudar, atribuindo: "segundo [n]"):', ...unicos.slice(0, 12).map((g) => `- ${g.ponto} ${cita(g.fontes)}`));
    if (divergencias.length) partes.push(noticia ? 'As fontes divergem (fique com a mais recente, dizendo a data; se forem do mesmo dia, mostre as versões com as fontes):' : 'As fontes divergem (mostre as versões, cada uma com a sua fonte, sem escolher uma sem motivo):', ...divergencias.slice(0, 4).map((d) => `- ${d.sobre}: ${d.versoes.map((v) => `${v.diz} ${cita(v.fontes)}`).join(' × ')}`));
    return `${partes.join('\n')})`;
  } catch {
    return '';
  }
}

async function pautaDaEscrita(pergunta, usadas, { chamar, signal } = {}) {
  if (typeof chamar !== 'function' || usadas.length < 2) return '';
  const material = usadas
    .map((f) => `[${f.n}] ${f.titulo || dominio(f.url)}\n${String(f.conteudo || '').slice(0, 2600)}`)
    .join('\n\n')
    .slice(0, 12000);
  const pedido = [
    `Pergunta: ${pergunta}`,
    '',
    'Material das fontes:',
    material,
    '',
    'Liste TODOS os pontos diferentes que este material traz e que ajudam a responder a pergunta: cada dica, passo, configuração, fato, número ou alerta distinto vira um ponto (o que aparece em mais de uma fonte vira um ponto só, com as fontes juntas). De 3 a 14 pontos, na ordem que faz sentido para quem vai ler (o mais importante e o mais básico primeiro). Deixe de fora o que não responde a esta pergunta (outro assunto, propaganda, menu do site).',
    'Cada ponto: curto e concreto, com o nome exato do que fazer ou do dado (ex.: "ativar o Modo de Jogo em Configurações > Jogos").',
    'Responda só com um JSON: {"pontos": [{"ponto": "...", "fontes": [1, 3]}]}',
  ].join('\n');
  try {
    const r = await chamar([{ role: 'user', content: pedido }], { tarefa: 'pauta', json: true, numPredict: 700, signal });
    const bruto = String(r?.content || '');
    const j = safeJson(bruto.slice(bruto.indexOf('{')));
    const validos = new Set(usadas.map((f) => f.n));
    const pontos = (Array.isArray(j?.pontos) ? j.pontos : [])
      .map((p) => ({
        ponto: String(p?.ponto || '').replace(/\s+/g, ' ').trim().slice(0, 220),
        fontes: (Array.isArray(p?.fontes) ? p.fontes : []).map(Number).filter((n) => validos.has(n)),
      }))
      .filter((p) => p.ponto.length >= 6)
      .slice(0, 14);
    if (pontos.length < 3) return '';
    const linhas = pontos.map((p, i) => `${i + 1}. ${p.ponto}${p.fontes.length ? ` ${p.fontes.map((n) => `[${n}]`).join('')}` : ''}`);
    return `(Pauta — os pontos que o material traz para esta pergunta. Cubra TODOS, explicando cada um com o detalhe que as fontes dão (como fazer, onde fica, o efeito), agrupando os parecidos em seções e citando as fontes [n]:\n${linhas.join('\n')})`;
  } catch {
    return '';
  }
}

/*
 * A fonte certa para cada tipo de pergunta (24/11, fase 2 do sistema global): o tipo de cada fonte (o Tev1, fase 1)
 * decide a ordem do material ANTES do corte do tamanho, e a ordem depende do perfil da pergunta. Dentro de cada faixa,
 * fica a ordem da relevância (o embedding). O produto mantém a ordem de 22–23/11 (quem usa, quem testa; loja e lista
 * por último); notícia põe a notícia e a fonte oficial na frente; estudo, a referência (acadêmica, documentação,
 * enciclopédia); guia, a documentação, quem usa e quem testa. Em todos, afiliado/SEO, loja e página vazia vão para o fim.
 */
// o PEDE_GUIA é o de cima (o mesmo do entendimento: como fazer, dicas, táticas, passo a passo…)
// notícia sem depender do \b antes de letra acentuada ("últimas notícias" escapava do PISTA_DE_ATUAL) nem do entendimento
const PISTA_DE_NOTICIA = /(?<![a-zà-ú])(not[ií]cias?|aconteceu|acontecendo|vazamentos?|vazou|an[uú]ncio|anunciou|lan[cç]amento|lan[cç]ou|situa[cç][aã]o d[aoe]s?|[uú]ltim[oa]s?)(?![a-zà-ú])/i;
function perfilDaPergunta(pergunta, ent = {}, recomenda = false) {
  if (recomenda) return 'produto';
  const t = String(pergunta || '');
  if (QUESTAO_DE_PROVA(t)) return 'estudo';
  // pedido de dica ou tática é guia, mesmo que o entendimento marque "muda com o tempo" (24/11, régua: "táticas de PUBG" saía notícia)
  if (PEDE_GUIA.test(t) && !PISTA_DE_NOTICIA.test(t)) return 'guia';
  if (ent?.atual || PISTA_DE_ATUAL.test(t) || PISTA_DE_NOTICIA.test(t)) return 'noticia';
  if (ent?.explicacao || EXPLICACAO.test(t.trim()) || /^\s*(quem (foi|era|é|e)|o que foi|quando (foi|aconteceu|come[cç]ou))\b/i.test(t) || /(?<![a-zà-ú])(o que caracteriza|diferen[cç]a entre|defini[cç][aã]o|conceito|teoria d[aeo]s?|teorema)(?![a-zà-ú])/i.test(t)) return 'estudo';
  return 'geral';
}
const PESOS_DO_PERFIL = {
  produto: { comunidade: 1, teste: 2, referencia: 3, noticia: 3, outro: 3, afiliado: 4, loja: 4, vazio: 5 },
  noticia: { noticia: 1, referencia: 1, teste: 2, comunidade: 3, outro: 3, afiliado: 4, loja: 5, vazio: 5 },
  estudo: { referencia: 1, teste: 2, comunidade: 2, noticia: 3, outro: 4, afiliado: 4, loja: 5, vazio: 5 },
  guia: { referencia: 1, comunidade: 1, teste: 1, noticia: 3, outro: 3, afiliado: 4, loja: 5, vazio: 5 },
  geral: { referencia: 2, teste: 2, comunidade: 2, noticia: 2, outro: 3, afiliado: 4, loja: 4, vazio: 5 },
};
// ponytail: um corte só (30 dias) para toda notícia; por assunto se precisar (eleição, mercado: dias; ciência: meses)
const DIAS_DE_NOTICIA_RECENTE = 30;
const CLASSE_DO_NUCLEO = { 'lista de afiliado': 'afiliado', 'teste próprio': 'teste', comunidade: 'comunidade' };
/** A classe da fonte (as da fase 1): loja e vazia primeiro, o tópico de comunidade marcado na busca, o Tev1 ou a regra. */
function classeDaFonte(f) {
  if (ehLoja(f.url) || f.tipoFonte === 'loja') return 'loja';
  if (f.tipoFonte === 'vazio') return 'vazio';
  if (f.comunidade) return 'comunidade';
  if (f.tipoFonte) return f.tipoFonte;
  return CLASSE_DO_NUCLEO[tipoDaPagina(f, { recomendacao: true }).tipo] || 'outro';
}

async function materialDaEscrita(pergunta, fontes, { embed, limite = 14000, emit = () => {}, recomenda = false, perfil = recomenda ? 'produto' : null } = {}) {
  const itens = fontes.map((f) => ({ f, texto: f.trechos.length ? f.trechos.join('\n…\n') : f.resumo })).filter((x) => String(x.texto || '').trim());
  const todos = await ordenar(pergunta, itens, { embed });
  // em recomendação, ANTES do corte do tamanho (22/11, item 5): primeiro os tópicos que citam os produtos de "quem usa
  // cita" (no app, a lista trazia o Simgot EM6L das fontes [28] e [30], e o material ia só até a [20] — o escritor nunca
  // as viu e escolheu pelas listas), depois a comunidade, os testes, o resto; as listas de loja e afiliado por último
  const citadas = new Set((fontes.citadosNaComunidade || []).flatMap((c) => c.fontes));
  // o perfil da pergunta (fase 2, perfilDaPergunta); sem perfil (a bancada antiga), a ordem da relevância
  const pesos = PESOS_DO_PERFIL[perfil];
  const peso = (it) => {
    if (!pesos) return 0;
    if (perfil === 'produto' && citadas.has(it.f.n)) return 0;
    // 25/11 (régua, "últimas notícias sobre IA" 6,7): notícia velha conta como notícia — a resposta disse "até setembro de
    // 2026" e misturou o Claude Sonnet 4 com os lançamentos de agora. Na notícia, a página com mais de 30 dias vai para trás
    // das recentes do mesmo tipo (sem data, fica onde está)
    const velha = perfil === 'noticia' && it.f.data && idadeEmAnos(it.f.data) * 365 > DIAS_DE_NOTICIA_RECENTE ? 1.5 : 0;
    return (pesos[classeDaFonte(it.f)] ?? 3) + velha;
  };
  const filtradas = semFontesForaDoAssunto(pergunta, todos);
  const noAssuntoComVazias = todos.filter((it) => filtradas.includes(it) || (recomenda && citadas.has(it.f.n)));
  // a página sem conteúdo (índice, grade de programa, bloqueio) não vai para o escritor (25/11, régua: nas notícias do Brasil,
  // 4 de 7 fontes eram vazias — a grade do Brasil Urgente virou "notícia do dia"); só fica se não sobrar nada
  const semVazias = noAssuntoComVazias.filter((it) => it.f.doUsuario || classeDaFonte(it.f) !== 'vazio');
  const noAssunto = semVazias.length ? semVazias : noAssuntoComVazias;
  const vazias = noAssuntoComVazias.filter((it) => !noAssunto.includes(it));
  if (vazias.length) emit('aviso', { texto: `páginas sem conteúdo, fora da resposta: ${vazias.map((it) => it.f.titulo || it.f.url).slice(0, 6).join(' · ')}` });
  // em produto, dentro da mesma faixa, a fonte do Brasil antes da de fora (25/11, régua: a air fryer e o ar-condicionado
  // saíram em quarts, °F e SEER2, com modelos dos EUA): os modelos vendidos aqui, as medidas daqui
  const doBrasil = (it) => (perfil === 'produto' && !(/\.br(\/|$)/i.test(it.f.url || '') || !pareceIngles(String(it.texto || '').slice(0, 600))) ? 1 : 0);
  const ordenados = noAssunto.map((it, i) => ({ it, i })).sort((a, b) => peso(a.it) - peso(b.it) || doBrasil(a.it) - doBrasil(b.it) || a.i - b.i).map((x) => x.it);
  const fora = todos.filter((it) => !noAssuntoComVazias.includes(it));
  if (fora.length) emit('aviso', { texto: `fora do assunto, ficaram de fora da resposta: ${fora.map((it) => it.f.titulo || it.f.url).slice(0, 6).join(' · ')}` });
  const usados = [];
  let total = 0;
  for (const it of ordenados) {
    const texto = String(it.texto).slice(0, 3500);
    if (total + texto.length > limite && usados.length >= 4) break;
    usados.push({ ...it.f, conteudo: texto, ordemNoMaterial: usados.length });
    total += texto.length;
  }
  return usados.sort((a, b) => a.n - b.n);
}

// ajuste "Resposta" da barra (15/10: antes ignorado pelo núcleo)
// 23/10 (histórico): o "detalhada" pedia "pelo menos 1.200 palavras, como um relatório" para qualquer
// pergunta — "Quem é você?" teve 1.999 palavras e 44 de 125 respostas abriam com "# Relatório…"
const TAMANHO_DA_RESPOSTA = {
  normal: '\n- TAMANHO NA MEDIDA DA PERGUNTA: pergunta simples ou factual (um número, um nome, sim ou não, uma definição) → até 3 parágrafos curtos; explicação, comparação ou recomendação → o necessário para responder bem, sem repetir.',
  // 14/11 (pedido do Davi: "ele escreve muito pouco"): no detalhado, cada seção é desenvolvida — o porquê, o como e um
  // exemplo —; as "seções curtas" do estilo valem para o modo normal
  detalhada: '\n- RESPOSTA DETALHADA, NA MEDIDA DA PERGUNTA: cubra todos os ângulos que as fontes trazem, com dados concretos. Em explicação, comparação, recomendação, análise ou guia, DESENVOLVA cada seção em 1 a 3 parágrafos: o que é, por que importa, como fazer ou como funciona, e um exemplo ou número das fontes — nenhum tópico resolvido numa frase solta; de umas 600 a 1.000 palavras. Pergunta simples ou factual continua curta (até 3 parágrafos). Nunca encha com repetição para parecer completa.',
  tecnica: '\n- RESPOSTA TÉCNICA: use a linguagem e os dados técnicos precisos (números, unidades, especificações), sem simplificar demais; só explique siglas.',
  curta: '\n- RESPOSTA CURTA: no máximo 3 parágrafos, só o essencial.',
};

/**
 * O tamanho que a pergunta pede (23/10): pergunta simples ou factual ("quem é você?", "qual a
 * cotação do dólar?") vira 'curta' mesmo com "detalhada" nos Ajustes; comparação, recomendação,
 * explicação e quem pede detalhe ficam com o tamanho escolhido.
 */
function tamanhoNaMedida(pergunta, tamanho = 'normal', { produto = false } = {}) {
  const t = String(pergunta || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').trim();
  const palavras = t.split(/\s+/).filter(Boolean).length;
  if (produto || tamanho === 'curta' || tamanho === 'tecnica') return tamanho;
  if (/\b(detalh|explique|explica|compar|diferenc|analis|relatorio|guia|passo a passo|como|por ?que|vale a pena|melhor|recomend|dicas?|resum|liste|todos|tudo)\w*/.test(t)) return tamanho;
  const simples = palavras <= 10 && /^(e )?(qual|quais|quanto|quantos|quantas|quem|quando|onde|o que (e|significa)|que (horas|dia)|existe|tem|e verdade|ja (saiu|lancou))\b/.test(t);
  return simples ? 'curta' : tamanho;
}

/*
 * Aviso de cautela (30/10, análise do novato: o 9B errou uma questão da OAB lendo a lei certa, e quem está começando
 * confia porque "tem fontes"). Uma linha no fim quando a pergunta é sobre a SITUAÇÃO da pessoa em saúde, direito ou
 * dinheiro — não em toda menção ao assunto, nem em questão de prova.
 */
const AREAS_DE_CAUTELA = [
  [/\b(rem[eé]dios?|medicamentos?|dose|dosagem|sintomas?|doen[cç]a|tratamento|diagn[oó]stico|gr[aá]vida|gravidez|febre|press[aã]o alta|diabetes|antibi[oó]tico|posso tomar|faz mal|efeito colateral|dor (de|no|na|nas|nos))\b/i,
    'Informação geral sobre saúde: para o seu caso, confirme com um médico ou farmacêutico.', 'General health information: for your case, check with a doctor or pharmacist.'],
  [/\b(processar|processo (trabalhista|judicial|na justi[cç]a)|advogad[oa]|direitos? (trabalhistas?|do consumidor)|contrato|indeniza[cç][aã]o|demiss[aã]o|justa causa|rescis[aã]o|pens[aã]o aliment[ií]cia|div[oó]rcio|heran[cç]a|invent[aá]rio|usucapi[aã]o|a[cç][aã]o judicial)\b/i,
    'Informação geral sobre direito: para o seu caso, confirme com um advogado ou a Defensoria Pública.', 'General legal information: for your case, check with a lawyer.'],
  [/\b(investir|investimentos?|a[cç][oõ]es da|bolsa de valores|criptomoedas?|bitcoin|renda fixa|tesouro direto|cdb|empr[eé]stimo|financiamento|d[ií]vidas?|imposto de renda|aposentadoria|previd[eê]ncia)\b/i,
    'Informação geral sobre dinheiro: antes de decidir, confira os números e, se precisar, fale com um especialista.', 'General financial information: before deciding, check the numbers and, if needed, talk to a professional.'],
];
function avisoDeCautela(pergunta, idioma = 'pt') {
  const t = String(pergunta || '');
  // a situação da pessoa ("posso tomar…?", "fui demitido…", "vale a pena investir…?"), não a pergunta de conceito
  // ("o que é o contrato social?")
  const pessoal = /(?<![a-zà-ú])(eu|meu|minha|meus|minhas|posso|devo|estou|t[oô]|fui|tenho|vale a pena|o que fa[cç]o|me (receitaram|demitiram|mandaram)|minha m[aã]e|meu pai|meu filho|minha filha)(?![a-zà-ú])/i;
  if (!t || QUESTAO_DE_PROVA(t) || !pessoal.test(t)) return '';
  const area = AREAS_DE_CAUTELA.find(([re]) => re.test(t));
  return area ? (idioma === 'en' ? area[2] : area[1]) : '';
}

/** O começo de uma resposta anterior (até ~700 letras, terminando numa frase), sem as fontes nem os blocos. */
function comecoDaResposta(texto) {
  const t = semImagens(String(texto || '')).split(/\n-{3,}\s*\n/)[0].replace(/```[\s\S]*?```/g, ' ').trim();
  if (t.length <= 800) return t;
  const corte = t.slice(0, 700);
  const fim = Math.max(corte.lastIndexOf('. '), corte.lastIndexOf('.\n'));
  return `${corte.slice(0, fim > 300 ? fim + 1 : 700).trim()} […]`;
}

// 29/10 (Davi, olhando as respostas): "Aqui está uma explicação detalhada…", "Abaixo, detalho…" e o "Em resumo"
// que repete o primeiro parágrafo não dizem nada novo
const SEM_ANUNCIO_NEM_REPETICAO = `- Não anuncie o que vai escrever ("Aqui está uma explicação detalhada…", "Abaixo, detalho…", "A seguir, veja…", "Vou explicar…"): escreva direto.
- Não termine repetindo o começo ("Em resumo…", "Conclusão" que diz de novo o primeiro parágrafo). Termine com o que ainda não foi dito — a recomendação, qual escolher, um cuidado — ou simplesmente pare.`;
// a rede de segurança: parágrafo que é só anúncio sai (o modelo pequeno às vezes escreve mesmo assim)
const PARAGRAFO_DE_ANUNCIO = /^(?:aqui (?:est[áa]|est[ãa]o|vai|v[ãa]o)\s+(?:uma?|as?|os?)\s+(?:[\wà-ú]+\s+){0,2}?(?:explica[çc][ãa]o|resumo|lista|compara[çc][ãa]o|guia|an[áa]lise|detalh\w*|vis[ãa]o|op[çc][õo]es|principais|passos?|informa[çc][õo]es|respostas?|resolu[çc][õo]es|solu[çc][õo]es)|abaixo,?\s+(?:detalho|est[ãa]o|seguem?|listo|apresento|explico|voc[êe]|veja|confira|mostro|trago)|a seguir,?\s+(?:veja|confira|detalho|explico|apresento|est[ãa]o|seguem?|listo|mostro|trago)|segue(?:m)?\s+(?:abaixo|uma|um|a|o|as|os)\s|vou (?:te )?(?:explicar|detalhar|mostrar|apresentar)|vamos (?:ver|entender|detalhar))[^\n]{0,160}[:.]$/i;
const semParagrafosDeAnuncio = (t) => String(t).split(/\n{2,}/).filter((p) => !PARAGRAFO_DE_ANUNCIO.test(p.trim()) || /\d|\*\*|\[/.test(p)).join('\n\n');

// 5/11: explicação de conceito estável, de memória — como uma pessoa que entende do assunto explicaria
/*
 * O estilo dos bons assistentes de chat (9/11, pedido do Davi: "no chat do Ollama eles respondem mais, usam emojis,
 * parecido com o ChatGPT e o Gemini"). Comparado lado a lado: o modelo puro organizava a explicação em seções, tópicos e
 * negrito; o AuGPT entregava um bloco corrido (a regra "sem título, lista só se forem passos" de 5/11). Vale para a
 * explicação de memória e para a resposta com fontes.
 */
const ESTILO_DE_ASSISTENTE = `- Organize para ler fácil, como os bons assistentes de chat: quando o assunto tem partes, seções curtas com ### (o título pode começar com um emoji que combine, ex.: "### 📡 As frequências"), tópicos para itens, **negrito** nos termos-chave, parágrafos de 2 a 4 linhas. Tabela quando comparar coisas.
- Emojis com moderação: de 2 a 5 na resposta inteira, nos títulos ou em destaques — nunca um por frase. Nenhum em assunto sério (doença grave, morte, tragédia, problema jurídico ou dinheiro perdido).
- Tom próximo e simpático, de quem gosta de explicar; trate o usuário por "você".
- Não comece com título: o primeiro parágrafo é a resposta direta, em 1 a 3 frases curtas — os títulos vêm depois, nas seções do detalhe.
- Feche com algo que acrescente — uma dica prática ou uma curiosidade, em 1 ou 2 frases —, sem repetir o começo. Escreva a dica como citação, que vira uma caixa de destaque: "> 💡 **Dica:** …". Um cuidado importante também pode ir numa: "> ⚠️ **Atenção:** …".`;

const EXPLICACAO_DE_PESSOA = `Agora é uma EXPLICAÇÃO, sem pesquisa: responda com o que você sabe, como alguém que entende do assunto explicaria para um amigo curioso.
- Comece pela ideia central em uma ou duas frases simples, sem rodeio ("Um SSD guarda os dados em chips de memória, sem nenhuma peça girando").
- Depois explique o MECANISMO: as partes e as etapas de como aquilo funciona, com os termos técnicos que a pessoa vai encontrar por aí (cada um explicado entre parênteses na hora em que aparece — ex.: "horizonte de eventos (o limite de onde nada volta)"). Uma comparação do dia a dia ajuda.
- Uma pergunta simples pede uma resposta média, de umas 3 ou 4 seções curtas — não um artigo, e não um parágrafo só.
${ESTILO_DE_ASSISTENTE}
- Não termine com pergunta ao usuário nem com comentário vazio como "é fascinante, não acha?".
- Não fale do AuGPT nem do que ele sabe fazer: é uma explicação, não uma oferta.
- Não invente números, datas, nomes de modelos nem estatísticas: o que você não tem certeza, deixe de fora ou diga que pode variar.
- Não cite fontes nem diga que pesquisou.`;

/*
 * O escritor enxuto (15/11, revisão da estrutura com o Davi): o mesmo Qwen 3.5 9B, sozinho no Ollama, escreveu a
 * comparação completa da impressora 3D; o AuGPT empilhava ~25 regras (5.700 letras) sobre ele, e as medições de
 * novembro mostraram que cada regra a mais de escrita piora ou não muda. Aqui ficam só as essenciais — a busca, o
 * filtro das fontes e as conferências de fatos (preços, contas, comunidade) continuam no código.
 */
/*
 * 07/12 (Davi: "quanto menos regras melhor"; "essa forma de montar o chat para produtos ja ficou pra traz"): o enxuto vale
 * para tudo — produto e conversa também. O estilo é do modelo; o seletor "Resposta" vira uma linha de preferência.
 */
const PREFERENCIA_DE_TAMANHO = {
  detalhada: '- O usuário prefere respostas detalhadas.',
  tecnica: '- O usuário prefere respostas técnicas, com os dados precisos.',
  curta: '- O usuário prefere respostas curtas.',
};

function escritorEnxuto({ hoje, comFontes, atual = false, preferencias = '', sobreOUsuario = '', idioma = 'pt', tamanho = 'normal', conversa = false, textoCorrido = false }) {
  const lingua = idioma === 'en' ? 'inglês (en-US), mesmo com o material em português' : 'português do Brasil';
  const regras = [
    `Você é o AuGPT, um assistente que pesquisa na web. Responda em ${lingua}. Hoje é ${hoje}.`,
    textoCorrido
      ? '- Responda à pergunta de forma completa e útil, no tamanho que ela pede, em texto corrido: parágrafos que conversam com o usuário e explicam o porquê, como uma pessoa que entende do assunto escreveria num fórum. Sem títulos, sem tópicos e sem tabelas — nem para passo a passo, que vai em frases ("entre na BIOS, abra Advanced e…"). Negrito só no que for essencial. Só use lista ou tabela se o usuário pedir.'
      : '- Responda à pergunta de forma completa e útil, como um bom assistente: organize do jeito que ficar mais claro (títulos, listas, tabelas, negrito) e no tamanho que a pergunta pede.',
    comFontes
      ? '- Use as fontes abaixo como base e cite cada informação com o número da fonte: [n]. Quando elas discordarem, diga; prefira a mais recente.'
      : '- Responda com o que você sabe. O que pode ter mudado (preços, lançamentos, versões), diga que vale confirmar.',
    '- Não invente números, preços, datas nem nomes: o que você não tem certeza, deixe de fora ou diga que não encontrou.',
    atual ? '- A pergunta é sobre algo que muda com o tempo: o que as fontes antigas diziam não é a situação de hoje.' : '',
    PREFERENCIA_DE_TAMANHO[tamanho] || '',
    // não é estilo: a frase exata liga o "ficar de olho no preço" (capacidades.js)
    conversa ? '- Se o usuário contar que espera um produto baixar de preço, ofereça com estas palavras: "Quer que eu fique de olho no preço da **<produto>**? É só dizer até quanto quer pagar."' : '',
  ].filter(Boolean);
  const extras = [
    preferencias ? `<preferencias_do_usuario>\n${preferencias}\n</preferencias_do_usuario>\nSiga essas preferências quando valerem para a pergunta; não cite este bloco como fonte.` : '',
    sobreOUsuario ? `<sobre_o_usuario>\n${sobreOUsuario.slice(0, 4500)}\n</sobre_o_usuario>\nA pergunta é sobre a situação do próprio usuário: responda para o caso dele, com estes dados. ${SO_O_QUE_MUDA}` : '',
  ].filter(Boolean);
  return [regras.join('\n'), ...extras].join('\n\n');
}

function sistemaDoEscritor({ hoje, comFontes, produto = false, tamanho = 'normal', atual = false, sobreOUsuario = '', capacidadesNaEscrita = '', preferencias = '', idioma = 'pt', conversa = false, explicacao = false, enxuto = false, textoCorrido = false }) {
  if (enxuto) return escritorEnxuto({ hoje, comFontes, atual, preferencias, sobreOUsuario, idioma, tamanho, conversa, textoCorrido });
  return `Você é o AuGPT, um assistente que pesquisa na web e escreve respostas completas, claras e bem explicadas, em ${idioma === 'en' ? 'INGLÊS (en-US): a resposta inteira em inglês, inclusive títulos, tabelas e cartões, mesmo com o material em português' : 'português do Brasil'}. Hoje é ${hoje}.${conversa || explicacao ? '' : TAMANHO_DA_RESPOSTA[tamanho] || ''}

${
  conversa
    ? `Agora é uma CONVERSA: o usuário quer falar com você, não um relatório.
- Responda como numa conversa entre amigos: natural, caloroso e direto, em 2 a 5 frases (mais só se ele pedir). Sem títulos, sem listas e sem tabelas. Um ou dois emojis combinam com conversa, quando o assunto não é sério.
- Quando ele pedir sua opinião, dê a sua, com o porquê. Quando ele contar como se sente, acolha primeiro e só depois sugira algo.
- Pode terminar com uma pergunta para continuar a conversa, quando fizer sentido.
- Fale do assunto dele: não traga a data de hoje, o computador dele nem o que o AuGPT sabe fazer, se ele não perguntou.
- O que você sabe tem data e pode ter envelhecido: não diga que um produto "ainda vai ser lançado", "promete" ou é "novo" (pode já estar à venda há tempo), e não diga o dia da semana de uma data.
- Se ele contar que espera um produto baixar de preço ou entrar em promoção, termine oferecendo ficar de olho, com estas palavras exatas (o nome do produto em negrito): "Quer que eu fique de olho no preço da **<produto>**? É só dizer até quanto quer pagar."
- Não invente fatos, números nem datas; se a conversa precisar de um dado que você não tem certeza, diga e ofereça pesquisar.`
    : comFontes
    ? `Responda à pergunta do usuário usando as fontes abaixo.
- Respeite exatamente as condições do pedido (plataforma, tipo de produto, orçamento, quantidade de opções). Fonte que trata de outra coisa (outra plataforma, outro tipo de produto) não serve de base para a recomendação.
- Comece respondendo diretamente à pergunta: a primeira frase já é a resposta. Depois desenvolva.
${produto ? '' : ESTILO_DE_ASSISTENTE /* produto tem o formato próprio, dos cartões "#### N." — com o estilo, os cartões viravam "### 🎧 1." (9/11) */}
${SEM_ANUNCIO_NEM_REPETICAO}
- Não comece com a data ("Hoje é…"), com "Com base nas fontes…", "Como o AuGPT…" nem com título de relatório ("# Relatório…"). Sem título no topo de resposta curta.
- Explique os termos técnicos para quem não é especialista.
- Cite a fonte de cada informação com [n] no fim da frase. Não cite número que não está nas fontes.
- Cruze as fontes: quando várias falam do mesmo ponto, cite todas ([2][5]); não apoie a resposta inteira numa fonte só. Um vídeo é uma fonte como as outras — o que é dito nele é a opinião de quem fez o review.
- Use tabela quando comparar opções ou listar especificações.
- Quando a pergunta pede escolha, recomendação ou avaliação, diga com clareza o que você recomenda e por quê, com base nas fontes. Nada de conclusão genérica.
- Diga o que as fontes não responderam, em vez de inventar.
- Fonte que trata de outro assunto (outra cidade, outro produto, outra geração): ignore em silêncio — não cite, não resuma e não comente que ela fala de outra coisa.
- Se a pergunta continua a conversa, responda só ao que foi pedido agora e traga o que é novo; não repita a resposta anterior (o usuário já leu).
- Preço: use o que as fontes trazem, na moeda delas. Não converta moeda nem estime preço em real que as fontes não dão.
- As anotações do pesquisador (se houver) mostram o que ele já conferiu, como preço atual. Quando uma anotação e uma fonte discordarem, prefira o dado mais recente e diga a diferença.
- Cada fonte pode trazer a data em que foi publicada (data="…"). Quando as fontes discordarem, diga que discordam e fique com a mais recente; não conte como situação de hoje o que uma fonte antiga dizia.
- Todo número, data e nome que você escrever tem de estar nas fontes. O que elas não trazem, você não afirma.${INSTRUCAO_DE_GRAFICO}${INSTRUCAO_DE_VISUAL}${
        atual ? `\n- Esta pergunta depende de QUANDO: diga a data dos fatos que citar ("em 5 de outubro de ${String(hoje).slice(-4)}…") e deixe claro o que já aconteceu e o que ainda não, olhando a data de hoje.` : ''
      }${produto ? FORMATO_DE_PRODUTO : ''}`
    : explicacao
    ? `${EXPLICACAO_DE_PESSOA}${tamanho === 'detalhada' ? '\n- O usuário quer respostas DETALHADAS: em vez da resposta média, de 5 a 7 seções desenvolvidas (1 a 3 parágrafos cada), com o mecanismo passo a passo, os termos técnicos explicados, um exemplo do dia a dia e o que muda na prática.' : ''}\n${SEM_ANUNCIO_NEM_REPETICAO}`
    : `- Responda direto e bem explicado. Se não tiver certeza de algum dado, diga.\n${SEM_ANUNCIO_NEM_REPETICAO}${INSTRUCAO_DE_GRAFICO}${INSTRUCAO_DE_VISUAL}`
}${capacidadesNaEscrita ? `\n\n${capacidadesNaEscrita}` : ''}${preferencias ? `\n\n<preferencias_do_usuario>\n${preferencias}\n</preferencias_do_usuario>\nO usuário pediu para você guardar isto: siga as preferências e use os fatos quando ajudarem, sem citá-los à toa. Uma linha "Quando o assunto for X: …" é instrução só para pedidos sobre X: siga-a quando a pergunta for sobre X (mesmo com outras palavras) e ignore-a nas outras. Só isto está guardado: nunca diga que algo é \"preferência registrada\" ou está guardado se não estiver nesta lista, e não cite este bloco como fonte.` : ''}${sobreOUsuario ? `\n\n<sobre_o_usuario>\n${sobreOUsuario.slice(0, 4500)}\n</sobre_o_usuario>\nA pergunta é sobre a situação do próprio usuário: responda para o caso dele, com estes dados (diga quais usou). ${SO_O_QUE_MUDA} Não recomende comprar o que ele já tem ou algo pior do que já tem.` : ''}`;
}

// 15/10 (pedido do Davi): resposta de produto em cartões — o renderer desenha
// cada "#### N. Nome" como cartão, e o código põe a foto do produto nele
const FORMATO_DE_PRODUTO = `

FORMATO (pedido de produto — uma recomendação de quem entende, não uma ficha):
- Comece com a resposta direta: qual você recomenda e por quê, em 2 ou 3 frases.
- Depois, "### 🎯 O que importa para este uso": 3 a 5 tópicos, cada um com o porquê (o que decide se um produto é bom PARA ESTE USO — use os critérios que vierem no pedido, citando as fontes).
- De 3 a 4 opções, as melhores para o pedido (se o usuário pediu outro número, use o dele). Um bloco por opção, começando com um título exatamente assim: "#### 1. Marca Modelo" (um produto só também leva "#### 1."). Em cada bloco, nesta ordem:
  um parágrafo de 3 a 5 frases explicando POR QUE esta opção serve para este uso — ligue as características dela aos tópicos de "O que importa", com os dados das fontes e citando-as;
  **Preço:** o que as fontes trazem (diga de onde, e se é em dólar).
  **Atenção:** o ponto fraco ou o cuidado que as fontes e quem usa apontam (se ninguém criticou, diga isso).
  **Na comunidade:** o que quem usa no Reddit e nos fóruns relata, com as suas palavras, citando a fonte. Não cole o comentário.
- Com 2 ou mais opções: "### ⚖️ [1ª opção] ou [2ª opção]: qual eu escolheria" — uma tabela com os tópicos de "O que importa" nas linhas e as duas primeiras opções nas colunas, e 2 ou 3 frases com a escolha e o porquê.
- Uma ressalva honesta em caixa: "> ⚠️ **Ressalva:** …" — o que as fontes NÃO provam sobre ESTE pedido (o que ninguém mediu ou testou; escreva com o assunto da pergunta, sem copiar exemplos), em 1 ou 2 frases.
- Termine com "### Para acertar na escolha": 1 ou 2 perguntas curtas que mudariam a recomendação (orçamento, o que é mais importante, o que o usuário já tem), numa lista numerada, cada uma com 2 a 4 respostas prováveis entre parênteses separadas por " | ", sem preço — ex.: "1. Você joga mais no PC ou no console? (PC | console | os dois)". A tela mostra as respostas como botões.
- Medidas do Brasil: litros, °C, cm, kg, BTU, kWh. Fonte de fora em quarts, °F, polegadas ou SEER2: converta a MEDIDA (o preço não) e, se o modelo citado for de fora, diga que ele pode não ser vendido no Brasil.`;

/**
 * Questionário no chat (18/11, Davi: "se eu pedir para o AuGPT criar um formulário ou um questionário, ele faz um no
 * chat"): o bloco ```questionario vira um formulário clicável (renderer/questionario.js). A instrução só entra quando o
 * usuário pede um — o escritor enxuto escreve melhor com menos regras.
 */
const PEDE_QUESTIONARIO = /\b(question[aá]rio|formul[aá]rio|quiz|simulado|enquete|teste (de|sobre|com) (conhecimento|perguntas)|me (teste|testa|avalie|avalia)\b|perguntas (para|pra) (eu|mim) (responder|treinar|estudar))/i;
const INSTRUCAO_DE_QUESTIONARIO = `
- O usuário pediu um questionário, formulário ou quiz para responder AQUI no chat: a tela mostra o bloco \`\`\`questionario como um formulário clicável. Escreva uma frase de introdução e depois o bloco, com JSON válido, assim:
\`\`\`questionario
{"titulo": "…", "descricao": "…", "perguntas": [
  {"texto": "…?", "tipo": "unica", "opcoes": ["…", "…", "…", "…"], "correta": 1, "explicacao": "…"},
  {"texto": "…?", "tipo": "multipla", "opcoes": ["…", "…", "…"]},
  {"texto": "…?", "tipo": "texto"},
  {"texto": "…?", "tipo": "escala", "min": 1, "max": 5}
]}
\`\`\`
- "tipo": "unica" (uma opção), "multipla" (várias), "texto" (resposta escrita) ou "escala" (nota de min a max).
- Quiz, teste ou simulado de conhecimento: todas "unica", com "correta" (o índice da opção certa, 0 = a primeira — varie a posição) e uma "explicacao" curta. Formulário ou pesquisa de opinião (coletar dados, preferências): sem "correta".
- Até 10 perguntas, se o usuário não pediu outro número. Não repita as perguntas fora do bloco.
- NÃO use o bloco \`\`\`visual nem HTML para isso (o questionário é o bloco \`\`\`questionario, que a tela já desenha).`;

// quiz de conhecimento (tem resposta certa) × formulário de coleta (preferência, opinião, cadastro)
const PEDE_QUIZ = /\b(quiz|simulado|prova|gabarito|treinar|estudar|revisar|teste (de|sobre) conhecimento|me (teste|testa)\b)/i;

/**
 * O bloco ```questionario do modelo, conferido (18/11, medido: o 9B pôs "correta" em todas as perguntas de um
 * formulário de preferência de fone — virava prova): JSON consertado e compacto; fora de quiz, sem "correta" nem
 * "explicacao". JSON que não abre fica como veio (a tela mostra o texto).
 */
function questionarioNaResposta(texto, pergunta = '') {
  const quiz = PEDE_QUIZ.test(String(pergunta));
  // ```json com "perguntas" também vira questionário (18/11, medido: o 9B escreveu o quiz certo, mas como ```json)
  return String(texto || '').replace(/```(questionario|json)?\s*\n?([\s\S]*?)```/g, (bloco, rotulo, json) => {
    if (rotulo !== 'questionario' && !/"perguntas"\s*:/.test(json)) return bloco;
    try {
      const q = JSON.parse(json.replace(/[“”]/g, '"').replace(/,\s*([}\]])/g, '$1'));
      if (!Array.isArray(q?.perguntas) || !q.perguntas.length || !q.perguntas.every((p) => p && typeof p.texto === 'string')) return bloco;
      if (!quiz) q.perguntas = q.perguntas.map(({ correta, explicacao, ...resto }) => resto);
      return `\`\`\`questionario\n${JSON.stringify(q)}\n\`\`\``;
    } catch {
      return bloco;
    }
  });
}

/**
 * Anúncio de loja (19/11, Davi: o óleo ozonizado — "tratamento para diabéticos" e "combate infecções" vinham dos anúncios
 * da Shopee e do Mercado Livre e saíram como fato): a fonte vai marcada, e o escritor atribui ao vendedor.
 */
const LOJA = /(^|\.)(shopee|mercadolivre|mercadolibre|amazon|magazineluiza|magalu|americanas|casasbahia|aliexpress|kabum|shein|temu|submarino|pontofrio|carrefour|extra|netshoes|centauro|drogasil|drogaraia|paguemenos|ebay|walmart|lojavirtualnuvem|nuvemshop|olist)\./i;
const ehLoja = (url) => LOJA.test(dominio(url));
/*
 * O tipo da fonte (24/11, fase 1): o que o Tev1 classificou no fim da pesquisa (src/agent/tipo-de-fonte.js), no nome
 * que o resto do núcleo já usa; sem classificação (bancada, fonte ainda não lida), as regras de antes.
 */
const TIPO_NO_NUCLEO = { afiliado: 'lista de afiliado', comunidade: 'comunidade', teste: 'teste próprio' };
function tipoDaFonte(f) {
  if (f?.tipoFonte) return TIPO_NO_NUCLEO[f.tipoFonte] || f.tipoFonte;
  return tipoDaPagina(f || {}, { recomendacao: true }).tipo;
}
const REGRA_DE_ANUNCIO = '\n- Fonte com anuncio="sim" é a página de venda de uma loja: o que ela diz de efeito, benefício ou indicação é o VENDEDOR dizendo, não um fato comprovado — escreva "segundo o anúncio", "o vendedor afirma". Em saúde (remédio, cosmético, suplemento, óleo), deixe claro que não são estudos e que vale falar com um profissional.';
/*
 * Escolher por quem usa e por quem mede; o Brasil só para comprar (22/11, item 5 da busca de produtos): as listas em
 * português ("os 10 melhores fones gamer de 2026", de loja ou afiliado) puxavam a escolha para o que está à venda (HyperX,
 * JBL, KZ). Em recomendação, com 2+ fontes de outro tipo, elas vão para o fim do material, no máximo 2, marcadas com
 * lista="sim": o escritor usa para preço e loja, não para escolher. O preço de hoje dos escolhidos vem depois, das lojas
 * (loop-nucleo, "onde comprar").
 */
const MAXIMO_DE_LISTAS = 2;
// 23/11 (Davi mandou a resposta do "EM6L é bom para PUBG?" ao ChatGPT, nota 6,5): 6 das 10 páginas lidas eram de loja
// (Mercado Livre, Amazon, AliExpress) e o texto de venda virou fato — "projetado especificamente para jogos", "áudio
// espacial preciso". O anúncio entra na mesma regra das listas: só para preço e ficha técnica.
function listasSoParaComprar(usadas = []) {
  const lista = (f) => ehLoja(f.url) || f.tipoFonte === 'loja' || tipoDaFonte(f) === 'lista de afiliado';
  const outras = usadas.filter((f) => !lista(f));
  if (outras.length < 2) return usadas;
  // 14/12: as mais ligadas à pergunta, não as de menor número ("cuidados ao comprar um carro usado" ficava com a ficha do
  // Voyage e perdia o checklist): 6 pesquisas gravadas × 2, gabarito 71 → 85 de 124 com o mesmo tanto de texto
  return [...outras, ...usadas.filter(lista).sort((a, b) => (a.ordemNoMaterial ?? 0) - (b.ordemNoMaterial ?? 0)).slice(0, MAXIMO_DE_LISTAS).map((f) => ({ ...f, lista: true }))];
}
const REGRA_DE_LISTA = '\n- Fonte com lista="sim" é anúncio de loja ou ranking de site de compras/afiliado: use só para preço, disponibilidade, loja no Brasil e ficha técnica (o que vem na caixa, os números do fabricante). NÃO escolha nem ordene as opções por ela, e NÃO use o que ela promete para dizer se o produto é bom para o uso ("projetado para jogos", "áudio espacial preciso", "mais drivers, mais precisão" é o vendedor falando) — se é bom vem de quem usa (fóruns, Reddit) e de quem mede (testes); produto que só a lista cita não entra.';
/*
 * O tipo de cada fonte para o escritor (24/11, fase 3 do sistema global): o que a fase 1 classificou vai no <fonte> e a
 * REGRA_DE_TIPO diz como falar de cada um — o fabricante e a loja "dizem", quem usa "relata", o teste "mediu", a notícia
 * tem data; o que só uma lista de afiliado ou loja afirma não vira fato. Só nas fontes classificadas (o Tev1 ou a regra).
 */
const ROTULO_DO_TIPO = { teste: 'teste', comunidade: 'quem usa', referencia: 'oficial', noticia: 'notícia', loja: 'loja', afiliado: 'afiliado' };
const REGRA_DE_TIPO = '\n- Cada <fonte> com tipo= diz QUEM está falando: "teste" (quem testou ou mediu), "quem usa" (fórum, Reddit, relato de usuário), "oficial" (fabricante, documentação, órgão público, enciclopédia), "notícia", "loja" (anúncio de venda), "afiliado" (lista ou artigo escrito para vender). Nas afirmações que importam, fale de acordo: "nos testes do [site]", "usuários relatam", "segundo o fabricante/a documentação", "segundo a notícia de [data]"; o que só uma loja ou um afiliado afirma é promessa de venda, não fato — diga isso ou deixe de fora. Quando fontes de tipos diferentes discordam, o teste e a fonte oficial valem mais que o anúncio. Não repita o tipo em toda frase: use quando a origem muda o peso da informação. Nunca comente esta regra na resposta (nada de "promessas de venda não foram incluídas como fatos"): só aplique.';
const blocoDeFontes = (usadas) => usadas.map((f) => `<fonte n="${f.n}"${f.tipoFonte && ROTULO_DO_TIPO[classeDaFonte(f)] ? ` tipo="${ROTULO_DO_TIPO[classeDaFonte(f)]}"` : ''} titulo="${String(f.titulo || dominio(f.url)).replace(/"/g, "'")}" site="${dominio(f.url)}"${ehLoja(f.url) ? ' anuncio="sim"' : ''}${f.lista ? ' lista="sim"' : ''}${f.data ? ` data="${dataBr(f.data)}"` : f.recente ? ' data="último mês"' : ''}>\n${f.conteudo}\n</fonte>`).join('\n');

/**
 * Conferência de anos (15/10, medição: Santos Dumont "1873–1933" com a fonte
 * dizendo 1932; SR-71 com o ano do 1º voo trocado). Ano que a resposta cita e
 * que não aparece em nenhuma fonte lida, nas anotações nem na pergunta ganha
 * um "⚠" e entra no aviso do fim — a resposta não é reescrita. Só anos: são o
 * número que o modelo mais troca, e o que menos varia de formato entre fontes.
 * ponytail: número com unidade (km/h, R$) fica de fora — muda de formato e
 * conversão entre fontes; entra quando a medição mostrar erro nele.
 */
function conferirAnos(texto, { material = '', pergunta = '', hoje = '' } = {}) {
  const permitidos = new Set(`${material} ${pergunta} ${hoje}`.match(/\b(1[0-9]{3}|20[0-9]{2})\b/g) || []);
  const faltam = new Set();
  // não é ano: resolução ("1440p", "2560x1440", "1080i") — 15/10, a RTX ganhava "1440 ⚠p"; nem pedaço de
  // palavra, código de produto ou endereço (2/11: o link "…-gb2031" virou "gb2031 ⚠a" e quebrou)
  const marcado = String(texto || '')
    .split(/(```[\s\S]*?```|\]\([^)]*\)|https?:\/\/\S+|`[^`]*`)/)
    .map((p, i) => (i % 2 === 1 ? p : p.replace(/(^|[^\p{L}\d/.\-x×_])(1[0-9]{3}|20[0-9]{2})(?![\p{L}\d×_])/gu, (m, antes, ano) => {
      if (permitidos.has(ano)) return m;
      faltam.add(ano);
      return `${antes}${ano} ⚠`;
    })))
    .join('');
  if (!faltam.size) return { texto: marcado, faltam: [] };
  const lista = [...faltam].sort();
  return { texto: `${marcado}\n\n*⚠ ${lista.length === 1 ? 'Este ano não aparece' : 'Estes anos não aparecem'} nas fontes lidas: ${lista.join(', ')}. Vale conferir.*`, faltam: lista };
}

/**
 * Conferência da resposta pelo código (17/10, medido com o Llama 3.2 3B, que
 * citava [9] e [10] com 8 fontes, punha preço redondo que não estava em
 * lugar nenhum e recomendava headset que nenhuma fonte citava num pedido de
 * intra-auricular). Vale para qualquer modelo:
 * - citação de fonte que não existe sai;
 * - preço que não aparece no material ganha ⚠ (como os anos);
 * - cartão de produto cujo nome não aparece em nenhuma fonte sai, com aviso
 *   (se nenhum cartão sobraria, ficam todos e o aviso diz isso).
 */
const inteiroDoPreco = (t) => String(t).replace(/[.\s](?=\d{3}\b)/g, '').replace(/[,.]\d{1,2}$/, '').replace(/\D/g, '');

function conferirResposta(texto, { numeros = [], material = '', produto = false, hoje = new Date() } = {}) {
  const validos = new Set(numeros);
  let t = String(texto || '').replace(/\[(\d+)\]/g, (m, n) => (validos.has(Number(n)) ? m : ''));
  t = t.replace(/\(\s*fontes?:?\s*\)/gi, '').replace(/[ \t]+([.,;])/g, '$1');

  const removidos = [];
  if (produto) {
    // 16/11 (no app: "resina ou filamento?" perdeu o cartão inteiro da resina — "Impressora Resina (Ex: Elegoo Mars 4
    // Ultra…)": os exemplos não estavam nas fontes, a resina estava): o título sem os parênteses vale; os exemplos
    // inventados saem do título, o cartão fica
    const semParenteses = (nome) => nome.replace(/\s*\([^)]*\)\s*$/, '').trim();
    t = t.replace(/^(#### \d+\.\s*)(.+)$/gm, (linha, inicio, titulo) => {
      const nome = titulo.replace(/[*_[\]]/g, '').trim();
      const base = semParenteses(nome);
      return base !== nome && !tituloCita(material, nome) && tituloCita(material, base) ? `${inicio}${base}` : linha;
    });
    const partes = t.split(/(?=^#### \d+\.)/m);
    const cartoes = partes.filter((x) => /^#### \d+\./.test(x));
    // o cartão termina no próximo título que não é cartão (## ou ###) ou num ---
    const corpo = (x) => x.split(/^(?=#{2,3} (?!#)|---\s*$)/m)[0];
    const semFonte = cartoes.filter((x) => !tituloCita(material, /^#### \d+\.\s*(.+)$/m.exec(x)[1].replace(/[*_[\]]/g, '')));
    if (semFonte.length && semFonte.length < cartoes.length) {
      let n = 0;
      t = partes
        .map((x) => {
          if (!/^#### \d+\./.test(x)) return x;
          const nome = /^#### \d+\.\s*(.+)$/m.exec(x)[1].replace(/[*_[\]]/g, '').trim();
          if (semFonte.includes(x)) {
            removidos.push(nome);
            return x.slice(corpo(x).length); // tira o cartão, fica o que vem depois dele
          }
          n += 1;
          return x.replace(/^#### \d+\./, `#### ${n}.`);
        })
        .join('');
    } else if (semFonte.length) {
      removidos.push(...semFonte.map((x) => `${/^#### \d+\.\s*(.+)$/m.exec(x)[1].replace(/[*_[\]]/g, '').trim()} (mantido)`));
    }
  }
  const valoresDoMaterial = new Set((material.match(/\d[\d.,]*\d|\d/g) || []).map(inteiroDoPreco));
  /*
   * Sem buraco no lugar do preço tirado (29/10, no app: "A partir de aproximadamente *(preço não confirmado)*"):
   * a FRASE com ele sai; no campo de preço do cartão, "não encontrei nas fontes lidas."; na tabela, "—". O aviso
   * do fim diz quantos preços saíram.
   */
  const semOsPrecosTirados = (texto) => {
    // (2/11) as citações que vinham logo depois da frase tirada saem com ela: a resposta começava "[11][22]."
    const soCitacao = (f) => /^(\s*\[\d+\])+\s*[.,;:]?\s*$/.test(f);
    const filtrar = (s) => s.split(/(?<=[.!?…])\s+/).filter((f, i, todas) => !f.includes('⁢') && !(soCitacao(f) && i > 0 && todas[i - 1].includes('⁢'))).join(' ').trim();
    return texto.split('\n').map((linha) => {
      if (!linha.includes('⁢')) return linha;
      if (/^\s*\|.*\|\s*$/.test(linha)) return linha.split('|').map((c) => (c.includes('⁢') ? ' — ' : c)).join('|');
      const campo = /^(\s*(?:[-*]\s+)?\*\*[^*\n]{2,40}:\*\*\s*)(.*)$/.exec(linha);
      if (campo) {
        const valor = filtrar(campo[2]);
        if (valor) return campo[1] + valor;
        return /pre[cç]o|valor|custo|price/i.test(campo[1]) ? `${campo[1]}não encontrei nas fontes lidas.` : null;
      }
      const prefixo = /^(\s*(?:[-*+]|\d+[.)])\s+)/.exec(linha)?.[1] || '';
      const resto = filtrar(linha.slice(prefixo.length));
      return resto ? prefixo + resto : null;
    }).filter((l) => l !== null).join('\n');
  };
  // 19/10 (revisão da pesquisa): preço sem fonte SAI do texto (antes ganhava ⚠ e ficava): era o modelo
  // estimando de memória ("R$ 600, R$ 800" para SSDs que nenhuma fonte citava), e preço velho engana
  // quem vai comprar. Faixa ("R$ 600 a R$ 800") vira uma marcação só; o preço das fontes fica.
  const precosSemFonte = new Set();
  const TIRADO = '\u2062'; // invisível e só daqui (o \u0000 é o marcador dos gráficos)
  t = t.replace(/((?:R\$|US\$|U\$|€|£)\s?)(\d[\d.,]*\d|\d)(?![\d%])/g, (m, moeda, valor) => {
    if (valoresDoMaterial.has(inteiroDoPreco(valor))) return m;
    precosSemFonte.add(`${moeda.trim()} ${valor}`);
    return TIRADO;
  });
  t = semOsPrecosTirados(t.replace(/\u2062(\s*(?:a|até|e|ou|-|–|—|\/)\s*\u2062)+/g, TIRADO)).replace(/\u2062/g, '');
  // resposta (ou parágrafo) que ficou começando só com citações soltas
  t = t.replace(/(^|\n\n)(?:\s*\[\d+\])+\s*[.,;:]?[ \t]*(?=\n|$)/g, '$1').replace(/^\s+/, '');
  // a instrução do formato de produto comentada na resposta (2/11: 'Não há blocos "#### N. Marca Modelo" disponíveis nas fontes…')
  // 19/11: também 'não posso aplicar o formato rígido de recomendação de hardware ("#### 1. …' — o título citado entre
  // aspas no meio da frase (o título de verdade começa a linha e fica)
  const VAZOU = /#### ?N\.|Marca Modelo\b|["“']#### ?\d|formato (r[ií]gido|de (pedido de )?produto|de recomenda\w*)/i;
  t = t.split('\n').map((l) => (VAZOU.test(l) && !/^\s*#### ?\d+\./.test(l) ? l.split(/(?<=[.!?])\s+/).filter((f) => !VAZOU.test(f)).join(' ') : l)).join('\n');
  // "Hoje (31/10/2026), o menor preço…" no dia 3/11 (no app): a data é da página, não de hoje
  const dataDeHoje = `${String(hoje.getDate()).padStart(2, '0')}/${String(hoje.getMonth() + 1).padStart(2, '0')}/${hoje.getFullYear()}`;
  t = t.replace(/\b(hoje|atualmente|neste momento)\s*\((\d{2}\/\d{2}\/\d{4})\)/gi, (m, palavra, data) => (data === dataDeHoje ? m : `${palavra[0] === palavra[0].toUpperCase() ? 'Em' : 'em'} ${data}`));
  // a marcação interna do cartão de outra resposta ("[cartão de compras: …]") que o modelo copiou (2/11)
  t = t.replace(/^\s*[-*+]\s*\[cart[aã]o de [^\]\n]*\]\s*$\n?/gm, '').replace(/\s?\[cart[aã]o de [^\]\n]*\]/g, '');

  const notas = [];
  if (removidos.length) {
    notas.push(removidos.every((r) => /\(mantido\)$/.test(r))
      ? `*⚠ Nenhuma das opções aparece com esse nome nas fontes lidas — confira antes de comprar.*`
      : `*Tirei ${removidos.length === 1 ? '1 opção que não aparece' : `${removidos.length} opções que não aparecem`} em nenhuma fonte lida: ${removidos.join(', ')}.*`);
  }
  if (precosSemFonte.size) notas.push(`*Tirei ${precosSemFonte.size === 1 ? '1 preço que não aparece' : `${precosSemFonte.size} preços que não aparecem`} nas fontes lidas (${[...precosSemFonte].join(', ')}): preço muda rápido, e um valor de memória engana. Para o preço de hoje, pergunte "onde comprar" ou "qual o preço de hoje".*`);
  return { texto: notas.length ? `${t.trim()}\n\n${notas.join('\n\n')}` : t, precosSemFonte: [...precosSemFonte], removidos };
}

/**
 * Conferência de fatos contra as fontes (18/10, conversas reais: a resposta
 * sobre a eleição trouxe um "AI n.º 16" e uma "vacância do cargo" que nenhuma
 * página lida dizia). Generaliza a dos anos e preços para QUALQUER resposta
 * com fontes: números (fora anos, preços, contagens até 10 e links) e nomes
 * próprios escritos no meio da frase precisam aparecer no material lido, na
 * pergunta ou na conversa. Número sem fonte ganha ⚠; os dois entram na conta
 * que decide se a resposta é reescrita.
 * ponytail: confere a presença da palavra ou dos dígitos, não o sentido —
 * "16" existe em quase toda página; pega o inventado, não o número trocado.
 */
const soDigitos = (t) => String(t).replace(/\D/g, '').replace(/^0+(?=\d)/, '');
const palavrasDoMaterial = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);

function conferirFatos(texto, { material = '', extra = '', semNumeros = false } = {}) {
  const base = `${material} ${extra}`;
  // 19/10 (revisão): o número do material vale inteiro E por partes seguidas — o build "26200.6584"
  // cobre o "26200", o IP "192.168.0.1" cobre o "192.168"; antes, 12 de 14 avisos eram assim
  const numerosDoMaterial = new Set(
    (base.match(/\d[\d.,]*\d|\d/g) || []).flatMap((n) => {
      const partes = n.split(/[.,]/);
      const pedacos = [];
      for (let i = 0; i < partes.length && partes.length <= 6; i += 1) for (let j = i + 1; j <= partes.length; j += 1) pedacos.push(soDigitos(partes.slice(i, j).join('')));
      return [soDigitos(n), soDigitos(n.replace(/[.,]0+$/, '')), ...pedacos];
    })
  );
  const palavras = new Set(palavrasDoMaterial(base));
  const numeros = new Set();
  const nomes = new Set();
  let conferidos = 0;
  // links, endereços e citações ficam fora
  const partes = String(texto || '').split(/(```[\s\S]*?```|\]\([^)]*\)|https?:\/\/\S+|\[\d+\]|`[^`]*`)/);
  const marcado = partes
    .map((p, i) => {
      if (i % 2 === 1) return p;
      // versão e IP (8.08.12.551, 192.168.0.1) são conferidos inteiros, antes do resto
      let q = p.replace(/\b\d+(?:\.\d+){2,}\b/g, (m, offset, str) => {
        if (semNumeros || /^\s?⚠/.test(str.slice(offset + m.length, offset + m.length + 3))) return m;
        conferidos += 1;
        if (base.includes(m)) return `${m}\u2063`; // marca invisível: o passo seguinte não o repica
        numeros.add(m);
        return `${m} ⚠`;
      });
      // a unidade logo depois vai junto: o ⚠ fica depois dela (2/11: "63g" virava "63 ⚠g")
      q = q.replace(/(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)(%?)(\s?(?:km\/h|kwh|mah|ghz|mhz|khz|hz|fps|dpi|nits?|kg|mg|mm|cm|km|ml|kw|wh|gb|mb|tb|kb|nm|ms|°c|ºc|g|m|l|w|v|h|s|x)(?![\p{L}\d]))?/giu, (m, valor, pct, _unidade, offset, str) => {
        const antes = str.slice(Math.max(0, offset - 5), offset);
        const depois = str.slice(offset + m.length, offset + m.length + 3);
        if (semNumeros) return m; // prova de exatas: os números são as contas, não fatos com fonte
        if (/[\d\p{L}.\u2063]$/u.test(antes) || /^[\d.\u2063]/.test(depois) || /^\s?⚠/.test(depois)) return m; // pedaço de nome ("RTX5080"), de versão ou já marcado
        if (!_unidade && /^\p{L}/u.test(depois)) return m; // nome que começa com número ("99Freelas", 9/11: virava "99 ⚠Freelas")
        if (/(R\$|US\$|U\$|€|£)\s?$/.test(antes)) return m; // preço: conferirResposta cuida
        if (pct && /^(0|100)$/.test(valor)) return m;
        // número de modelo logo depois do nome ("Ryzen 5000", "RTX 4090", "Windows 11")
        if (!pct && /^\d{2,5}$/.test(valor) && /(^|[\s(])\p{Lu}[\p{L}\d-]*\s$/u.test(str.slice(Math.max(0, offset - 16), offset))) return m;
        const inteiro = !/[.,]/.test(valor) || /^\d{1,3}(\.\d{3})+$/.test(valor);
        const n = Number(soDigitos(valor));
        if (!pct && inteiro && (n <= 10 || (n >= 1000 && n <= 2099 && valor.length === 4))) return m; // contagem ou ano
        conferidos += 1;
        if (numerosDoMaterial.has(soDigitos(valor)) || numerosDoMaterial.has(soDigitos(valor.replace(/[.,]0+$/, '')))) return m;
        numeros.add(`${valor}${pct}`);
        return `${m} ⚠`;
      });
      q = q.replace(/\u2063/g, '');
      // nome próprio: palavra com maiúscula depois de minúscula, número, vírgula ou parêntese
      // (títulos e tabelas ficam fora: lá a maiúscula é de enfeite, "Cenário Eleitoral")
      const prosa = q.split('\n').filter((l) => !/^\s*(#|\||>)/.test(l)).join('\n');
      for (const mm of prosa.matchAll(/(?<=[\p{Ll}\d,;)]\s+)(\p{Lu}[\p{L}\d.º-]*\p{L}|\p{Lu}{2,})/gu)) {
        conferidos += 1;
        const chaves = palavrasDoMaterial(mm[1]);
        if (!chaves.length || chaves.every((w) => palavras.has(w))) continue;
        nomes.add(mm[1]);
      }
      return q;
    })
    .join('');
  return { texto: marcado, numeros: [...numeros], nomes: [...nomes], conferidos };
}

/** Quanto da troca fala das mesmas palavras do trecho (0 a 1): a "correção" que é outra frase qualquer não entra. */
function mesmasPalavras(a, b) {
  const p = (t) => new Set(palavrasDoMaterial(t).filter((w) => w.length >= 4));
  const x = p(a);
  const y = p(b);
  if (!x.size || !y.size) return 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size);
}
/** A troca que comenta a fonte em vez de corrigir a frase ("A fonte diz que…", "nenhuma fonte cita…", "the source says…"). */
const FALA_DA_FONTE = /\b(?:a|as|esta|essa|estas|essas|nenhuma|cada|outra|outras|na|nas|da|das) fontes?\b|\bthe sources?\b/i;
const MESES = 'janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro';
/** O "sem fonte" do modelo confirmado pelo código: número, nome ou sigla fora do material, ou um mês de ano que ele não traz. */
function semFonteConfirmado(trecho, material, extra = '') {
  const f = conferirFatos(trecho, { material, extra });
  if (f.numeros.length || f.nomes.length) return true;
  const base = String(`${material} ${extra}`).toLowerCase();
  return [...String(trecho).matchAll(new RegExp(`(${MESES}) de (\\d{4})`, 'gi'))].some((m) => !base.includes(m[0].toLowerCase()));
}

/*
 * Conferir as afirmações com as fontes (27/10; 25/11 refeita e ligada por padrão — régua: o EM6L com "versão Bluetooth",
 * que não existe; a RTX 5070 Ti com "Ti (Top)" e "vantagem clara da Ti"; as táticas de PUBG com "dados de dezembro de
 * 2026" em novembro). Duas falhas: o que a fonte CONTRADIZ e a afirmação específica (característica, versão, número,
 * comparação, data) que NENHUMA fonte sustenta. A correção é só no trecho (troca ou sai), sem reescrever a resposta:
 * uma chamada ao modelo, de 5 a 10 s.
 */
/*
 * O método (25/11, a avaliação do ChatGPT do teste do ângulo do mouse: a resposta mandou usar a ferramenta de LINHA do
 * Paint, que força o traço reto — e a fonte dizia isso; conferir com a fonte não pega). Uma fonte confiável pode ensinar um
 * teste que não mede o que promete. Fica na mesma chamada da conferência (nada de regra nova no escritor: o 9B escreve
 * pior com mais regras, 15/11). O código não tem como confirmar: o "método" só entra com a troca (o procedimento
 * corrigido), nunca apaga.
 */
const PROBLEMA_DE_METODO = `
- "metodo": um teste, medição ou critério que a resposta recomenda e que NÃO consegue mostrar o que promete — a ferramenta força ou muda o resultado (ex.: a ferramenta de linha reta deixa qualquer traço reto), um número só usado como prova de qualidade (ex.: mais drivers = melhor som, mais megapixels = foto melhor, só o FPS médio), uma medida de um momento usada como prova de estabilidade, ou um ajuste que não tem a ver com o que se mede. A "troca" é o procedimento corrigido, curto.`;

async function contradicoesComAsFontes(resposta, usadas, chamar, { hoje = '', material = null, extra = '', metodo = false } = {}) {
  const fontesTexto = usadas.map((f) => `[${f.n}] ${f.titulo || ''}\n${f.conteudo || (f.trechos || []).join(' … ') || f.resumo || ''}`).join('\n\n').slice(0, 12000);
  const prompt = `Confira a RESPOSTA contra as FONTES${hoje ? ` (hoje é ${hoje})` : ''}. Liste só as afirmações com um destes problemas:
- "contradiz": a fonte diz outra coisa sobre o MESMO ponto (data, lugar, número, nome, característica);
- "sem_fonte": uma afirmação ESPECÍFICA sobre o que a pergunta trata — característica, versão ou modelo de um produto, especificação, número, comparação ("X é melhor/mais forte que Y"), significado de um nome, data de um fato — que nenhuma fonte diz, ou uma data depois de hoje contada como passada.${metodo ? PROBLEMA_DE_METODO : ''}
Não liste explicação geral, conselho, opinião marcada como opinião, nem diferença de redação. Na dúvida, não liste.
Para cada uma: "trecho" = a frase exata da resposta (copie igual); "troca" = a frase corrigida pelo que as fontes dizem, ou "" para tirar a frase; "n" = a fonte que mostra o problema (0 se nenhuma fala disso).

FONTES:
${fontesTexto}

RESPOSTA:
${String(resposta).slice(0, 7000)}

Responda só com JSON: {"afirmacoes": [{"trecho": "…", "problema": "contradiz"${metodo ? ', "sem_fonte" ou "metodo"' : ' ou "sem_fonte"'}, "troca": "…", "n": número}]} — ou {"afirmacoes": []}.`;
  const r = await chamar([{ role: 'user', content: prompt }], { tarefa: 'conferencia', json: true, numPredict: 1000 }).catch(() => null);
  let lista = [];
  try {
    const t = String(r?.content || '');
    const j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
    lista = j.afirmacoes || j.contradicoes || [];
  } catch {
    return [];
  }
  const numeros = new Set(usadas.map((f) => f.n));
  return (Array.isArray(lista) ? lista : [])
    .map((c) => ({
      trecho: String(c?.trecho || c?.afirmacao || '').trim().slice(0, 400),
      troca: String(c?.troca ?? '').trim().slice(0, 500),
      problema: c?.problema === 'sem_fonte' ? 'sem_fonte' : c?.problema === 'metodo' && metodo ? 'metodo' : 'contradiz',
      n: Number(c?.n) || 0,
    }))
    // a contradição precisa de uma fonte que existe; o trecho tem de estar na resposta (o modelo pode inventar)
    .filter((c) => c.trecho.length >= 8 && String(resposta).includes(c.trecho) && (c.problema !== 'contradiz' || numeros.has(c.n)) && c.troca !== c.trecho)
    // o método só entra corrigido (o código não confirma: apagar seria confiar no 9B sozinho)
    .filter((c) => c.problema !== 'metodo' || c.troca.length >= 12)
    // 25/11 (régua, no app): o 9B chamava de "sem fonte" o que as fontes diziam com outras palavras ("palco amplo"), trocava
    // uma frase por outra sem relação e tirava o título de uma lista. Agora: o título de lista (termina em ":") e o preço
    // ficam; a troca tem de falar da mesma coisa; e "sem fonte" só sai quando o código confirma — um número, nome ou sigla
    // que não está no material (o conferirFatos), ou um "mês de ano" que nenhuma fonte traz
    .filter((c) => !/:\s*(\*\*)?\s*$/.test(c.trecho) && !/\bPre[çc]o:/i.test(c.trecho))
    .filter((c) => !c.troca || mesmasPalavras(c.trecho, c.troca) >= 0.2)
    // 27/11 (Davi, no app, Supermix 4 vs EM6L com o Qwen 3.5 9B): a "troca" veio como comentário sobre a fonte ("A fonte
    // menciona que em 'sweaty lobbies'… não especificamente como um defeito do EM6L") e entrou no meio da resposta. A
    // troca é a frase da resposta, não a explicação da conferência: a que fala "da fonte" sai e o trecho fica como estava
    .filter((c) => !FALA_DA_FONTE.test(c.troca))
    .filter((c) => c.problema !== 'sem_fonte' || material === null || semFonteConfirmado(c.trecho, material, extra))
    .filter((c, i, todas) => todas.findIndex((x) => x.trecho === c.trecho) === i)
    // a mesma troca para dois trechos (25/11, no app, o teste do ângulo do mouse: "Se a linha subir à esquerda… ajuste para
    // um número negativo" saiu duas vezes) ou uma troca que a resposta já tem: entra uma vez só
    .filter((c, i, todas) => !c.troca || (!String(resposta).includes(c.troca) && todas.findIndex((x) => x.troca === c.troca) === i))
    .slice(0, 6);
}

/** Aplica as correções: o trecho vira a troca; sem troca, sai (numa linha de tabela, fica "não informado nas fontes"). */
function corrigirAfirmacoes(texto, lista) {
  let s = String(texto || '');
  for (const c of lista) {
    const i = s.indexOf(c.trecho);
    if (i < 0) continue;
    const linha = s.slice(s.lastIndexOf('\n', i) + 1, i);
    const troca = c.troca || (/^\s*\|/.test(linha) ? 'não informado nas fontes' : '');
    s = s.slice(0, i) + troca + s.slice(i + c.trecho.length);
  }
  // (os espaços do começo da linha são a indentação da lista: ficam)
  return s.replace(/(\S)[ \t]{2,}/g, '$1 ').replace(/(\S) +([.,;:])/g, '$1$2').replace(/^[ \t]*[-*][ \t]*$\n?/gm, '');
}

/** Muitos fatos sem fonte (3+ e pelo menos 1 em cada 4 conferidos): a resposta é reescrita sem eles. */
const precisaReescrever = (c) => c.numeros.length + c.nomes.length >= 3 && (c.numeros.length + c.nomes.length) / Math.max(1, c.conferidos) >= 0.25;

/**
 * A resposta inteira. `deps.escrever(messages, onToken) → texto` escreve em
 * streaming; os outros deps são os da pesquisa.
 * @returns {{ texto, fontes: Array<{n, url, titulo}>, entendimento, buscou }}
 */
/* ------------------------------ 0. ver a imagem anexada (Fase 4) ------------------------------ */

/**
 * O que o modelo vê na(s) imagem(ns) anexada(s), em função da pergunta. Vira
 * contexto do entendimento (o "que fone é esse?" passa a ter nome) e material
 * da escrita. O texto do OCR (Tesseract), quando há, entra como apoio.
 */
function pedidoDeVisao({ pergunta, imagens }) {
  const ocr = imagens.filter((i) => i.texto).map((i) => `--- ${i.nome} ---\n${i.texto.slice(0, 4000)}`).join('\n\n');
  return `O usuário anexou ${imagens.length === 1 ? 'uma imagem' : `${imagens.length} imagens`} e escreveu: "${String(pergunta).slice(0, 1500)}"

Descreva em português o que importa na imagem para responder, e copie os textos que dá para ler. Depois, numa linha começando com "Identificação:", diga marca e modelo (ou quem/o que é) e a certeza: certo, provável ou não dá para saber. Não invente nome que não está escrito.${ocr ? `\n\nTexto lido por OCR (pode ter erros de leitura; use para conferir o que você lê):\n${ocr}` : ''}`;
}

// imagem em markdown (![…](augpt-img://…)) é o app que põe; a escrita não copia nem inventa
// (16/10: a resposta de seguimento copiou a foto da anterior e o cartão saiu com duas)
const semImagens = (texto) => String(texto || '').replace(/^[ \t]*!\[[^\]]*\]\([^)]*\)[ \t]*(\r?\n|$)/gm, '');

/* ------------------------------ criar imagem (Fase 5) ------------------------------ */

const FORMATOS = { quadrado: [1024, 1024], paisagem: [1216, 832], retrato: [832, 1216] };
// estilos do painel "Criar imagem" (16/11): vão no fim do prompt, em inglês, como o FLUX entende
const ESTILOS_DE_IMAGEM = {
  foto: 'professional photograph, natural light, sharp detail',
  ilustracao: 'digital illustration, clean lines, soft colors',
  anime: 'anime style, vibrant colors, cel shading',
  aquarela: 'watercolor painting, soft paper texture',
  oleo: 'oil painting, visible brush strokes',
  '3d': 'cinematic 3D render, soft global illumination',
  pixel: 'pixel art, 16-bit game style',
  logo: 'minimalist flat vector logo, simple shapes, plain background',
};

/** Os ajustes finos do painel "Criar imagem": estilo, formato fixo, passos e semente fixa. */
function comAjustesDeImagem(aj = {}, { editar = false } = {}) {
  const n = String(aj.semente ?? '').trim();
  return {
    estilo: ESTILOS_DE_IMAGEM[aj.estilo] || '',
    formato: !editar && FORMATOS[aj.formato] ? aj.formato : null,
    passos: aj.qualidade === 'detalhada' ? 8 : 4,
    semente: /^\d{1,10}$/.test(n) ? Number(n) % 2147483647 : null,
  };
}

function pedidoDePrompt({ pergunta, conversa = [], vista = '', editar = false }) {
  const antes = conversa.filter((m) => m.role === 'user').slice(-3).map((m) => `- ${String(m.content || '').slice(0, 200)}`).join('\n');
  // 4/11 (no app): "crie uma imagem DESSA placa de som" — o nome (Sound BlasterX G6) estava só na resposta anterior
  const ultimaResposta = String([...conversa].reverse().find((m) => m.role === 'assistant')?.content || '').replace(/!\[[^\]]*\]\([^)]*\)|```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
  return `Você escreve o prompt para o gerador de imagens FLUX.2 Klein. O usuário pediu: "${String(pergunta).slice(0, 1500)}"
${antes ? `\nO que ele pediu antes nesta conversa:\n${antes}\n` : ''}${ultimaResposta ? `\nSua última resposta (quando o pedido diz "dessa", "desse", "isso", o assunto está aqui — use o nome exato do modelo):\n${ultimaResposta}\n` : ''}${vista ? `\nImagem anexada${editar ? ' (é para editar esta imagem)' : ''} — o que se vê nela:\n${vista.slice(0, 1200)}\n` : ''}
Responda SÓ com um JSON:
{"prompt": "...", "formato": "quadrado" | "paisagem" | "retrato"${editar ? ' | "igual"' : ''}, "legenda": "uma frase em português dizendo o que a imagem mostra"${editar ? '' : ', "referencia": "busca de foto real para o gerador copiar a aparência, ou vazio"'}}

Regras do prompt:
- em inglês, uma descrição rica e concreta: assunto, ação, cenário, estilo (foto, ilustração, 3D, aquarela, desenho animado…), luz, enquadramento e cores;
- texto que deve aparecer na imagem vai entre aspas duplas, exatamente como deve ser escrito, e curto (até umas 4 palavras) — o gerador erra texto longo;
- o gerador erra letra acentuada (16/10: "Pão" saiu "Pãno"): no texto entre aspas, escreva sem acento ("Pao Dourado");
- não peça rótulos, legendas nem muitos textos: infográfico com muitas palavras sai ilegível;
- sem parâmetros de outros geradores ("--v 5", "--ar 16:9", "8k"): o FLUX não usa e eles viram ruído;
- descreva o produto como ele é (externo ou interno, cor, formato): não invente peça que ele não tem;
${editar ? '- é uma EDIÇÃO da imagem anexada: diga a mudança pedida e o que deve ser mantido (ex.: "turn this photo into a cartoon, keep the same pose, face and composition"); formato "igual" mantém o tamanho dela;\n' : ''}- formato: paisagem para cenários amplos e banners, retrato para pessoa de corpo inteiro e cartazes, quadrado no resto.${editar ? '' : `
- "referencia": quando a imagem precisa mostrar fiel um objeto, produto, veículo, prédio ou lugar REAL e específico que o gerador pode não conhecer (um modelo de carro, de fone, uma edição, um monumento), escreva a busca de foto dele (ex.: "Chevrolet Vectra GT 2008 hatch"). Vazio para coisa genérica (um gato, um farol, uma paisagem) e SEMPRE vazio para pessoas.`}`;
}

function lerPrompt(texto, pergunta) {
  try {
    const j = JSON.parse(String(texto).slice(String(texto).indexOf('{'), String(texto).lastIndexOf('}') + 1));
    const prompt = String(j.prompt || '').replace(/\s--[a-z]+(\s+[\w:.]+)?/gi, '').trim();
    if (prompt.length >= 10) return { prompt, formato: FORMATOS[j.formato] || j.formato === 'igual' ? j.formato : 'quadrado', legenda: String(j.legenda || '').trim(), referencia: String(j.referencia || '').trim().slice(0, 120) };
  } catch {
    /* sem JSON: usa o pedido como veio */
  }
  return { prompt: String(pergunta), formato: 'quadrado', legenda: '' };
}

/**
 * Escolha da foto de referência (17/10, medido: "Vectra GT vermelho na estrada"
 * sem referência saiu um hatch genérico; com a foto do GT, o carro certo). A
 * busca traz de tudo (sedã, oficina, miniatura), então o modelo olha e escolhe.
 */
function pedidoDeEscolha({ pergunta, prompt, busca, quantas }) {
  return `O usuário pediu: "${String(pergunta).slice(0, 800)}"
Prompt atual: "${String(prompt).slice(0, 1000)}"
Estas ${quantas} fotos vieram da busca "${busca}", numeradas de 1 a ${quantas} na ordem.

Escolha a foto que mostra EXATAMENTE o item pedido (o modelo, a versão), inteiro, nítido e sem nada cobrindo. Se nenhuma mostra o item certo, escolha 0.
Depois reescreva o prompt para usar a foto escolhida como referência: comece com "the <item> from the reference image" e diga só o que muda (cor, cenário, ação, estilo, luz), sem descrever de novo o formato do item.
Responda SÓ com um JSON:
{"foto": número de 0 a ${quantas}, "prompt": "o prompt reescrito (vazio se foto for 0)"}`;
}

function pedidoDeRevisao({ pergunta, prompt }) {
  return `Esta imagem foi gerada para o pedido do usuário: "${String(pergunta).slice(0, 800)}"
Prompt usado: "${String(prompt).slice(0, 1200)}"

Confira olhando a imagem: o assunto e os detalhes pedidos estão lá? O texto pedido (se houver) está escrito certo? Há defeito grave (rosto ou mão deformados, objeto pedido faltando, coisa sem sentido)?
Responda SÓ com um JSON:
{"ok": true ou false, "problemas": "o que está errado, ou vazio", "prompt": "se não está ok: o prompt em inglês corrigido para gerar de novo; se está ok: vazio"}
Seja exigente só com o que importa para o pedido: detalhe pequeno não é motivo para refazer. Logo, marca ou letreiro ilegível NÃO é motivo para refazer quando o usuário não pediu um texto escrito — o gerador não escreve marcas, e refazer não conserta.`;
}

function lerRevisao(texto) {
  try {
    const j = JSON.parse(String(texto).slice(String(texto).indexOf('{'), String(texto).lastIndexOf('}') + 1));
    return { ok: j.ok !== false, problemas: String(j.problemas || '').trim(), prompt: String(j.prompt || '').trim() };
  } catch {
    return { ok: true, problemas: '', prompt: '' }; // revisão ilegível: fica a imagem que já existe
  }
}

/**
 * O Qwen escreve o prompt, o FLUX gera (o app tira o Qwen da placa antes) e,
 * com a revisão ligada, o Qwen olha a imagem e corrige no máximo `revisoes`
 * vezes. A semente fica a mesma entre as tentativas: a correção muda só o prompt.
 */
async function criarImagem({ pergunta, conversa, imagens, vista, ent, deps }) {
  const { chamar, emit = () => {} } = deps;
  const editar = imagens.length > 0;
  let p = lerPrompt((await chamar([{ role: 'user', content: pedidoDePrompt({ pergunta, conversa, vista, editar }) }], { json: true, numPredict: 700 })).content, pergunta);
  // foto real de referência (17/10): para o item específico que o gerador não conhece
  let referencia = null;
  if (!editar && p.referencia && typeof deps.buscarReferencias === 'function') {
    emit('ferramenta', { nome: 'buscar_referencia', argumentos: { consulta: p.referencia }, risco: 'leitura' });
    const candidatas = (await deps.buscarReferencias(p.referencia).catch(() => [])).slice(0, 4);
    if (candidatas.length) {
      let escolha = { foto: 0, prompt: '' };
      try {
        const r = (await chamar([{ role: 'user', content: pedidoDeEscolha({ pergunta, prompt: p.prompt, busca: p.referencia, quantas: candidatas.length }), images: candidatas.map((c) => c.base64) }], { json: true, numPredict: 500 })).content;
        const j = JSON.parse(String(r).slice(String(r).indexOf('{'), String(r).lastIndexOf('}') + 1));
        escolha = { foto: Number(j.foto) || 0, prompt: String(j.prompt || '').trim() };
      } catch {
        /* escolha ilegível: gera sem referência */
      }
      const c = candidatas[escolha.foto - 1];
      if (c && escolha.prompt.length >= 10) {
        referencia = c;
        p = { ...p, prompt: escolha.prompt };
      }
      emit('referencia-escolhida', { busca: p.referencia, foto: escolha.foto, titulo: c?.titulo || null });
    }
  }
  const revisoes = Math.max(0, Math.min(2, Number(deps.revisoesDeImagem ?? 2)));
  const aj = comAjustesDeImagem(deps.ajustesDeImagem, { editar });
  if (aj.formato) p = { ...p, formato: aj.formato };
  const semente = aj.semente ?? Math.floor(Math.random() * 2147483647);
  const comEstilo = (t) => (aj.estilo && !t.toLowerCase().includes(aj.estilo.slice(0, 20).toLowerCase()) ? `${t}, ${aj.estilo}` : t);
  const tentativas = [];
  let img = null;
  for (let rodada = 0; rodada <= revisoes; rodada += 1) {
    emit('ferramenta', { nome: 'gerar_imagem', argumentos: { consulta: p.prompt.slice(0, 200) }, risco: 'leitura' });
    const [largura, altura] = FORMATOS[p.formato] || [null, null];
    p = { ...p, prompt: comEstilo(p.prompt) };
    img = await deps.gerarImagem({ prompt: p.prompt, largura, altura, formato: p.formato, semente, passos: aj.passos, referencias: referencia ? [referencia.arquivo] : imagens.map((i) => i.arquivo).filter(Boolean), legenda: p.legenda || pergunta });
    tentativas.push({ prompt: p.prompt, ms: img.ms });
    if (rodada === revisoes) break;
    const rev = lerRevisao((await chamar([{ role: 'user', content: pedidoDeRevisao({ pergunta, prompt: p.prompt }), images: [img.base64] }], { json: true, numPredict: 600 })).content);
    emit('imagem-revisada', { rodada: rodada + 1, ...rev });
    if (rev.ok || !rev.prompt) break;
    tentativas[tentativas.length - 1].problemas = rev.problemas;
    p = { ...p, prompt: rev.prompt };
  }
  const segundos = Math.round(tentativas.reduce((t, x) => t + x.ms, 0) / 1000);
  // texto da imagem que saiu sem o acento do pedido: a resposta avisa
  const semAcento = (t) => t.normalize('NFD').replace(/\p{M}/gu, '');
  const tirados = [...p.prompt.matchAll(/"([^"]{2,60})"/g)].map((m) => m[1]).filter((t) => t === semAcento(t) && semAcento(pergunta).toLowerCase().includes(t.toLowerCase()) && !pergunta.toLowerCase().includes(t.toLowerCase()));
  const refeitas = tentativas.filter((t) => t.problemas);
  const legenda = p.legenda || 'Imagem criada pelo AuGPT';
  const texto = [
    `![${legenda.replace(/[[\]\n]/g, ' ')}](${img.uri})`,
    '',
    legenda,
    '',
    `*Criada com o FLUX.2 Klein no seu computador em ${segundos} s (semente ${semente}${aj.passos > 4 ? ', qualidade detalhada' : ''})${refeitas.length ? `; refeita ${refeitas.length === 1 ? '1 vez' : `${refeitas.length} vezes`} depois da revisão (${refeitas.map((t) => t.problemas).join('; ').slice(0, 300)})` : ''}.${img.caminho ? ` Salva em \`${img.caminho}\`.` : ''}*`,
    ...(referencia ? ['', `*Foto de referência: [${String(referencia.titulo || 'imagem da web').replace(/[[\]]/g, '').slice(0, 90)}](${referencia.pagina || referencia.url}) — o gerador copiou a aparência dela; logotipos e letras podem sair diferentes.*`] : []),
    ...(tirados.length ? ['', `*O gerador ainda erra letras acentuadas, então o texto foi escrito sem acento (${tirados.map((t) => `"${t}"`).join(', ')}).*`] : []),
    '',
    `**Prompt usado:** ${p.prompt}`,
  ].join('\n');
  return { vista, texto, fontes: [], entendimento: ent, buscou: false, produto: false, assuntos: [], modo: 'imagem', anosSemFonte: [], imagemCriada: { uri: img.uri, caminho: img.caminho, prompt: p.prompt, tentativas: tentativas.length, referencia: referencia ? referencia.pagina || referencia.url : null } };
}

/**
 * Quanto levou cada tipo de chamada (29/10, análise do projeto: "medir antes de otimizar"): modelo, escrita,
 * buscas, páginas e embeddings, somados em deps.tempos.somas. Rodam em paralelo — a soma passa do tempo total.
 */
function medirDeps(deps) {
  const somas = deps.tempos.somas;
  // 05/12 (Davi: "separe"): o "modelo" somava tudo junto — 39 s por pesquisa sem saber de quem. Cada chamada diz a
  // tarefa (opção `tarefa` do chamar); o tempo de cada uma vai em tempos.modeloPorTarefa. "outros" = sem etiqueta.
  const porTarefa = (deps.tempos.modeloPorTarefa ||= {});
  // as propriedades da função vão junto (o embed das páginas leva o peso das palavras e o reranker)
  const medir = (nome, fn, tarefa) => (typeof fn === 'function'
    ? Object.assign(async (...a) => {
      const t = Date.now();
      try {
        return await fn(...a);
      } finally {
        const ms = Date.now() - t;
        if (nome) somas[nome] = (somas[nome] || 0) + ms;
        const qual = tarefa || (nome === 'modelo' && (a[1]?.tarefa || 'outros'));
        if (qual) porTarefa[qual] = (porTarefa[qual] || 0) + ms;
      }
    }, fn)
    : fn);
  return {
    ...deps,
    medido: true,
    chamar: medir('modelo', deps.chamar),
    // o tipo de cada fonte chama o modelo por fora do chamar (uma vez por fonte) e não entrava em soma nenhuma
    julgarFonte: medir(null, deps.julgarFonte, 'tipoDeFonte'),
    decidir: medir(null, deps.decidir, 'decisor'),
    escrever: medir('escrita', deps.escrever),
    embed: medir('embeddings', deps.embed),
    buscar: medir('buscas', deps.buscar),
    buscarNaComunidade: medir('buscas', deps.buscarNaComunidade),
    lerPagina: medir('paginas', deps.lerPagina),
  };
}

async function responder({ pergunta, conversa = [], modo = 'automatico', tamanho = 'normal', deps, hoje = new Date().toLocaleDateString('pt-BR'), imagens = [] }) {
  if (deps.tempos && !deps.medido) deps = medirDeps(deps);
  // as etapas, em tempo de relógio: entendimento, pesquisa, material, escrita, conferência
  const etapas = deps.tempos?.etapas || {};
  const etapa = (nome, inicio) => (etapas[nome] = (etapas[nome] || 0) + (Date.now() - inicio));
  const { chamar, escrever, embed, emit = () => {} } = deps;
  // imagem anexada (Fase 4): o modelo olha primeiro, e o que viu vai para o entendimento e a escrita
  let vista = '';
  // modelo que não enxerga (17/10, Llama 3.2 3B): usa o texto do OCR, se houver; senão diz como resolver
  if (imagens.length && deps.semVisao) {
    const lido = imagens.filter((i) => i.texto).map((i) => i.texto.slice(0, 4000)).join('\n\n');
    if (!lido && !pedeImagem(pergunta)) {
      return { vista: '', texto: deps.semVisao, fontes: [], entendimento: { precisaBuscar: false, produto: false, assuntos: [], pergunta }, buscou: false, produto: false, assuntos: [], modo: 'imagem', anosSemFonte: [] };
    }
    vista = lido ? `ESCRITO NA IMAGEM (lido por OCR; o modelo atual não vê a imagem): ${lido}` : '';
    imagens = imagens.map((i) => ({ ...i, base64: undefined }));
  } else if (imagens.length) {
    emit('ferramenta', { nome: 'ver_imagem', argumentos: { arquivos: imagens.map((i) => i.nome).join(', ') }, risco: 'leitura' });
    vista = String((await chamar([{ role: 'user', content: pedidoDeVisao({ pergunta, imagens }), images: imagens.map((i) => i.base64) }], { tarefa: 'visao', numPredict: 900 })).content || '').trim();
    emit('imagem-vista', { texto: vista });
  }
  // peça para impressão 3D (27/11, ./peca-3d.js): o código reconhece o pedido (ou o ajuste da peça que acabou de sair)
  // e não pesquisa — o modelo escreve OpenSCAD, o app gera e mostra no visualizador
  if (!imagens.length && (peca3d.pedePeca3d(pergunta) || peca3d.ajusteDaPeca(pergunta, conversa))) {
    const entPeca = { precisaBuscar: false, produto: false, assuntos: [], pergunta };
    if (typeof deps.compilarPeca === 'function') {
      emit('nucleo-entendimento', { ...entPeca, modo: 'peca3d' });
      return peca3d.criarPeca3d({ pergunta, conversa, ent: entPeca, deps });
    }
    if (deps.semOpenscad) return { vista, texto: deps.semOpenscad, fontes: [], entendimento: entPeca, buscou: false, produto: false, assuntos: [], modo: 'peca3d', anosSemFonte: [] };
  }
  const perguntaComImagem = vista ? `${pergunta}\n\n[Imagem anexada pelo usuário — o que se vê nela: ${vista.slice(0, 1500)}]` : pergunta;
  const inicioDoEntendimento = Date.now();
  // conversa óbvia (29/10): "e aí, tudo bem?", "estou cansado", "o que você acha de…" — o código já sabe, e a
  // chamada do entendimento custava 2–3 s antes da primeira palavra. O JSON vazio passa pelas mesmas regras.
  const conversaObvia = !imagens.length && conversaPeloCodigo(pergunta);
  // o modelo de decisão (16/11), em paralelo com o entendimento
  const decisaoPrometida = !conversaObvia && !imagens.length ? decisaoDoDecisor(pergunta, { decidir: deps.decidir, modelo: deps.decisorDoNucleo, signal: deps.signal }) : null;
  const ent = conferirEntendimento(lerEntendimento(conversaObvia ? '{"precisa_buscar": false, "conversa": true}' : (await chamar([{ role: 'user', content: pedidoDeEntendimento({ pergunta: perguntaComImagem, conversa, hoje }) }], { tarefa: 'entendimento', json: true, numPredict: 300 })).content, pergunta, { comImagem: imagens.length > 0 }), { pergunta: perguntaComImagem, conversa });
  if (decisaoPrometida) {
    const { ent: decidido, mudou } = comDecisao(ent, await decisaoPrometida);
    if (mudou.length) {
      Object.assign(ent, decidido);
      emit('aviso', { texto: `o modelo de decisão (${deps.decisorDoNucleo}) mudou o caminho: ${mudou.join(', ')}` });
    }
  }
  // olhar a tela (27/10): pediu e não veio imagem — o AuGPT fotografa a tela inteira e refaz com ela
  if (ent.sobreATela && !imagens.length && typeof deps.capturarTela === 'function') {
    emit('ferramenta', { nome: 'olhar_tela', argumentos: { motivo: 'o pedido é sobre o que está na sua tela' }, risco: 'leitura' });
    const foto = await deps.capturarTela().catch(() => null);
    if (foto) return responder({ pergunta, conversa, modo, tamanho, deps: { ...deps, capturarTela: null }, hoje, imagens: [foto] });
  }
  // criar imagem (Fase 5): com o gerador instalado, o pedido não pesquisa — o Qwen escreve o prompt e o FLUX gera
  if (ent.criarImagem && typeof deps.gerarImagem === 'function') {
    emit('nucleo-entendimento', { ...ent, modo: 'imagem' });
    return criarImagem({ pergunta, conversa, imagens, vista, ent, deps });
  }
  // pediu para criar imagem sem o gerador: diz como ter, em vez de pesquisar e parecer que criou
  if (ent.criarImagem && deps.semGerador) {
    emit('nucleo-entendimento', { ...ent, modo: 'imagem' });
    return { vista, texto: deps.semGerador, fontes: [], entendimento: ent, buscou: false, produto: false, assuntos: [], modo: 'imagem', anosSemFonte: [] };
  }
  // o usuário pediu uma ação que o AuGPT executa (18/10: "você consegue ver como está a minha conexão?"
  // virou pesquisa e a resposta disse "não consigo medir") — quem executa é o app (deps.executarAcao)
  // a intenção que o código já reconheceu ("onde fica a capital da Bahia?" é mapa) vale quando o
  // modelo não escolhe ação: ele só completa os lugares (23/10)
  if (!ent.acao && !ent.criarImagem && deps.intencaoDoCodigo) ent.acao = deps.intencaoDoCodigo;
  let lidoPelasFerramentas = '';
  let cartoesDaFerramenta = '';
  // a leitura que o modelo só SUGERIU (19/11, "meu wi-fi está fraco, o problema é na minha casa?" → sugerir o raio-X):
  // é rápida e não muda nada — roda já, como a pesquisa na web, em vez de virar uma oferta no fim
  if (!ent.acao && LEITURAS_DO_APP.includes(ent.sugerir)) [ent.acao, ent.sugerir] = [ent.sugerir, ''];
  if (ent.acao && !ent.criarImagem && typeof deps.executarAcao === 'function') {
    emit('nucleo-entendimento', { ...ent, modo: 'acao' });
    // 19/11 (Davi: "o modelo deveria analisar os dados e apresentar da sua própria forma"): os utilitários de leitura só
    // trazem os dados; quem escreve a resposta é o modelo. O cartão (clima, mapa, calendário) fica acima do texto dele.
    if (LEITURAS_DO_APP.includes(ent.acao) || usaComoFerramenta(ent.acao, pergunta)) {
      const lida = await deps.executarAcao(ent.acao, { pergunta, ent, comoFerramenta: true }).catch(() => null);
      if (lida?.texto) {
        const { cartoes, resto } = separarCartoes(lida.texto);
        cartoesDaFerramenta = cartoes;
        lidoPelasFerramentas = `O AuGPT consultou agora (dados reais, de agora; só leitura, nada foi mudado):\n${resto.slice(0, 3500)}${ent.acao === 'compras' ? ofertasParaOModelo(cartoes) : ''}`;
        // pergunta direta sobre o dado ("vai chover amanhã?", "quanto espaço tenho?"): os dados respondem, sem web
        // ("como está o bitcoin hoje?" é leitura, não pergunta aberta — 19/11: pesquisou junto, 32 s, e o preço sumiu)
        // 24/11 (régua: "Quais as melhores táticas para vencer partidas de PUBG no PC?" leu o PC e a internet do Davi e
        // respondeu sem a web — "táticas" não era "pergunta aberta"): guia e produto continuam pesquisando com os dados juntos
        if ((!PERGUNTA_ABERTA.test(String(pergunta || '')) && !PEDE_GUIA.test(String(pergunta || '')) && (!ent.produto || ent.acao === 'compras')) || COMO_ESTA.test(String(pergunta || ''))) Object.assign(ent, { precisaBuscar: false, conversa: false, explicacao: false });
      }
    } else {
      const feita = await deps.executarAcao(ent.acao, { pergunta, ent });
      if (feita) return feita;
    }
  }
  // "só conversar" (28/10): nada de pesquisa — só quando o pedido diz "pesquise"; as ações (clima, lembrete) continuam
  if (modo === 'conversa' && !PEDE_PESQUISA.test(String(pergunta || ''))) Object.assign(ent, { precisaBuscar: false, atual: false, conversa: true });
  // automático (15/10): produto vai para a pesquisa profunda, o resto para a normal
  const modoUsado = MODOS[modo] ? modo : ent.produto ? 'profundo' : 'normal';
  emit('nucleo-entendimento', { ...ent, modo: modoUsado });
  // a pergunta depende do usuário (18/10, "meu computador"): o que o AuGPT já sabe dele vai junto
  // na conversa, não (28/10: "estou cansado" respondeu falando do Ryzen do usuário)
  // 25/11 (régua): "como saber se preciso ajustar o ângulo do sensor no meu mouse?" abriu com "Com base no seu hardware
  // (Ryzen 7 7800X3D, RTX 5070 Ti e Windows 10)" — o "meu" do mouse trazia a ficha do PC. A ficha (deps.sobreOUsuario é só
  // ela) vai quando a pergunta fala do computador, ou quando uma leitura do app já foi feita
  const doPc = PISTA_DO_PC.test(String(pergunta || '')) || (lidoPelasFerramentas && !LEITURAS_DE_FORA.includes(ent.acao));
  const sobreOUsuario = [(ent.sobreOUsuario || (lidoPelasFerramentas && !LEITURAS_DE_FORA.includes(ent.acao))) && doPc && !ent.conversa && typeof deps.sobreOUsuario === 'function' ? String((await deps.sobreOUsuario().catch(() => '')) || '').trim() : '', lidoPelasFerramentas].filter(Boolean).join('\n\n');
  // os links que o usuário colou (da pergunta original — a reescrita do entendimento pode perder o endereço)
  const linksDoUsuario = [...new Set(String(pergunta || '').match(/https?:\/\/[^\s'"<>)\]]+/g) || [])];
  etapa('entendimento', inicioDoEntendimento);
  const inicioDaPesquisa = Date.now();
  // recomendação (escolher, comparar, "é bom para…") ou informação sobre um produto (16/11)
  // "X é bom para Y?" (23/11): pesquisa de recomendação, resposta em veredito (avaliaUmProduto)
  const avaliado = ent.produto ? avaliaUmProduto(pergunta, ent.assuntos) : null;
  const recomenda = Boolean(ent.produto) && (Boolean(avaliado) || pedeRecomendacao(`${pergunta} ${ent.pergunta || ''}`, conversa));
  const fontes = ent.precisaBuscar || linksDoUsuario.length ? await pesquisar({ pergunta: ent.pergunta, modo: modoUsado, deps, hoje, produto: ent.produto, recomendacao: recomenda, avaliado, assuntos: ent.assuntos || [], conversa, imagemAnexada: vista, atual: ent.atual, sobreOUsuario, linksDoUsuario, buscasIniciais: ent.buscas || [], partes: ent.partes || [] }) : [];
  const notas = (fontes.notas || []).join('\n\n').slice(-4000);
  etapa('pesquisa', inicioDaPesquisa);
  const inicioDoMaterial = Date.now();
  const perfil = perfilDaPergunta(pergunta, ent, recomenda);
  let usadas = fontes.length ? await materialDaEscrita(ent.pergunta, fontes, { embed, emit, recomenda, perfil }) : [];
  if (recomenda) usadas = listasSoParaComprar(usadas);
  if (process.env.DEPURAR_MATERIAL) console.error(`[perfil] ${perfil}`);
  if (process.env.DEPURAR_MATERIAL) console.error(`[material] ${usadas.map((f) => `[${f.n}]${f.lista ? 'L' : ''}${ehLoja(f.url) ? 'A' : ''} ${dominio(f.url)}`).join(' · ')} · citados ${JSON.stringify((fontes.citadosNaComunidade || []).map((c) => c.fontes))}`);
  // 13/11, régua: o que foi lido e o que foi para o escritor — o ponto que falta na resposta estava no material?
  emit('nucleo-material', { lido: fontes.map((f) => `${f.titulo || ''}\n${f.resumo || ''}\n${(f.trechos || []).join('\n')}`).join('\n\n'), aberto: fontes.map((f) => (f.trechos || []).join('\n')).join('\n\n'), tipos: fontes.filter((f) => f.trechos?.length && !f.video && !f.imagem).map(classeDaFonte), tiposUsados: usadas.filter((f) => !f.video && !f.imagem).map(classeDaFonte), perfil, usado: usadas.map((f) => f.conteudo || '').join('\n\n') });
  etapa('material', inicioDoMaterial);
  if (deps.notasPorPagina === true && usadas.length && !ent.produto && !ent.conversa && !ehAnaliseDePreco(pergunta) && !pedeGrafico(pergunta) && !pedeVisual(pergunta)) {
    const inicioDasNotas = Date.now();
    usadas = await anotarPaginas(ent.pergunta || pergunta, usadas, { chamar, signal: deps.signal });
    etapa('notas', inicioDasNotas);
  }
  // a pauta (12/11): os pontos do material, para o escritor cobrir todos — não em produto (tem formato próprio), gráfico,
  // página interativa, análise de preço, conversa e explicação de memória
  const inicioDaPauta = Date.now();
  // nem em pergunta que muda com o tempo (12/11, régua: na eleição a pauta trouxe os pontos das matérias antigas de previsão
  // e a resposta falou do resultado como se a eleição ainda fosse acontecer)
  const comPauta = deps.pautaDaEscrita === true && usadas.length >= 2 && !ent.produto && !ent.conversa && !ent.atual && !ehAnaliseDePreco(pergunta) && !pedeGrafico(pergunta) && !pedeVisual(pergunta);
  const pauta = comPauta ? await pautaDaEscrita(ent.pergunta || pergunta, usadas, { chamar, signal: deps.signal }) : '';
  if (comPauta) etapa('pauta', inicioDaPauta);
  // o cruzamento (13/11): quantos sites confirmam cada ponto e onde divergem — precisa das notas por página
  // pergunta que muda com o tempo tem o seu: com a data de cada fonte (13/11, na eleição os pontos das matérias de antes
  // da votação viraram a resposta) — "cruzarNoticias"; o resto, "cruzarFontes"
  const comCruzamento = (ent.atual ? deps.cruzarNoticias === true : deps.cruzarFontes === true) && usadas.length >= 2 && !ent.produto && !ent.conversa && !ehAnaliseDePreco(pergunta) && !pedeGrafico(pergunta) && !pedeVisual(pergunta);
  const inicioDoCruzamento = Date.now();
  const cruzamento = comCruzamento ? await cruzarFontes(ent.pergunta || pergunta, usadas, { chamar, signal: deps.signal, noticia: Boolean(ent.atual) }) : '';
  if (comCruzamento) etapa('cruzamento', inicioDoCruzamento);
  // 16/10: sem o yt-dlp, "pesquise vídeos no youtube" saiu como "realizei uma pesquisa no YouTube" — não houve
  const semVideos = /\b(youtube|v[ií]deos?)\b/i.test(semVideoNoNome(pergunta)) && !(typeof deps.buscarNoYoutube === 'function');
  emit('redigindo', { fontes: usadas.length });
  const preferencias = typeof deps.preferencias === 'function' ? String((await Promise.resolve(deps.preferencias(ent.pergunta || pergunta)).catch(() => '')) || '') : '';
  const mensagens = [
    { role: 'system', content: `${sistemaDoEscritor({ hoje, comFontes: usadas.length > 0, produto: recomenda && !avaliado, tamanho: tamanhoNaMedida(pergunta, tamanho, { produto: ent.produto }), atual: ent.atual, sobreOUsuario, capacidadesNaEscrita: ent.conversa || ent.explicacao ? '' : capacidades.blocoParaEscrever(deps), preferencias, idioma: deps.idioma, conversa: ent.conversa === true && !usadas.length, explicacao: ent.explicacao === true && !usadas.length, enxuto: deps.escritorEnxuto === true, textoCorrido: deps.textoCorrido === true })}${PEDE_QUESTIONARIO.test(pergunta) ? INSTRUCAO_DE_QUESTIONARIO : ''}${usadas.some((f) => ehLoja(f.url)) ? REGRA_DE_ANUNCIO : ''}${usadas.some((f) => f.lista) ? REGRA_DE_LISTA : ''}${usadas.some((f) => f.tipoFonte) ? REGRA_DE_TIPO : ''}${fontes.linkNaoAbriu ? `\n- O link que o usuário mandou NÃO abriu (a loja bloqueia a leitura automática). Diga isso numa frase. Se as fontes trazem o mesmo anúncio, responda por elas; senão, peça o nome do produto em uma ou duas frases — sem exemplos inventados de produtos que poderia ser. Nunca deduza o que é o produto pelo número ou pelo endereço do link.` : ''}${semVideos ? '\n- O usuário pediu vídeos do YouTube, mas o AuGPT ainda não tem como ver vídeos (falta instalar o yt-dlp em Ajustes → Componentes). Diga isso numa frase no começo e NÃO diga que pesquisou, viu ou assistiu a vídeos: as fontes são páginas da web.' : ''}${fontes.length && !usadas.length ? '\n- As buscas NÃO acharam nenhuma página sobre o que foi perguntado (as que vieram falam de outra coisa e foram descartadas). Diga isso logo na primeira frase, como "Não encontrei nas buscas de agora…" — a falha é da busca: não afirme que a informação, os rumores ou as notícias não existem. Depois, se souber, diga o que se sabe de forma geral, deixando claro que não foi confirmado agora — sem inventar datas, preços nem números, e sem citar fontes.' : ''}${usadas.length ? `\n\n<fontes>\n${blocoDeFontes(usadas)}\n</fontes>` : ''}${notas ? `\n\n<anotacoes_do_pesquisador>\n${notas}\n</anotacoes_do_pesquisador>` : ''}${vista ? `\n\n<imagem_anexada>\nO usuário anexou ${imagens.length === 1 ? 'uma imagem (está junto da pergunta)' : `${imagens.length} imagens (estão junto da pergunta)`}. O que foi visto nela${imagens.length === 1 ? '' : 's'}:\n${vista}${imagens.some((i) => i.texto) ? `\n\nTexto lido por OCR:\n${imagens.filter((i) => i.texto).map((i) => i.texto.slice(0, 4000)).join('\n\n')}` : ''}\n</imagem_anexada>\nResponda sobre a imagem que o usuário mandou. O que vem dela você diz "na imagem", sem citação. O modelo exato de um produto só é certo se estiver escrito na imagem (no texto do OCR) ou se as fontes confirmarem pela aparência; senão, diga que é provável e qual parece ser.` : ''}` },
    // 30/10 (medido: ~5 s entre o fim da pesquisa e a 1ª palavra era o modelo lendo o material): das respostas
    // anteriores vai só o começo, sem a lista de fontes — o assunto da conversa fica, o texto inteiro não precisa
    ...conversa.slice(-6).map((m) => ({ role: m.role, content: m.role === 'assistant' ? comecoDaResposta(m.content) : semImagens(m.content).slice(0, 2000) })),
    // o lembrete do formato vai junto da pergunta, que é o que o modelo lê por último
    // (15/10: com o formato só no fim do prompt longo, depois das fontes, o mouse saiu sem cartões)
    { role: 'user', ...(imagens.some((i) => i.base64) ? { images: imagens.map((i) => i.base64) } : {}), content: deps.escritorEnxuto === true && recomenda && usadas.length ? `${pergunta}${blocoDosCriterios(fontes.criteriosDoUso, fontes.citadosNaComunidade?.length ? [] : fontes.recomendadosPelaComunidade)}${blocoDaComunidade(fontes.citadosNaComunidade)}` /* 07/12 (Davi): sem o formato fixo de produto — a ordem dos citados pela comunidade continua */ : avaliado && usadas.length ? `${pergunta}${formatoDoVeredito(avaliado)}${blocoDosCriterios(fontes.criteriosDoUso)}` : recomenda && usadas.length ? `${pergunta}\n\n(Responda no formato de pedido de produto: a resposta direta, "### 🎯 O que importa para este uso", um bloco "#### N. Marca Modelo" por opção — o parágrafo do porquê ligado ao que importa, **Preço:**, **Atenção:** e **Na comunidade:** citando a fonte —, a comparação das duas primeiras ("qual eu escolheria"), a ressalva e as perguntas para acertar na escolha.${opcoesPedidas(pergunta) ? ` O usuário pediu ${opcoesPedidas(pergunta)} opções: escreva ${opcoesPedidas(pergunta)} blocos "#### N.", um por opção — não troque os blocos por tabela ou lista.` : ""} Se as fontes não trazem modelos para indicar, responda normalmente, sem comentar este formato.)${blocoDosCriterios(fontes.criteriosDoUso, fontes.citadosNaComunidade?.length ? [] : fontes.recomendadosPelaComunidade)}${blocoDaComunidade(fontes.citadosNaComunidade)}` : ehAnaliseDePreco(pergunta) && usadas.length && !pedeGrafico(pergunta) ? `${pergunta}\n\n(Responda como uma análise, em texto — não como lista de produtos para comprar: 1) a linha do tempo do preço, do lançamento até hoje, com a data e a fonte de cada preço; 2) a média ou a faixa mais comum; 3) se pedirem, a estimativa — uma faixa, dizendo que é estimativa e por quê. Use só preços do modelo exato perguntado: versões vizinhas (sem o "Ti", "Super", outra memória) não valem — se uma fonte for de outro modelo, deixe de fora.)` : pedeGrafico(pergunta) ? `${pergunta}\n\n(Monte o gráfico pedido num bloco \`\`\`chart com os números que você coletou — "type" de acordo com o pedido; o que for estimativa sua, marque em "estimated".)${deps.escritorEnxuto === true ? INSTRUCAO_DE_GRAFICO : ''}` : pedeVisual(pergunta) ? `${pergunta}\n\n(Escreva a página inteira — HTML, CSS e JavaScript juntos, sem nada da internet — num bloco que começa com \`\`\`visual: ele roda aqui no chat.)${deps.escritorEnxuto === true ? INSTRUCAO_DE_VISUAL : ''}` : pauta || cruzamento ? [pergunta, pauta, cruzamento].filter(Boolean).join('\n\n') : pergunta },
  ];
  const limparEscrita = (t) =>
    semParagrafosDeAnuncio(semImagens(t))
      // marcação dos blocos internos citada como fonte (26/10, no app: "[preferencias_do_usuario]")
      .replace(/\s*\[(imagem_anexada|imagem anexada|preferencias_do_usuario|sobre_o_usuario|anotacoes_do_pesquisador|fontes|capacidades)\]/gi, '')
      // título dentro de negrito (17/10, Llama 3.2 3B: "**#### 1. HyperX…**") não vira cartão nem título
      .replace(/^\s*\*\*\s*(#{2,4} [^*\n]+?)\s*\*\*\s*$/gm, '$1')
      // "[1, 2, 15]" (19/11, GPT-OSS 20B): vira "[1][2][15]" — a tela e a conferência entendem; antes o "15" ganhava ⚠
      // (fora dos blocos de código: "let a=[1,2]" fica como está)
      .split(/(```[\s\S]*?```|`[^`\n]*`)/)
      .map((parte, i) => (i % 2 ? parte : parte.replace(/\[(\d{1,2}(?:\s*,\s*\d{1,2})+)\]/g, (_, lista) => lista.split(/\s*,\s*/).map((n) => `[${n}]`).join(''))))
      .join('');
  const inicioDaEscrita = Date.now();
  // o cartão do utilitário aparece já, antes do texto do modelo (19/11)
  if (cartoesDaFerramenta) emit('resposta-token', { pedaco: `${cartoesDaFerramenta}\n\n` });
  let escrito = limparEscrita(await escrever(mensagens, (pedaco) => emit('resposta-token', { pedaco })));
  etapa('escrita', inicioDaEscrita);
  const inicioDaConferencia = Date.now();
  if (pedeVisual(pergunta)) escrito = comoVisual(escrito);
  // os campos do produto (14/11): "Na comunidade" só com fonte de comunidade; preço só com fonte
  if (ent.produto && fontes.length) {
    const campos = conferirCamposDoProduto(escrito, fontes);
    if (campos.semComunidade || campos.semFonteDePreco) {
      escrito = campos.texto;
      emit('aviso', { texto: `conferência do produto: ${campos.semComunidade} "Na comunidade" sem fonte de comunidade (saiu) · ${campos.semFonteDePreco} preço sem fonte` });
    }
  }
  // a comunidade primeiro (16/11): os cartões dos produtos que quem usa cita vêm antes, renumerados
  if (recomenda && fontes.recomendadosPelaComunidade?.length) escrito = comunidadePrimeiro(escrito, fontes.recomendadosPelaComunidade);
  // o descarte pelo código (14/11): opção que elogia o que os critérios mandam evitar sai
  if (recomenda && fontes.sinaisDeEvitar?.length) {
    const semContra = semOpcoesContraOsCriterios(escrito, fontes.sinaisDeEvitar, { minimo: Number(opcoesPedidas(pergunta)) || 0 });
    if (semContra.marcadas?.length) {
      escrito = semContra.texto;
      emit('aviso', { texto: `marcadas por irem contra o que importa (o pedido quer ${opcoesPedidas(pergunta)} opções): ${semContra.marcadas.join(' · ')}` });
    }
    if (semContra.tiradas.length) {
      escrito = semContra.texto;
      emit('aviso', { texto: `saíram da resposta por irem contra o que importa (${fontes.sinaisDeEvitar.slice(0, 3).join(', ')}): ${semContra.tiradas.join(' · ')}` });
    }
  }
  // o que a conferência aceita: o que foi lido, a pergunta, a conversa e o que se sabe do usuário
  // o endereço também (25/11, régua: "AbcTester [1], MouseTestPro [7], TestYourMouse [8]" saiu como sem fonte — o nome do
  // site estava só no link, abctester.net; o palavrasDoMaterial separa "abctester" do domínio)
  const material = fontes.length ? `${fontes.map((f) => `${f.titulo} ${f.resumo} ${f.trechos.join(' ')} ${String(f.url || '').replace(/[./-]/g, ' ')}`).join(' ')} ${notas} ${vista}` : '';
  const extraDaConferencia = `${pergunta} ${ent.pergunta} ${conversa.map((m) => m.content).join(' ')} ${hoje} ${sobreOUsuario}`;
  let reescrita = null;
  // reescreve só pergunta que muda com o tempo: ali o que o modelo "sabe" envelheceu e o inventado
  // engana (18/10, eleição). No resto (fotossíntese: "ATP", "ciclo de Calvin") o saber do modelo vale,
  // e o que faltar nas fontes só ganha ⚠ nos números
  if (fontes.length && ent.atual && !deps.signal?.aborted) {
    const antes = conferirFatos(escrito, { material, extra: extraDaConferencia });
    if (precisaReescrever(antes)) {
      const semFonte = [...antes.nomes, ...antes.numeros];
      emit('aviso', { texto: `conferência: ${semFonte.length} dado(s) da resposta não aparecem nas fontes (${semFonte.slice(0, 8).join(', ')}) — reescrevendo sem eles` });
      emit('resposta-reinicia', { motivo: `conferindo os fatos: ${semFonte.length} dados não aparecem nas fontes — reescrevendo sem eles` });
      const nova = limparEscrita(
        await escrever(
          [...mensagens, { role: 'assistant', content: escrito }, { role: 'user', content: `Conferi sua resposta com as fontes: estes dados não aparecem em nenhuma delas: ${semFonte.slice(0, 20).join(', ')}. Reescreva a resposta inteira sem afirmar o que as fontes não trazem (se um deles for essencial, diga que as fontes não confirmam). Mantenha o resto, o formato e as citações [n]. Escreva só a nova resposta.` }],
          (pedaco) => emit('resposta-token', { pedaco })
        )
      );
      const depois = conferirFatos(nova, { material, extra: extraDaConferencia });
      const melhorou = nova.trim().length >= escrito.trim().length * 0.4 && depois.numeros.length + depois.nomes.length < semFonte.length;
      reescrita = { antes: semFonte.length, ficou: melhorou ? 'nova' : 'original' };
      if (melhorou) escrito = nova;
      else emit('resposta-reinicia', { motivo: 'a reescrita não ficou melhor — mantendo a primeira versão' });
    }
  }
  // conferir as afirmações (27/10; 25/11 ligada por padrão e só no trecho — contradicoesComAsFontes): o que as fontes
  // contradizem e o específico que nenhuma sustenta ("versão Bluetooth" de um fone só com fio) é trocado ou sai
  let afirmacoes = null;
  if (usadas.length && deps.conferirAfirmacoes !== false && !ent.conversa && !deps.signal?.aborted) {
    const achadas = await contradicoesComAsFontes(escrito, usadas, chamar, { hoje, material, extra: extraDaConferencia, metodo: deps.conferirMetodo === true });
    afirmacoes = { contradicoes: achadas.filter((c) => c.problema === 'contradiz').length, semFonte: achadas.filter((c) => c.problema === 'sem_fonte').length, metodo: achadas.filter((c) => c.problema === 'metodo').length, ficou: 'original' };
    if (achadas.length) {
      escrito = corrigirAfirmacoes(escrito, achadas);
      afirmacoes.ficou = 'corrigida';
      const um = (c) => `${{ contradiz: 'contradiz', sem_fonte: 'sem fonte', metodo: 'método' }[c.problema]}: "${c.trecho.slice(0, 80)}" → ${c.troca ? `"${c.troca.slice(0, 80)}"` : 'saiu'}`;
      emit('aviso', { texto: `conferência das afirmações: ${achadas.length} corrigida(s) — ${achadas.map(um).join(' · ')}` });
    }
  }
  // só ficam na lista as fontes que a resposta citou (ou todas as usadas, se ela não citou nenhuma)
  const citadas = new Set([...String(escrito).matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  // 23/10: sem citação, a lista trazia todas as lidas (a capital da França listou "Encarceramento nos Estados Unidos")
  const lista = usadas.filter((f) => citadas.has(f.n)).map(({ n, url, titulo, video, trechos }) => ({ n, url, titulo, ...(video ? { video: true, lido: trechos.length > 0 } : {}) }));
  // gráficos (18/10): validados e, com fontes, só com números que estão nelas; saem do texto
  // enquanto as conferências mexem nele (o ⚠ e o corte das citações quebrariam o JSON)
  // com fontes, o que a conferência aceita no gráfico: o lido, a pergunta e a conversa (os "dados acima")
  const materialDoGrafico = fontes.length ? `${material} ${extraDaConferencia}` : '';
  const pedido = pedeGrafico(pergunta);
  let graf = separarGraficos(escrito, { material: materialDoGrafico, pedido });
  if (graf.descartados.length) emit('aviso', { texto: `gráfico descartado: ${graf.descartados.join('; ')}` });
  // pediu gráfico e não veio nenhum válido: o código monta com a tabela ou a lista da resposta — ou,
  // em "monte um gráfico com os dados acima", com a da resposta anterior
  let notaDoGrafico = '';
  if (pedido && !graf.validos) {
    const montado = graficoDoTexto(graf.texto);
    const anterior = !montado && [...conversa].reverse().find((m) => m.role === 'assistant' && graficoDoTexto(m.content));
    let comGrafico = null;
    if (montado) {
      const linhas = graf.texto.split('\n');
      linhas.splice(montado.depoisDaLinha + 1, 0, '', montado.bloco, '');
      comGrafico = linhas.join('\n');
    } else if (anterior) {
      comGrafico = `${graf.texto.trim()}\n\nGráfico com os dados da resposta anterior:\n\n${graficoDoTexto(anterior.content).bloco}`;
    }
    if (comGrafico) {
      const novo = separarGraficos(recolocarGraficos(comGrafico, graf.graficos), { material: materialDoGrafico, pedido });
      if (novo.validos) {
        graf = novo;
        emit('aviso', { texto: `gráfico montado pelo código com a tabela/lista da ${montado ? 'resposta' : 'resposta anterior'}` });
      }
    }
    if (!graf.validos) notaDoGrafico = '\n\n*O gráfico pedido não foi montado: a resposta não trouxe números para ele.*';
  }
  // pedido com muitos pontos estimados: o gráfico fica, e a resposta diz quanto é estimativa
  if (pedido && graf.estimativas && graf.estimativas >= graf.pontos / 3) {
    notaDoGrafico += `\n\n*No gráfico, ${graf.estimativas} de ${graf.pontos} valores são estimativas (não aparecem nas fontes lidas): estão tracejados, vazados ou hachurados — passe o mouse para ver.*`;
  }
  escrito = questionarioNaResposta(`${graf.texto}${notaDoGrafico}`, pergunta);
  // com pesquisa, os anos citados são conferidos contra tudo que foi lido (trechos, resumos e anotações)
  const conferido = fontes.length ? conferirAnos(String(escrito || '').trim(), { material, pergunta, hoje }) : { texto: String(escrito || '').trim(), faltam: [] };
  if (conferido.faltam.length) emit('aviso', { texto: `conferência: ano(s) sem fonte na resposta: ${conferido.faltam.join(', ')}` });
  if (fontes.length) {
    // o preço que o próprio AuGPT mostrou antes na conversa (o cartão de compras) vale (2/11: "Tirei R$ 8.886")
    const r = conferirResposta(conferido.texto, { numeros: usadas.map((f) => f.n), material: `${material} ${extraDaConferencia}`, produto: ent.produto });
    conferido.texto = r.texto;
    if (r.removidos.length) emit('aviso', { texto: `conferência: opções sem fonte: ${r.removidos.join(', ')}` });
    if (r.precosSemFonte.length) emit('aviso', { texto: `conferência: preços sem fonte: ${r.precosSemFonte.join(', ')}` });
    // os outros números (os anos e preços já foram) — o que sobrou sem fonte ganha ⚠
    const fatos = conferirFatos(conferido.texto, { material, extra: extraDaConferencia, semNumeros: QUESTAO_DE_EXATAS(String(pergunta || '')) });
    conferido.texto = fatos.numeros.length ? `${fatos.texto}\n\n*⚠ ${fatos.numeros.length === 1 ? 'Este número não aparece' : 'Estes números não aparecem'} nas fontes lidas: ${fatos.numeros.join(', ')}. Vale conferir.*` : fatos.texto;
    conferido.fatosSemFonte = [...fatos.nomes, ...fatos.numeros];
    if (reescrita) conferido.reescrita = { ...reescrita, depois: conferido.fatosSemFonte.length };
    if (afirmacoes) conferido.afirmacoes = afirmacoes;
  }
  if (semVideos) emit('aviso', { texto: 'Para o AuGPT ver vídeos do YouTube, instale o yt-dlp em Ajustes → Componentes.' });
  // identificação só pela aparência: a resposta avisa, pelo código (16/10: a foto de um EPOS H6PRO
  // virou "o fone na imagem é o EPOS H3 Pro Hybrid", um irmão quase igual, dito como certo)
  // A certeza que o modelo declara não vale (ele disse "certo" para o modelo errado): produto
  // reconhecido por foto leva o aviso, a menos que o OCR leia o nome dele na imagem.
  const identificacao = (/^.*identifica[çc][ãa]o:.*$/im.exec(vista) || [''])[0];
  const ocrConfirma = imagens.some((i) => i.texto && (ent.assuntos || []).some((a) => tituloCita(i.texto, a)));
  // print de tela, janela, documento (16/11, revisão: o aviso saiu num print da interface do AuGPT): não é foto de produto
  const ehPrint = imagens.some((i) => String(i.texto || '').replace(/\s+/g, ' ').trim().length > 160) || /\b(print|captura de tela|screenshot|interface|janela|tela d[eo]|documento|planilha|p[áa]gina da web|site)\b/i.test(String(vista || '').slice(0, 800));
  const pelaAparencia = imagens.length > 0 && !ocrConfirma && !ehPrint && (ent.produto || /prov[áa]vel|provavelmente|n[ãa]o d[áa] para saber|n[ãa]o identificado/i.test(identificacao));
  // a oferta da ação que ajudaria (uma só; não repete a que a resposta anterior já fez)
  const oferta = ent.sugerir && capacidades.ofertaDe(ent.sugerir, deps.idioma);
  const jaOfereceu = oferta && conversa.slice(-4).some((m) => m.role === 'assistant' && String(m.content || '').includes(oferta.slice(0, 40)));
  if (oferta && !jaOfereceu) conferido.texto = `${conferido.texto.trim()}\n\n${oferta}`;
  // 5/11: a explicação de memória termina oferecendo a pesquisa — o "sim" a dispara (capacidades.aceitouOferta)
  if (ent.explicacao && !usadas.length && !oferta) {
    const assunto = String(ent.pergunta || pergunta).replace(/[?!.\s]+$/, '').replace(/^(e|mas|me)\s+/i, '').trim();
    conferido.texto = `${conferido.texto.trim()}\n\n${capacidades.ofertaDePesquisa(assunto.charAt(0).toLowerCase() + assunto.slice(1), deps.idioma)}`;
  }
  const comGraficos = recolocarGraficos(conferido.texto, graf.graficos);
  const avisoDaFoto = deps.idioma === 'en' ? '*From the photo, the model was recognized by its looks: its name is not written in the image, so it may be a similar one from the same line.*' : '*Pela foto, o modelo foi reconhecido pela aparência — o nome dele não está escrito na imagem, então pode ser outro parecido da mesma linha.*';
  const comFoto = pelaAparencia ? `${avisoDaFoto}\n\n${comGraficos}` : comGraficos;
  // direito, saúde e dinheiro (30/10, análise do novato): o modelo pode errar (a questão da OAB) e o erro custa caro
  const cautela = avisoDeCautela(pergunta, deps.idioma);
  const comCautela = cautela ? `${comFoto}\n\n*${cautela}*` : comFoto;
  // o cartão do utilitário (clima, mapa, calendário) fica acima do texto do modelo (19/11)
  const texto = cartoesDaFerramenta ? `${cartoesDaFerramenta}\n\n${comCautela}` : comCautela;
  etapa('conferencia', inicioDaConferencia);
  return { vista, texto, fontes: lista, entendimento: ent, buscou: fontes.length > 0, produto: ent.produto, avaliado, assuntos: ent.assuntos || [], modo: modoUsado, anosSemFonte: conferido.faltam, fatosSemFonte: conferido.fatosSemFonte || [], reescrita: conferido.reescrita || null, afirmacoes: conferido.afirmacoes || null };
}

module.exports = { listasSoParaComprar, semVideoNoNome, ofertasParaOModelo, medirDeps, REGRA_DE_TIPO, perfilDaPergunta, classeDaFonte, PESOS_DO_PERFIL, avaliaUmProduto, formatoDoVeredito, listasSoParaComprar, blocoDeFontes, mesmoModelo, pareceModelo, blocoDeFontes, buscaPeloLink, LEITURAS_DO_APP, separarCartoes, questionarioNaResposta, PEDE_QUIZ, PEDE_QUESTIONARIO, INSTRUCAO_DE_QUESTIONARIO, pedeRecomendacao, comAjustesDeImagem, citadosNaComunidade, blocoDaComunidade, comunidadePrimeiro, consultaCurta, comDecisao, decisaoDoDecisor, PERGUNTAS_DO_DECISOR, modelosCitados, conferirCamposDoProduto, semOpcoesContraOsCriterios, blocoDosCriterios, cruzarFontes, pautaDaEscrita, anotarPaginas, usaComoFerramenta, PISTA_DO_USUARIO, acaoValida, opcoesPedidas, avisoDeCautela, questaoDeProva: (t) => QUESTAO_DE_PROVA(String(t || "")), contradicoesComAsFontes, corrigirAfirmacoes, pedeATela, soCumprimento, soSobreAImagem, tamanhoNaMedida, comCredibilidade, listaParaOModelo, pedeVisual, comoVisual, conferirFatos, precisaReescrever, assuntoConcreto, regrasDoModo, conferirEntendimento, semImagens, blocoDeFontes, temPistaDeProduto, conferirResposta, listaDeBuscas, MODOS, podeFicarSemBusca, pedeImagem, lerPrompt, lerRevisao, pedidoDeVisao, responder, pesquisar, materialDaEscrita, semFontesForaDoAssunto, padraoDoProduto, conferirAnos, pedidoDeEntendimento, lerEntendimento, sistemaDoPesquisador, sistemaDoEscritor, FERRAMENTAS, FERRAMENTAS_DO_YOUTUBE, RODADAS };
