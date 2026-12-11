'use strict';

/**
 * As rotas que o código responde, num lugar só (19/10, revisão do projeto). Antes, o
 * loop decidia numa cadeia de 9 detectores em que cada um precisava saber de todos os
 * outros (`!pedeAjuste && !pedeRota && !pedeRaioX…`) — de lá vieram "driver" caindo na
 * placa de vídeo e a lista de utilitários travando a tela. Agora a ORDEM desta lista é a
 * prioridade: a primeira rota que reconhece o pedido responde. A mesma lista atende a ação
 * escolhida pelo entendimento e o "sim" a uma oferta (`executar`).
 *
 * Cada rota: { id, detecta(ctx) → pedido | falso, responde(ctx, pedido) → resposta | null }.
 * ctx: { objetivo, conversa, deps, signal, pasta, jogo, confirmado, modo }.
 * `null` de responde = não era desta rota (a leitura livre devolve para a pesquisa).
 */

const catalogo = require('./capacidades');
const rede = require('./rede-no-chat');
const pc = require('./pc-no-chat');
const imagensNoChat = require('./imagens-no-chat');
const memoria = require('./memoria-no-chat');
const perfis = require('./perfis-no-chat');
const calendario = require('./calendario-no-chat');
const clima = require('./clima-no-chat');
const mapa = require('./mapa-no-chat');
const agenda = require('./agenda-no-chat');
const compras = require('./compras-no-chat');
const midia = require('./midia-no-chat');
const tocar = require('./tocar-no-chat');
const resumo = require('./resumo-do-dia');
const audio = require('./audio-no-chat');
const timer = require('./timer-no-chat');
const boleto = require('./boleto-no-chat');
const controleDoPc = require('./controle-do-pc');
const buscaLocal = require('./busca-local-no-chat');
const cotacao = require('./cotacao-no-chat');
const conta = require('./conta-no-chat');

const SEM_PESQUISA = { fontes: [], produto: false, assuntos: [], buscou: false, entendimento: { precisaBuscar: false, assuntos: [] } };

