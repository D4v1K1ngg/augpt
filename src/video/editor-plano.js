'use strict';

/**
 * Editor IA, fase 2 (11/12, Davi: "sim, siga para a fase 2"): o plano de edição em dados. O modelo principal preenche
 * um esquema (os trechos de vídeo em ordem, cada um com o seu som, e as trilhas de áudio por cima, com a entrada no
 * vídeo final e o volume em dB); o código confere tudo antes de valer:
 *  - arquivo que não existe, trecho fora do arquivo ou curto demais → sai, com o aviso;
 *  - o corte que cai no meio de uma fala → vai para o começo ou o fim da frase (nunca come palavra);
 *  - o áudio que passa do fim do vídeo → é aparado; volume fora de −40…+12 dB → limitado.
 * Depois, o ffmpeg monta: um trecho por entrada (-ss/-to), a mesma resolução para todos, concat, as trilhas por cima
 * com adelay e amix, e a placa NVIDIA codifica (NVENC), com o processador de reserva.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { resumoDoProjeto } = require('./editor-ia');
const { mmss } = require('./ver-video');

const MIN_TRECHO = 0.5;
// fase 3 (11/12): o acabamento
const FORMATOS = ['16:9', '9:16', '1:1'];
const QUALIDADES = ['720p', '1080p'];
const CORES = ['natural', 'cinema', 'vivo', 'quente', 'frio', 'preto e branco'];
const TRANSICOES = ['corte', 'dissolver', 'escurecer'];
const TIPOS_DE_AUDIO = ['musica', 'narracao', 'efeito'];
const DUR_TRANSICAO = 0.5;
const umDe = (v, lista, padrao) => (lista.includes(String(v || '').toLowerCase()) ? String(v).toLowerCase() : padrao);
/** A duração do vídeo final: a soma dos trechos, menos o encontro das transições (dissolver/escurecer sobrepõem 0,5 s). */
function duracaoDoVideo(video) {
  return arred(video.reduce((s, t, i) => s + (t.ate - t.de) - (i > 0 && t.transicao !== 'corte' ? DUR_TRANSICAO : 0), 0));
}
/** Onde cada trecho começa no vídeo final. */
function iniciosNoFinal(video) {
  let pos = 0;
  return video.map((t, i) => {
    if (i > 0 && t.transicao !== 'corte') pos -= DUR_TRANSICAO;
    const ini = pos;
    pos += t.ate - t.de;
    return arred(ini);
  });
}
/** Onde está a pessoa no trecho (a mediana das posições dos quadros dentro dele; sem posições, o centro). */
function enquadramentoDoTrecho(arquivo, de, ate) {
  const p = arquivo?.analise?.posicoes;
  if (!p?.lista?.length) return 50;
  const dentro = p.lista.filter((_, i) => i * p.passo + p.passo / 2 >= de && i * p.passo <= ate);
  const l = (dentro.length ? dentro : [p.lista[Math.min(p.lista.length - 1, Math.floor(de / p.passo))]]).slice().sort((a, b) => a - b);
  return l[Math.floor(l.length / 2)];
}
const MAX_TRECHOS = 40;
/**
 * O nível padrão (12/12, Davi: "melhorar a calibração do som"): cada arquivo chega a -20 LUFS antes do volume_db do
 * plano — a música do teste vinha a -8 LUFS e a fala do vídeo a -31, então "-8 dB" na música ainda a deixava 15 dB
 * acima da fala. Agora 0 dB = o nível padrão para todos, e o dB do plano é só a diferença.
 */
const NIVEL_PADRAO = -20;
function ganhoDoNivel(arquivo) {
  const l = Number(arquivo?.analise?.medidas?.lufs);
  return Number.isFinite(l) && l > -60 ? arred(Math.max(-15, Math.min(24, NIVEL_PADRAO - l))) : 0;
}
const dbValido = (v, padrao) => (Number.isFinite(Number(v)) ? Math.max(-40, Math.min(12, Math.round(Number(v) * 10) / 10)) : padrao);
const arred = (s) => Math.round(s * 100) / 100;

/** "01:52", "1:52.5", "00:01:52", 112, "112" → segundos (ou NaN). */
function segundos(v) {
  if (typeof v === 'number') return v;
  const t = String(v ?? '').trim().replace(',', '.');
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  const p = t.split(':').map(Number);
  if (p.some((n) => !Number.isFinite(n)) || p.length < 2 || p.length > 3) return NaN;
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
}

