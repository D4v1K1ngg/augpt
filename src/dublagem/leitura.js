'use strict';

/**
 * A leitura de um texto com UMA voz só, para o Estúdio de voz, a narração e a dublagem (13/12, Davi: "por que a qualidade
 * não se compara com a do Estúdio?"; "eu tenho várias vozes diferentes narrando cada trecho do texto"). O texto vai em
 * blocos, todos imitando a mesma voz fixa (EstudioDeVoz.vozFixa). O Whisper confere as frases e diz onde cada uma começa.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function rodar(exe, args, { cwd, signal } = {}) {
  return new Promise((ok, falha) => {
    const p = spawn(exe, args, { cwd, windowsHide: true, signal });
    const partes = [];
    let erro = '';
    p.stdout.on('data', (d) => partes.push(d));
    p.stderr.on('data', (d) => (erro = `${erro}${d}`.slice(-2000)));
    p.on('error', falha);
    p.on('close', (c) => (c === 0 ? ok(Buffer.concat(partes)) : falha(new Error(erro.trim().split('\n').slice(-2).join(' ').slice(0, 300) || `saiu com ${c}`))));
  });
}

const palavrasDe = (t) => String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
const contar = (lista) => lista.reduce((m, p) => m.set(p, (m.get(p) || 0) + 1), new Map());
/** Quantas palavras de x aparecem em y (cada uma conta uma vez). */
function comuns(x, y) {
  const resto = contar(y);
  let n = 0;
  for (const p of x) if (resto.get(p) > 0) (resto.set(p, resto.get(p) - 1), (n += 1));
  return n;
}
/** Quanto dois textos têm em comum (0 a 1), pelas palavras dos dois lados. */
function parecidas(a, b) {
  const x = palavrasDe(a);
  const y = palavrasDe(b);
  return x.length && y.length ? (2 * comuns(x, y)) / (x.length + y.length) : 0;
}

/**
 * Onde cada frase começa na lista de palavras ouvidas ([{ ini, fim, texto }]): a divisão que mais se parece com as
 * frases. Devolve { inicios, notas } (a nota de cada frase, 0 a 1), ou null se há menos palavras que frases. Só olha em
 * volta do lugar esperado de cada frase: um vídeo de 10 min tem ~1500 palavras.
 */
function dividirPalavras(palavras, frases) {
  const m = palavras.length;
  const n = frases.length;
  if (m < n) return null;
  const ouvidas = palavras.map((p) => palavrasDe(p.texto));
  const ditas = frases.map(palavrasDe);
  const total = ditas.reduce((s, d) => s + d.length, 0) || 1;
  const faixa = Math.max(25, Math.round(m * 0.08));
  let melhor = new Array(m + 1).fill(-Infinity);
  melhor[0] = 0;
  const veio = [];
  let antes = 0;
  for (let k = 0; k < n; k += 1) {
    const novo = new Array(m + 1).fill(-Infinity);
    const de = new Array(m + 1).fill(-1);
    const esperado = (antes / total) * m;
    const maior = ditas[k].length * 3 + 8;
    for (let i = Math.max(k, Math.floor(esperado - faixa)); i <= Math.min(m - 1, esperado + faixa); i += 1) {
      if (melhor[i] === -Infinity) continue;
      const resto = contar(ditas[k]);
      let iguais = 0;
      let lidas = 0;
      for (let j = i + 1; j <= Math.min(m, i + maior); j += 1) {
        for (const p of ouvidas[j - 1]) {
          lidas += 1;
          if (resto.get(p) > 0) (resto.set(p, resto.get(p) - 1), (iguais += 1));
        }
        const nota = melhor[i] + (2 * iguais) / Math.max(1, lidas + ditas[k].length);
        if (nota > novo[j]) (novo[j] = nota, de[j] = i);
      }
    }
    melhor = novo;
    veio.push(de);
    antes += ditas[k].length;
  }
  const inicios = [];
  for (let k = n - 1, j = m; k >= 0; k -= 1) {
    j = veio[k][j];
    if (j < 0) return null;
    inicios.unshift(j);
  }
  return { inicios, notas: inicios.map((i, k) => parecidas(frases[k], palavras.slice(i, inicios[k + 1] ?? m).map((p) => p.texto).join(' '))) };
}