const ROTAS = [
  {
    // vídeo anexado (11/12): o relatório do Qwen3-VL e as falas vão ao modelo principal (antes do áudio)
    id: 'video_visto',
    aceitaTextoLongo: true,
    detecta: ({ objetivo }) => audio.pedidoDeVideo(objetivo),
    responde: ({ deps, config }, pedido) => audio.responderVideo({ pedido, deps, config }),
  },
  {
    // áudio anexado e já transcrito pela tela (31/10): das primeiras — o texto do áudio tem palavra de tudo
    // ("vai chover", "bom dia") e não pode cair em outra rota
    id: 'audio_transcrito',
    aceitaTextoLongo: true, // o texto do áudio é longo por natureza
    detecta: ({ objetivo }) => audio.pedidoDeAudio(objetivo),
    responde: ({ deps, config }, pedido) => audio.responderAudio({ pedido, deps, config }),
  },
  {
    // "qual a cotação do dólar hoje?", "100 dólares em reais", "dólar turismo", "bitcoin" (2/11): os dados (AwesomeAPI e
    // a PTAX do Banco Central), não sites; antes das compras ("quanto está o euro" não é produto)
    id: 'cotacao',
    peloModelo: true,
    detecta: ({ objetivo }) => cotacao.pedidoDeCotacao(objetivo),
    responde: ({ objetivo, deps, config }, pedido) => {
      const p = pedido || cotacao.pedidoDeCotacao(objetivo);
      return p ? cotacao.responderCotacao({ pedido: p, deps, config }) : null; // moeda que o código não conhece: a pesquisa responde
    },
  },
  {
    // "quanto é (12783,23 * 0,17) + 823,42?" (13/11): o código calcula (o 9B errava a conta)
    id: 'conta',
    detecta: ({ objetivo }) => conta.pedidoDeConta(objetivo),
    responde: (ctx, pedido) => (pedido ? conta.responderConta({ pedido }) : null),
  },
  {
    // "bom dia, Jarvis" no começo da conversa, "resumo do dia" (31/10): data e feriado, tempo, agenda e manchetes
    id: 'resumo_do_dia',
    detecta: ({ objetivo, conversa }) => resumo.pedidoDeResumo(objetivo, conversa),
    responde: ({ deps, config, pasta }, pedido) => resumo.responderResumo({ pedido: pedido || {}, deps, config, pasta }),
  },
  {
    // o PDF do boleto anexado (31/10): valor, vencimento, linha digitável conferida e o lembrete na Agenda;
    // "quais contas eu tenho este mês?" soma os guardados
    id: 'boleto',
    aceitaTextoLongo: true, // o PDF anexado vem no texto
    detecta: ({ objetivo, config }) => boleto.pedidoDeBoleto(objetivo, { workspace: config?.workspace }) || boleto.pedidoDeContas(objetivo),
    responde: ({ deps, config, pasta }, pedido) => boleto.responderBoleto({ pedido, deps, config, pasta }),
  },
  {
    // "acha o contrato do aluguel", "onde está o meu currículo?", "qual o valor da minha conta de luz de setembro?"
    // (31/10): o índice das pastas escolhidas em Ajustes; antes do "abre o Discord" ("abre o contrato" é arquivo)
    id: 'busca_local',
    detecta: ({ objetivo }) => buscaLocal.pedidoDeBuscaLocal(objetivo),
    responde: ({ objetivo, deps, config, pasta }, pedido) => buscaLocal.responderBuscaLocal({ pedido, deps, config, pasta, pergunta: objetivo }),
  },
  {
    // "aumenta o volume", "abre o Discord", "desliga o PC daqui a 1 hora", "cancela o desligamento", "bloqueia o PC"
    // (31/10): a tecla de volume, o menu Iniciar e o shutdown do Windows — nenhuma configuração muda
    id: 'controle_do_pc',
    detecta: ({ objetivo }) => controleDoPc.pedidoDoPc(objetivo),
    responde: ({ deps, config }, pedido) => controleDoPc.responderPc({ pedido, deps, config }),
  },
  {
    // "timer de 10 minutos pro miojo", "me acorda em 20 minutos", "alarme às 7h", "cancela o timer" (31/10):
    // antes da agenda ("me lembra daqui a 20 minutos de…" não é timer e segue para ela)
    id: 'timer',
    detecta: ({ objetivo }) => timer.pedidoDeTimer(objetivo),
    responde: ({ deps, config }, pedido) => timer.responderTimer({ pedido, deps, config }),
  },
  {
    // "me lembra sexta às 15h de ligar pro banco", "me avise quando a RTX 60 for lançada", "o que
    // eu tenho amanhã?" (23/10): antes da memória ("lembre QUE…" é memória; "me lembra DE…" é agenda)
    id: 'agenda',
    detecta: ({ objetivo }) => agenda.pedidoDeAgenda(objetivo),
    responde: ({ objetivo, deps, config, pasta }, pedido) => agenda.responderAgenda({ pergunta: objetivo, deps, config, pasta, ...(pedido ? { pedido } : {}) }),
  },
  {
    // "lembre que eu prefiro respostas curtas", "esqueça que…", "o que você sabe sobre mim?" (22/10)
    id: 'memoria',
    detecta: ({ objetivo }) => memoria.pedidoDeMemoria(objetivo),
    responde: ({ objetivo, deps, pasta, config }, pedido) => memoria.responderMemoria({ pergunta: objetivo, deps, pasta, config, ...(pedido ? { acao: pedido } : {}) }),
  },
  {
    // "procure o perfil de Fulano no Instagram", "procure pelo nome Fulano de Tal" (27/10): os perfis
    // públicos e as menções na web, com o link — montado pelo código, sem dossiê
    id: 'perfis',
    detecta: ({ objetivo }) => perfis.pedidoDePerfil(objetivo),
    responde: ({ objetivo, deps, config }, pedido) => perfis.responderPerfis({ pergunta: objetivo, deps, config, ...(pedido ? { pedido } : {}) }),
  },
  {
    // "que dia é hoje?", "quais feriados temos este mês?", "quantos dias faltam pro Natal?" (23/10):
    // o código responde, com o calendário interativo na resposta
    id: 'calendario',
    peloModelo: true,
    detecta: ({ objetivo }) => calendario.pedidoDeCalendario(objetivo),
    responde: ({ objetivo, deps, config }, pedido) => calendario.responderCalendario({ pergunta: objetivo, deps, config, ...(pedido ? { pedido } : {}) }),
  },
  {
    // "como está o tempo em Campinas?", "vai chover amanhã?" (23/10): Open-Meteo e o cartão do clima;
    // sem resposta do Open-Meteo, a rota devolve e a pesquisa responde
    id: 'clima',
    peloModelo: true,
    detecta: ({ objetivo }) => clima.pedidoDeClima(objetivo),
    intencao: (objetivo) => clima.intencaoDeClima(objetivo),
    responde: ({ objetivo, conversa, deps, config, pasta, ent }, pedido) => clima.responderClima({ pergunta: objetivo, conversa, deps, config, pasta, lugares: ent?.lugares, ...(pedido ? { pedido } : {}) }),
  },
  {
    // "onde fica a Torre Eiffel?", "quanto tempo de Campinas até São Paulo?" (23/10): Nominatim, OSRM
    // e o globo na resposta; lugar que o mapa não conhece ou serviço fora, a pesquisa responde
    id: 'mapa',
    peloModelo: true,
    detecta: ({ objetivo }) => mapa.pedidoDeMapa(objetivo),
    intencao: (objetivo) => mapa.intencaoDeMapa(objetivo),
    responde: ({ objetivo, conversa, deps, config, pasta, ent }, pedido) => mapa.responderMapa({ pergunta: objetivo, conversa, deps, config, pasta, lugares: ent?.lugares, ...(pedido ? { pedido } : {}) }),
  },
  {
    // "Jarvis, toca Bohemian Rhapsody", "pausa a música", "próxima música" (31/10): procura no PC e abre no
    // reprodutor do Windows; sem achar, o cartão para baixar
    id: 'tocar_musica',
    detecta: ({ objetivo }) => tocar.pedidoDeTocar(objetivo),
    responde: ({ deps, config, pasta, dirImagens }, pedido) => tocar.responderTocar({ pedido, deps, config, pasta, dirImagens }),
  },
  {
    // "baixa esse vídeo <link>", "baixa a música X em MP3" (30/10): o cartão com os botões Vídeo / Só o áudio;
    // quem baixa é o processo principal, no clique (src/midia.js)
    id: 'baixar_midia',
    detecta: ({ objetivo }) => midia.pedidoDeMidia(objetivo),
    responde: ({ deps, config, pasta, dirImagens }, pedido) => midia.responderMidia({ pedido, deps, config, pasta, dirImagens }),
  },
  {
    // "quanto está a RTX 5080?", "preço do PS5 Slim", "onde comprar o G Pro X Superlight 2" (24/10):
    // as ofertas de Zoom, Buscapé, KaBuM! e Americanas num cartão; sem o produto exato, a pesquisa responde
    id: 'compras',
    // 07/12 (Davi: "Sim, transforme"): ferramenta — os cartões das lojas ficam, o modelo escreve o texto com as ofertas
    peloModelo: true,
    detecta: ({ objetivo }) => compras.pedidoDeCompras(objetivo),
    intencao: (objetivo) => compras.intencaoDeCompras(objetivo),
    // pela ação (26/10): a pergunta reescrita pelo entendimento ("quanto está a Asus ROG Astral RTX 5080
    // usada?") monta o pedido; sem ela, o primeiro assunto
    responde: ({ objetivo, deps, config, dirImagens, ent }, pedido) => {
      const doEntendimento = ent?.pergunta ? compras.pedidoDeCompras(ent.pergunta) : null;
      const escolhido = pedido || doEntendimento || (ent?.assuntos?.[0] ? { produto: ent.assuntos[0] } : null);
      return compras.responderCompras({ pergunta: objetivo, deps, config, dirImagens, ...(escolhido ? { pedido: escolhido } : {}) });
    },
  },
  {
    // "o que você pode fazer?": a mesma lista da aba Utilitários, montada pelo código
    id: 'utilitarios',
    detecta: ({ objetivo }) => catalogo.pedeOQueFaz(objetivo),
    responde: ({ deps, config }) => {
      const idioma = config?.idiomaEfetivo === 'en' ? 'en' : 'pt';
      const texto = catalogo.textoDosUtilitarios(catalogo.utilitarios({ instalados: { imagem: !!deps.gerarImagem, youtube: !!deps.buscarNoYoutube, peca3d: !!deps.compilarPeca } }), idioma);
      deps.emit('resposta-token', { pedaco: texto, noIdioma: idioma === 'en' });
      // já sai no idioma da tela: a tradução pelo modelo (traducao.js) não é preciso
      return { ...SEM_PESQUISA, texto, modo: 'utilitarios', noIdioma: idioma === 'en' };
    },
  },
  {
    // "busque uma imagem de um carro", "mostre fotos da Torre Eiffel", "imagens desses setups" (21/10)
    id: 'buscar_imagens',
    detecta: ({ objetivo }) => imagensNoChat.pedidoDeImagens(objetivo),
    responde: ({ objetivo, conversa, deps, dirImagens, config }) => imagensNoChat.responderImagens({ pergunta: objetivo, conversa, deps, dir: dirImagens, config }),
  },
  {
    // antes de tudo: "aplicar" e "desfazer ajustes" dependem da resposta anterior
    id: 'ajustes_de_rede',
    peloModelo: (pedido) => pedido?.tipo === 'planejar',
    detecta: ({ objetivo, conversa }) => rede.pedidoDeAjuste(objetivo, conversa),
    responde: ({ objetivo, conversa, deps, pasta }, pedido) => rede.responderAjuste({ pergunta: objetivo, conversa, deps, pasta, ...(pedido ? { pedido } : {}) }),
  },
  {
    // antes do teste de rede: "meu ping no PUBG" é de servidor do jogo
    id: 'rota_de_jogo',
    peloModelo: true,
    detecta: ({ objetivo }) => rede.pedidoDeRota(objetivo),
    responde: ({ objetivo, deps, jogo }, pedido) => rede.responderRota({ pergunta: objetivo, deps, ...(pedido ? {} : { jogo }) }),
  },
  {
    id: 'diagnostico_da_rede',
    peloModelo: true,
    detecta: ({ objetivo }) => rede.pedidoDeDiagnostico(objetivo),
    responde: ({ objetivo, conversa, deps }) => rede.responderDiagnostico({ pergunta: objetivo, conversa, deps }),
  },
  {
    // "quanto espaço livre meu pc tem?", "qual a marca do meu mouse?"
    id: 'consultar_pc',
    peloModelo: true,
    detecta: ({ objetivo }) => pc.pedidoDeConsultaPC(objetivo),
    responde: ({ objetivo, deps }, pedido) => pc.responderConsultaPC({ pergunta: objetivo, deps, ...(pedido ? { ids: pedido.ids } : {}) }),
  },
  {
    id: 'trafego_de_rede',
    peloModelo: true,
    detecta: ({ objetivo }) => rede.pedidoDeTrafego(objetivo),
    responde: ({ objetivo, deps }) => rede.responderTrafego({ pergunta: objetivo, deps }),
  },
  {
    id: 'teste_de_rede',
    peloModelo: true,
    detecta: ({ objetivo, conversa }) => rede.pedidoDeRede(objetivo, conversa),
    // pela ação ou pelo "sim": o modo da oferta (ping ou completo), já confirmado
    responde: ({ objetivo, conversa, deps, signal, modo, confirmado }, pedido) =>
      rede.responderRede({ pergunta: objetivo, conversa, deps, signal, pedido: pedido || rede.pedidoDeRede(objetivo, conversa) || { modo: modo || 'completo', confirmado: confirmado || modo === 'ping' } }),
  },
  {
    // o resto do que é do PC (chipset, drivers, registro, políticas…): por último, depois da rede
    id: 'leitura_livre',
    detecta: ({ objetivo }) => pc.pedidoDeLeituraLivre(objetivo),
    responde: ({ objetivo, conversa, deps }) => pc.responderLeituraLivre({ pergunta: objetivo, conversa, deps }),
  },
];

