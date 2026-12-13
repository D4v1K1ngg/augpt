'use strict';

/**
 * As ações do Editor IA (12/12, Davi: "o sistema de edição está na maioria das vezes cortando os meus vídeos sem eu
 * pedir… isso só deveria acontecer se eu clicar no botão 'deixar a IA fazer'"). Antes, cada mensagem fazia o modelo
 * reescrever o plano inteiro, e ele cortava e trocava a ordem num pedido de "música mais baixa". Agora:
 *  - o pedido vira uma lista curta de ações sobre a linha do tempo que já está lá; o que ninguém pediu não muda;
 *  - cortar, tirar trecho de vídeo e remontar só passam se o pedido fala nisso (pedeCorte);
 *  - os botões da edição à mão usam as mesmas ações, pelo mesmo caminho.
 * Só "A IA cria" (e um pedido de remontagem, "faz um Short com os melhores momentos") monta o plano do zero.
 */

const P = require('./editor-plano');
const { resumoDoProjeto } = require('./editor-ia');
const { mmss } = require('./ver-video');
const { EFEITOS, TRANSICOES, ESTILOS_DE_TEXTO, POSICOES_DE_TEXTO } = require('./editor-efeitos');

const { arred, segundos, MIN_TRECHO, durNoFinal, durTransicao, iniciosNoFinal, duracaoDoVideo } = P;

/*
 * Cada ação com os seus campos obrigatórios (12/12, teste: com um formato só, o modelo mandava "texto" sem o texto e
 * "tirar_som" sem dizer onde). "trecho" é um número da linha do tempo ("V2", "A1", "T1"), um grupo ("videos",
 * "audios", "todos") ou um intervalo do vídeo final ("00:30-00:40").
 */
const TXT = { type: 'string' };
const NUM = { type: 'number' };
const umDe = (l) => ({ type: 'string', enum: l });
const QUANDO = { de: TXT, ate: TXT, tempo: umDe(['final', 'arquivo']), arquivo: { type: 'integer' } };
const FORMATO_DAS_ACOES = {
  cortar: [QUANDO, ['de', 'ate', 'tempo']],
  manter: [QUANDO, ['de', 'ate', 'tempo']],
  cortar_parados: [{}],
  dividir: [{ de: TXT }],
  tirar: [{ trecho: TXT }],
  mover: [{ trecho: TXT, valor: TXT }],
  tirar_som: [{ trecho: TXT }],
  devolver_som: [{ trecho: TXT }],
  volume: [{ trecho: TXT, volume_db: NUM }],
  velocidade: [{ trecho: TXT, valor: umDe(P.VELOCIDADES.map(String)) }],
  efeito: [{ trecho: TXT, valor: umDe(Object.keys(EFEITOS)) }],
  tirar_efeito: [{ trecho: TXT, valor: umDe([...Object.keys(EFEITOS), 'todos']) }],
  transicao: [{ trecho: TXT, valor: umDe(Object.keys(TRANSICOES)) }],
  texto: [{ texto: TXT, ...QUANDO, estilo: umDe(Object.keys(ESTILOS_DE_TEXTO)), posicao: umDe(Object.keys(POSICOES_DE_TEXTO)) }, ['texto', 'de', 'ate', 'tempo', 'estilo', 'posicao']],
  legendar: [{}],
  tirar_textos: [{}],
  adicionar_audio: [{ arquivo: { type: 'integer' }, de: TXT, volume_db: NUM, valor: umDe(P.TIPOS_DE_AUDIO) }],
  adicionar_video: [{ arquivo: { type: 'integer' } }],
  intensidade: [{ trecho: TXT, ...QUANDO, volume_db: NUM }, ['trecho', 'de', 'ate', 'tempo', 'volume_db']],
  ajuste: [{ valor: umDe([...P.FORMATOS, ...P.CORES, ...P.ENQUADRAMENTOS]) }],
  remontar: [{}],
};
const ACOES = Object.keys(FORMATO_DAS_ACOES);
const ESQUEMA_ACOES = {
  type: 'object',
  properties: {
    acoes: {
      type: 'array',
      maxItems: 12,
      items: { anyOf: Object.entries(FORMATO_DAS_ACOES).map(([acao, [campos, obrigatorios = Object.keys(campos)]]) => ({ type: 'object', properties: { acao: { type: 'string', enum: [acao] }, ...campos }, required: ['acao', ...obrigatorios] })) },
    },
    resposta: { type: 'string' },
  },
  required: ['acoes', 'resposta'],
};
const ESQUEMA_PROPOSTA = {
  type: 'object',
  properties: {
    resumo: { type: 'string' },
    propostas: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'object', properties: { titulo: { type: 'string' }, pedido: { type: 'string' } }, required: ['titulo', 'pedido'] } },
  },
  required: ['resumo', 'propostas'],
};

/**
 * O pedido fala em cortar, encurtar ou montar? "Tira o som", "corta a música" e "não corta nada" não contam: essas
 * frases saem antes da conferência.
 */
