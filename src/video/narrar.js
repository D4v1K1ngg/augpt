'use strict';

/**
 * Narrar um vídeo sem som (12/12, Davi: "prepara o Studio IA para narrar vídeos sem sons igual a esse"; o piloto do
 * Chernobyl: 15 s, sem faixa de áudio, as frases escritas na imagem).
 *  1. o roteiro: as frases escritas na imagem, lidas pelo Tesseract com o tempo de cada uma (lerLegendaDaImagem); sem
 *     texto na imagem, o modelo principal escreve pelo que o Qwen3-VL viu (mensagensDoRoteiro);
 *  2. a voz (gravarNarracao): tudo lido DE UMA VEZ, direto na voz escolhida, e cortado nas frases pelo tempo das
 *     palavras do Whisper (src/dublagem/leitura.js). Frase a frase, cada geração recomeçava a entonação;
 *  3. o encaixe (encaixarNarracao): o vídeo desacelera onde a frase não cabe, ou a voz acelera (a mesma velocidade em
 *     todas, para o ritmo não mudar).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { mmss } = require('./ver-video');
const { rodar, parecidas, dividirPalavras, aparar, textoCorrido, lerDeUmaVez, NIVEL_DA_VOZ } = require('../dublagem/leitura');

const arred = (n) => Math.round(n * 100) / 100;

/* ------------------------------ 1. o texto escrito na imagem ------------------------------ */

