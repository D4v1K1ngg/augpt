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
const { EFEITOS, TRANSICOES: TRANS, ESTILOS_DE_TEXTO, POSICOES_DE_TEXTO, filtrosDosEfeitos, filtrosDeTexto } = require('./editor-efeitos');

const MIN_TRECHO = 0.5;
// fase 3 (11/12): o acabamento
const FORMATOS = ['16:9', '9:16', '1:1'];
const QUALIDADES = ['720p', '1080p', '1440p', '2160p'];
// os ajustes de exportação (12/12, Davi: "adicione alguns ajustes relacionados a exportação, qualidade, etc")
const FPS = [24, 30, 60];
const COMPRESSOES = ['menor', 'boa', 'maxima'];
const CODECS = ['h264', 'hevc'];
const SAIDAS = ['video', 'audio'];
const CORES = ['natural', 'cinema', 'vivo', 'quente', 'frio', 'preto e branco', 'retro', 'sepia', 'noite'];
const ENQUADRAMENTOS = ['recortar', 'inteiro'];
const TRANSICOES = Object.keys(TRANS);
const NOMES_DE_EFEITO = Object.keys(EFEITOS);
const TIPOS_DE_AUDIO = ['musica', 'narracao', 'efeito'];
const durTransicao = (t) => TRANS[t?.transicao]?.dur || 0;
const VELOCIDADES = [0.25, 0.5, 1, 1.5, 2, 3];
const ATEMPO = { 0.25: 'atempo=0.5,atempo=0.5,', 0.5: 'atempo=0.5,', 1.5: 'atempo=1.5,', 2: 'atempo=2,', 3: 'atempo=2,atempo=1.5,' };
/** Quanto o trecho dura no vídeo final (a velocidade encurta). */
const durNoFinal = (t) => arred((t.ate - t.de) / (t.velocidade || 1));
const umDe = (v, lista, padrao) => (lista.includes(String(v || '').toLowerCase()) ? String(v).toLowerCase() : padrao);
/** A duração do vídeo final: a soma dos trechos, menos o encontro das transições (dissolver/escurecer sobrepõem 0,5 s). */
function duracaoDoVideo(video) {
  return arred(video.reduce((s, t, i) => s + durNoFinal(t) - (i > 0 ? durTransicao(t) : 0), 0));
}
/** Onde cada trecho começa no vídeo final. */
function iniciosNoFinal(video) {
  let pos = 0;
  return video.map((t, i) => {
    if (i > 0) pos -= durTransicao(t);
    const ini = pos;
    pos += durNoFinal(t);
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
// o plano do modelo tem até 40 trechos; dividindo à mão, até 120 (a linha de comando do Windows tem 32 mil letras)
const MAX_TRECHOS = 40;
const MAX_A_MAO = 120;
const efeitosValidos = (l) => [...new Set((Array.isArray(l) ? l : []).filter((x) => EFEITOS[x]))].slice(0, 5);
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
    enquadramento: { type: 'string', enum: ENQUADRAMENTOS },
    video: {
      type: 'array',
      items: { type: 'object', properties: { arquivo: { type: 'integer' }, de: { type: 'string' }, ate: { type: 'string' }, volume_db: { type: 'number' }, transicao: { type: 'string', enum: TRANSICOES }, velocidade: { type: 'number', enum: VELOCIDADES }, sem_som: { type: 'boolean' }, efeitos: { type: 'array', items: { type: 'string', enum: NOMES_DE_EFEITO }, maxItems: 3 }, nota: { type: 'string' } }, required: ['arquivo', 'de', 'ate'] },
    },
    audio: {
      type: 'array',
      items: { type: 'object', properties: { arquivo: { type: 'integer' }, tipo: { type: 'string', enum: TIPOS_DE_AUDIO }, de: { type: 'string' }, ate: { type: 'string' }, entra_em: { type: 'string' }, volume_db: { type: 'number' }, intensidade: { type: 'array', items: { type: 'object', properties: { de: { type: 'string' }, ate: { type: 'string' }, volume_db: { type: 'number' } }, required: ['de', 'ate', 'volume_db'] } }, nota: { type: 'string' } }, required: ['arquivo', 'tipo', 'de', 'ate', 'entra_em'] },
    },
    textos: {
      type: 'array',
      maxItems: 8,
      items: { type: 'object', properties: { texto: { type: 'string' }, de: { type: 'string' }, ate: { type: 'string' }, estilo: { type: 'string', enum: Object.keys(ESTILOS_DE_TEXTO) }, posicao: { type: 'string', enum: Object.keys(POSICOES_DE_TEXTO) } }, required: ['texto', 'de', 'ate', 'estilo', 'posicao'] },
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

/**
 * O trecho [de, ate] encaixado nas falas: o começo no início da frase, o fim no fim dela. Num tiroteio o
 * Whisper devolve "frases" de 14 s, e o encaixe esticava os cortes até o vídeo inteiro (12/12): fala de verdade tem
 * 11 a 20 letras por segundo (medido), essas têm 3 a 7 — não contam como frase.
 */
function encaixarNasFalas(de, ate, falas, avisos, nome) {
  const lista = falasComFim(falas).filter((f, i) => f.fim - f.ini <= 8 || String(falas[i].texto || '').length / (f.fim - f.ini) >= 8);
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
  const falasNoFinal = (arquivo, de, ate, desloc, v = 1) => falasComFim(porId(arquivo)?.analise?.falas).filter((f) => f.fim > de && f.ini < ate).map((f) => [(Math.max(f.ini, de) - de) / v + desloc, (Math.min(f.fim, ate) - de) / v + desloc]);
  const doVideo = [];
  const inicios = iniciosNoFinal(video);
  video.forEach((v, i) => {
    if (v.db > -12 && !v.mudo) doVideo.push(...falasNoFinal(v.arquivo, v.de, v.ate, inicios[i], v.velocidade || 1));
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
function conferirPlano(bruto, arquivos, { manual: aMao = false, ordemLivre = false } = {}) {
  const avisos = [];
  const porNumero = (n) => arquivos[Number(n) - 1];
  const prontos = (lista) => (Array.isArray(lista) ? lista.slice(0, aMao ? MAX_A_MAO : MAX_TRECHOS) : []);
  const video = [];
  for (const t of aMao || ordemLivre ? prontos(bruto?.video) : naOrdemDosFatos(prontos(bruto?.video), avisos)) {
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
    else if (!aMao) {
      // repetir segundos do mesmo arquivo só à mão: o trecho fica com a parte que ainda não apareceu
      for (const v of video.filter((x) => x.arquivo === a.id && de < x.ate && ate > x.de)) {
        if (de + ate >= v.de + v.ate) de = v.ate;
        else ate = v.de;
        avisos.push(`"${a.nome}": o trecho repetia o fim do anterior — ficou ${mmss(de)}–${mmss(Math.max(de, ate))}`);
      }
    }
    // 12/12: um trecho de vídeo com menos de 1 s vira um piscar na tela (o plano do teste tinha um de 0,6 s)
    if (ate - de < (aMao ? MIN_TRECHO : 1)) { avisos.push(`"${a.nome}" ${t.de}–${t.ate}: curto demais (menos de 1 s) — tirei`); continue; }
    let transicao = video.length ? umDe(t.transicao, TRANSICOES, 'corte') : 'corte';
    // a transição sobrepõe 0,5 s: trecho curto (menos de 1,5 s, este ou o anterior) entra com corte
    const vel = VELOCIDADES.includes(Number(t.velocidade)) ? Number(t.velocidade) : 1;
    const minimo = aMao ? durTransicao({ transicao }) * 2 + 0.1 : 1.5;
    if (transicao !== 'corte' && ((ate - de) / vel < minimo || durNoFinal(antes) < minimo)) {
      if (aMao) avisos.push(`a transição não cabe num trecho de menos de ${minimo.toFixed(1)} s — ficou o corte seco`);
      transicao = 'corte';
    }
    // emendado no mesmo arquivo: uma transição repetiria 0,5 s — fica o corte (à mão, vale o que você escolheu)
    if (!aMao && transicao !== 'corte' && antes.arquivo === a.id && Math.abs(antes.ate - de) < 0.2) transicao = 'corte';
    // o enquadramento (o recorte vertical): o que você ajustou no inspetor fica; senão, onde a pessoa está no trecho
    const manual = t.enquadrar != null && t.enquadrar !== '' && Number.isFinite(Number(t.enquadrar));
    const enquadrar = manual ? Math.max(0, Math.min(100, Math.round(Number(t.enquadrar)))) : enquadramentoDoTrecho(a, de, ate);
    video.push({ arquivo: a.id, de, ate, db: dbValido(t.volume_db, 0), transicao, ...(vel !== 1 ? { velocidade: vel } : {}), ...(t.sem_som === true ? { mudo: true } : {}), ...(efeitosValidos(t.efeitos).length ? { efeitos: efeitosValidos(t.efeitos) } : {}), enquadrar, ...(manual ? { enquadrarManual: true } : {}), nota: String(t.nota || '').slice(0, 300), ateOriginal: segundos(t.ate) });
  }
  const duracao = duracaoDoVideo(video);
  const audio = [];
  for (const t of prontos(bruto?.audio)) {
    const a = porNumero(t.arquivo);
    if (!a?.analise) { avisos.push(`trecho de áudio com o arquivo ${t.arquivo}, que não está no projeto — tirei`); continue; }
    if (a.analise.medidas.semAudio) { avisos.push(`"${a.nome}" não tem som — tirei da trilha de áudio`); continue; }
    // 11/12 (fase 4): o modelo repetia o som do vídeo dublado numa trilha de "narração" — a voz saía dobrada
    // (sem o som do vídeo, ou separado à mão, o áudio dele pode ser uma trilha)
    if (!aMao && video.some((v) => v.arquivo === a.id && !v.mudo)) {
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
    // 12/12: a mesma música duas vezes ao mesmo tempo dobra o som (o modelo repetiu 3 s dela por cima no clímax)
    if (!aMao && audio.some((x) => x.arquivo === a.id && em < x.em + (x.ate - x.de) - 0.1 && fimNoVideo > x.em + 0.1)) {
      avisos.push(`"${a.nome}": tocava por cima dela mesma em ${mmss(em)} — tirei a cópia (para subir o volume num momento, use a intensidade)`);
      continue;
    }
    audio.push({ arquivo: a.id, tipo: umDe(t.tipo, TIPOS_DE_AUDIO, 'musica'), de, ate: Math.min(dur, ate), em: arred(em), db: dbValido(t.volume_db, -12), intensidade: momentosValidos(t.intensidade, em, fimNoVideo).filter((m) => m.db !== dbValido(t.volume_db, -12)), ...(efeitosValidos(t.efeitos).some((x) => EFEITOS[x].som) ? { efeitos: efeitosValidos(t.efeitos).filter((x) => EFEITOS[x].som) } : {}), nota: String(t.nota || '').slice(0, 300) });
  }
  if (!aMao) encaixarNaBatida(video, audio, arquivos, avisos);
  if (!video.length) avisos.push('o plano ficou sem nenhum trecho de vídeo');
  for (const v of video) delete v.ateOriginal;
  const duracaoFinal = duracaoDoVideo(video);
  for (const t of audio) if (t.em + (t.ate - t.de) > duracaoFinal + 0.01) t.ate = arred(t.de + Math.max(MIN_TRECHO, duracaoFinal - t.em));
  avisos.push(...vozesJuntas(video, audio, arquivos));
  const textos = [];
  for (const t of (Array.isArray(bruto?.textos) ? bruto.textos : []).slice(0, aMao ? 400 : 8)) {
    const escrito = String(t?.texto || '').replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, 300);
    // o drawtext do ffmpeg não desenha emoji: sairia um quadradinho no vídeo
    const texto = escrito.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f]/gu, '').replace(/ {2,}/g, ' ').trim();
    if (texto !== escrito && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(escrito)) avisos.push('tirei o emoji do texto: ele não sai no vídeo exportado');
    const de = Math.max(0, segundos(t?.de));
    const ate = Math.min(duracaoFinal, segundos(t?.ate));
    if (texto && ate - de >= 0.3) textos.push({ texto, de: arred(de), ate: arred(ate), estilo: umDe(t.estilo, Object.keys(ESTILOS_DE_TEXTO), 'titulo'), posicao: umDe(t.posicao, Object.keys(POSICOES_DE_TEXTO), t.estilo === 'legenda' ? 'baixo' : 'centro') });
  }
  textos.sort((x, y) => x.de - y.de);
  const num = (v, lista, padrao) => (lista.includes(Number(v)) ? Number(v) : padrao);
  return { titulo: String(bruto?.titulo || 'Sem título').slice(0, 120), formato: umDe(bruto?.formato, FORMATOS, '16:9'), qualidade: umDe(bruto?.qualidade, QUALIDADES, '1080p'), cor: umDe(bruto?.cor, CORES, 'natural'), enquadramento: umDe(bruto?.enquadramento, ENQUADRAMENTOS, 'recortar'), fps: num(bruto?.fps, FPS, 30), compressao: umDe(bruto?.compressao, COMPRESSOES, 'boa'), codec: umDe(bruto?.codec, CODECS, 'h264'), saida: umDe(bruto?.saida, SAIDAS, 'video'), video, audio, textos, duracao: duracaoFinal, avisos };
}

/**
 * A ordem dos acontecimentos (12/12, Davi: "acontecimentos que deveriam ser mostrados em sequência… ele confunde
 * isso"): os trechos do mesmo vídeo tocam na ordem em que aconteceram. Com vários vídeos, cada um mantém os seus
 * lugares na edição; só a ordem dentro dele muda. Um pedido que fala em ordem ("começa pelo final") desliga isso.
 */
function naOrdemDosFatos(lista, avisos = []) {
  const r = lista.slice();
  let mudou = false;
  for (const arquivo of new Set(lista.map((t) => Number(t.arquivo)))) {
    const lugares = lista.map((t, i) => (Number(t.arquivo) === arquivo ? i : -1)).filter((i) => i >= 0);
    const certos = lugares.map((i) => lista[i]).sort((a, b) => segundos(a.de) - segundos(b.de));
    lugares.forEach((i, k) => {
      if (r[i] !== certos[k]) mudou = true;
      r[i] = certos[k];
    });
  }
  if (mudou) avisos.push('os trechos estavam fora de ordem — pus na sequência em que aconteceram');
  return r;
}
/** O pedido fala em mudar a ordem? */
const pedeOutraOrdem = (pedido) => /\b(come[cç]\w* (pel|com) ?[oa]? ?(final|fim|desfecho|resultado|cl[ií]max)|fora de ordem|outra ordem|de tr[aá]s pra|invert\w*|flash ?(back|forward)|(mud|troc)\w* a ordem|start with the (end|climax)|reverse order|out of order)/i.test(String(pedido || ''));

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

/**
 * Os cortes na batida (12/12, o Gemini: "beat-sync"): com uma música por baixo, cada emenda entre dois trechos de
 * vídeo vai para a batida mais próxima, se estiver a até 0,25 s e a borda nova não cair no meio de uma fala. Muda só o
 * fim do trecho (e o começo do seguinte, quando os dois são emendados do mesmo arquivo).
 */
function encaixarNaBatida(video, audio, arquivos, avisos) {
  const { batidas } = require('./editor-ia');
  const porId = (id) => arquivos.find((a) => a.id === id);
  const musica = audio.find((t) => t.tipo === 'musica' && porId(t.arquivo)?.analise?.ritmo);
  if (!musica || video.length < 2) return;
  const noFinal = batidas(porId(musica.arquivo).analise.ritmo, musica.de, musica.ate).map((b) => musica.em + (b - musica.de));
  let feitos = 0;
  for (let k = 0; k < video.length - 1; k += 1) {
    const emenda = iniciosNoFinal(video)[k + 1];
    const alvo = noFinal.reduce((m, b) => (Math.abs(b - emenda) < Math.abs(m - emenda) ? b : m), Infinity);
    const delta = alvo - emenda;
    if (!(Math.abs(delta) <= 0.25) || Math.abs(delta) < 0.02) continue;
    const t = video[k];
    const novoAte = arred(t.ate + delta * (t.velocidade || 1));
    const dur = porId(t.arquivo)?.analise?.medidas?.duracao ?? Infinity;
    const naFala = falasComFim(porId(t.arquivo)?.analise?.falas).some((f) => novoAte > f.ini + 0.05 && novoAte < f.fim - 0.05);
    if (novoAte > dur || novoAte - t.de < MIN_TRECHO || naFala) continue;
    const prox = video[k + 1];
    if (prox.arquivo === t.arquivo && Math.abs(prox.de - t.ate) < 0.05) {
      if (prox.ate - novoAte < MIN_TRECHO) continue;
      prox.de = novoAte;
    }
    t.ate = novoAte;
    feitos += 1;
  }
  if (feitos) avisos.push(`${feitos} corte${feitos > 1 ? 's' : ''} encaixado${feitos > 1 ? 's' : ''} na batida da música`);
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
    enquadramento: plano.enquadramento,
    ...(comEnquadrar ? { fps: plano.fps, compressao: plano.compressao, codec: plano.codec, saida: plano.saida } : {}),
    video: plano.video.map((v) => ({ arquivo: n(v.arquivo), de: t(v.de), ate: t(v.ate), volume_db: v.db, transicao: v.transicao, ...(v.velocidade ? { velocidade: v.velocidade } : {}), ...(v.mudo ? { sem_som: true } : {}), ...(v.efeitos?.length ? { efeitos: v.efeitos } : {}), ...(comEnquadrar && v.enquadrarManual ? { enquadrar: v.enquadrar } : {}), nota: v.nota })),
    audio: plano.audio.map((v) => ({ arquivo: n(v.arquivo), tipo: v.tipo, de: t(v.de), ate: t(v.ate), entra_em: t(v.em), volume_db: v.db, ...(v.intensidade?.length ? { intensidade: v.intensidade.map((m) => ({ de: t(m.de), ate: t(m.ate), volume_db: m.db })) } : {}), ...(v.efeitos?.length ? { efeitos: v.efeitos } : {}), nota: v.nota })),
    textos: (plano.textos || []).map((x) => ({ texto: x.texto, de: t(x.de), ate: t(x.ate), estilo: x.estilo, posicao: x.posicao })),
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
  if (m) return Number(m[1].replace(',', '.')) * 60;
  // 12/12: "faz um Short" sem duração = até 60 s (o modelo deixou 1:17 de 1:22 num pedido de Short)
  return /\b(shorts?|reels?|tik ?tok)\b/.test(t) ? 60 : null;
}

/** O pedido ao modelo: o projeto, o plano atual, a conversa e o pedido (vazio = a IA decide sozinha). */
function mensagensDoPlano({ arquivos, plano = null, conversa = [], pedido = '', idioma = 'pt', correcao = '' }) {
  const en = idioma === 'en';
  const sistema = [
    en ? 'You are a creative, experienced video editor. You build the edit as data.' : 'Você é um editor de vídeo criativo e experiente. Você monta a edição em dados.',
    en
      ? 'Rules: "video" is the main track: the clips play in this order, one after the other, each with its own sound (volume_db: 0 keeps it as is). "audio" are the tracks on top (music, narration): "de"/"ate" are times inside that file and "entra_em" is the time in the FINAL video where it starts. Files are numbered as in the analysis (Arquivo 1, 2…). Times as mm:ss. Cut on scene changes or silences, never in the middle of a sentence. Pacing: cut dead time — waiting, reloading, walking with nothing happening. Use the "Picos de som" to find the action and start the clip 1.5 to 2 s before the first peak of a sequence. A wait that tells the story but is long can have "velocidade" 2 or 3 (only without speech); normal is 1. Put the strongest moment of the video on the music drop (set the music "entra_em" so the drop lands on it); the code snaps the cuts to the beat. Volume: every file arrives at the same level (the editor levels them first), so volume_db 0 = the standard level, the same as the video speech; background music between -10 and -6, narration 0. Use "intensidade" on music tracks to bring it to life: the music rises (volume_db -2 to +3) on strong moments without speech — a play, a turn, the climax, the ending — and goes back afterwards; de/ate of each moment in final-video time. To change the music volume in parts of the video, use "intensidade" on the same track — never cut the music into pieces with different volumes. A video clip already carries its own sound: never put in "audio" a file that is in "video". In "audio", "tipo" says what it is: "musica" (drops by itself under speech — no need to lower it by hand), "narracao" (a voice: the video sound drops by itself while it speaks) or "efeito". Music around -8 dB, narration around 0 dB; still, do not put two important voices at the same time. The "transicao" of each video clip is how it enters after the previous one: "corte" (default), "dissolver" (crossfade, for a change of subject or time) or "escurecer" (through black, to close a chapter); use transitions sparingly. "formato": "16:9" (YouTube), "9:16" (Shorts/Reels/TikTok — the crop follows the person) or "1:1". In vertical or 1:1, "enquadramento": "recortar" (the window follows the person — good for someone talking to the camera) or "inteiro" (the whole image over a blurred copy of itself — use for gameplay, screen recordings or anything with a HUD, scoreboard or text at the edges). "cor": "natural", "cinema", "vivo", "quente", "frio" or "preto e branco". An edited video is shorter than the material: pick only the best moments (usually 20 to 40% of it) unless the request gives another length; respect the requested length. Clips of the same video play in the order things happened. "sem_som": true mutes a clip. "efeitos" (per clip, few): "zoom_lento" on calm shots, "zoom_rapido" or "tremor" on an impact, "flash" on a strong cut. "textos": at most an opening title and one or two highlights, short, with times in the final video. Use ONLY what is in the analysis.'
      : 'Regras: "video" é a trilha principal: os trechos tocam nessa ordem, um depois do outro, cada um com o seu som (volume_db: 0 mantém). "audio" são as trilhas por cima (música, narração): "de"/"ate" são tempos dentro daquele arquivo e "entra_em" é o tempo no vídeo FINAL em que ele começa. Os arquivos são numerados como na análise (Arquivo 1, 2…). Tempos em mm:ss. Corte nas trocas de cena ou nos silêncios, nunca no meio de uma frase. Ritmo: corte o tempo morto — espera, recarga, andar sem nada acontecer. Use os "Picos de som" para achar a ação e comece o trecho 1,5 a 2 s antes do primeiro pico de uma sequência. Uma espera que conta a história mas é longa pode ficar com "velocidade" 2 ou 3 (só sem fala); o normal é 1. Ponha o momento mais forte do vídeo no drop da música ("entra_em" da música de modo que o drop caia nele); o código encaixa os cortes na batida. Volume: todos os arquivos já chegam no mesmo nível (o editor nivela antes), então volume_db 0 = o nível padrão, igual à fala do vídeo; música de fundo entre -10 e -6, narração 0. Use "intensidade" nas trilhas de música para dar vida: a música sobe (volume_db -2 a +3) nos momentos fortes sem fala — uma jogada, uma virada, o clímax, o fim — e volta depois; de/ate de cada momento no tempo do vídeo final. Para mudar o volume da música em partes do vídeo, use "intensidade" na mesma trilha — nunca corte a música em pedaços com volumes diferentes. O som de um trecho de vídeo já vai junto com ele: nunca ponha em "audio" um arquivo que está em "video". Em "audio", "tipo" diz o que é: "musica" (abaixa sozinha quando alguém fala — não precisa baixar à mão), "narracao" (uma voz: o som do vídeo abaixa sozinho enquanto ela fala) ou "efeito". Música perto de -8 dB e narração perto de 0 dB; mesmo assim, não ponha duas vozes importantes ao mesmo tempo. "transicao" de cada trecho de vídeo é como ele entra depois do anterior: "corte" (o padrão, seco), "dissolver" (um quadro se funde no outro, bom para mudar de assunto ou de tempo) ou "escurecer" (passa pelo preto, bom para fechar um capítulo); use transições com moderação. "formato": "16:9" (YouTube), "9:16" (Shorts, Reels, TikTok — o recorte segue a pessoa sozinho) ou "1:1". No vertical ou no 1:1, "enquadramento": "recortar" (a janela segue a pessoa — bom para quem fala para a câmera) ou "inteiro" (a imagem toda sobre ela mesma desfocada — use em gameplay, tela de computador ou qualquer vídeo com HUD, placar ou texto nas bordas). "cor": "natural", "cinema" (contraste, tons frios e quentes, documentário), "vivo", "quente", "frio" ou "preto e branco". Um vídeo editado é mais curto que o material: escolha só os melhores momentos (em geral 20 a 40% do material), a não ser que o pedido diga outra duração; respeite a duração pedida. Os trechos do mesmo vídeo tocam na ordem em que as coisas aconteceram. "sem_som": true tira o som de um trecho. "efeitos" (por trecho, poucos): "zoom_lento" em cena calma, "zoom_rapido" ou "tremor" num impacto, "flash" num corte forte. "textos": no máximo um título de abertura e um ou dois destaques, curtos, com os tempos do vídeo final. Use SÓ o que está na análise.',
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
  const base = previa ? 360 : parseInt(plano.qualidade, 10) || 1080;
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
  retro: EFEITOS.retro.f(),
  sepia: EFEITOS.sepia.f(),
  noite: EFEITOS.noite.f(),
};

/**
 * A imagem de um trecho no tamanho da saída. Mais largo que a saída (16:9 → 9:16): recorta em volta da pessoa
 * (enquadrar: 0 a 100). Mais estreito (um vídeo de celular num 16:9): a imagem no centro, sobre ela mesma desfocada.
 */
function imagemDoTrecho(entrada, t, arquivo, { w, h }, rotulo, { inteiro = false, velocidade = 1, fps = 30, batida = null } = {}) {
  let [sw, sh] = String(arquivo?.analise?.medidas?.resolucao || '').split('x').map(Number);
  // as faixas pretas que já vêm no vídeo saem antes de tudo (12/12)
  // a faixa de cinema simétrica (em cima e embaixo, iguais) num vídeo do mesmo formato da saída faz parte do visual e
  // fica; a de um lado só (a barra do gravador do celular) ou num formato diferente da saída sai
  const recorte = (() => {
    const r = arquivo?.analise?.medidas?.recorte;
    if (!r || !sw || !sh) return null;
    const [rw, rh, rx, ry] = r.split(':').map(Number);
    const simetrica = Math.abs(ry - (sh - rh - ry)) <= 4 && Math.abs(rx - (sw - rw - rx)) <= 4;
    return simetrica && Math.abs(sw / sh - w / h) <= 0.01 ? null : r;
  })();
  let ini = `[${entrada}:v]`;
  if (recorte) {
    [sw, sh] = recorte.split(':').map(Number);
    ini = `[${entrada}:v]crop=${recorte},`;
  }
  const efeitos = filtrosDosEfeitos(t.efeitos, { w, h, fps, dur: (t.ate - t.de) / velocidade || 1, batida, r: rotulo });
  const fim = `${velocidade !== 1 ? `setpts=(PTS-STARTPTS)/${velocidade},` : ''}fps=${fps},format=yuv420p,${efeitos ? `setpts=PTS-STARTPTS,${efeitos},format=yuv420p,` : ''}setsar=1,settb=AVTB,setpts=PTS-STARTPTS[${rotulo}]`;
  const alvo = w / h;
  // mais largo que a saída e "recortar": a janela segue a pessoa
  if (!inteiro && sw && sh && sw / sh > alvo + 0.01) {
    const cw = Math.min(sw, Math.round((sh * alvo) / 2) * 2);
    const x = Math.round(Math.max(0, Math.min(sw - cw, ((t.enquadrar ?? 50) / 100) * sw - cw / 2)));
    return `${ini}crop=${cw}:${sh}:${x}:0,scale=${w}:${h},${fim}`;
  }
  // de formato diferente (ou "inteiro", para gameplay com o HUD): a imagem toda no centro, sobre ela mesma desfocada
  if (sw && sh && Math.abs(sw / sh - alvo) > 0.01) {
    return `${ini}split=2[${rotulo}f][${rotulo}b];[${rotulo}b]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=20:2[${rotulo}g];[${rotulo}f]scale=${w}:${h}:force_original_aspect_ratio=decrease[${rotulo}p];[${rotulo}g][${rotulo}p]overlay=(W-w)/2:(H-h)/2,${fim}`;
  }
  return `${ini}scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,${fim}`;
}

/** Os trechos com fala no vídeo final: os do som do vídeo (não abafado) e os das narrações. Juntos quando quase encostam. */
function intervalosDeFala(plano, porId) {
  // as falas do Whisper e, no vídeo com a voz separada pelo Demucs, todo trecho com voz (a call que o Whisper não pegou)
  const vozes = (an) => [...falasComFim(an?.falas), ...(an?.voz || []).map((v) => ({ ini: v.de, fim: v.ate }))];
  const doArquivo = (id, de, ate, desloc, v = 1) => vozes(porId(id)?.analise).filter((f) => f.fim > de && f.ini < ate).map((f) => [(Math.max(f.ini, de) - de) / v + desloc, (Math.min(f.fim, ate) - de) / v + desloc]);
  const inicios = iniciosNoFinal(plano.video);
  const video = plano.video.flatMap((t, i) => (t.db > -20 && !t.mudo ? doArquivo(t.arquivo, t.de, t.ate, inicios[i], t.velocidade || 1) : []));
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
  const fps = previa ? 30 : plano.fps || 30;
  // o pulso bate com a música: quanto falta da batida no começo de cada trecho
  const musica = plano.audio.find((t) => t.tipo === 'musica' && porId(t.arquivo)?.analise?.ritmo);
  const ritmo = musica && porId(musica.arquivo).analise.ritmo;
  const inicios = iniciosNoFinal(plano.video);
  plano.video.forEach((t, i) => {
    const a = porId(t.arquivo);
    const v = t.velocidade || 1;
    const dur = durNoFinal(t);
    entradas.push('-ss', String(t.de), '-t', String(arred(t.ate - t.de)), '-i', a.caminho);
    const k = nEntradas() - 1;
    filtros.push(imagemDoTrecho(k, t, a, tamanho, `v${i}`, { inteiro: plano.enquadramento === 'inteiro', velocidade: v, fps, batida: ritmo ? { periodo: ritmo.periodo, desloc: ((((inicios[i] - musica.em + musica.de - ritmo.primeira) % ritmo.periodo) + ritmo.periodo) % ritmo.periodo) } : null }));
    if (a.analise.medidas.semAudio || t.mudo) {
      entradas.push('-f', 'lavfi', '-t', String(dur), '-i', 'anullsrc=r=48000:cl=stereo');
      filtros.push(`[${k + 1}:a]${AFORMAT},asetpts=PTS-STARTPTS[a${i}]`);
    } else {
      const som = filtrosDosEfeitos(t.efeitos, null, true);
      filtros.push(`[${k}:a]${AFORMAT},volume=${arred(t.db + ganhoDoNivel(a))}dB,${som ? `${som},` : ''}${ATEMPO[v] || ''}apad,atrim=0:${dur},asetpts=PTS-STARTPTS[a${i}]`);
    }
  });
  // a emenda, um trecho por vez: corte (concat) ou transição (xfade + acrossfade, 0,5 s sobrepostos)
  let v = 'v0';
  let a = 'a0';
  let comprimento = durNoFinal(plano.video[0]);
  plano.video.slice(1).forEach((t, j) => {
    const i = j + 1;
    const dur = durNoFinal(t);
    const td = durTransicao(t);
    if (t.transicao === 'corte') {
      filtros.push(`[${v}][${a}][v${i}][a${i}]concat=n=2:v=1:a=1[V${i}][A${i}]`);
      comprimento = arred(comprimento + dur);
    } else {
      filtros.push(`[${v}][v${i}]xfade=transition=${TRANS[t.transicao].x}:duration=${td}:offset=${arred(comprimento - td)}[V${i}]`);
      filtros.push(`[${a}][a${i}]acrossfade=d=${td}[A${i}]`);
      comprimento = arred(comprimento + dur - td);
    }
    v = `V${i}`;
    a = `A${i}`;
  });
  const cor = FILTRO_DE_COR[plano.cor] || '';
  const textos = filtrosDeTexto(plano.textos, tamanho).join(',');
  filtros.push(`[${v}]${cor ? `${cor},` : ''}${textos ? `${textos},` : ''}fade=t=in:st=0:d=0.4,fade=t=out:st=${arred(Math.max(0, comprimento - 0.6))}:d=0.6,format=yuv420p[vfim]`);

  // as trilhas por cima, por tipo
  const grupos = { musica: [], narracao: [], efeito: [] };
  plano.audio.forEach((t, j) => {
    const arq = porId(t.arquivo);
    const dur = arred(t.ate - t.de);
    entradas.push('-ss', String(t.de), '-t', String(dur), '-i', arq.caminho);
    const k = nEntradas() - 1;
    const atraso = Math.round(t.em * 1000);
    const suave = t.tipo === 'musica' ? `,afade=t=in:d=0.8,afade=t=out:st=${arred(Math.max(0, dur - 1.2))}:d=1.2` : '';
    filtros.push(`[${k}:a]${AFORMAT},volume=${arred(t.db + ganhoDoNivel(arq))}dB${(t.efeitos || []).length ? `,${filtrosDosEfeitos(t.efeitos, null, true)}` : ''}${suave},adelay=${atraso}|${atraso},asetpts=PTS-STARTPTS${volumeDosMomentos(t)}[x${j}]`);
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

  // só o áudio (MP3): a imagem não é gravada
  if (!previa && plano.saida === 'audio') return ['-hide_banner', '-y', ...entradas, '-filter_complex', `${filtros.join(';')};[vfim]nullsink`, '-map', '[afim]', '-c:a', 'libmp3lame', '-b:a', '256k', saida];
  // a prévia (12/12): 360p no preset mais rápido — é para ver e ouvir a mudança, não para guardar
  const hevc = !previa && plano.codec === 'hevc';
  const q = { menor: 5, boa: 0, maxima: -4 }[plano.compressao] || 0;
  const video = codificador === 'h264_nvenc'
    ? ['-c:v', hevc ? 'hevc_nvenc' : 'h264_nvenc', '-preset', previa ? 'p1' : 'p5', '-rc', 'vbr', '-cq', previa ? '30' : String(21 + q + (hevc ? 3 : 0)), '-b:v', '0']
    : ['-c:v', hevc ? 'libx265' : 'libx264', '-preset', previa ? 'ultrafast' : 'veryfast', '-crf', previa ? '30' : String(20 + q + (hevc ? 3 : 0))];
  return ['-hide_banner', '-y', ...entradas, '-filter_complex', filtros.join(';'), '-map', '[vfim]', '-map', '[afim]', ...video, ...(hevc ? ['-tag:v', 'hvc1'] : []), '-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '192k', '-movflags', '+faststart', saida];
}

/** Exporta o plano; com a NVENC falhando (placa sem ela), refaz no processador. */
async function exportar(plano, arquivos, { ffmpeg, pasta, signal, emitir = () => {}, previa = false, saida: saidaPedida = null }) {
  if (!plano?.video?.length) throw new Error('o plano não tem trechos de vídeo');
  const porId = (id) => arquivos.find((a) => a.id === id);
  for (const t of [...plano.video, ...plano.audio]) if (!porId(t.arquivo) || !fs.existsSync(porId(t.arquivo).caminho)) throw new Error('um arquivo do plano não está mais no computador');
  fs.mkdirSync(pasta, { recursive: true });
  const nome = String(plano.titulo || 'video').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'video';
  const saida = saidaPedida || path.join(pasta, `${nome}-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.${plano.saida === 'audio' ? 'mp3' : 'mp4'}`);
  const rodar = (codificador) => new Promise((ok, falha) => {
    const args = argumentosDaExportacao(plano, porId, { saida, codificador, previa });
    // muitos trechos ou legendas: o grafo passa do limite da linha de comando do Windows (32 mil letras) — vai num arquivo
    const g = args.indexOf('-filter_complex');
    if (args[g + 1].length > 8000) {
      fs.writeFileSync(`${saida}.filtro.txt`, args[g + 1]);
      args.splice(g, 2, '-/filter_complex', `${saida}.filtro.txt`);
    }
    const p = spawn(ffmpeg, args, { windowsHide: true, signal });
    let log = '';
    p.stderr.on('data', (d) => {
      log = (log + d).slice(-4000);
      const m = /time=(\d+):(\d+):(\d+\.\d+)/.exec(String(d));
      if (m && plano.duracao) emitir({ texto: `Exportando… ${Math.min(99, Math.round(((+m[1] * 3600 + +m[2] * 60 + +m[3]) / plano.duracao) * 100))}%` });
    });
    p.on('error', falha);
    p.on('close', () => fs.rm(`${saida}.filtro.txt`, { force: true }, () => {}));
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

module.exports = { FPS, COMPRESSOES, CODECS, SAIDAS, MIN_TRECHO, arred, falasComFim, naOrdemDosFatos, pedeOutraOrdem, VELOCIDADES, durNoFinal, durTransicao, ENQUADRAMENTOS, imagemDoTrecho, NIVEL_PADRAO, ganhoDoNivel, momentosValidos, volumeDosMomentos, FORMATOS, QUALIDADES, CORES, TRANSICOES, TIPOS_DE_AUDIO, duracaoDoVideo, iniciosNoFinal, enquadramentoDoTrecho, ESQUEMA, segundos, duracaoPedida, conferirPlano, encaixarNasFalas, planoParaOModelo, mensagensDoPlano, argumentosDaExportacao, tamanhoDaSaida, intervalosDeFala, exportar };