const ESQUEMA = {
  type: 'object',
  properties: {
    resposta: { type: 'string' },
    titulo: { type: 'string' },
    formato: { type: 'string', enum: FORMATOS },
    qualidade: { type: 'string', enum: QUALIDADES },
    cor: { type: 'string', enum: CORES },
    video: {
      type: 'array',
      items: { type: 'object', properties: { arquivo: { type: 'integer' }, de: { type: 'string' }, ate: { type: 'string' }, volume_db: { type: 'number' }, transicao: { type: 'string', enum: TRANSICOES }, nota: { type: 'string' } }, required: ['arquivo', 'de', 'ate'] },
    },
    audio: {
      type: 'array',
      items: { type: 'object', properties: { arquivo: { type: 'integer' }, tipo: { type: 'string', enum: TIPOS_DE_AUDIO }, de: { type: 'string' }, ate: { type: 'string' }, entra_em: { type: 'string' }, volume_db: { type: 'number' }, intensidade: { type: 'array', items: { type: 'object', properties: { de: { type: 'string' }, ate: { type: 'string' }, volume_db: { type: 'number' } }, required: ['de', 'ate', 'volume_db'] } }, nota: { type: 'string' } }, required: ['arquivo', 'tipo', 'de', 'ate', 'entra_em'] },
    },
  },
  required: ['resposta', 'titulo', 'formato', 'cor', 'video', 'audio'],
};

/** As falas com o fim (análises antigas, sem `fim`: até a fala seguinte, no máximo 4 s). */
function falasComFim(falas = []) {
  return falas.map((f, i) => {
    const ini = f.ini ?? f.s;
    return { ini, fim: f.fim ?? Math.min(falas[i + 1]?.s ?? ini + 4, ini + 4) };
  });
}

/** O trecho [de, ate] encaixado nas falas: o começo no início da frase, o fim no fim dela. */
function encaixarNasFalas(de, ate, falas, avisos, nome) {
  const lista = falasComFim(falas);
  let a = de;
  let b = ate;
  const corta = (t) => lista.find((f) => t > f.ini + 0.15 && t < f.fim - 0.15);
  // a margem (0,05 s antes, 0,1 s depois) só no corte que foi encaixado: conferir de novo não muda nada
  const noInicio = corta(a);
  if (noInicio) {
    a = Math.max(0, noInicio.ini - 0.05);
    avisos.push(`"${nome}": o começo ia cortar uma frase — puxei para ${mmss(a)}`);
  }
  const noFim = corta(b);
  if (noFim) {
    // a frase termina logo (até 4 s): espera ela acabar; senão, para antes dela
    b = noFim.fim - b <= 4 || noFim.ini - a < MIN_TRECHO ? noFim.fim + 0.1 : noFim.ini - 0.05;
    avisos.push(`"${nome}": o fim ia cortar uma frase — ${b >= ate ? 'estiquei' : 'recuei'} para ${mmss(b)}`);
  }
  return [arred(a), arred(b)];
}

/**
 * Duas vozes ao mesmo tempo (11/12, teste: a narração a 0 dB por cima da fala do vídeo): o código não muda — avisa,
 * com o tempo no vídeo final. Fala alta = acima de -12 dB.
 */
function vozesJuntas(video, audio, arquivos) {
  const porId = (id) => arquivos.find((a) => a.id === id);
  const falasNoFinal = (arquivo, de, ate, desloc) => falasComFim(porId(arquivo)?.analise?.falas).filter((f) => f.fim > de && f.ini < ate).map((f) => [Math.max(f.ini, de) - de + desloc, Math.min(f.fim, ate) - de + desloc]);
  const doVideo = [];
  const inicios = iniciosNoFinal(video);
  video.forEach((v, i) => {
    if (v.db > -12) doVideo.push(...falasNoFinal(v.arquivo, v.de, v.ate, inicios[i]));
  });
  const avisos = [];
  for (const t of audio) {
    // a música abaixa sozinha sob a fala (fase 3): só a narração e o efeito com voz contam
    // narração: o som do vídeo abaixa sozinho enquanto ela fala — só o efeito com voz conta
    if (t.db <= -12 || t.tipo !== 'efeito') continue;
    const junto = falasNoFinal(t.arquivo, t.de, t.ate, t.em).find(([a, b]) => doVideo.some(([c, d]) => a < d - 0.3 && c < b - 0.3));
    if (junto) avisos.push(`"${porId(t.arquivo)?.nome}" fala por cima da fala do vídeo em ${mmss(junto[0])} — abaixe um dos dois (ou peça ao editor)`);
  }
  return avisos;
}

/**
 * O que o modelo devolveu (no formato do ESQUEMA, arquivos numerados a partir de 1) → o plano que vale, com os avisos
 * do que o código mudou. `arquivos` é a lista do projeto (com a análise).
 */
