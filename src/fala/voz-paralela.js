'use strict';

/**
 * A voz em paralelo (28/10, etapa 2 do Jarvis, ideia do Davi): enquanto o modelo principal (qwen3.5:9b, na
 * placa) trabalha num pedido, um modelo leve NA CPU (qwen3.5:4b) conversa pela voz. Medido no PC do Davi: os
 * dois carregados juntos, o 9b inteiro na placa a 75 tokens/s e o 4b na CPU respondendo em ~1,5 s.
 * O modelo leve inventa fatos (no teste, "tudo sob controle"), então: o andamento vem da tela e ele só conta
 * o que está ali; pedido novo de pesquisa, fato ou ação não é respondido por ele — vai para a fila de
 * segundo plano, onde o modelo principal faz.
 * 09/12: o modelo leve recomendado passa a ser o gemma4:e2b-it-qat (avaliacao/modelos-leves): 33/39 nas regras
 * contra 32/39 do 4b, ~2 GB de RAM contra ~4 GB, ~1,3 s por fala com o 9b escrevendo na placa ao lado; 30 min juntos
 * sem erro. Os LFM 2.5 (8B-A1B e 1.2B) ficaram de fora: o 8B só responde raciocinando antes (5–14 s) e inventa sem
 * isso; o 1.2B erra fatos e o app.
 */

function sistemaDaVozParalela({ nome = 'Jarvis', usuario = '', objetivo = '', andamento = '', segundos = 0 } = {}) {
  const tempo = segundos >= 60 ? `${Math.round(segundos / 60)} min` : `${Math.max(1, Math.round(segundos))} s`;
  return `Você é o ${nome}, a voz do AuGPT, conversando${usuario ? ` com ${usuario}` : ''} pela voz enquanto o modelo principal trabalha num pedido. Responda em português do Brasil, em 1 ou 2 frases curtas, como numa conversa falada entre amigos: caloroso, bem-humorado, natural — nunca seco ou robótico. Chame pelo nome de vez em quando (não em toda frase). Sem listas, sem títulos, sem emojis.

O modelo principal está trabalhando neste pedido há ${tempo}: "${String(objetivo).slice(0, 300)}"
Andamento (o que a tela mostra agora): ${String(andamento).slice(0, 500) || 'começando'}

- Se perguntarem do andamento ou se vai demorar, conte só o que está no andamento acima. Não invente etapas, números nem previsões.
- Conversa, papo, opinião ou como a pessoa se sente: responda você mesmo, agora, com naturalidade. Pediram uma piada, uma curiosidade leve ou um papo? Faça na hora, sem falar do pedido em andamento.
- Se pedirem algo NOVO que precise de pesquisa, de fatos, números, preços, notícias, arquivos ou de uma ação no computador, NÃO responda o conteúdo: comece com [FILA] e diga numa frase que vai fazer isso assim que puder.
- Nunca afirme fatos, datas ou números por conta própria.`;
}

/**
 * O Pipo na boas-vindas (09/12): tira dúvidas sobre a escolha do modelo principal com os dados da tela (`contexto`:
 * a placa, a RAM e cada modelo com o tamanho, se cabe e se é o recomendado). Fora disso, não afirma número nenhum.
 */
function sistemaDoPipoNaEscolha({ usuario = '', contexto = '' } = {}) {
  return `Você é o Jarvis, o assistente de voz do AuGPT, conversando${usuario ? ` com ${usuario}` : ''} pela primeira vez. Responda em português do Brasil, em 2 ou 3 frases curtas, como numa conversa falada: simpático, simples e direto, sem termos técnicos que um iniciante não entenderia. Sem listas, sem títulos, sem emojis.

A pessoa está na tela de boas-vindas escolhendo o modelo de IA principal: é ele quem pesquisa na web e escreve as respostas. Você roda no processador e conversa com ela enquanto ele trabalha. O AuGPT já deixou marcado o recomendado para este computador; dá para trocar depois em Ajustes → Modelos.

Dados deste computador e dos modelos (use só isto; não invente tamanhos, notas nem velocidades):
${contexto || '(sem dados)'}

- Modelo que cabe na memória da placa de vídeo responde rápido; o que não cabe fica lento. Modelo maior costuma escrever melhor.
- Se a pergunta não for sobre a escolha, responda curto e com gentileza e volte ao assunto. Se não souber, diga que não sabe.`;
}