/** A primeira rota que reconhece o pedido → { rota, pedido } ou null (vai para a pesquisa). */
/**
 * Texto longo colado (18/11, Davi: uma prova de 10 questões com "placa de rede" numa alternativa caiu nos ajustes da
 * placa): as palavras-chave das rotas só valem em pedido curto e direto; num texto longo quem escolhe a ação é o modelo
 * (o "acao" do entendimento), como escolhe pesquisar. Conta só o que o usuário escreveu (os anexos ficam de fora).
 */
function textoLongo(objetivo) {
  const proprio = String(objetivo || '').split(/\n\nArquivos anexados/)[0];
  return proprio.length > 500 || proprio.split('\n').filter((l) => l.trim()).length > 8;
}

/** O que o CÓDIGO reconhece no pedido, inclusive as rotas que o modelo escolhe (peloModelo): é a reserva do entendimento. */
function reconhecida(ctx) {
  if (textoLongo(ctx.objetivo)) return ROTAS.filter((r) => r.aceitaTextoLongo).map((rota) => ({ rota, pedido: rota.detecta(ctx) })).find((x) => x.pedido) || null;
  for (const rota of ROTAS) {
    const pedido = rota.detecta(ctx);
    if (pedido) return { rota, pedido };
  }
  return null;
}