/** O ponto mais quieto (em amostras) entre dois tempos: é onde a faca passa entre duas frases. */
function pontoMaisQuieto(amostras, taxa, de, ate) {
  const janela = Math.round(taxa * 0.02);
  const ini = Math.max(0, Math.round(de * taxa));
  const fim = Math.min(amostras.length - janela, Math.round(ate * taxa));
  let melhor = { em: ini, valor: Infinity };
  for (let i = ini; i <= fim; i += janela >> 2) {
    let soma = 0;
    for (let k = 0; k < janela; k += 1) soma += amostras[i + k] ** 2;
    if (soma < melhor.valor) melhor = { em: i + (janela >> 1), valor: soma };
  }
  return melhor.em;
}

const rms = (a) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / Math.max(1, a.length));

/** Sem o silêncio das pontas, com 8 ms de entrada e 120 ms de saída suaves (o OmniVoice para seco). O volume não muda. */
function aparar(a, taxa) {
  const limite = rms(a) * 0.03;
  const passo = Math.round(taxa * 0.01);
  const alto = (i) => rms(a.subarray(i, i + passo)) > limite;
  let ini = 0;
  let fim = a.length;
  while (ini + passo < fim && !alto(ini)) ini += passo;
  while (fim - passo > ini && !alto(fim - passo)) fim -= passo;
  const r = Int16Array.from(a.subarray(Math.max(0, ini - 2 * passo), Math.min(a.length, fim + 10 * passo)));
  const entra = Math.round(taxa * 0.008);
  const sai = Math.round(taxa * 0.12);
  for (let i = 0; i < Math.min(entra, r.length); i += 1) r[i] = (r[i] * i) / entra;
  for (let i = 0; i < Math.min(sai, r.length); i += 1) r[r.length - 1 - i] = (r[r.length - 1 - i] * i) / sai;
  return r;
}

/** As palavras de um áudio com o tempo de cada uma (Whisper). [] sem o Whisper. */
async function ouvirPalavras(arquivo, { ffmpeg, whisper, para, pasta, signal }) {
  const exe = whisper?.gpu && fs.existsSync(whisper.gpu) ? whisper.gpu : whisper?.exe;
  if (!exe || !whisper?.modelo) return [];
  const { lerSrt, emMs } = require('../legendas');
  const base = path.join(pasta, 'palavras');
  await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', arquivo, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', `${base}.wav`], { signal });
  await rodar(exe, ['-m', whisper.modelo, '-f', `${base}.wav`, '-l', para, '-osrt', '-of', base, '-ml', '1', '-sow', '-np'], { cwd: path.dirname(exe), signal });
  return lerSrt(fs.readFileSync(`${base}.srt`, 'utf8')).map((s) => ({ ini: emMs(s.inicio) / 1000, fim: emMs(s.fim) / 1000, texto: s.texto })).filter((p) => p.texto.trim());
}

const gravarWav = (ffmpeg, amostras, taxa, arquivo, signal) => {
  const raw = `${arquivo}.raw`;
  fs.writeFileSync(raw, Buffer.from(amostras.buffer, amostras.byteOffset, amostras.byteLength));
  return rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 's16le', '-ar', String(taxa), '-ac', '1', '-i', raw, '-c:a', 'pcm_s16le', arquivo], { signal }).finally(() => fs.rmSync(raw, { force: true }));
};

/**
 * A fala saiu na leitura? O modelo às vezes pula uma frase (1 em 12 num roteiro de teste) ou lê só metade. Na frase
 * curta, um nome ou número escrito de outro jeito pelo Whisper já derruba a nota: o limite é menor.
 */
const saiuNaLeitura = (nota, frase) => nota >= (palavrasDe(frase).length >= 8 ? 0.65 : 0.45);