function pedeCorte(pedido) {
  const t = String(pedido || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(nao|sem|don'?t|do not|without) (\w+ ){0,2}?(cort|tir|remov|encurt|cut|trim)\w*/g, ' ')
    .replace(/\b(tir|remov|cort|apag|exclu|delet|silenci|mut|cut|reduz|diminu)\w*\s+(\S+\s+){0,3}?(som|sons|audios?|musicas?|barulhos?|ruidos?|voz|vozes|falas?|volume|narracao|legendas?|textos?|titulos?|efeitos?|transic\w+|trilhas?|sound|music|noise|voice|subtitles?|captions?|text)\b/g, ' ');
  return /\b(cort\w*|tir(a|e|ar|em|ando)|remov\w*|apag\w*|exclu\w*|delet\w*|apar(a|e|ar)|encurt\w*|resum\w*|enxug\w*|shorts?|reels?|tik ?tok|trailer|teaser|highlights?|compila\w*|montagem|remont\w*|mont(a|e|ar) (um|uma|o|a)|melhor(es)? (momento|parte|cena|lance|jogada)s?|(deix\w*|fic\w*|mant\w*|us\w*) (so|somente|apenas|com \d)|so (a|o|as|os) (parte|trecho|comeco|inicio|final|cena)|no maximo|mais curto|tempo morto|parad[ao]s?|cut|trim|remove|shorten|delete|best (moments|parts)|only|keep|montage)\b/.test(t);
}

/** O formato da edição pelo do vídeo: deitado, em pé ou quadrado. */
function formatoDe(arquivo) {
  const [w, h] = String(arquivo?.analise?.medidas.resolucao || '16x9').split('x').map(Number);
  return w / h > 1.2 ? '16:9' : w / h < 0.85 ? '9:16' : '1:1';
}
/** A linha do tempo antes de qualquer edição: os vídeos inteiros, na ordem da mídia, sem corte. */
function montagemInicial(arquivos) {
  return P.conferirPlano({ titulo: 'Minha edição', formato: formatoDe(arquivos.find((a) => a.tipo === 'video' && a.analise)), video: arquivos.flatMap((a, i) => (a.tipo === 'video' && a.analise ? [{ arquivo: i + 1, de: 0, ate: a.analise.medidas.duracao }] : [])), audio: [] }, arquivos, { manual: true });
}

/* ------------------------------ as operações ------------------------------ */

/** Tira [a, b) do vídeo final: o que vem depois encosta, na mesma ordem; textos, narração e momentos andam junto. */
function cortarIntervalo(p, a, b) {
  const inicios = iniciosNoFinal(p.video);
  const antes = duracaoDoVideo(p.video);
  const video = [];
  p.video.forEach((t, i) => {
    const ini = inicios[i];
    const fim = ini + durNoFinal(t);
    const v = t.velocidade || 1;
    const lo = Math.max(a, ini);
    const hi = Math.min(b, fim);
    if (hi - lo <= 0.02) {
      video.push(t);
      return;
    }
    if (lo - ini >= MIN_TRECHO) video.push({ ...t, ate: arred(t.de + (lo - ini) * v) });
    if (fim - hi >= MIN_TRECHO) video.push({ ...t, de: arred(t.de + (hi - ini) * v), transicao: 'corte' });
  });
  p.video = video;
  // quanto saiu de verdade (as sobras curtas e as transições mudam a conta)
  const saiu = Math.max(0, antes - duracaoDoVideo(video));
  const anda = (x) => (x <= a ? x : x < b ? a : arred(Math.max(a, x - saiu)));
  p.textos = p.textos.map((t) => ({ ...t, de: anda(t.de), ate: anda(t.ate) })).filter((t) => t.ate - t.de >= 0.3);
  for (const t of p.audio) {
    t.em = anda(t.em);
    t.intensidade = (t.intensidade || []).map((m) => ({ ...m, de: anda(m.de), ate: anda(m.ate) }));
  }
}

/** Divide o trecho de vídeo que está tocando em t (tempo final). Devolve o índice da segunda parte, ou -1. */
function dividirEm(p, t) {
  const inicios = iniciosNoFinal(p.video);
  const i = p.video.findIndex((c, k) => t > inicios[k] && t < inicios[k] + durNoFinal(c));
  if (i < 0) return -1;
  const c = p.video[i];
  const corte = arred(c.de + (t - inicios[i]) * (c.velocidade || 1));
  if (corte - c.de < MIN_TRECHO || c.ate - corte < MIN_TRECHO) return -1;
  p.video.splice(i + 1, 0, { ...c, de: corte, transicao: 'corte' });
  c.ate = corte;
  return i + 1;
}

/** Um intervalo no tempo do arquivo → os intervalos do vídeo final em que ele aparece. */
function noFinal(p, arquivo, de, ate) {
  const inicios = iniciosNoFinal(p.video);
  return p.video.flatMap((t, i) => {
    if (t.arquivo !== arquivo || t.ate <= de || t.de >= ate) return [];
    const v = t.velocidade || 1;
    return [[arred(inicios[i] + (Math.max(de, t.de) - t.de) / v), arred(inicios[i] + (Math.min(ate, t.ate) - t.de) / v)]];
  });
}

/**
 * Os pedaços parados de cada arquivo da linha do tempo, no tempo do vídeo final: onde não há ação (picos de som) nem
 * voz por 2 s ou mais. Quem decide é a medida, não o modelo (12/12, teste: ele cortava de 6 em 6 s, com tiros no meio).
 * Sem essas medidas (análise antiga), os silêncios.
 */
function parados(p, arquivos) {
  return [...new Set(p.video.map((t) => t.arquivo))].flatMap((id) => {
    const an = arquivos.find((a) => a.id === id)?.analise;
    if (!an) return [];
    const vivos = [...(an.acao || []).map((x) => [x.de - 1.5, x.ate + 1]), ...(an.voz || []).filter((x) => x.ate - x.de >= 0.5).map((x) => [x.de - 0.3, x.ate + 0.3])].sort((a, b) => a[0] - b[0]);
    if (!vivos.length) return (an.medidas.silencios || []).filter((s) => s.ate - s.de >= 1).map((s) => [s.de + 0.2, s.ate - 0.2]).flatMap(([a, b]) => noFinal(p, id, a, b));
    const r = [];
    let x = 0;
    for (const [a, b] of [...vivos, [an.medidas.duracao, an.medidas.duracao]]) {
      if (a - x >= 2) r.push(...noFinal(p, id, x, a));
      x = Math.max(x, b);
    }
    return r;
  });
}

/** As falas do Whisper no tempo do vídeo final, como legendas, uma por vez. */
function legendasDasFalas(p, arquivos) {
  const r = [];
  const inicios = iniciosNoFinal(p.video);
  p.video.forEach((t, i) => {
    if (t.mudo) return;
    const falas = arquivos.find((a) => a.id === t.arquivo)?.analise?.falas || [];
    P.falasComFim(falas).forEach((f, k) => {
      const de = Math.max(f.ini, t.de);
      const ate = Math.min(f.fim, t.ate);
      const texto = String(falas[k].texto || '').replace(/\s+/g, ' ').trim();
      const v = t.velocidade || 1;
      // o Whisper repete uma palavra quando só ouve barulho ("oi oi oi oi…"): isso não é fala
      const palavras = texto.toLowerCase().split(' ');
      if (palavras.length >= 5 && new Set(palavras).size <= 2) return;
      if (texto && ate - de >= 0.3) r.push({ texto, de: arred(inicios[i] + (de - t.de) / v), ate: arred(inicios[i] + (ate - t.de) / v), estilo: 'legenda', posicao: 'baixo' });
    });
  });
  r.sort((a, b) => a.de - b.de);
  r.forEach((t, i) => {
    if (r[i + 1] && t.ate > r[i + 1].de) t.ate = r[i + 1].de;
  });
  return r.filter((t) => t.ate - t.de >= 0.3);
}

const clonar = (x) => JSON.parse(JSON.stringify(x));
/** O alvo de uma ação: "V2", "A1", "T3", "todos", "videos", "audios" ou "textos"; vazio = todos os vídeos. */
function alvos(p, ref) {
  const r = String(ref || '').trim().toLowerCase();
  const m = /^([vat])\s*0*(\d+)$/.exec(r);
  if (m) {
    const x = { v: p.video, a: p.audio, t: p.textos }[m[1]][Number(m[2]) - 1];
    return x ? [x] : [];
  }
  if (/^(audios?|m[uú]sicas?|trilhas?)/.test(r)) return p.audio.slice();
  if (/^textos?/.test(r)) return p.textos.slice();
  if (/^(todos?|tudo|all)$/.test(r)) return [...p.video, ...p.audio];
  return !r || /^v[ií]deos?/.test(r) ? p.video.slice() : [];
}

const soDaMusica = (pedido) => /\b(m[uú]sicas?|trilhas?|music|soundtrack)(?![\wà-ú])/i.test(pedido) && !/\b(v[ií]deos?|som|sons|[aá]udios?|falas?|voz|vozes|tudo|todos|sound|audio|everything)(?![\wà-ú])/i.test(String(pedido).replace(/"[^"]*"/g, ''));

/**
 * Aplica as ações num plano. Os tempos e os números (V1, A1…) de TODAS são os da linha do tempo como ela estava: o
 * que não muda o tempo (som, volume, efeito, texto) entra primeiro; depois os cortes, do fim para o começo; por
 * último o que muda o tempo (velocidade, transição, ordem, duplicar, adicionar).
 * Devolve { plano (conferido), mudancas, avisos, remontar }. `pedido` null = à mão: vale o que foi clicado.
 */
function aplicarAcoes(plano, acoes, arquivos, { pedido = null } = {}) {
  const p = { ...clonar(plano), textos: clonar(plano.textos || []) };
  // a marca segue as duas partes de um trecho dividido (a conferência do fim a descarta)
  [...p.video, ...p.audio, ...p.textos].forEach((x, i) => (x.marca = i));
  const mudancas = [];
  const avisos = [];
  const podeCortar = pedido == null || pedeCorte(pedido);
  const total = duracaoDoVideo(p.video);
  const numeros = (l) => l.map((x) => (p.video.includes(x) ? `V${p.video.indexOf(x) + 1}` : p.audio.includes(x) ? `A${p.audio.indexOf(x) + 1}` : `T${p.textos.indexOf(x) + 1}`)).join(', ');
  const tempo = (v) => (v == null || v === '' ? NaN : segundos(v));
  // os alvos, antes de qualquer mudança. Um intervalo ("00:30-00:40") divide o vídeo nas duas pontas e pega o meio;
  // um trecho que outro intervalo dividiu continua sendo as duas partes
  const pedidas = Array.isArray(acoes) ? acoes.slice(0, 40) : [];
  // pediu legenda e o modelo só disse que pôs (12/12, teste)
  if (pedido != null && /\b(legend(as?|ar|e)|subtitles?|captions?)\b/i.test(pedido) && !/\b(tir[ae]r?|remov\w*|apag\w*|delet\w*|sem|without)\b.{0,20}\b(legend|subtitle|caption)/i.test(pedido) && !p.textos.some((t) => t.estilo === 'legenda') && !pedidas.some((a) => a.acao === 'legendar')) pedidas.push({ acao: 'legendar' });
  // "corta os momentos parados / as partes chatas": o intervalo é medido, não chutado
  if (pedido != null && podeCortar && /\b(parad[ao]s?|chat[ao]s?|mort[ao]s?|sem a[cç][aã]o|sem nada|dead time|boring)(?![\wà-ú])/i.test(pedido) && pedidas.some((a) => ['cortar', 'manter', 'remontar'].includes(a.acao))) pedidas.splice(0, pedidas.length, ...pedidas.filter((a) => !['cortar', 'manter', 'remontar', 'cortar_parados'].includes(a.acao)), { acao: 'cortar_parados' });
  // "põe a música e sobe nos tiros": a música entra antes, em qualquer ordem que o modelo escreva
  pedidas.sort((a, b) => (b.acao === 'adicionar_audio') - (a.acao === 'adicionar_audio'));
  const lista = pedidas.map((a) => {
    const m = /^\s*([\d:.,]+)\s*(?:-|–|—|a|ate|até)\s*([\d:.,]+)\s*$/i.exec(String(a.trecho || ''));
    const is = m && segundos(m[2]) - segundos(m[1]) > 0.05 ? [Math.max(0, segundos(m[1])), Math.min(total, segundos(m[2]))] : null;
    if (is && a.acao === 'tirar') return { ...a, acao: 'cortar', de: is[0], ate: is[1], tempo: 'final', marcas: [] };
    return { ...a, is, marcas: is ? [] : alvos(p, a.trecho).map((x) => x.marca) };
  });
  for (const { is } of lista) if (is) is.forEach((x) => dividirEm(p, x));
  {
    const ini = iniciosNoFinal(p.video);
    const todos = [...p.video, ...p.audio, ...p.textos];
    for (const a of lista) a.alvos = a.is ? p.video.filter((t, i) => ini[i] >= a.is[0] - 0.5 && ini[i] + durNoFinal(t) <= a.is[1] + 0.5) : todos.filter((x) => a.marcas.includes(x.marca));
    todos.forEach((x, i) => (x.marca = i));
  }
  // "tira a música" não é "tira o som do vídeo": o pedido que só fala da música não mexe no vídeo (12/12, teste)
  if (pedido != null && soDaMusica(pedido)) for (const a of lista) if (['tirar', 'tirar_som', 'volume'].includes(a.acao) && a.alvos.some((x) => p.audio.includes(x))) a.alvos = a.alvos.filter((x) => p.audio.includes(x));
  const iniciosAntes = iniciosNoFinal(p.video);
  const intervalos = (a) => {
    const de = tempo(a.de);
    const ate = tempo(a.ate);
    if (!Number.isFinite(de) && !Number.isFinite(ate)) return [];
    if (a.tempo === 'arquivo') {
      const id = arquivos[Number(a.arquivo) - 1]?.id || (a.alvos.length === 1 && a.alvos[0].arquivo);
      if (id) return noFinal(plano, id, Number.isFinite(de) ? de : 0, Number.isFinite(ate) ? ate : Infinity);
    }
    const r = [Math.max(0, Number.isFinite(de) ? de : 0), Math.min(total, Number.isFinite(ate) ? ate : total)];
    return r[1] - r[0] > 0.05 ? [r] : [];
  };
  const mostrar = (is) => is.map(([x, y]) => `${mmss(x)}–${mmss(y)}`).join(', ');
  const db = (v) => `${v > 0 ? '+' : ''}${v} dB`;
  const semCorte = (oque) => avisos.push(`o editor queria ${oque}, mas o seu pedido não fala em cortar — deixei como estava`);
  const cortes = [];
  const manter = [];
  const depois = [];
  const porUltimo = [];
  let remontar = false;
  let esvaziar = false;

  for (const a of lista) {
    const us = a.alvos;
    const rotulos = (l) => (a.is && l.length ? `${mmss(a.is[0])}–${mmss(a.is[1])}` : numeros(l));
    const videos = us.filter((x) => p.video.includes(x));
    const audios = us.filter((x) => p.audio.includes(x));
    const marcas = new Set(us.map((x) => x.marca));
    const valor = String(a.valor ?? '').trim().toLowerCase();
    switch (a.acao) {
      case 'remontar':
        if (podeCortar) remontar = true;
        else semCorte('remontar o vídeo');
        break;
      case 'cortar':
      case 'manter': {
        const is = intervalos(a);
        if (!is.length) avisos.push(`${a.acao} ${a.de || '?'}–${a.ate || '?'}: não achei esse intervalo no vídeo`);
        else if (!podeCortar) semCorte(`cortar ${mostrar(is)}`);
        else (a.acao === 'cortar' ? cortes : manter).push(...is);
        break;
      }
      case 'cortar_parados': {
        const is = parados(p, arquivos);
        if (!podeCortar) semCorte('cortar as partes paradas');
        else if (is.length) cortes.push(...is);
        else avisos.push('não achei partes paradas: há ação ou voz o tempo todo');
        break;
      }
      case 'tirar': {
        if (!String(a.trecho || '').trim()) { avisos.push('tirar: faltou dizer qual trecho'); break; }
        if (!podeCortar && videos.length) { semCorte(`tirar ${rotulos(videos)}`); break; }
        if (!us.length) { avisos.push(`não achei o trecho ${a.trecho}`); break; }
        mudancas.push(`tirei ${rotulos(us)}`);
        if (videos.length === p.video.length && pedido == null) esvaziar = true;
        else for (const x of videos) { const i = p.video.indexOf(x); cortes.push([iniciosAntes[i], iniciosAntes[i] + durNoFinal(x) - (p.video[i + 1] ? durTransicao(p.video[i + 1]) : 0)]); }
        p.audio = p.audio.filter((x) => !audios.includes(x));
        p.textos = p.textos.filter((x) => !us.includes(x));
        break;
      }
      case 'dividir': {
        const em = tempo(a.de);
        const t = audios.length === 1 && us.length === 1 ? audios[0] : null;
        const corte = t ? arred(t.de + (em - t.em)) : 0;
        if (t && corte - t.de >= MIN_TRECHO && t.ate - corte >= MIN_TRECHO) {
          const momentos = t.intensidade || [];
          p.audio.splice(p.audio.indexOf(t) + 1, 0, { ...clonar(t), de: corte, em: arred(em), intensidade: momentos.filter((m) => m.ate > em) });
          Object.assign(t, { ate: corte, intensidade: momentos.filter((m) => m.de < em) });
          mudancas.push(`áudio dividido em ${mmss(em)}`);
        } else if (!t && Number.isFinite(em) && dividirEm(p, em) >= 0) mudancas.push(`dividido em ${mmss(em)}`);
        else avisos.push('aqui não dá para dividir: uma das partes ficaria com menos de 0,5 s');
        break;
      }
      case 'aparar': {
        // à mão (puxar a borda, digitar o tempo): de/ate no tempo do arquivo
        const [x] = videos;
        const [de, ate] = [tempo(a.de), tempo(a.ate)];
        const dur = arquivos.find((y) => y.id === x?.arquivo)?.analise?.medidas.duracao;
        if (!x || !(Math.min(dur, ate) - Math.max(0, de) >= MIN_TRECHO)) { avisos.push('tempo inválido: o trecho precisa ter pelo menos 0,5 s'); break; }
        depois.push(() => Object.assign(x, { de: arred(Math.max(0, de)), ate: arred(Math.min(dur, ate)) }));
        break;
      }
      case 'mover': {
        const para = Math.round(Number(valor));
        if (videos.length !== 1 || !(para >= 1)) { avisos.push('mover: faltou o trecho ou a posição'); break; }
        mudancas.push(`${rotulos(videos)} foi para a posição ${Math.min(para, p.video.length)}`);
        depois.push(() => {
          const i = p.video.findIndex((x) => marcas.has(x.marca));
          if (i >= 0) p.video.splice(para - 1, 0, p.video.splice(i, 1)[0]);
        });
        break;
      }
      case 'tirar_som':
      case 'devolver_som': {
        const mudo = a.acao === 'tirar_som';
        const quem = videos;
        for (const t of quem) {
          if (mudo) t.mudo = true;
          else delete t.mudo;
        }
        if (mudo) p.audio = p.audio.filter((x) => !audios.includes(x));
        if (!quem.length && !audios.length) { avisos.push('não achei o trecho para mexer no som'); break; }
        mudancas.push(`${mudo ? 'sem o som' : 'som de volta'}: ${quem.length === p.video.length ? 'o vídeo inteiro' : quem.length ? rotulos(quem) : 'a trilha de áudio'}`);
        break;
      }
      case 'separar_som':
        // à mão: o som do vídeo vira uma trilha própria, para aparar, mover ou tirar sozinho
        for (const x of videos.filter((y) => !y.mudo)) {
          if ((x.velocidade || 1) !== 1) { avisos.push('o som de um trecho com a velocidade mudada não dá para separar — volte para 1× antes'); continue; }
          p.audio.push({ arquivo: x.arquivo, tipo: 'efeito', de: x.de, ate: x.ate, em: iniciosNoFinal(p.video)[p.video.indexOf(x)], db: x.db, efeitos: (x.efeitos || []).filter((e) => EFEITOS[e].som), intensidade: [], nota: '' });
          x.mudo = true;
          mudancas.push(`o som do ${rotulos([x])} virou uma trilha de áudio`);
        }
        break;
      case 'duplicar':
        depois.push(() => {
          for (const x of p.video.filter((y) => marcas.has(y.marca))) p.video.splice(p.video.indexOf(x) + 1, 0, { ...clonar(x), transicao: 'corte' });
          for (const x of p.audio.filter((y) => marcas.has(y.marca))) p.audio.push({ ...clonar(x), em: arred(x.em + x.ate - x.de), intensidade: [] });
          for (const x of p.textos.filter((y) => marcas.has(y.marca))) p.textos.push({ ...clonar(x), de: x.ate, ate: arred(2 * x.ate - x.de) });
        });
        if (us.length) mudancas.push(`dupliquei ${rotulos(us)}`);
        break;
      case 'volume': {
        const v = Number(a.volume_db ?? NaN);
        if (!Number.isFinite(v) || !(videos.length + audios.length)) { avisos.push('volume: faltou o valor ou o trecho'); break; }
        for (const x of [...videos, ...audios]) x.db = Math.max(-40, Math.min(12, v));
        mudancas.push(`volume de ${rotulos([...videos, ...audios])} em ${db(v)}`);
        break;
      }
      case 'velocidade': {
        const pedida = Number(valor.replace(/[x×]/g, '').replace(',', '.'));
        if (!(pedida > 0) || !videos.length) { avisos.push('velocidade: faltou o valor ou o trecho'); break; }
        const v = P.VELOCIDADES.reduce((m, x) => (Math.abs(x - pedida) < Math.abs(m - pedida) ? x : m), 1);
        depois.push(() => p.video.filter((x) => marcas.has(x.marca)).forEach((x) => (x.velocidade = v)));
        mudancas.push(`velocidade ${v}× em ${rotulos(videos)}`);
        break;
      }
      case 'efeito': {
        const com = [...videos, ...(EFEITOS[valor]?.som ? audios : [])];
        if (!EFEITOS[valor] || !com.length) { avisos.push(EFEITOS[valor] ? 'efeito: esse é de imagem — escolha um trecho de vídeo' : `não tenho o efeito "${a.valor || '?'}"`); break; }
        for (const x of com) x.efeitos = [...(x.efeitos || []).filter((e) => e !== valor), valor].slice(-5);
        mudancas.push(`${EFEITOS[valor].nome} em ${rotulos(com)}`);
        break;
      }
      case 'tirar_efeito':
        for (const x of [...videos, ...audios]) x.efeitos = EFEITOS[valor] ? (x.efeitos || []).filter((e) => e !== valor) : [];
        mudancas.push(`${EFEITOS[valor] ? EFEITOS[valor].nome : 'efeitos'} fora de ${rotulos([...videos, ...audios])}`);
        break;
      case 'transicao': {
        if (!TRANSICOES[valor]) { avisos.push(`não tenho a transição "${a.valor || '?'}"`); break; }
        let com = videos.filter((x) => p.video.indexOf(x) > 0);
        // "depois do V1" = na entrada do V2
        if (!com.length && videos[0] === p.video[0] && p.video[1]) com = [p.video[1]];
        for (const x of com) marcas.add(x.marca);
        if (!com.length && !cortes.length) { avisos.push('a transição fica entre dois trechos: divida o vídeo ou escolha do segundo trecho em diante'); break; }
        // sem trecho: em todas as emendas, as dos cortes deste pedido também
        depois.push(() => p.video.forEach((x, i) => { if (i > 0 && marcas.has(x.marca)) x.transicao = valor; }));
        mudancas.push(`${TRANSICOES[valor].nome} na entrada de ${com.length ? rotulos(com) : 'cada trecho'}`);
        break;
      }
      case 'texto': {
        const texto = String(a.texto || a.valor || '').trim();
        if (!texto) { avisos.push('texto: faltou o que escrever'); break; }
        const [i] = intervalos(a);
        const de = i ? i[0] : 0;
        const ate = i && Number.isFinite(tempo(a.ate)) ? i[1] : Math.min(total, de + 4);
        p.textos.push({ texto, de: arred(de), ate: arred(ate), estilo: a.estilo || 'titulo', posicao: a.posicao || (a.estilo === 'legenda' ? 'baixo' : 'centro') });
        mudancas.push(`texto "${texto.slice(0, 40)}" em ${mmss(de)}`);
        break;
      }
      case 'legendar': {
        porUltimo.push(() => {
          const novas = legendasDasFalas(p, arquivos);
          if (!novas.length) return avisos.push('não achei falas para legendar (o Whisper não ouviu ninguém falando)');
          p.textos = [...p.textos.filter((t) => t.estilo !== 'legenda'), ...novas];
          return mudancas.push(novas.length === 1 ? 'uma legenda das falas' : `${novas.length} legendas das falas`);
        });
        break;
      }
      case 'tirar_textos':
        p.textos = us.some((x) => p.textos.includes(x)) ? p.textos.filter((x) => !us.includes(x)) : [];
        mudancas.push('textos fora');
        break;
      case 'adicionar_audio':
      case 'adicionar_video': {
        const arq = arquivos[Number(a.arquivo) - 1];
        const som = a.acao === 'adicionar_audio';
        if (!arq?.analise || (!som && arq.tipo !== 'video') || (som && arq.analise.medidas.semAudio)) { avisos.push(`não achei o arquivo ${a.arquivo ?? '?'} para adicionar`); break; }
        const dur = arq.analise.medidas.duracao;
        if (som && !p.video.length) { avisos.push('ponha um vídeo na linha do tempo antes da música'); break; }
        if (som) {
          const em = Math.max(0, tempo(a.de) || 0);
          const fim = tempo(a.ate) > em ? tempo(a.ate) : total;
          const tipo = P.TIPOS_DE_AUDIO.includes(valor) ? valor : 'musica';
          // o modelo às vezes põe de novo a música que já toca ali
          if (pedido != null && p.audio.some((x) => x.arquivo === arq.id && x.em < fim - 0.1 && x.em + x.ate - x.de > em + 0.1)) { avisos.push(`"${arq.nome}" já está na linha do tempo nesse ponto — não repeti`); break; }
          p.audio.push({ arquivo: arq.id, tipo, de: 0, ate: arred(Math.min(dur, Math.max(MIN_TRECHO, fim - em))), em: arred(em), db: Number.isFinite(a.volume_db) ? a.volume_db : tipo === 'musica' ? -8 : 0, intensidade: [], nota: '' });
        } else depois.push(() => {
          if (!p.video.length) p.formato = formatoDe(arq); // o primeiro vídeo dá o formato
          p.video.push({ arquivo: arq.id, de: 0, ate: dur, db: 0, transicao: 'corte', nota: '' });
        });
        mudancas.push(`"${arq.nome}" entrou na linha do tempo`);
        break;
      }
      case 'intensidade': {
        const t = audios[0] || p.audio.find((x) => x.tipo === 'musica');
        const is = intervalos(a);
        const v = Number(a.volume_db ?? NaN);
        if (!t || !is.length || !Number.isFinite(v)) { avisos.push('intensidade: faltou a trilha, o momento ou o volume'); break; }
        for (const [x, y] of is) t.intensidade = [...(t.intensidade || []).filter((m) => m.ate <= x || m.de >= y), { de: x, ate: y, db: v }];
        mudancas.push(`${rotulos([t])} em ${db(v)} de ${mostrar(is)}`);
        break;
      }
      case 'ajuste': {
        const campo = P.FORMATOS.includes(valor) ? 'formato' : P.CORES.includes(valor) ? 'cor' : P.ENQUADRAMENTOS.includes(valor) ? 'enquadramento' : null;
        if (!campo) { avisos.push(`ajuste desconhecido: "${a.valor || '?'}"`); break; }
        p[campo] = valor;
        mudancas.push(`${campo}: ${valor}`);
        break;
      }
      default:
    }
  }

  // manter = cortar o que sobra
  if (manter.length) {
    let x = 0;
    for (const [a, b] of manter.sort((m, n) => m[0] - n[0])) {
      if (a > x + 0.05) cortes.push([x, a]);
      x = Math.max(x, b);
    }
    if (x < total - 0.05) cortes.push([x, total]);
  }
  // do fim para o começo, sem cortar duas vezes o mesmo pedaço
  const juntos = cortes.sort((a, b) => a[0] - b[0]).reduce((r, [a, b]) => {
    const u = r[r.length - 1];
    if (u && a <= u[1] + 0.01) u[1] = Math.max(u[1], b);
    else r.push([a, b]);
    return r;
  }, []);
  const sobra = total - juntos.reduce((s, [a, b]) => s + b - a, 0);
  if (esvaziar) p.video = [];
  else if (juntos.length && juntos[0][0] <= 0.05 && juntos[0][1] >= total - 0.05) avisos.push('isso tiraria o vídeo inteiro — não cortei');
  // "corta os momentos parados" virou um corte de 0:00 a 1:18 (12/12, teste): sem tempos no pedido, o corte não leva quase tudo
  else if (pedido != null && juntos.length && !pedidas.some((a) => a.acao === 'cortar_parados') && sobra < total / 4 && !/\d|\b(s[oó]|apenas|somente|only|just)(?![\wà-ú])/i.test(pedido)) avisos.push(`isso deixaria só ${mmss(sobra)} de ${mmss(total)} — não cortei: use vários cortes pequenos, só onde não há ação nem fala`);
  else {
    for (const [a, b] of juntos.slice().reverse()) cortarIntervalo(p, a, b);
    if (juntos.length && !mudancas.some((m) => /^tirei/.test(m))) mudancas.push(`cortei ${mostrar(juntos)}`);
  }
  // o texto, a narração e o efeito seguem a cena em que estão: uma transição, uma velocidade ou uma troca de ordem
  // mudam os tempos, e a legenda sairia da boca de quem fala
  const presos = [...p.textos, ...p.audio.filter((t) => t.tipo !== 'musica')].map((x) => {
    const ini = iniciosNoFinal(p.video);
    const t = x.de != null && x.em == null ? x.de : x.em;
    const i = Math.max(0, ini.findLastIndex((y) => y <= t + 0.01));
    const c = p.video[i];
    return c && { x, marca: c.marca, src: c.de + (t - ini[i]) * (c.velocidade || 1) };
  }).filter(Boolean);
  for (const f of depois) f();
  if (depois.length) {
    const ini = iniciosNoFinal(p.video);
    for (const { x, marca, src } of presos) {
      const mesmas = p.video.filter((c) => c.marca === marca);
      const c = mesmas.find((y) => src >= y.de - 0.01 && src < y.ate) || mesmas[0];
      if (!c) continue;
      const t = arred(ini[p.video.indexOf(c)] + (Math.max(c.de, Math.min(c.ate, src)) - c.de) / (c.velocidade || 1));
      if (x.em != null) x.em = t;
      else Object.assign(x, { de: t, ate: arred(t + x.ate - x.de) });
    }
  }
  for (const f of porUltimo) f();
  if (p.video[0]) p.video[0].transicao = 'corte';
  const novo = P.conferirPlano(P.planoParaOModelo(p, arquivos, { comEnquadrar: true }), arquivos, { manual: true });
  return { plano: novo, mudancas: [...new Set(mudancas)], avisos: [...new Set([...avisos, ...novo.avisos.filter((x) => !/sem nenhum trecho|passava do fim do vídeo/.test(x))])], remontar };
}

/**
 * O plano dentro da duração pedida (12/12, teste: "Short de 30 segundos" voltava com 1:07 mesmo depois de refeito).
 * Cada trecho encolhe na mesma proporção, na janela com mais ação e fala dele; se sobrar menos de 2 s por trecho, saem
 * antes os mais parados. A ordem fica; os textos seguem a cena.
 */
function caberEm(plano, alvo, arquivos) {
  const marcos = (t) => {
    const an = arquivos.find((a) => a.id === t.arquivo)?.analise || {};
    return [...(an.acao || []).map((x) => [x.de - 0.5, x.ate + 0.5, 2]), ...(an.voz || []).map((x) => [x.de, x.ate, 1])];
  };
  const pontos = (lista, de, ate) => lista.reduce((s, [a, b, peso]) => s + Math.max(0, Math.min(b, ate) - Math.max(a, de)) * peso, 0);
  const itens = plano.video.map((t, i) => ({ t, i, m: marcos(t), dur: durNoFinal(t) }));
  const ficam = [...itens].sort((a, b) => pontos(b.m, b.t.de, b.t.ate) / b.dur - pontos(a.m, a.t.de, a.t.ate) / a.dur).slice(0, Math.max(1, Math.floor(alvo / 2)));
  const soma = ficam.reduce((s, x) => s + x.dur, 0);
  if (soma <= alvo) return plano;
  const acoes = itens.map(({ t, i, m, dur }) => {
    if (!ficam.some((x) => x.i === i)) return { acao: 'tirar', trecho: `V${i + 1}` };
    const larg = Math.max(1, (dur * alvo) / soma) * (t.velocidade || 1);
    let melhor = { de: t.de, n: -1 };
    for (let de = t.de; de + larg <= t.ate + 0.01; de += 0.25) {
      const n = pontos(m, de, de + larg);
      if (n > melhor.n + 0.01) melhor = { de, n };
    }
    return { acao: 'aparar', trecho: `V${i + 1}`, de: melhor.de, ate: Math.min(t.ate, melhor.de + larg) };
  });
  const r = aplicarAcoes(plano, acoes, arquivos);
  return { ...r.plano, avisos: [...plano.avisos, `a montagem passava da duração pedida — fiquei com a parte de mais ação de cada trecho, até ${mmss(alvo)}`] };
}

/* ------------------------------ o pedido ao modelo ------------------------------ */

/** A linha do tempo como o modelo vê: cada trecho com o número, o tempo no vídeo final e o tempo no arquivo. */
function linhaDoTempo(plano, arquivos) {
  const n = (id) => arquivos.findIndex((a) => a.id === id) + 1;
  const ini = iniciosNoFinal(plano.video);
  const ef = (t) => (t.efeitos?.length ? `, efeitos: ${t.efeitos.join(' ')}` : '');
  const textos = plano.textos || [];
  const legendas = textos.filter((t) => t.estilo === 'legenda').length;
  return [
    `Duração ${mmss(plano.duracao)} · formato ${plano.formato} · cor ${plano.cor} · enquadramento ${plano.enquadramento}`,
    ...plano.video.map((t, i) => `V${i + 1}: ${mmss(ini[i])}–${mmss(ini[i] + durNoFinal(t))} no vídeo final = Arquivo ${n(t.arquivo)} de ${mmss(t.de)} a ${mmss(t.ate)}, ${t.mudo ? 'SEM SOM' : `${t.db} dB`}${t.velocidade ? `, ${t.velocidade}×` : ''}${i && t.transicao !== 'corte' ? `, entra com ${t.transicao}` : ''}${ef(t)}`),
    ...plano.audio.map((t, i) => `A${i + 1} (${t.tipo}): ${mmss(t.em)}–${mmss(t.em + t.ate - t.de)} no vídeo final = Arquivo ${n(t.arquivo)} de ${mmss(t.de)} a ${mmss(t.ate)}, ${t.db} dB${ef(t)}`),
    ...textos.flatMap((t, i) => (t.estilo === 'legenda' ? [] : [`T${i + 1} (${t.estilo}): ${mmss(t.de)}–${mmss(t.ate)} "${t.texto.slice(0, 60)}"`])),
    legendas ? `Legendas das falas: ${legendas}` : '',
  ].filter(Boolean).join('\n');
}

/** O arquivo citado pelo nome entre aspas (o "/" do chat escreve assim) ganha o número que o modelo usa. */
function comNumeros(pedido, arquivos) {
  return arquivos.reduce((t, a, i) => t.split(`"${a.nome}"`).join(`Arquivo ${i + 1} ("${a.nome}")`), String(pedido));
}

const listaDe = (o) => Object.entries(o).map(([id, x]) => `${id} (${x.nome})`).join(', ');
function mensagensDasAcoes({ arquivos, plano, conversa = [], pedido, idioma = 'pt', correcao = '' }) {
  const sistema = [
    'Você opera um editor de vídeo. O usuário diz o que quer e você devolve só as ações para isso, sobre a linha do tempo que já existe. Faça exatamente o que foi pedido: o que ele não citou fica como está. Uma pergunta ou um pedido de opinião não muda nada: devolva "acoes" vazia e responda como editor, com uma opinião concreta sobre o que há no vídeo.',
    'No campo "trecho": V1, V2… (vídeo), A1, A2… (áudio) ou T1, T2… (texto); "videos", "audios" ou "todos" para vários; ou um intervalo do vídeo final, como "00:30-00:40", para mexer só naquele pedaço. "de" e "ate" em mm:ss. Com "tempo": "final" são os do vídeo final (o que o usuário vê no player e cita); quando o momento vem da análise do arquivo, use "tempo": "arquivo" e o número em "arquivo".',
    `Ações:
- cortar (de, ate): tira esse pedaço e junta o resto, na mesma ordem. manter (de, ate): fica só esse pedaço.
- dividir (de). tirar (trecho): tira o trecho inteiro. mover (trecho, valor = nova posição).
- tirar_som (trecho): tira o som do vídeo, a imagem fica. devolver_som (trecho).
- volume (trecho, volume_db: 0 é o normal, -8 música de fundo). intensidade (trecho de áudio, de, ate, volume_db): muda o volume só naquele momento.
- velocidade (trecho, valor: ${P.VELOCIDADES.join(' ')}).
- efeito e tirar_efeito (trecho, valor): ${listaDe(EFEITOS)}.
- transicao (trecho que entra, valor): ${listaDe(TRANSICOES)}.
- cortar_parados: tira os tempos mortos, onde não há ação nem voz (o código acha os tempos).
- texto (texto, de, ate, estilo, posicao). legendar: legendas das falas. tirar_textos.
- adicionar_audio (arquivo, de = onde entra no vídeo final, volume_db, valor: musica, narracao ou efeito). adicionar_video (arquivo): entra no fim.
- ajuste (valor): formato ${P.FORMATOS.join(' ')}; cor ${P.CORES.join(', ')}; enquadramento recortar (segue a pessoa) ou inteiro.
- remontar: só quando ele pede outra montagem (um Short, os melhores momentos, deixar com certa duração). O editor refaz tudo com base no pedido.`,
    idioma === 'en' ? '"resposta": 1 or 2 sentences, in English, saying what you did.' : '"resposta": 1 ou 2 frases dizendo o que você fez, em português do Brasil.',
  ].join('\n\n');
  const historico = conversa.slice(-6).map((m) => `${m.papel === 'usuario' ? 'Usuário' : 'Editor'}: ${m.texto}`).join('\n');
  return [
    { role: 'system', content: sistema },
    { role: 'user', content: [`# Análise dos arquivos\n${resumoDoProjeto(arquivos, { limite: 26000 })}`, `# Linha do tempo agora\n${linhaDoTempo(plano, arquivos)}`, historico ? `# Conversa até aqui\n${historico}` : '', `# Pedido\n${comNumeros(pedido, arquivos)}`, correcao].filter(Boolean).join('\n\n') },
  ];
}

/** Depois da análise: só propõe (12/12, Davi: "só deveria analisar os meus arquivos e 'propor uma ação'"). */
function mensagensDaProposta({ arquivos, idioma = 'pt' }) {
  return [
    { role: 'system', content: `Você é um editor de vídeo experiente. Acabou de ver o material do usuário e ainda não mexeu em nada. Em "resumo", diga em 2 ou 3 frases o que há no material e o que chama atenção. Em "propostas", 3 caminhos diferentes para ele escolher: "titulo" com até 6 palavras e "pedido", a frase curta que ele mandaria ao editor, com os momentos (mm:ss) que você viu. O editor sabe cortar, juntar, mudar velocidade e volume, pôr música do projeto, títulos, legendas das falas, efeitos de imagem, transições e cor. A primeira proposta melhora o vídeo inteiro sem tirar nenhum pedaço dele (título, cor, música, legenda ou efeito); a segunda faz uma versão curta; a terceira é a sua ideia mais criativa. ${idioma === 'en' ? 'Write in English.' : 'Em português do Brasil.'}` },
    { role: 'user', content: resumoDoProjeto(arquivos, { limite: 26000 }) },
  ];
}

module.exports = { ACOES, ESQUEMA_ACOES, ESQUEMA_PROPOSTA, pedeCorte, montagemInicial, cortarIntervalo, dividirEm, noFinal, legendasDasFalas, aplicarAcoes, caberEm, linhaDoTempo, comNumeros, mensagensDasAcoes, mensagensDaProposta };