/** As linhas de texto de um quadro, pelo TSV do Tesseract: só palavras lidas com confiança, e linhas com cara de frase. */
function linhasDoTsv(tsv) {
  const linhas = new Map();
  for (const l of String(tsv).split(/\r?\n/)) {
    const c = l.split('\t');
    if (c[0] !== '5' || c.length < 12) continue;
    const conf = Number(c[10]);
    const texto = c[11].trim();
    if (!texto || conf < 55) continue;
    const chave = c.slice(1, 5).join('.');
    if (!linhas.has(chave)) linhas.set(chave, { topo: Number(c[7]), altura: 0, palavras: [], conf: 0 });
    const x = linhas.get(chave);
    x.topo = Math.min(x.topo, Number(c[7]));
    x.altura = Math.max(x.altura, Number(c[9]));
    x.palavras.push(texto);
    x.conf += conf;
  }
  const r = [];
  for (const x of linhas.values()) {
    const texto = x.palavras.join(' ').replace(/\s+([,.;:!?])/g, '$1').replace(/^[^\p{L}\p{N}"“¿¡-]+|[|_~^]+$/gu, '').trim();
    const letras = (texto.match(/\p{L}/gu) || []).length;
    // o desenho do fundo vira letras soltas: fica a linha com 2 palavras ou mais, maioria de letras e boa confiança
    const palavras = texto.split(' ').filter((p) => /\p{L}{2,}/u.test(p)).length;
    if (palavras < 2 || letras < 6 || letras < texto.replace(/[\s\d]/g, '').length * 0.7 || x.conf / x.palavras.length < 70) continue;
    r.push({ texto, topo: x.topo, altura: x.altura, maiusculas: texto === texto.toUpperCase() });
  }
  return r.sort((a, b) => a.topo - b.topo);
}

/** As linhas da legenda num quadro. A chamada curta em maiúsculas ("REATOR 4") só conta quando não há frase normal. */
function legendaDoQuadro(tsv) {
  const linhas = linhasDoTsv(tsv);
  const frases = linhas.filter((l) => !l.maiusculas);
  return (frases.length ? frases : linhas).map((l) => l.texto);
}

/** As linhas que ficam quase o vídeo inteiro na tela (marca-d'água, nome do canal): não são fala. */
function semAsFixas(quadros, fps) {
  if (quadros.length / fps <= 12) return quadros;
  const vistas = []; // { texto, n }
  for (const linhas of quadros) for (const texto of linhas) {
    const v = vistas.find((x) => parecidas(x.texto, texto) >= 0.75);
    if (v) v.n += 1;
    else vistas.push({ texto, n: 1 });
  }
  const fixas = vistas.filter((v) => v.n > quadros.length * 0.6);
  return fixas.length ? quadros.map((linhas) => linhas.filter((t) => !fixas.some((f) => parecidas(f.texto, t) >= 0.75))) : quadros;
}

/**
 * As linhas de cada quadro → as frases com o tempo. O mesmo texto em quadros seguidos é uma frase (fica a leitura que
 * mais se repetiu); o que aparece em menos de 0,6 s é ruído.
 */
function frasesDosQuadros(quadros, fps) {
  const textos = semAsFixas(quadros, fps).map((linhas) => linhas.join(' '));
  const grupos = [];
  textos.forEach((t, i) => {
    if (!t) return;
    // quadros mal lidos no meio (até 1 s) não partem a frase
    const u = grupos.slice(-8).reverse().find((g) => i - g.ate <= fps + 1 && g.leituras.some((l) => parecidas(l, t) >= 0.6));
    if (u) (u.leituras.push(t), (u.ate = i));
    else grupos.push({ de: i, ate: i, leituras: [t] });
  });
  return grupos
    .filter((g) => g.leituras.length >= Math.max(2, 0.6 * fps))
    .map((g) => {
      const vezes = (t) => g.leituras.filter((l) => l === t).length;
      return { s: arred(g.de / fps), fim: arred((g.ate + 1) / fps), texto: [...new Set(g.leituras)].sort((a, b) => vezes(b) - vezes(a) || b.length - a.length)[0] };
    });
}

/** Lê as frases escritas na parte de baixo do vídeo. [] quando não há legenda na imagem. */
async function lerLegendaDaImagem(video, { ffmpeg, tesseract, duracao, signal, emitir = () => {} }) {
  const fps = duracao <= 180 ? 4 : duracao <= 600 ? 2 : 1;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-legenda-'));
  try {
    emitir({ texto: 'Procurando frases escritas na imagem…' });
    await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-an', '-vf', `fps=${fps}:round=up,crop=iw:ih*0.42:0:ih*0.58,scale=1280:-2,format=gray,negate`, '-frames:v', '3600', path.join(tmp, 'q%05d.png')], { signal });
    const quadros = fs.readdirSync(tmp).filter((f) => f.endsWith('.png')).sort();
    const textos = new Array(quadros.length).fill([]);
    let proximo = 0;
    let feitos = 0;
    const trabalhar = async () => {
      while (proximo < quadros.length) {
        const i = proximo;
        proximo += 1;
        if (signal?.aborted) throw new Error('interrompida');
        textos[i] = legendaDoQuadro(await tesseract.lerTsv(path.join(tmp, quadros[i])));
        feitos += 1;
        if (feitos % 20 === 0) emitir({ texto: `Lendo as frases da imagem… ${Math.round((feitos / quadros.length) * 100)}%` });
      }
    };
    await Promise.all(Array.from({ length: Math.max(2, Math.min(8, os.cpus().length >> 1)) }, trabalhar));
    return frasesDosQuadros(textos, fps);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** É a legenda do vídeo (cobre ao menos 30% dele) ou só um texto que passou: o placar do jogo, os créditos? */
const ehLegenda = (frases, duracao) => frases.reduce((t, f) => t + f.fim - f.s, 0) >= duracao * 0.3;

/* ------------------------------ 1b. o roteiro escrito pela IA ------------------------------ */

const LETRAS_POR_SEGUNDO = 13; // a narração calma do OmniVoice fica entre 14 e 17
const ESQUEMA_ROTEIRO = {
  type: 'object',
  properties: { falas: { type: 'array', maxItems: 60, items: { type: 'object', properties: { inicio: { type: 'string' }, texto: { type: 'string' } }, required: ['inicio', 'texto'] } } },
  required: ['falas'],
};

function mensagensDoRoteiro({ nome, duracao, cenas = [], visto = '', legenda = [], pedido = '', idioma = 'pt', correcao = '' }) {
  const letras = Math.round(duracao * LETRAS_POR_SEGUNDO * 0.85);
  const sistema = [
    'Você escreve a narração de um vídeo. Uma voz vai ler o texto por cima das imagens.',
    `Escreva ${idioma === 'en' ? 'em inglês' : 'em português do Brasil'}, em frases completas e curtas, com o tom de quem conta a história para o público.`,
    'Cada fala começa no momento do vídeo de que ela trata. "inicio" é esse tempo, em mm:ss.',
    'Conte o que a cena mostra e o que o pedido disser. Nomes, datas e números só entram se estiverem no material ou no pedido.',
    `O vídeo tem ${mmss(duracao)}. A voz lê cerca de ${LETRAS_POR_SEGUNDO} letras por segundo: some no máximo ${letras} letras, e cada fala precisa caber no tempo até a próxima.`,
  ].join('\n');
  const usuario = [
    `Vídeo: "${nome}"`,
    visto ? `O que aparece:\n${String(visto).slice(0, 14000)}` : '',
    legenda.length ? `Texto escrito na imagem:\n${legenda.map((f) => `[${mmss(f.s)}] ${f.texto}`).join('\n')}` : '',
    cenas.length ? `Trocas de cena (s): ${cenas.slice(0, 60).join(' ')}` : '',
    pedido ? `Pedido de quem fez o vídeo: ${pedido}` : 'Escreva a narração.',
    correcao,
  ].filter(Boolean).join('\n\n');
  return [{ role: 'system', content: sistema }, { role: 'user', content: usuario }];
}

const emSegundos = (t) => (typeof t === 'number' ? t : String(t ?? '').trim().replace(',', '.').split(':').reduce((s, x) => s * 60 + Number(x), 0));
/** As falas limpas, em ordem, dentro do vídeo — venham do modelo ou da tela: [{ s, texto }]. */
function conferirFalas(falas, duracao) {
  const r = (Array.isArray(falas) ? falas : [])
    .map((f) => ({ s: emSegundos(f?.s ?? f?.inicio), texto: textoCorrido(f?.texto).slice(0, 5000) }))
    .filter((f) => f.texto && /[\p{L}\p{N}]/u.test(f.texto) && Number.isFinite(f.s) && f.s >= 0 && f.s < duracao)
    .sort((a, b) => a.s - b.s)
    .slice(0, 600);
  // duas no mesmo instante: a segunda entra depois da primeira
  r.forEach((f, i) => (f.s = arred(i ? Math.max(f.s, r[i - 1].s + 0.3) : f.s)));
  return r.filter((f) => f.s < duracao);
}
const letrasDe = (falas) => falas.reduce((n, f) => n + f.texto.length, 0);
const passouDoTempo = (falas, duracao) => letrasDe(falas) > duracao * LETRAS_POR_SEGUNDO * 1.15;

/* ------------------------------ 2. a voz ------------------------------ */

/**
 * As frases faladas, na mesma voz do começo ao fim: { falas: [Int16Array], taxa, nota, separadas }. A frase que o
 * Whisper não reconheceu na leitura é refeita na mesma voz; sem o Whisper, vai frase a frase.
 * deps: { ffmpeg, whisper, estudio, chatStream, host, model, numCtx, signal, emitir }.
 */
async function gravarNarracao(textos, { voz = {}, para = 'pt' }, deps) {
  const { ffmpeg, estudio, signal, emitir = () => {} } = deps;
  const diretor = require('../dublagem/diretor');
  emitir({ texto: 'Conferindo a pronúncia dos nomes estrangeiros…' });
  const { mapa } = await diretor.pronuncia(textos, { chatStream: deps.chatStream, host: deps.host, model: deps.model, numCtx: deps.numCtx, signal, para }).catch(() => ({ mapa: {} }));
  const ditos = diretor.aplicarPronuncia(textos, mapa);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-narracao-'));
  try {
    // as mesmas opções do Estúdio, até o idioma (forçar 'portuguese' sorteia outra voz): a narração sai igual à de lá
    const continuaDe = await estudio.vozFixa(voz, { para, emitir });
    const opcoes = { ...voz, legenda: false, ...(continuaDe ? { continuaDe } : {}) };
    const l = await lerDeUmaVez({ ditos, escritos: textos, opcoes, para, pasta: tmp }, { ...deps, emitir });
    const falas = l ? l.falas : new Array(textos.length).fill(null);
    let taxa = l?.taxa || 24000;
    const faltam = falas.flatMap((f, i) => (f ? [] : [i]));
    if (faltam.length) {
      emitir({ texto: `Gravando ${faltam.length} frases separadas…` });
      const r = await (l ? l.refazer(faltam.map((i) => ditos[i])) : estudio.falas(opcoes, faltam.map((i) => ditos[i])));
      taxa = r.taxa;
      for (const [k, i] of faltam.entries()) {
        const b = await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', r.partes[k].arquivo, '-ac', '1', '-ar', String(taxa), '-f', 's16le', '-'], { signal });
        falas[i] = aparar(new Int16Array(b.buffer, b.byteOffset, b.length >> 1), taxa);
      }
      fs.rmSync(r.tmp, { recursive: true, force: true });
    }
    return { falas, taxa, separadas: faltam.length, pronuncias: mapa, nota: l ? Math.round((l.notas.reduce((a, b) => a + b, 0) / l.notas.length) * 100) : null };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/* ------------------------------ 3. o encaixe no vídeo ------------------------------ */

const RESPIRO = 0.25;
const MAIS_LENTO = 2; // a imagem desacelera até a metade; o que ainda faltar, o último quadro do trecho espera parado

/**
 * Onde cada frase entra. `espera`: o vídeo espera a voz → `trechos` [{ de, ate, fator, segurar }] do vídeo novo. Sem
 * espera, o vídeo não muda: a voz acelera (até 1,25×, todas juntas) e, se ainda faltar, a frase seguinte atrasa.
 */
function encaixarNarracao(inicios, duracoes, total, { espera = true } = {}) {
  const ate = (i) => inicios[i + 1] ?? total;
  if (!espera) {
    const precisa = duracoes.map((d, i) => d / Math.max(0.3, ate(i) - inicios[i] - 0.12));
    const velocidade = arred(Math.min(1.25, Math.max(1, ...precisa)));
    const em = [];
    duracoes.forEach((_d, i) => em.push(arred(i ? Math.max(inicios[i], em[i - 1] + duracoes[i - 1] / velocidade + 0.08) : inicios[i])));
    // a última frase passou do fim: o último quadro espera ela acabar (a voz nunca é cortada)
    const falta = arred(em[em.length - 1] + duracoes[duracoes.length - 1] / velocidade + 0.15 - total);
    return { velocidade, em, trechos: falta > 0.1 ? [{ de: 0, ate: total, fator: 1, segurar: falta }] : null, duracao: falta > 0.1 ? arred(total + falta) : total };
  }
  const trechos = [];
  const em = [];
  let pos = 0;
  if (inicios[0] > 0.05) (trechos.push({ de: 0, ate: inicios[0], fator: 1, segurar: 0 }), (pos = inicios[0]));
  inicios.forEach((s, i) => {
    const de = i === 0 && s <= 0.05 ? 0 : s;
    const dur = ate(i) - de;
    const precisa = duracoes[i] + RESPIRO + (i === inicios.length - 1 ? 0.35 : 0);
    const fator = precisa > dur * 1.03 ? Math.min(MAIS_LENTO, precisa / dur) : 1;
    const segurar = Math.max(0, precisa - dur * fator);
    em.push(arred(pos));
    trechos.push({ de, ate: ate(i), fator: Math.round(fator * 1000) / 1000, segurar: segurar > 0.03 ? arred(segurar) : 0 });
    pos += dur * fator + (segurar > 0.03 ? segurar : 0);
  });
  return { velocidade: 1, em, trechos: trechos.some((t) => t.fator !== 1 || t.segurar) ? trechos : null, duracao: arred(pos) };
}

/** Os argumentos do ffmpeg para o vídeo que espera a voz. */
function argumentosDaEspera(video, saida, trechos, { fps = 30, comSom = false, codificador = 'h264_nvenc' } = {}) {
  const filtros = [];
  const juntos = [];
  trechos.forEach((t, i) => {
    filtros.push(`[0:v]trim=${t.de}:${t.ate},setpts=${t.fator}*(PTS-STARTPTS),fps=${fps}${t.segurar ? `,tpad=stop_mode=clone:stop_duration=${t.segurar}` : ''}[v${i}]`);
    juntos.push(`[v${i}]`);
    if (!comSom) return;
    filtros.push(`[0:a]atrim=${t.de}:${t.ate},asetpts=PTS-STARTPTS${t.fator !== 1 ? `,atempo=${(1 / t.fator).toFixed(4)}` : ''}${t.segurar ? `,apad=pad_dur=${t.segurar}` : ''}[a${i}]`);
    juntos.push(`[a${i}]`);
  });
  filtros.push(`${juntos.join('')}concat=n=${trechos.length}:v=1:a=${comSom ? 1 : 0}[v]${comSom ? '[a]' : ''}`);
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-filter_complex', filtros.join(';'), '-map', '[v]', ...(comSom ? ['-map', '[a]', '-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '192k'] : []), ...(codificador === 'h264_nvenc' ? ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '18', '-b:v', '0'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17']), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', saida];
}

/**
 * Narra o vídeo. falas: [{ s, texto }]. Grava ao lado dele o áudio da narração (.wav) e, quando o vídeo precisa esperar
 * a voz, a versão dele mais lenta nesses trechos. Devolve { narracao, video (ou null), duracao, falas: [{ s, fim, texto }], … }.
 */
async function narrar({ entrada, falas, voz, para = 'pt', espera = true, medidas }, deps) {
  const { ffmpeg, signal, emitir = () => {} } = deps;
  const inicio = Date.now();
  const lista = conferirFalas(falas, medidas.duracao);
  if (!lista.length) throw new Error('o roteiro está vazio');
  const g = await gravarNarracao(lista.map((f) => f.texto), { voz, para }, deps);
  emitir({ texto: 'Encaixando a narração no vídeo…' });
  const plano = encaixarNarracao(lista.map((f) => f.s), g.falas.map((a) => a.length / g.taxa), medidas.duracao, { espera });
  const base = `${entrada.replace(/\.[^.]+$/, '')}`;
  const marca = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
  const { montarFaixa } = require('../dublagem');
  const raw = path.join(os.tmpdir(), `augpt-narracao-${process.pid}-${marca}.raw`);
  const narracao = `${base}.narracao-${marca}.wav`;
  let video = null;
  try {
    const faixa = montarFaixa(g.falas.map((amostras, i) => ({ inicio: plano.em[i] * 1000 * plano.velocidade, amostras })), { taxa: g.taxa, totalMs: 0 });
    fs.writeFileSync(raw, Buffer.from(faixa.buffer, 0, (faixa.length - g.taxa) * 2)); // sem o segundo de sobra do montarFaixa
    await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 's16le', '-ar', String(g.taxa), '-ac', '1', '-i', raw, '-af', `${plano.velocidade > 1 ? `atempo=${plano.velocidade},` : ''}${NIVEL_DA_VOZ}`, '-ar', '48000', '-c:a', 'pcm_s16le', narracao], { signal });
    if (plano.trechos) {
      video = `${base}.no-tempo-da-voz-${marca}.mp4`;
      emitir({ texto: 'Ajustando o vídeo ao tempo da voz…' });
      const gravar = (codificador) => rodar(ffmpeg, argumentosDaEspera(entrada, video, plano.trechos, { fps: medidas.fps || 30, comSom: !medidas.semAudio, codificador }), { signal });
      await gravar('h264_nvenc').catch((err) => (signal?.aborted ? Promise.reject(err) : gravar('libx264')));
    }
  } catch (err) {
    for (const f of [narracao, video]) if (f) fs.rmSync(f, { force: true });
    throw err;
  } finally {
    fs.rmSync(raw, { force: true });
  }
  return {
    narracao, video, duracao: plano.duracao, velocidade: plano.velocidade, nota: g.nota, separadas: g.separadas, pronuncias: g.pronuncias, segundos: Math.round((Date.now() - inicio) / 1000),
    falas: lista.map((f, i) => ({ s: plano.em[i], fim: arred(plano.em[i] + g.falas[i].length / g.taxa / plano.velocidade), texto: f.texto })),
  };
}

/**
 * A narração na linha do tempo (puro). `ids`: o vídeo original e as versões dele já ajustadas a outra narração. Inteiro
 * na edição, ele dá lugar ao vídeo novo no mesmo lugar (o que vem depois anda junto) e a narração antiga sai. Cortado em
 * pedaços, ou fora da edição: entra inteiro no fim — os tempos da narração são os do vídeo inteiro.
 */
function porNaLinhaDoTempo(plano, { ids, antigas = [], video, duracao, narracao, duracaoDaNarracao, duracaoDe, inicios }) {
  const p = JSON.parse(JSON.stringify(plano));
  p.audio = p.audio.filter((t) => !antigas.includes(t.arquivo));
  const k = p.video.findIndex((t) => ids.includes(t.arquivo) && t.de < 0.1 && t.ate >= duracaoDe(t.arquivo) - 0.25 && !t.velocidade);
  let em = plano.duracao || 0;
  if (k >= 0) {
    em = inicios[k];
    const fim = em + p.video[k].ate - p.video[k].de;
    const anda = duracao - (p.video[k].ate - p.video[k].de);
    Object.assign(p.video[k], { arquivo: video, de: 0, ate: duracao });
    for (const t of p.audio) if (t.em >= fim - 0.05) t.em = arred(t.em + anda);
    for (const t of p.textos || []) if (t.de >= fim - 0.05) (t.de = arred(t.de + anda), t.ate = arred(t.ate + anda));
  } else {
    p.video.push({ arquivo: video, de: 0, ate: duracao, db: 0, transicao: 'corte', nota: 'narrado' });
  }
  p.audio.push({ arquivo: narracao, tipo: 'narracao', de: 0, ate: duracaoDaNarracao, em: arred(em), db: 0, nota: 'narração' });
  return { plano: p, trocado: k >= 0 };
}

module.exports = { parecidas, linhasDoTsv, legendaDoQuadro, frasesDosQuadros, lerLegendaDaImagem, ehLegenda, ESQUEMA_ROTEIRO, mensagensDoRoteiro, conferirFalas, passouDoTempo, dividirPalavras, aparar, gravarNarracao, encaixarNarracao, argumentosDaEspera, narrar, porNaLinhaDoTempo };