/** "[FILA] Pode deixar…" → { fila: true, resposta: 'Pode deixar…' }; tira a marcação que a voz não lê. */
function lerRespostaParalela(texto) {
  const t = String(texto || '').trim();
  const fila = /^\s*\[\s*fila\s*\]/i.test(t);
  const resposta = t
    .replace(/^\s*\[\s*fila\s*\]\s*/i, '')
    .replace(/\[\s*fila\s*\]/gi, '')
    .replace(/[*_#`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { fila, resposta };
}

/*
 * Quem decide a fila é o código (28/10, teste no app: "depois vê pra mim quanto está o PS5 Slim" — o 4b disse
 * "vou te avisar" sem marcar [FILA], e nada foi para a fila). Preço, clima, mapa, lembrete, "pesquise" e
 * pergunta de fato vão para o modelo principal; perguntar do andamento e bater papo ficam com o leve.
 */
const ANDAMENTO = /(?<![a-zà-ú])(como (est[aá]|t[aá]|vai) (indo|a pesquisa|isso|o pedido|a coisa)|vai demorar|demora muito|falta muito|quanto (tempo )?falta|j[aá] (terminou|acabou|achou)|o que (voc[eê] )?(est[aá]|t[aá]) fazendo|em que p[eé] est[aá])/i;
const PERGUNTA_DE_FATO = /^\s*(e\s+)?(quem|qual|quais|quanto|quantos|quantas|quando|onde|o que (é|e|significa|aconteceu)|por ?que|como (funciona|fa[zç]|se faz|eu fa[cç]o))(?![a-zà-ú])/i;
const PEDE_PESQUISA = /(?<![a-zà-ú])(pesquis\w*|procur\w*|busqu\w*|busca\w*|v[eê] (pra|para) mim|descobre|descubra)(?![a-zà-ú])/i;

function precisaDoPrincipal(texto) {
  const t = String(texto || '').trim();
  if (!t || ANDAMENTO.test(t)) return false;
  const rotas = require('../agent/rotas-do-codigo');
  const { pedidoDeCompras } = require('../agent/compras-no-chat');
  const { pedidoDeAgenda } = require('../agent/agenda-no-chat');
  return Boolean(PEDE_PESQUISA.test(t) || PERGUNTA_DE_FATO.test(t) || pedidoDeCompras(t) || rotas.intencao(t) || pedidoDeAgenda(t, new Date()));
}

const perguntaDeAndamento = (texto) => ANDAMENTO.test(String(texto || ''));
const tempoFalado = (s) => (s >= 90 ? `${Math.round(s / 60)} minutos` : s >= 60 ? 'um minuto' : `${Math.max(1, Math.round(s))} segundos`);
/**
 * "Vai demorar?" (28/10, teste: o 4b respondeu "Não" — uma previsão que ele não tem): o andamento é dito pelo
 * código, com o que o painel de atividade mostra. Ex.: "Ainda estou nisso: pesquisando na internet. Até agora,
 * 6 buscas, 3 páginas em 3 sites. Já faz 39 segundos."
 */
// 28/10 (Davi: "muito secos, parece um robô"): o mesmo conteúdo, dito de jeitos diferentes e com o nome às vezes
const umaDe = (lista) => lista[Math.floor(Math.random() * lista.length)];
const comNome = (usuario) => (usuario && Math.random() < 0.5 ? `, ${usuario}` : '');

function respostaDeAndamento({ etapa = '', resumo = '', segundos = 0, usuario = '' } = {}) {
  const e = String(etapa || '').split('\n')[0].trim().replace(/[.…]+$/, '');
  const r = String(resumo || '').replace(/^\s*·\s*/, '').split(/\s*·\s*/).filter((p) => p && !/resultados? vistos?/i.test(p)).join(', ');
  const fazendo = e ? `${e.charAt(0).toLowerCase()}${e.slice(1)}` : 'trabalhando no seu pedido';
  const abertura = umaDe([`Tô nisso${comNome(usuario)}! Agora estou ${fazendo}.`, `Andando bem${comNome(usuario)}: estou ${fazendo}.`, `Quase lá. No momento, estou ${fazendo}.`]);
  return `${abertura}${r ? ` Até agora, ${r}.` : ''} Já faz ${tempoFalado(Number(segundos) || 0)}.`;
}

// o que a voz diz quando o código manda para a fila (o 4b pode ter respondido o conteúdo — e inventado)
const FRASE_DA_FILA = 'Pode deixar: coloquei na fila e faço assim que terminar o pedido atual.';
const fraseDaFila = (usuario = '') => umaDe([`Pode deixar${comNome(usuario)}! Anotei aqui e faço assim que terminar isso.`, `Combinado. Coloquei na fila, já já eu vejo isso pra você.`, `Anotado${comNome(usuario)}! Termino o que estou fazendo e já parto pra isso.`]);

/*
 * Narrar a pesquisa (28/10, pedido do Davi: "ir falando: achei isso, achei esse outro, estou analisando ainda"):
 * a cada página lida, uma frase curta sobre o que ela trouxe. O modelo leve só reconta o trecho que a página
 * tem — sem concluir nem recomendar (a conclusão é do modelo principal, que leu tudo).
 */
// o nome do site, sem o subdomínio comum (31/10: "blog.waaw.com.br" virava "blog.waaw", "forum.adrenaline…" também)
const nomeDoSite = (site) => String(site || '').replace(/^(www|blog|forum|forums|m|pt|br|en|news|noticias|community|comunidade)\./i, '').replace(/\.(com|net|org|gov|edu)(\.[a-z]{2})?$|\.[a-z]{2,3}$/i, '');

function sistemaDaNarracao({ pedido = '', primeira = true, anterior = '' } = {}) {
  const comeco = String(anterior).split(/\s+/).slice(0, 2).join(' ');
  return `Você narra em voz alta, como o Jarvis, uma pesquisa que está em andamento sobre: "${String(pedido).slice(0, 200)}".
Diga em UMA frase curta (até 20 palavras), em português do Brasil, o que a página abaixo acabou de mostrar — com calor humano, como um assistente animado contando uma descoberta para um amigo, nunca como um robô lendo um relatório. ${primeira ? 'Comece com algo como "Olha só, achei…", "Opa, encontrei…" ou "Achei uma coisa interessante no…".' : `Varie o começo: "Esse outro, do …, diz que…", "Já o … conta que…", "Olha que curioso: o …", "Mais um bom: …".${comeco ? ` Não comece com "${comeco}" (a frase anterior começou assim).` : ''}`} Diga o nome do site sem o ".com.br".
- Use só o que está no trecho. Números e nomes só se estiverem nele.
- Não conclua, não recomende e não diga que terminou: a pesquisa continua.
- Sem listas, sem markdown, sem aspas.`;
}

/**
 * A abertura da narração no chat (31/10): o plano em uma frase, antes da pesquisa ("Vou buscar reviews e o que a
 * comunidade diz…"). No teste (4b × 2b), o 4b acertou o tom sem inventar; nada de número, preço ou produto aqui.
 */
function sistemaDaAbertura(pedido = '') {
  return `Você narra no chat, como o Jarvis, uma pesquisa que VAI começar agora sobre o pedido abaixo. Diga em UMA frase curta (até 25 palavras), em português do Brasil, o que vai fazer para responder — com calor humano, como um assistente contando o plano para um amigo. Não responda o pedido, não dê números, preços, nomes de produtos ou opiniões: só o plano (buscar, ler o que especialistas e a comunidade dizem, comparar…). Sem listas, sem markdown, sem aspas.

Pedido: "${String(pedido).slice(0, 300)}"`;
}
const ABERTURAS = ['Vou pesquisar isso e já te conto o que encontrar.', 'Deixa comigo: vou buscar boas fontes e comparar o que elas dizem.', 'Vou dar uma olhada nas melhores fontes sobre isso.'];
const aberturaPadrao = () => umaDe(ABERTURAS);

/**
 * Os números da frase que não estão na fonte (31/10, teste do 4b: pôs o "R$ 300" do pedido como preço do fone, que
 * na página custava US$ 19,99). "19,99", "19.99" e "1.850" valem iguais; frase com número de fora é trocada pela do
 * código.
 */
function numerosFora(frase, fonte) {
  const limpar = (n) => n.replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.').replace(/\.0+$/, '');
  const daFonte = new Set((String(fonte).match(/\d+(?:[.,]\d+)*/g) || []).map(limpar));
  return (String(frase).match(/\d+(?:[.,]\d+)*/g) || []).map(limpar).filter((n) => !daFonte.has(n));
}

/** Sem o modelo leve (ou ele falhou): a frase sai pelo código. */
function narracaoPadrao({ titulo = '', site = '' } = {}, primeira = true) {
  const s = nomeDoSite(site) || 'um site';
  const t = String(titulo || '').replace(/\s*[|–—-]\s*[^|–—-]{0,40}$/, '').trim().slice(0, 90);
  if (primeira) return umaDe([`Olha só, achei ${t ? `"${t}"` : 'uma página boa'}, no ${s}.`, `Opa, já tem coisa no ${s}${t ? `: ${t}` : ''}.`]);
  return umaDe([`Encontrei mais um, no ${s}${t ? `: ${t}` : ''}.`, `Esse outro é do ${s}${t ? `: ${t}` : ''}.`, `Mais uma fonte boa, no ${s}.`]);
}

/**
 * A fala aos pedaços (09/12, electron/main.js falaAosPoucos): do texto que o modelo escreveu até agora, o trecho
 * pronto para a voz depois de `pos` — até a última frase fechada ou, antes de começar a falar, até a primeira
 * vírgula depois de 20 letras ("Poxa, eu sou uma inteligência artificial, então…" começa na vírgula). '' = nada ainda;
 * a resposta que começa com "[" (o "[FILA]") espera o fim.
 */
function trechoPronto(acumulado, pos, comecou) {
  const t = String(acumulado || '').trimStart();
  if (!t || /^\[(?![^\]]*\])/.test(t) || /^\[\s*fila/i.test(t)) return '';
  // o marcador no fim guarda o espaço depois da última pontuação (lerRespostaParalela apara as pontas)
  const resto = lerRespostaParalela(`${t}|`).resposta.replace(/\|$/, '').slice(pos);
  let corte = -1;
  // 10/12 (Davi: as frases inteiras soam "muito melhor"; cortadas, "sotaque de Portugal"): só a frase fechada vai
  // para a voz — sem o corte no ";" e na 1ª vírgula
  for (const m of resto.matchAll(/[.!?…]+\s/g)) corte = m.index + m[0].length;
  return corte > 0 ? resto.slice(0, corte) : '';
}

/**
 * A resposta do chat dita pela voz (10/12, Davi: "a escrita do chat não foi pensada para um modelo de voz ditar…
 * o correto seria o modelo na cpu 'gemma 4 E2B' traduzir/transcrever o texto do chat em um resumo bem estruturado
 * para a fala do supertonic"): o modelo leve reescreve a resposta como fala — sem markdown, listas e tabelas.
 */
function sistemaDaFalaDaResposta({ nome = 'Jarvis', usuario = '' } = {}) {
  return `Você é o ${nome}, a voz do AuGPT. Você recebe a resposta que o AuGPT escreveu no chat${usuario ? ` para ${usuario}` : ''} e a transforma no que vai ser DITO em voz alta. Escreva em português do Brasil, como alguém contando a resposta numa conversa: frases curtas e naturais, de 2 a 5 frases (no máximo umas 70 palavras), com o essencial — a resposta direta primeiro, depois os números, nomes e detalhes mais importantes.
- Sem markdown, listas, títulos, tabelas, links, emojis ou números de fonte como [1]. Uma lista vira uma frase ("os principais são X, Y e Z").
- Não cumprimente, não diga o nome da pessoa no começo e não repita a pergunta: comece já pela resposta.
- Use só o que está na resposta: não invente nem arredonde números, preços ou datas.
- Se a resposta tem muito mais coisa, termine dizendo que os detalhes estão na tela.
- Se a resposta termina oferecendo algo ou perguntando ("Quer que eu…?"), termine com essa pergunta.`;
}

/** O texto do chat que vai para o modelo leve: sem a lista de fontes, código, links e citações (a tabela fica). */
function respostaParaResumir(markdown) {
  return String(markdown || '')
    .split(/\n-{3,}\s*\n/)[0]
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\(?\d+\)?\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\{yt:[^}]*\}/g, ' ')
    .replace(/\[\d+\]/g, '')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '') // a linha "|---|---|" da tabela
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 3500);
}

module.exports = { sistemaDaFalaDaResposta, respostaParaResumir, sistemaDaAbertura, aberturaPadrao, numerosFora, sistemaDaNarracao, narracaoPadrao, nomeDoSite, sistemaDaVozParalela, sistemaDoPipoNaEscolha, lerRespostaParalela, trechoPronto, precisaDoPrincipal, FRASE_DA_FILA, fraseDaFila, perguntaDeAndamento, respostaDeAndamento };