function conferirPlano(bruto, arquivos, { manual: aMao = false } = {}) {
  const avisos = [];
  const porNumero = (n) => arquivos[Number(n) - 1];
  const prontos = (lista) => (Array.isArray(lista) ? lista.slice(0, MAX_TRECHOS) : []);
  const video = [];
  for (const t of prontos(bruto?.video)) {
    const a = porNumero(t.arquivo);
    if (!a?.analise) { avisos.push(`trecho de vídeo com o arquivo ${t.arquivo}, que não está no projeto — tirei`); continue; }
    if (a.tipo !== 'video') { avisos.push(`"${a.nome}" é só áudio: não entra na trilha de vídeo — tirei`); continue; }
    const dur = a.analise.medidas.duracao;
    let de = Math.max(0, segundos(t.de));
    let ate = Math.min(dur, segundos(t.ate));
    if (!(ate - de >= MIN_TRECHO)) { avisos.push(`"${a.nome}" ${t.de}–${t.ate}: trecho inválido ou fora do arquivo — tirei`); continue; }
    if (!aMao && !a.analise.medidas.semAudio) [de, ate] = encaixarNasFalas(de, ate, a.analise.falas, avisos, a.nome);
    ate = Math.min(dur, ate);
    // dois trechos emendados do mesmo arquivo (0:00–0:20 e 0:20–0:35) continuam emendados depois do encaixe: sem
    // repetir segundos nem pular
    const antes = video[video.length - 1];
    if (antes && antes.arquivo === a.id && Math.abs(segundos(t.de) - antes.ateOriginal) < (aMao ? 0.05 : 0.5)) de = antes.ate;
    else if (antes && antes.arquivo === a.id && de < antes.ate && de >= antes.de) {
      de = antes.ate;
      avisos.push(`"${a.nome}": o trecho repetia o fim do anterior — começa em ${mmss(de)}`);
    }
    if (ate - de < MIN_TRECHO) { avisos.push(`"${a.nome}" ${t.de}–${t.ate}: sobrou curto demais depois do encaixe — tirei`); continue; }
    let transicao = video.length ? umDe(t.transicao, TRANSICOES, 'corte') : 'corte';
    // a transição sobrepõe 0,5 s: trecho curto (menos de 1,5 s, este ou o anterior) entra com corte
    if (transicao !== 'corte' && (ate - de < 1.5 || antes.ate - antes.de < 1.5)) transicao = 'corte';
    // emendado no mesmo arquivo: uma transição repetiria 0,5 s — fica o corte
    if (transicao !== 'corte' && antes.arquivo === a.id && Math.abs(antes.ate - de) < 0.2) transicao = 'corte';
    // o enquadramento (o recorte vertical): o que você ajustou no inspetor fica; senão, onde a pessoa está no trecho
    const manual = t.enquadrar != null && t.enquadrar !== '' && Number.isFinite(Number(t.enquadrar));
    const enquadrar = manual ? Math.max(0, Math.min(100, Math.round(Number(t.enquadrar)))) : enquadramentoDoTrecho(a, de, ate);
    video.push({ arquivo: a.id, de, ate, db: dbValido(t.volume_db, 0), transicao, enquadrar, ...(manual ? { enquadrarManual: true } : {}), nota: String(t.nota || '').slice(0, 300), ateOriginal: segundos(t.ate) });
  }
  const duracao = duracaoDoVideo(video);
  const audio = [];
  for (const t of prontos(bruto?.audio)) {
    const a = porNumero(t.arquivo);
    if (!a?.analise) { avisos.push(`trecho de áudio com o arquivo ${t.arquivo}, que não está no projeto — tirei`); continue; }
    if (a.analise.medidas.semAudio) { avisos.push(`"${a.nome}" não tem som — tirei da trilha de áudio`); continue; }
    // 11/12 (fase 4): o modelo repetia o som do vídeo dublado numa trilha de "narração" — a voz saía dobrada
    if (video.some((v) => v.arquivo === a.id)) {
      if (!avisos.includes(`"${a.nome}": o som desse vídeo já vai junto com a imagem — tirei as cópias da trilha de áudio`)) avisos.push(`"${a.nome}": o som desse vídeo já vai junto com a imagem — tirei as cópias da trilha de áudio`);
      continue;
    }
    const dur = a.analise.medidas.duracao;
    const em = Math.max(0, segundos(t.entra_em));
    let de = Math.max(0, segundos(t.de));
    let ate = Math.min(dur, segundos(t.ate));
    if (!(ate - de >= MIN_TRECHO) || !(em < duracao)) { avisos.push(`"${a.nome}" ${t.de}–${t.ate} em ${t.entra_em}: trecho inválido ou depois do fim do vídeo — tirei`); continue; }
    if (!aMao && a.analise.falas.length) [de, ate] = encaixarNasFalas(de, ate, a.analise.falas, avisos, a.nome);
    if (em + (ate - de) > duracao) {
      ate = arred(de + (duracao - em));
      avisos.push(`"${a.nome}": passava do fim do vídeo — aparei para terminar em ${mmss(duracao)}`);
    }
    const fimNoVideo = arred(em + (Math.min(dur, ate) - de));
    audio.push({ arquivo: a.id, tipo: umDe(t.tipo, TIPOS_DE_AUDIO, 'musica'), de, ate: Math.min(dur, ate), em: arred(em), db: dbValido(t.volume_db, -12), intensidade: momentosValidos(t.intensidade, em, fimNoVideo), nota: String(t.nota || '').slice(0, 300) });
  }
  if (!video.length) avisos.push('o plano ficou sem nenhum trecho de vídeo');
  for (const v of video) delete v.ateOriginal;
  avisos.push(...vozesJuntas(video, audio, arquivos));
  return { titulo: String(bruto?.titulo || 'Sem título').slice(0, 120), formato: umDe(bruto?.formato, FORMATOS, '16:9'), qualidade: umDe(bruto?.qualidade, QUALIDADES, '1080p'), cor: umDe(bruto?.cor, CORES, 'natural'), video, audio, duracao, avisos };
}