/**
 * O texto colado → [{ texto, fimDeParagrafo }], uma frase por item, venha ele com linhas em branco, listas, títulos sem
 * ponto, separadores (---) ou linhas quebradas no meio da frase (texto copiado de PDF).
 */
function frasesDoTexto(texto) {
  const linhas = String(texto || '').replace(/\r\n?/g, '\n').replace(/```[\s\S]*?```/g, '\n\n').split('\n')
    .map((l) => l.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim())
    .map((l) => (/[\p{L}\p{N}]/u.test(l) && !/^\|.*\|$/.test(l) ? l : '')); // separador, tabela ou linha só de símbolos: uma pausa
  const paragrafos = [];
  let aberto = null;
  for (const l of linhas) {
    if (!l) {
      aberto = null;
      continue;
    }
    const marcador = /^(?:#{1,6}|[-*•·–—]|\d{1,3}[.)]|>)\s+/;
    const item = marcador.test(l);
    const limpa = l.replace(marcador, '');
    // continua a linha de cima só quando ela parou no meio da frase e esta segue em minúscula
    if (aberto && !item && !/[.!?…:;]["”»)\]*_]*$/.test(aberto.texto) && /^[\p{Ll}\d("“]/u.test(limpa)) aberto.texto += ` ${limpa}`;
    else paragrafos.push((aberto = { texto: limpa }));
  }
  const r = [];
  for (const { texto: p } of paragrafos) {
    const frases = [];
    for (const f of p.split(/(?<=[.!?…]["”»)\]*_]*)\s+(?=\S)/)) {
      // "Dr. Silva", "Não. Nunca.": o pedaço curtinho fica com a frase seguinte
      if (frases.length && /(?:^|\s)\p{L}{1,4}\.$/u.test(frases.at(-1)) && frases.at(-1).length < 12) frases[frases.length - 1] += ` ${f}`;
      else if (/[\p{L}\p{N}]/u.test(f.replace(/\[[a-z-]+\]/g, ''))) frases.push(f);
      else if (frases.length) frases[frases.length - 1] += ` ${f}`;
      else if (r.length) r.at(-1).texto += ` ${f}`; // [laughter] sozinho na linha
    }
    frases.forEach((f, i) => r.push({ texto: f, fimDeParagrafo: i === frases.length - 1 }));
  }
  return r;
}

/** Sem ponto no fim, uma frase emendaria na outra (títulos, itens de lista). */
const comPonto = (t) => (/[.!?…:;]["”»)\]*_]*$/.test(t.trim()) ? t.trim() : `${t.trim().replace(/[,\s–—-]+$/, '')}.`);

/** Um texto colado numa fala só: sem marcas, com ponto entre os parágrafos (título, item de lista). */
const textoCorrido = (t) => frasesDoTexto(t).map((f, i, l) => (f.fimDeParagrafo && i < l.length - 1 ? comPonto(f.texto) : f.texto)).join(' ');

/** Título em maiúsculas → "Capítulo 4 — os primeiros socorristas": a voz tropeça em maiúsculas seguidas. Sigla sem vogal fica. */
function semGritar(t) {
  if (/\p{Ll}/u.test(t) || (t.match(/\p{Lu}{4,}/gu) || []).length < 2) return t;
  const r = t.replace(/[\p{L}\p{M}]+/gu, (p) => (/[AEIOUÁÉÍÓÚÂÊÔÃÕÀ]/.test(p) ? p.toLowerCase() : p));
  return r.replace(/\p{L}/u, (l) => l.toUpperCase());
}

/**
 * As frases em blocos de até ~400 letras (~20 s: acima de 30 s o OmniVoice divide por conta própria e acelera). Corta no
 * fim de um parágrafo quando dá. `porParagrafo` (o Estúdio): nunca junta dois — medido no texto do Davi, o bloco longo
 * triplicava as paradinhas no meio da frase (2 → 7 por minuto). → listas de índices
 */
function emBlocos(frases, { maximo = 400, minimo = 150, porParagrafo = false } = {}) {
  const blocos = [];
  let bloco = [];
  let letras = 0;
  const fechar = () => bloco.length && (blocos.push(bloco), (bloco = []), (letras = 0));
  frases.forEach((f, i) => {
    let resto = 0; // o que falta até o fim deste parágrafo
    for (let k = i; k < frases.length; k += 1) {
      resto += frases[k].texto.length + 1;
      if (frases[k].fimDeParagrafo) break;
    }
    const comecaParagrafo = !i || frases[i - 1].fimDeParagrafo;
    if (letras && (letras + f.texto.length > maximo || (porParagrafo && comecaParagrafo))) fechar();
    else if (comecaParagrafo && letras >= minimo && letras + resto > maximo && resto <= maximo) fechar();
    bloco.push(i);
    letras += f.texto.length + 1;
  });
  fechar();
  // a sobra do fim (um "Fim." sozinho) volta para o bloco anterior
  if (!porParagrafo && blocos.length > 1 && blocos.at(-1).reduce((n, i) => n + frases[i].texto.length, 0) < 60) blocos.at(-2).push(...blocos.pop());
  return blocos;
}

const juntar = (partes) => {
  const tudo = new Int16Array(partes.reduce((n, a) => n + a.length, 0));
  partes.reduce((em, a) => (tudo.set(a, em), em + a.length), 0);
  return tudo;
};

/**
 * Lê o texto inteiro com UMA voz (13/12, Davi: "a depender de como ele é formatado eu tenho várias vozes diferentes
 * narrando cada trecho… o correto seria manter uma única voz"). Cada parágrafo era uma geração, e a voz descrita cria
 * uma pessoa nova em cada uma: 254 parágrafos, 254 vozes. Agora todos imitam `opcoes.continuaDe` (a voz fixa, ~6 s). A
 * amostra é curta de propósito: com o 1º bloco inteiro (20 s) de amostra, a fala saía com paradinhas.
 *
 * frases: [{ dito, escrito, fimDeParagrafo }]. Com o Whisper, confere se cada frase foi dita; o bloco que pulou alguma é
 * lido de novo. → { blocos: [{ indices, amostras, notas, cortes (onde cada frase começa, ou null) }], taxa, conferido, puladas, refazer }
 */
async function lerRoteiro({ frases, opcoes, para, pasta, filtro = '', porParagrafo = false }, { ffmpeg, whisper, falar, signal, emitir = () => {} }) {
  const semente = Number.isFinite(Number(opcoes.semente ?? NaN)) && opcoes.semente !== '' ? Number(opcoes.semente) : 1234;
  const blocos = emBlocos(frases.map((f) => ({ texto: f.escrito, fimDeParagrafo: f.fimDeParagrafo })), { porParagrafo }).map((indices) => ({ indices }));
  const textoDe = (indices) => indices.map((i) => comPonto(semGritar(frases[i].dito))).join(' ');
  const temWhisper = Boolean(whisper?.modelo && (whisper.gpu || whisper.exe));
  let taxa = 24000;
  let feitos = 0;
  let conferido = temWhisper;

  const gerar = async (textos, vez, extras = {}) => {
    const r = await falar({ ...opcoes, semente: semente + vez }, textos, { ...extras, emitir: (p) => p.texto && emitir({ texto: p.parte ? `Gravando a voz… ${Math.min(blocos.length, feitos + p.parte)}/${blocos.length}` : p.texto }) });
    taxa = r.taxa;
    try {
      const lidos = [];
      for (const p of r.partes) {
        const b = await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', p.arquivo, ...(filtro ? ['-af', filtro] : []), '-ac', '1', '-ar', String(taxa), '-f', 's16le', '-'], { signal });
        lidos.push(Int16Array.from({ length: b.length >> 1 }, (_, i) => b.readInt16LE(i * 2)));
      }
      return lidos;
    } finally {
      fs.rmSync(r.tmp, { recursive: true, force: true });
    }
  };

  /** Ouve os blocos de uma vez só (o Whisper carrega uma vez) → a leitura de cada um, com as notas e os cortes. */
  const conferir = async (lista) => {
    const semNota = lista.map(({ indices, amostras }) => ({ indices, amostras, notas: null, cortes: null }));
    if (!conferido) return semNota;
    const silencio = new Int16Array(Math.round(taxa * 0.6));
    const arquivo = path.join(pasta, 'conferir.wav');
    await gravarWav(ffmpeg, juntar(lista.flatMap((b) => [b.amostras, silencio])), taxa, arquivo, signal);
    const palavras = await ouvirPalavras(arquivo, { ffmpeg, whisper, para, pasta, signal }).catch((err) => (signal?.aborted ? Promise.reject(err) : []));
    if (!palavras.length) {
      conferido = false;
      return semNota;
    }
    let em = 0;
    return lista.map(({ indices, amostras }) => {
      const de = em / taxa;
      const ate = de + amostras.length / taxa;
      em += amostras.length + silencio.length;
      const ouvidas = palavras.filter((p) => (p.ini + p.fim) / 2 >= de - 0.3 && (p.ini + p.fim) / 2 < ate + 0.3).map((p) => ({ ...p, ini: p.ini - de, fim: p.fim - de }));
      const d = dividirPalavras(ouvidas, indices.map((i) => frases[i].escrito));
      if (!d) return { indices, amostras, notas: indices.map(() => 0), cortes: null };
      const cortes = d.inicios.map((w, k) => (k ? pontoMaisQuieto(amostras, taxa, Math.min(ouvidas[w - 1].fim, ouvidas[w].ini) - 0.1, Math.max(ouvidas[w - 1].fim, ouvidas[w].ini) + 0.1) : 0));
      return { indices, amostras, notas: d.notas, cortes };
    });
  };
  const faltas = (b) => (b.notas ? b.indices.filter((i, k) => !saiuNaLeitura(b.notas[k], frases[i].escrito)).length : 0);
  const soma = (b) => (b.notas || []).reduce((a, x) => a + x, 0);

  emitir({ texto: 'Lendo com a voz escolhida…' });
  const sons = await gerar(blocos.map((b) => textoDe(b.indices)), 0);
  if (conferido) emitir({ texto: 'Conferindo se todas as frases foram lidas…' });
  const lidos = await conferir(blocos.map((b, k) => ({ indices: b.indices, amostras: sons[k] })));

  for (let vez = 1; vez <= 2; vez += 1) {
    const ruins = lidos.flatMap((b, k) => (faltas(b) ? [k] : []));
    if (!ruins.length) break;
    emitir({ texto: `Lendo de novo ${ruins.length} ${ruins.length > 1 ? 'trechos' : 'trecho'} com frase pulada…` });
    feitos = 0;
    const novos = await conferir((await gerar(ruins.map((k) => textoDe(lidos[k].indices)), vez)).map((amostras, n) => ({ indices: lidos[ruins[n]].indices, amostras })));
    novos.forEach((b, n) => {
      const velho = lidos[ruins[n]];
      if (b.notas && (faltas(b) < faltas(velho) || (faltas(b) === faltas(velho) && soma(b) > soma(velho)))) lidos[ruins[n]] = b;
    });
  }
  // pulou nas três leituras: a frase vai sozinha, no lugar dela
  const sumidas = lidos.flatMap((b, n) => (b.cortes ? b.indices.flatMap((i, k) => (b.notas[k] < 0.3 ? [{ n, k, i }] : [])) : []));
  if (sumidas.length) {
    emitir({ texto: `Gravando ${sumidas.length} ${sumidas.length > 1 ? 'frases puladas' : 'frase pulada'}…` });
    const vozes = await gerar(sumidas.map((x) => textoDe([x.i])), 0);
    const pausa = new Int16Array(Math.round(taxa * 0.2));
    for (const n of new Set(sumidas.map((x) => x.n))) {
      const b = lidos[n];
      const partes = [];
      const cortes = [];
      const notas = [...b.notas];
      let em = 0;
      b.indices.forEach((_i, k) => {
        const s = sumidas.findIndex((x) => x.n === n && x.k === k);
        const som = s >= 0 ? aparar(vozes[s], taxa) : b.amostras.subarray(b.cortes[k], b.cortes[k + 1] ?? b.amostras.length);
        if (s >= 0) notas[k] = 1;
        cortes.push(em);
        for (const a of s >= 0 ? [som, pausa] : [som]) (partes.push(a), (em += a.length));
      });
      lidos[n] = { ...b, amostras: juntar(partes), cortes, notas };
    }
  }
  return {
    blocos: lidos, taxa, conferido, puladas: sumidas.length,
    /** Falas novas na mesma voz desta leitura (a dublagem encurta e refaz). */
    refazer: async (textos, extras = {}) => {
      const r = await falar({ ...opcoes, semente }, textos, extras);
      for (const [k, p] of (filtro ? r.partes : []).entries()) {
        const arquivo = path.join(r.tmp, `acabada-${k}.wav`);
        await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', p.arquivo, '-af', filtro, '-ar', String(r.taxa), '-c:a', 'pcm_s16le', arquivo], { signal });
        r.partes[k] = { arquivo, segundos: (fs.statSync(arquivo).size - 44) / 2 / r.taxa };
      }
      return r;
    },
  };
}

/**
 * A leitura para a narração e a dublagem, que põem cada fala num tempo do vídeo: { falas: [Int16Array ou null], taxa,
 * notas, refazer }. A fala que ficou sem ser reconhecida volta null (quem chama refaz). null inteiro: sem o Whisper.
 */
async function lerDeUmaVez({ ditos, escritos, opcoes, para, pasta }, deps) {
  if (!deps.whisper?.modelo || !(deps.whisper.gpu || deps.whisper.exe)) return null;
  const filtro = require('../estudio-de-voz').filtros({ ...opcoes, normalizar: false }, opcoes.motor === 'supertonic' ? 44100 : 24000, { rubberband: (await deps.estudio.temRubberband?.()) || false });
  // a fala longa (um parágrafo inteiro) vai em frases, como no Estúdio; a pronúncia trocada não muda a quantidade delas
  const frases = [];
  const daFala = ditos.map((dito, i) => {
    const e = frasesDoTexto(escritos[i]).map((f) => f.texto);
    const d = frasesDoTexto(dito).map((f) => f.texto);
    const partes = e.length && e.length === d.length ? e.map((x, k) => [d[k], x]) : [[dito, escritos[i]]];
    return partes.map(([a, b], k) => frases.push({ dito: a, escrito: b, fimDeParagrafo: k === partes.length - 1 }) - 1);
  });
  const r = await lerRoteiro({ frases, opcoes, para, pasta, filtro }, { ...deps, falar: (...a) => deps.estudio.falas(...a) });
  if (!r.conferido) return null;
  const onde = new Map(r.blocos.flatMap((b) => b.indices.map((i, k) => [i, { b, k }])));
  const notas = daFala.map((lista) => Math.min(...lista.map((i) => onde.get(i).b.notas?.[onde.get(i).k] ?? 0)));
  const falas = daFala.map((lista) => {
    if (!lista.every((i) => onde.get(i).b.cortes && saiuNaLeitura(onde.get(i).b.notas[onde.get(i).k], frases[i].escrito))) return null;
    const sons = [];
    for (const b of new Set(lista.map((i) => onde.get(i).b))) {
      const ks = lista.filter((i) => onde.get(i).b === b).map((i) => onde.get(i).k);
      if (sons.length) sons.push(new Int16Array(Math.round(r.taxa * 0.15)));
      sons.push(aparar(b.amostras.subarray(b.cortes[ks[0]], b.cortes[ks.at(-1) + 1] ?? b.amostras.length), r.taxa));
    }
    return juntar(sons);
  });
  return { falas, taxa: r.taxa, notas, refazer: r.refazer };
}

/** O nível do Estúdio de voz (−16 LUFS). */
const NIVEL_DA_VOZ = 'loudnorm=I=-16:TP=-1.5:LRA=11';

module.exports = { rodar, parecidas, dividirPalavras, saiuNaLeitura, aparar, frasesDoTexto, emBlocos, semGritar, textoCorrido, lerRoteiro, lerDeUmaVez, gravarWav, NIVEL_DA_VOZ };