function escolherRota(ctx) {
  const longo = textoLongo(ctx.objetivo);
  for (const rota of ROTAS) {
    if (longo && !rota.aceitaTextoLongo) continue;
    const pedido = rota.detecta(ctx);
    // 19/11 (Davi: "PC, internet, clima, localização não deveriam ser acionados por código, mas pelo modelo"): estas o
    // entendimento escolhe (o "acao"), e o modelo escreve a resposta com os dados — a palavra do pedido não decide
    if (pedido && rota.peloModelo && (typeof rota.peloModelo !== 'function' || rota.peloModelo(pedido))) continue;
    if (pedido) return { rota, pedido };
  }
  return null;
}

/** Responde pela rota escolhida; null = a rota devolveu (a pesquisa responde). A resposta leva `rota`. */
async function responderPelaRota(ctx, escolha) {
  const r = await escolha.rota.responde(ctx, escolha.pedido);
  // doCodigo: o texto foi montado pelo código, em português (a tela em inglês traduz — traducao.js)
  return r ? { ...r, rota: escolha.rota.id, doCodigo: true } : null;
}

/**
 * A intenção que o código reconhece mesmo sem conseguir montar o pedido (23/10: "onde fica a capital
 * da Bahia?" é mapa, mas o lugar só o modelo resolve). O entendimento completa os lugares e esta
 * ação vale se ele não escolher outra.
 */
function intencao(objetivo) {
  // 19/11: as rotas que o modelo escolhe (peloModelo) também servem de reserva — se o entendimento não escolher ação e o
  // código reconhecer ("quantos dias faltam para o Natal?" foi para a web: 43 s), ela roda e o modelo escreve com os dados
  const ctx = { objetivo, conversa: [], config: {} };
  const reconhece = (r) => {
    if (r.intencao?.(objetivo)) return true;
    if (!r.peloModelo || textoLongo(objetivo)) return false;
    try {
      const pedido = r.detecta(ctx);
      return Boolean(pedido) && (typeof r.peloModelo !== 'function' || r.peloModelo(pedido));
    } catch {
      return false;
    }
  };
  return ROTAS.find(reconhece)?.id || null;
}

/** Ação pelo id (entendimento ou "sim" a uma oferta), sem passar pela detecção. */
function executar(id, ctx) {
  const rota = ROTAS.find((r) => r.id === id);
  return rota ? responderPelaRota(ctx, { rota, pedido: null }) : Promise.resolve(null);
}

module.exports = { reconhecida, textoLongo, ROTAS, escolherRota, responderPelaRota, executar, intencao };