/**
 * Os momentos de intensidade de uma trilha (12/12, Davi: "reforçar o uso de intensidade dos sons em determinados
 * momentos"): de/ate no tempo do vídeo final e o volume da trilha nesse intervalo. Ficam dentro da trilha, sem se
 * sobrepor, com pelo menos 0,8 s, no máximo 12.
 */
function momentosValidos(lista, ini, fim) {
  const r = [];
  for (const m of (Array.isArray(lista) ? lista : []).slice(0, 24)) {
    const de = Math.max(ini, segundos(m?.de));
    const ate = Math.min(fim, segundos(m?.ate));
    if (!(ate - de >= 0.8) || r.some((x) => de < x.ate && ate > x.de)) continue;
    r.push({ de: arred(de), ate: arred(ate), db: dbValido(m.volume_db, 0) });
  }
  return r.sort((a, b) => a.de - b.de).slice(0, 12);
}

/** O plano de volta no formato do esquema (arquivos numerados, mm:ss), para o modelo continuar dele. */
function planoParaOModelo(plano, arquivos, { comEnquadrar = false } = {}) {
  if (!plano) return null;
  const n = (id) => arquivos.findIndex((a) => a.id === id) + 1;
  const t = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
  return {
    titulo: plano.titulo,
    formato: plano.formato,
    qualidade: plano.qualidade,
    cor: plano.cor,
    video: plano.video.map((v) => ({ arquivo: n(v.arquivo), de: t(v.de), ate: t(v.ate), volume_db: v.db, transicao: v.transicao, ...(comEnquadrar && v.enquadrarManual ? { enquadrar: v.enquadrar } : {}), nota: v.nota })),
    audio: plano.audio.map((v) => ({ arquivo: n(v.arquivo), tipo: v.tipo, de: t(v.de), ate: t(v.ate), entra_em: t(v.em), volume_db: v.db, ...(v.intensidade?.length ? { intensidade: v.intensidade.map((m) => ({ de: t(m.de), ate: t(m.ate), volume_db: m.db })) } : {}), nota: v.nota })),
  };
}

/**
 * A duração que o pedido pede ("no máximo 1 minuto", "30 segundos", "1min30", "um minuto e meio") → segundos, ou null.
 * 11/12 (teste): o modelo disse "reduzi para 58 segundos" e devolveu o plano de 2:17 — o código confere.
 */
