'use strict';

/**
 * Áudio anexado (31/10, mensagem de voz do WhatsApp): a tela já transcreveu com o Whisper local (renderer/
 * audio-anexo.js) e mandou o texto no pedido. Aqui: a transcrição aparece na resposta e, se for longa ou vier com
 * uma pergunta ("o que ele pediu pra eu levar?"), o modelo resume ou responde — só pelo que foi dito, sem pesquisar.
 */

const SEM_PESQUISA = { fontes: [], produto: false, assuntos: [], buscou: false, entendimento: { precisaBuscar: false, assuntos: [] } };
const BLOCO = /\n*Transcrição do áudio "([^"\n]+)" \(([\d:]+)\):\n"""\n([\s\S]*?)\n"""/g;
const SO_O_AUDIO = /^(o que diz este audio\??|resuma este audio\.?|resume|resuma|transcreva|transcreve|o que (ele|ela) (disse|falou|diz)\??)$/;
const semAcento = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** { audios: [{ nome, duracao, texto }], pergunta } ou null. Com outros anexos junto, quem responde é o agente. */
function pedidoDeAudio(objetivo) {
  const t = String(objetivo || '');
  if (/\n\nArquivos anexados, já copiados/.test(t) || /, visto pelo Qwen3-VL:\n/.test(t)) return null;
  const audios = [...t.matchAll(BLOCO)].map((m) => ({ nome: m[1], duracao: m[2], texto: m[3].trim() }));
  if (!audios.length) return null;
  const pergunta = t.replace(BLOCO, '').trim();
  return { audios, pergunta: SO_O_AUDIO.test(semAcento(pergunta)) ? '' : pergunta };
}

const palavras = (t) => String(t).split(/\s+/).filter(Boolean).length;

async function responderAudio({ pedido, deps = {}, config = {} }) {
  const en = config.idiomaEfetivo === 'en';
  const semFala = pedido.audios.every((a) => !a.texto || a.texto === '(sem fala no áudio)');
  const transcricoes = pedido.audios
    .map((a) => `🎙️ **${a.nome}** (${a.duracao})\n\n> ${(a.texto || (en ? '(no speech)' : '(sem fala no áudio)')).replace(/\n+/g, '\n> ')}`)
    .join('\n\n');
  let topo = '';
  const longo = pedido.audios.reduce((n, a) => n + palavras(a.texto), 0) > 45;
  if (!semFala && (longo || pedido.pergunta) && deps.chamar) {
    const sistema = en
      ? 'You read transcripts of voice messages (Whisper may mishear a word). Answer in English, short and plain. Use ONLY what was said; if the answer is not in the audio, say so. Never invent names, dates or amounts.'
      : 'Você lê transcrições de mensagens de voz (o Whisper pode ter errado uma palavra). Responda em português do Brasil, curto e simples. Use SÓ o que foi dito; se a resposta não está no áudio, diga isso. Nunca invente nomes, datas ou valores.';
    const tarefa = pedido.pergunta
      ? `${en ? 'Question' : 'Pergunta'}: ${pedido.pergunta}`
      : en ? 'Summarize in 2 to 4 short sentences: who asks what, and any date, time, place or amount mentioned.' : 'Resuma em 2 a 4 frases curtas: quem pede o quê, e qualquer data, horário, lugar ou valor citado.';
    const audios = pedido.audios.map((a) => `[${a.nome}, ${a.duracao}]\n${a.texto}`).join('\n\n');
    try {
      const r = await deps.chamar([{ role: 'system', content: sistema }, { role: 'user', content: `${audios}\n\n${tarefa}` }], { numPredict: 400 });
      const resposta = String(r?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (resposta) topo = pedido.pergunta ? resposta : `**${en ? 'Summary' : 'Resumo'}:** ${resposta}`;
    } catch {
      // sem o modelo, fica só a transcrição
    }
  }
  const texto = semFala
    ? `${en ? "I couldn't hear any speech in this audio." : 'Não ouvi fala neste áudio.'}\n\n${transcricoes}`
    : topo ? `${topo}\n\n${transcricoes}` : transcricoes;
  deps.emit?.('resposta-token', { pedaco: texto, noIdioma: en });
  return { ...SEM_PESQUISA, texto, modo: 'audio', noIdioma: en };
}


/*
 * Vídeo anexado (11/12, Davi: "adicione o recurso de ver vídeos ao chat"): a tela já mandou o vídeo ao Qwen3-VL
 * (src/video/ver-video.js), que devolveu o relatório com os tempos, e o Whisper, as falas com o tempo. Aqui o modelo
 * principal lê os dois e responde ao pedido ("do que se trata?", "onde ele fala do Fallen?"); sem pedido, descreve.
 */
const BLOCO_VIDEO = /\n*Vídeo "([^"\n]+)" \(([\d:]+)\), visto pelo Qwen3-VL:\n"""\n([\s\S]*?)\n"""(?:\n\nFalas do vídeo, com o tempo \(Whisper\):\n"""\n([\s\S]*?)\n""")?/g;
const SO_O_VIDEO = /^(descreva este video\.?|o que tem (neste|nesse) video\??|descreva|resuma|resuma este video\.?)$/;

function pedidoDeVideo(objetivo) {
  const t = String(objetivo || '');
  if (/\n\nArquivos anexados, já copiados/.test(t)) return null; // com outros arquivos junto, quem responde é o agente
  const videos = [...t.matchAll(BLOCO_VIDEO)].map((m) => ({ nome: m[1], duracao: m[2], relatorio: m[3].trim(), falas: (m[4] || '').trim() }));
  if (!videos.length) return null;
  const pergunta = t.replace(BLOCO_VIDEO, '').trim();
  return { videos, pergunta: SO_O_VIDEO.test(semAcento(pergunta)) ? '' : pergunta };
}

async function responderVideo({ pedido, deps = {}, config = {} }) {
  const en = config.idiomaEfetivo === 'en';
  const sistema = en
    ? 'You receive a report of a video written by a vision model (Qwen3-VL) that saw frames every few seconds, plus the speech transcribed by Whisper with timestamps. The vision model may have mistaken small details; Whisper may have misheard a name. Answer in English. Cite the time (mm:ss) of what you mention. Use ONLY what is in the report and the speech: never invent names, numbers or facts.'
    : 'Você recebe o relatório de um vídeo escrito por um modelo de visão (Qwen3-VL), que viu quadros a cada poucos segundos, e as falas transcritas pelo Whisper com o tempo. O modelo de visão pode ter errado detalhes pequenos; o Whisper pode ter ouvido errado um nome. Responda em português do Brasil, em texto corrido e organizado. Cite o tempo (mm:ss) do que mencionar. Use SÓ o que está no relatório e nas falas: nunca invente nomes, números ou fatos.';
  const tarefa = pedido.pergunta
    ? `${en ? 'Request' : 'Pedido'}: ${pedido.pergunta}`
    : en ? 'Describe the video in detail: what it is about, what happens from start to end (with the times), who appears and the tone.' : 'Descreva o vídeo em detalhes: do que se trata, o que acontece do começo ao fim (com os tempos), quem aparece e o tom.';
  const material = pedido.videos.map((v) => `[${v.nome}, ${v.duracao}]\n${en ? 'Report' : 'Relatório'}:\n${v.relatorio}${v.falas ? `\n\n${en ? 'Speech' : 'Falas'}:\n${v.falas}` : ''}`).join('\n\n');
  const msgs = [{ role: 'system', content: sistema }, { role: 'user', content: `${material}\n\n${tarefa}` }];
  let texto = '';
  try {
    texto = String((await deps.escrever?.(msgs, (pedaco) => deps.emit?.('resposta-token', { pedaco, noIdioma: en }))) || '').trim();
  } catch {
    texto = '';
  }
  if (!texto) {
    // sem o modelo principal, fica o relatório do Qwen3-VL
    texto = pedido.videos.map((v) => `🎬 **${v.nome}** (${v.duracao})\n\n${v.relatorio}`).join('\n\n');
    deps.emit?.('resposta-token', { pedaco: texto, noIdioma: en });
  }
  return { ...SEM_PESQUISA, texto, modo: 'video', noIdioma: en };
}

module.exports = { pedidoDeAudio, responderAudio, pedidoDeVideo, responderVideo };