function duracaoPedida(pedido) {
  const t = String(pedido || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const ext = { um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, dez: 10, quinze: 15, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, noventa: 90 };
  const n = (x) => (ext[x] ?? Number(String(x).replace(',', '.')));
  let m = /(\d+|um|uma|dois|duas|tres|quatro|cinco|dez)\s*(?:min(?:uto)?s?)\s*(?:e\s*)?(meia|meio|\d+)?\s*(?:s|seg|segundos?)?\b/.exec(t);
  if (m) return n(m[1]) * 60 + (m[2] === 'meio' || m[2] === 'meia' ? 30 : m[2] ? Number(m[2]) : 0);
  m = /(\d+(?:[.,]\d+)?|quinze|vinte|trinta|quarenta|cinquenta|sessenta|noventa)\s*(?:s|seg|segundos?)\b/.exec(t);
  if (m) return n(m[1]);
  m = /(\d+(?:[.,]\d+)?)\s*(?:minutes?|mins?)\b/.exec(t);
  return m ? Number(m[1].replace(',', '.')) * 60 : null;
}

/** O pedido ao modelo: o projeto, o plano atual, a conversa e o pedido (vazio = a IA decide sozinha). */
function mensagensDoPlano({ arquivos, plano = null, conversa = [], pedido = '', idioma = 'pt', correcao = '' }) {
  const en = idioma === 'en';
  const sistema = [
    en ? 'You are a creative, experienced video editor. You build the edit as data.' : 'Você é um editor de vídeo criativo e experiente. Você monta a edição em dados.',
    en
      ? 'Rules: "video" is the main track: the clips play in this order, one after the other, each with its own sound (volume_db: 0 keeps it as is). "audio" are the tracks on top (music, narration): "de"/"ate" are times inside that file and "entra_em" is the time in the FINAL video where it starts. Files are numbered as in the analysis (Arquivo 1, 2…). Times as mm:ss. Cut on scene changes or silences, never in the middle of a sentence. Volume: every file arrives at the same level (the editor levels them first), so volume_db 0 = the standard level, the same as the video speech; background music between -10 and -6, narration 0. Use "intensidade" on music tracks to bring it to life: the music rises (volume_db -2 to +3) on strong moments without speech — a play, a turn, the climax, the ending — and goes back afterwards; de/ate of each moment in final-video time. To change the music volume in parts of the video, use "intensidade" on the same track — never cut the music into pieces with different volumes. A video clip already carries its own sound: never put in "audio" a file that is in "video". In "audio", "tipo" says what it is: "musica" (drops by itself under speech — no need to lower it by hand), "narracao" (a voice: the video sound drops by itself while it speaks) or "efeito". Music around -8 dB, narration around 0 dB; still, do not put two important voices at the same time. The "transicao" of each video clip is how it enters after the previous one: "corte" (default), "dissolver" (crossfade, for a change of subject or time) or "escurecer" (through black, to close a chapter); use transitions sparingly. "formato": "16:9" (YouTube), "9:16" (Shorts/Reels/TikTok — the crop follows the person) or "1:1". "cor": "natural", "cinema", "vivo", "quente", "frio" or "preto e branco". An edited video is shorter than the material: pick only the best moments (usually 20 to 40% of it) unless the request gives another length; respect the requested length. Use ONLY what is in the analysis.'
      : 'Regras: "video" é a trilha principal: os trechos tocam nessa ordem, um depois do outro, cada um com o seu som (volume_db: 0 mantém). "audio" são as trilhas por cima (música, narração): "de"/"ate" são tempos dentro daquele arquivo e "entra_em" é o tempo no vídeo FINAL em que ele começa. Os arquivos são numerados como na análise (Arquivo 1, 2…). Tempos em mm:ss. Corte nas trocas de cena ou nos silêncios, nunca no meio de uma frase. Volume: todos os arquivos já chegam no mesmo nível (o editor nivela antes), então volume_db 0 = o nível padrão, igual à fala do vídeo; música de fundo entre -10 e -6, narração 0. Use "intensidade" nas trilhas de música para dar vida: a música sobe (volume_db -2 a +3) nos momentos fortes sem fala — uma jogada, uma virada, o clímax, o fim — e volta depois; de/ate de cada momento no tempo do vídeo final. Para mudar o volume da música em partes do vídeo, use "intensidade" na mesma trilha — nunca corte a música em pedaços com volumes diferentes. O som de um trecho de vídeo já vai junto com ele: nunca ponha em "audio" um arquivo que está em "video". Em "audio", "tipo" diz o que é: "musica" (abaixa sozinha quando alguém fala — não precisa baixar à mão), "narracao" (uma voz: o som do vídeo abaixa sozinho enquanto ela fala) ou "efeito". Música perto de -8 dB e narração perto de 0 dB; mesmo assim, não ponha duas vozes importantes ao mesmo tempo. "transicao" de cada trecho de vídeo é como ele entra depois do anterior: "corte" (o padrão, seco), "dissolver" (um quadro se funde no outro, bom para mudar de assunto ou de tempo) ou "escurecer" (passa pelo preto, bom para fechar um capítulo); use transições com moderação. "formato": "16:9" (YouTube), "9:16" (Shorts, Reels, TikTok — o recorte segue a pessoa sozinho) ou "1:1". "cor": "natural", "cinema" (contraste, tons frios e quentes, documentário), "vivo", "quente", "frio" ou "preto e branco". Um vídeo editado é mais curto que o material: escolha só os melhores momentos (em geral 20 a 40% do material), a não ser que o pedido diga outra duração; respeite a duração pedida. Use SÓ o que está na análise.',
    en ? '"resposta": 2 to 4 sentences to the user, saying what you did and why (or what you changed).' : '"resposta": 2 a 4 frases para o usuário, dizendo o que você fez e por quê (ou o que mudou). Em português do Brasil.',
  ].join('\n');
  const atual = planoParaOModelo(plano, arquivos);
  const historico = conversa.slice(-8).map((m) => `${m.papel === 'usuario' ? (en ? 'User' : 'Usuário') : 'Editor'}: ${m.texto}`).join('\n');
  const tarefa = pedido
    ? `${en ? 'Request' : 'Pedido'}: ${pedido}${atual ? (en ? '\nChange the current plan only where the request asks.' : '\nMude o plano atual só no que o pedido pede.') : ''}`
    : en
      ? 'Automatic mode: decide everything yourself — theme, story, the best moments, music and volumes — and build the full edit.'
      : 'Modo automático: decida tudo sozinho — tema, história, os melhores momentos, a música e os volumes — e monte a edição inteira.';
  const usuario = [
    `# ${en ? 'Project analysis' : 'Análise do projeto'}\n${resumoDoProjeto(arquivos, { limite: 30000 })}`,
    atual ? `# ${en ? 'Current plan' : 'Plano atual'}\n${JSON.stringify(atual)}` : '',
    historico ? `# ${en ? 'Conversation so far' : 'Conversa até aqui'}\n${historico}` : '',
    tarefa,
    correcao,
  ].filter(Boolean).join('\n\n');
  return [{ role: 'system', content: sistema }, { role: 'user', content: usuario }];
}

/* ------------------------------ exportar ------------------------------ */

/** O tamanho da saída pelo formato e pela qualidade. */
function tamanhoDaSaida(plano, { previa = false } = {}) {
  const base = previa ? 360 : plano.qualidade === '720p' ? 720 : 1080;
  const longo = Math.round((base * 16) / 9);
  return { '9:16': { w: base, h: longo }, '1:1': { w: base, h: base } }[plano.formato] || { w: longo, h: base };
}

const FILTRO_DE_COR = {
  natural: '',
  cinema: 'eq=contrast=1.12:saturation=0.88:brightness=-0.015,colorbalance=rs=-0.05:bs=0.06:rh=0.06:bh=-0.05',
  vivo: 'eq=saturation=1.3:contrast=1.06',
  quente: 'colorbalance=rs=0.05:rm=0.06:rh=0.04:bs=-0.05:bm=-0.06:bh=-0.04',
  frio: 'colorbalance=rs=-0.05:rm=-0.06:rh=-0.04:bs=0.05:bm=0.06:bh=0.04',
  'preto e branco': 'hue=s=0,eq=contrast=1.1',
};

/**
 * A imagem de um trecho no tamanho da saída. Mais largo que a saída (16:9 → 9:16): recorta em volta da pessoa
 * (enquadrar: 0 a 100). Mais estreito (um vídeo de celular num 16:9): a imagem no centro, sobre ela mesma desfocada.
 */
function imagemDoTrecho(entrada, t, arquivo, { w, h }, rotulo) {
  const [sw, sh] = String(arquivo?.analise?.medidas?.resolucao || '').split('x').map(Number);
  const fim = `fps=30,format=yuv420p,setsar=1,settb=AVTB,setpts=PTS-STARTPTS[${rotulo}]`;
  const alvo = w / h;
  if (sw && sh && sw / sh > alvo + 0.01) {
    const cw = Math.min(sw, Math.round((sh * alvo) / 2) * 2);
    const x = Math.round(Math.max(0, Math.min(sw - cw, ((t.enquadrar ?? 50) / 100) * sw - cw / 2)));
    return `[${entrada}:v]crop=${cw}:${sh}:${x}:0,scale=${w}:${h},${fim}`;
  }
  if (sw && sh && sw / sh < alvo - 0.01) {
    return `[${entrada}:v]split=2[${rotulo}f][${rotulo}b];[${rotulo}b]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2[${rotulo}g];[${rotulo}f]scale=${w}:${h}:force_original_aspect_ratio=decrease[${rotulo}p];[${rotulo}g][${rotulo}p]overlay=(W-w)/2:(H-h)/2,${fim}`;
  }
  return `[${entrada}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,${fim}`;
}

/** Os trechos com fala no vídeo final: os do som do vídeo (não abafado) e os das narrações. Juntos quando quase encostam. */
function intervalosDeFala(plano, porId) {
  const doArquivo = (id, de, ate, desloc) => falasComFim(porId(id)?.analise?.falas).filter((f) => f.fim > de && f.ini < ate).map((f) => [Math.max(f.ini, de) - de + desloc, Math.min(f.fim, ate) - de + desloc]);
  const inicios = iniciosNoFinal(plano.video);
  const video = plano.video.flatMap((t, i) => (t.db > -20 ? doArquivo(t.arquivo, t.de, t.ate, inicios[i]) : []));
  const narracao = plano.audio.filter((t) => t.tipo === 'narracao').flatMap((t) => doArquivo(t.arquivo, t.de, t.ate, t.em));
  const juntar = (l) => l.sort((a, b) => a[0] - b[0]).reduce((r, [a, b]) => {
    const u = r[r.length - 1];
    if (u && a - u[1] < 0.6) u[1] = Math.max(u[1], b);
    else r.push([a, b]);
    return r;
  }, []).map(([a, b]) => [arred(a), arred(b)]);
  return { video: juntar(video), narracao: juntar(narracao), todas: juntar([...video, ...narracao]) };
}

/** Um sinal que só existe enquanto alguém fala: a "chave" do compressor que abaixa a música (ou o vídeo). */
function chaveDeFala(intervalos, duracao, rotulo) {
  const expr = intervalos.slice(0, 400).map(([a, b]) => `between(t\\,${a}\\,${b})`).join('+');
  return `aevalsrc=exprs=0.5*gt(${expr}\\,0):s=48000:d=${arred(duracao + 1)},aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[${rotulo}]`;
}

/**
 * Os momentos de intensidade no filtro: o ganho relativo ao volume da trilha, subindo e descendo em 0,5 s (sem
 * estalo). O tempo t já é o do vídeo final (depois do adelay).
 */
function volumeDosMomentos(t) {
  if (!t.intensidade?.length) return '';
  const partes = t.intensidade.map((m) => {
    const g = arred(10 ** ((m.db - t.db) / 20) - 1);
    return `${g}*clip(min((t-${m.de})/0.5\\,(${m.ate}-t)/0.5)\\,0\\,1)`;
  });
  return `,volume=volume=1+${partes.join('+')}:eval=frame`;
}

const AFORMAT = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

/**
 * Os argumentos do ffmpeg para o plano (puro: a bancada confere). Fase 3 (11/12): formato e qualidade, o recorte que
 * segue a pessoa, as transições (dissolver/escurecer com xfade), a cor, a entrada e a saída suaves, a música que abaixa
 * sozinha sob a fala, o vídeo que abaixa sob a narração, e o volume final no padrão do YouTube (-14 LUFS).
 */
function argumentosDaExportacao(plano, porId, { saida, codificador = 'h264_nvenc', previa = false } = {}) {
  const tamanho = tamanhoDaSaida(plano, { previa });
  const entradas = [];
  const filtros = [];
  const nEntradas = () => entradas.filter((x) => x === '-i').length;
  plano.video.forEach((t, i) => {
    const a = porId(t.arquivo);
    const dur = arred(t.ate - t.de);
    entradas.push('-ss', String(t.de), '-t', String(dur), '-i', a.caminho);
    const k = nEntradas() - 1;
    filtros.push(imagemDoTrecho(k, t, a, tamanho, `v${i}`));
    if (a.analise.medidas.semAudio) {
      entradas.push('-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo');
      filtros.push(`[${k + 1}:a]${AFORMAT},asetpts=PTS-STARTPTS[a${i}]`);
    } else {
      filtros.push(`[${k}:a]${AFORMAT},volume=${arred(t.db + ganhoDoNivel(a))}dB,apad,atrim=0:${dur},asetpts=PTS-STARTPTS[a${i}]`);
    }
  });
  // a emenda, um trecho por vez: corte (concat) ou transição (xfade + acrossfade, 0,5 s sobrepostos)
  let v = 'v0';
  let a = 'a0';
  let comprimento = arred(plano.video[0].ate - plano.video[0].de);
  plano.video.slice(1).forEach((t, j) => {
    const i = j + 1;
    const dur = arred(t.ate - t.de);
    if (t.transicao === 'corte') {
      filtros.push(`[${v}][${a}][v${i}][a${i}]concat=n=2:v=1:a=1[V${i}][A${i}]`);
      comprimento = arred(comprimento + dur);
    } else {
      filtros.push(`[${v}][v${i}]xfade=transition=${t.transicao === 'escurecer' ? 'fadeblack' : 'fade'}:duration=${DUR_TRANSICAO}:offset=${arred(comprimento - DUR_TRANSICAO)}[V${i}]`);
      filtros.push(`[${a}][a${i}]acrossfade=d=${DUR_TRANSICAO}[A${i}]`);
      comprimento = arred(comprimento + dur - DUR_TRANSICAO);
    }
    v = `V${i}`;
    a = `A${i}`;
  });
  const cor = FILTRO_DE_COR[plano.cor] || '';
  filtros.push(`[${v}]${cor ? `${cor},` : ''}fade=t=in:st=0:d=0.4,fade=t=out:st=${arred(Math.max(0, comprimento - 0.6))}:d=0.6,format=yuv420p[vfim]`);

  // as trilhas por cima, por tipo
  const grupos = { musica: [], narracao: [], efeito: [] };
  plano.audio.forEach((t, j) => {
    const arq = porId(t.arquivo);
    const dur = arred(t.ate - t.de);
    entradas.push('-ss', String(t.de), '-t', String(dur), '-i', arq.caminho);
    const k = nEntradas() - 1;
    const atraso = Math.round(t.em * 1000);
    const suave = t.tipo === 'musica' ? `,afade=t=in:d=0.8,afade=t=out:st=${arred(Math.max(0, dur - 1.2))}:d=1.2` : '';
    filtros.push(`[${k}:a]${AFORMAT},volume=${arred(t.db + ganhoDoNivel(arq))}dB${suave},adelay=${atraso}|${atraso},asetpts=PTS-STARTPTS${volumeDosMomentos(t)}[x${j}]`);
    (grupos[t.tipo] || grupos.musica).push(`x${j}`);
  });
  const misturar = (lista, rotulo) => {
    if (!lista.length) return null;
    if (lista.length === 1) return lista[0];
    filtros.push(`${lista.map((x) => `[${x}]`).join('')}amix=inputs=${lista.length}:duration=longest:normalize=0[${rotulo}]`);
    return rotulo;
  };
  const falas = intervalosDeFala(plano, porId);
  let base = a;
  const narr = misturar(grupos.narracao, 'narr');
  if (narr && falas.narracao.length) {
    // o som do vídeo abaixa (~15 dB) enquanto a narração fala
    filtros.push(chaveDeFala(falas.narracao, comprimento, 'chaveN'));
    filtros.push(`[${base}][chaveN]sidechaincompress=threshold=0.05:ratio=4:attack=60:release=450[baseD]`);
    base = 'baseD';
  }
  let mus = misturar(grupos.musica, 'mus');
  if (mus && falas.todas.length) {
    // a música abaixa (~12 dB) enquanto alguém fala — no vídeo ou na narração
    filtros.push(chaveDeFala(falas.todas, comprimento, 'chaveM'));
    filtros.push(`[${mus}][chaveM]sidechaincompress=threshold=0.05:ratio=3:attack=120:release=700[musD]`);
    mus = 'musD';
  }
  const efe = misturar(grupos.efeito, 'efe');
  const todas = [base, narr, mus, efe].filter(Boolean);
  const fimDoSom = `afade=t=in:d=0.4,afade=t=out:st=${arred(Math.max(0, comprimento - 0.6))}:d=0.6,loudnorm=I=-14:TP=-1.5:LRA=11,${AFORMAT}[afim]`;
  filtros.push(todas.length > 1 ? `${todas.map((x) => `[${x}]`).join('')}amix=inputs=${todas.length}:duration=first:normalize=0,${fimDoSom}` : `[${base}]${fimDoSom}`);

  // a prévia (12/12): 360p no preset mais rápido — é para ver e ouvir a mudança, não para guardar
  const video = codificador === 'h264_nvenc' ? ['-c:v', 'h264_nvenc', '-preset', previa ? 'p1' : 'p5', '-rc', 'vbr', '-cq', previa ? '30' : '21', '-b:v', '0'] : ['-c:v', 'libx264', '-preset', previa ? 'ultrafast' : 'veryfast', '-crf', previa ? '30' : '20'];
  return ['-hide_banner', '-y', ...entradas, '-filter_complex', filtros.join(';'), '-map', '[vfim]', '-map', '[afim]', ...video, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', saida];
}

/** Exporta o plano; com a NVENC falhando (placa sem ela), refaz no processador. */
async function exportar(plano, arquivos, { ffmpeg, pasta, signal, emitir = () => {}, previa = false, saida: saidaPedida = null }) {
  if (!plano?.video?.length) throw new Error('o plano não tem trechos de vídeo');
  const porId = (id) => arquivos.find((a) => a.id === id);
  for (const t of [...plano.video, ...plano.audio]) if (!porId(t.arquivo) || !fs.existsSync(porId(t.arquivo).caminho)) throw new Error('um arquivo do plano não está mais no computador');
  fs.mkdirSync(pasta, { recursive: true });
  const nome = String(plano.titulo || 'video').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'video';
  const saida = saidaPedida || path.join(pasta, `${nome}-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.mp4`);
  const rodar = (codificador) => new Promise((ok, falha) => {
    const p = spawn(ffmpeg, argumentosDaExportacao(plano, porId, { saida, codificador, previa }), { windowsHide: true, signal });
    let log = '';
    p.stderr.on('data', (d) => {
      log = (log + d).slice(-4000);
      const m = /time=(\d+):(\d+):(\d+\.\d+)/.exec(String(d));
      if (m && plano.duracao) emitir({ texto: `Exportando… ${Math.min(99, Math.round(((+m[1] * 3600 + +m[2] * 60 + +m[3]) / plano.duracao) * 100))}%` });
    });
    p.on('error', falha);
    p.on('close', (c) => (c === 0 ? ok() : falha(new Error(log.trim().split('\n').slice(-2).join(' ') || `o ffmpeg saiu com código ${c}`))));
  });
  try {
    await rodar('h264_nvenc');
  } catch (err) {
    if (signal?.aborted) throw err;
    emitir({ texto: 'A placa não codificou: exportando no processador…' });
    await rodar('libx264');
  }
  return saida;
}

module.exports = { NIVEL_PADRAO, ganhoDoNivel, momentosValidos, volumeDosMomentos, FORMATOS, QUALIDADES, CORES, TRANSICOES, TIPOS_DE_AUDIO, duracaoDoVideo, iniciosNoFinal, enquadramentoDoTrecho, ESQUEMA, segundos, duracaoPedida, conferirPlano, encaixarNasFalas, planoParaOModelo, mensagensDoPlano, argumentosDaExportacao, tamanhoDaSaida, intervalosDeFala, exportar };
