'use strict';

/**
 * Editor IA, fase 1 (11/12, Davi: "várias trilhas sonoras, vários vídeos… após a análise do vídeo juntamente do áudio, o
 * modelo principal pensar: como eu deveria montar esse vídeo? Qual o tema dele?"). O projeto é uma lista de arquivos
 * (vídeos, músicas, áudios). Cada um é analisado uma vez (o resultado fica guardado pelo tamanho e data do arquivo):
 *  - o ffmpeg, numa passada: trocas de cena, silêncios, volume (LUFS), pico e a curva do volume a cada 5 s;
 *  - vídeo: o Qwen3-VL vê os quadros e o Whisper ouve as falas (src/video/ver-video.js);
 *  - áudio/música: o Whisper (letra ou fala, se houver).
 * O modelo principal lê o resumo do projeto e monta o plano de edição (src/video/editor-plano.js).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { EXTENSOES_VIDEO, lerSrt, mmss } = require('./ver-video');

const VERSAO_DA_ANALISE = 2;
const EXTENSOES_AUDIO = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.wma']);
const tipoDe = (arquivo) => {
  const ext = path.extname(arquivo).toLowerCase();
  return EXTENSOES_VIDEO.has(ext) ? 'video' : EXTENSOES_AUDIO.has(ext) ? 'audio' : null;
};

/** O que o ffmpeg mede numa passada (o texto do stderr → números). */
function lerMedidas(log) {
  const t = String(log || '');
  const num = (re) => {
    const m = re.exec(t);
    return m ? Number(m[1]) : null;
  };
  // trocas de cena a menos de 0,5 s uma da outra (um flash, uma transição) contam como uma
  const cenas = [...t.matchAll(/pts_time:([\d.]+)/g)].map((m) => Math.round(Number(m[1]) * 10) / 10).filter((c, i, l) => i === 0 || c - l[i - 1] >= 0.5);
  const silencios = [...t.matchAll(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g)].map((m) => ({ de: Math.round((m[1] - m[2]) * 10) / 10, ate: Math.round(Number(m[1]) * 10) / 10 }));
  // a curva: o volume de curto prazo (S, 3 s) a cada 5 s
  const curva = [];
  for (const m of t.matchAll(/t:\s*([\d.]+)\s+TARGET[^\n]*?S:\s*(-?[\d.]+|-inf)/g)) {
    const s = Number(m[1]);
    if (s >= curva.length * 5) curva.push(m[2] === '-inf' ? -70 : Math.max(-70, Math.round(Number(m[2]))));
  }
  const resumo = t.slice(t.lastIndexOf('Summary:'));
  return {
    duracao: (() => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(t);
      return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
    })(),
    resolucao: (() => {
      const m = /Video:[^\n]*?\b(\d{3,5})x(\d{3,5})\b/.exec(t);
      return m ? `${m[1]}x${m[2]}` : null;
    })(),
    fps: num(/Video:[^\n]*?([\d.]+) fps/),
    cenas,
    silencios,
    lufs: (() => {
      const m = /I:\s*(-?[\d.]+) LUFS/.exec(resumo);
      return m ? Number(m[1]) : null;
    })(),
    pico: (() => {
      const m = /Peak:\s*(-?[\d.]+|-inf) dBFS/.exec(resumo);
      return m ? Number(m[1]) || -70 : null;
    })(),
    curva,
  };
}

/**
 * A forma de onda (fase 5): o pico de cada 1/porSegundo s, de 0 a 1, para desenhar nos trechos da linha do tempo.
 * O ffmpeg entrega o som em 4 kHz, mono, 16 bits — 5 min viram ~2,4 MB, lidos de uma vez.
 */
function ondaDoArquivo(ffmpeg, arquivo, { porSegundo = 20, signal } = {}) {
  const taxa = 4000;
  return new Promise((ok, falha) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostats', '-i', arquivo, '-vn', '-ac', '1', '-ar', String(taxa), '-f', 's16le', '-'], { windowsHide: true, signal });
    const partes = [];
    p.stdout.on('data', (d) => partes.push(d));
    p.on('error', falha);
    p.on('close', () => ok(picos(Buffer.concat(partes), taxa / porSegundo)));
  });
}
function picos(buf, porPico) {
  const n = Math.floor(buf.length / 2);
  const lista = [];
  for (let i = 0; i < n; i += porPico) {
    let max = 0;
    for (let j = i; j < Math.min(n, i + porPico); j += 1) max = Math.max(max, Math.abs(buf.readInt16LE(j * 2)));
    lista.push(Math.round((max / 32768) * 100) / 100);
  }
  return lista;
}

function medir(ffmpeg, arquivo, { video, signal } = {}) {
  const filtros = video
    ? ['-filter_complex', "[0:v]scale=160:-2,select='gt(scene,0.3)',showinfo[v];[0:a]silencedetect=n=-35dB:d=0.8,ebur128=peak=true[a]", '-map', '[v]', '-map', '[a]']
    : ['-af', 'silencedetect=n=-35dB:d=0.8,ebur128=peak=true'];
  return new Promise((ok, falha) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostats', '-i', arquivo, ...filtros, '-f', 'null', '-'], { windowsHide: true, signal });
    let log = '';
    p.stderr.on('data', (d) => (log += d));
    p.on('error', falha);
    p.on('close', (c) => {
      // vídeo sem áudio: o mapa do áudio falha; mede só a imagem
      if (c !== 0 && video && /matches no streams|Stream specifier ':a'|does not contain any stream/i.test(log)) {
        return medirSoImagem(ffmpeg, arquivo, signal).then(ok, falha);
      }
      return c === 0 ? ok(lerMedidas(log)) : falha(new Error(log.trim().split('\n').pop() || 'o ffmpeg não leu o arquivo'));
    });
  });
}
/** O básico de um arquivo, só pelo cabeçalho (na hora): duração, resolução, quadros por segundo e se tem som. */
function sondar(ffmpeg, arquivo) {
  return new Promise((ok, falha) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-i', arquivo], { windowsHide: true });
    let log = '';
    p.stderr.on('data', (d) => (log += d));
    p.on('error', falha);
    p.on('close', () => {
      const { duracao, resolucao, fps } = lerMedidas(log);
      return duracao ? ok({ duracao, resolucao, fps, semAudio: !/Stream #[^\n]*Audio:/.test(log) }) : falha(new Error('o ffmpeg não leu o arquivo'));
    });
  });
}
/** Um quadro de um vídeo em JPEG pequeno (data:), com um efeito da biblioteca aplicado quando pedido. */
function quadro(ffmpeg, a, t, efeito = '') {
  const { filtrosDosEfeitos } = require('./editor-efeitos');
  const [sw, sh] = String(a.analise.medidas.resolucao || '16x9').split('x').map(Number);
  const w = 240;
  const h = Math.round((w * sh) / sw / 2) * 2;
  // o efeito que se move aparece no 12º quadro; o flash e o glitch, no começo
  const fx = filtrosDosEfeitos([efeito], { w, h, dur: 0.4, fps: 30, r: 'q' });
  const n = !fx ? 0 : /^(flash|glitch)$/.test(efeito) ? 3 : 12;
  const filtro = `[0:v]scale=${w}:${h},fps=30,format=yuv420p${fx ? `,${fx},format=yuv420p` : ''},select=eq(n\\,${n})[o]`;
  return new Promise((ok, falha) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(t), '-t', '1', '-i', a.caminho, '-an', '-filter_complex', filtro, '-map', '[o]', '-frames:v', '1', '-c:v', 'mjpeg', '-q:v', '5', '-f', 'image2pipe', '-'], { windowsHide: true });
    const partes = [];
    p.stdout.on('data', (d) => partes.push(d));
    p.on('error', falha);
    p.on('close', () => (partes.length ? ok(`data:image/jpeg;base64,${Buffer.concat(partes).toString('base64')}`) : falha(new Error('sem quadro'))));
  });
}
function medirSoImagem(ffmpeg, arquivo, signal) {
  return new Promise((ok, falha) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostats', '-i', arquivo, '-vf', "scale=160:-2,select='gt(scene,0.3)',showinfo", '-an', '-f', 'null', '-'], { windowsHide: true, signal });
    let log = '';
    p.stderr.on('data', (d) => (log += d));
    p.on('error', falha);
    p.on('close', (c) => (c === 0 ? ok({ ...lerMedidas(log), semAudio: true }) : falha(new Error('o ffmpeg não leu o arquivo'))));
  });
}

/** As falas de um áudio (Whisper, com o tempo); sem Whisper ou sem fala, []. */
async function falasDoAudio(arquivo, { ffmpeg, whisper, signal }) {
  if (!whisper?.modelo || !(whisper.gpu || whisper.exe)) return [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-editor-'));
  try {
    const wav = path.join(tmp, 'a.wav');
    await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', arquivo, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { signal });
    const exe = whisper.gpu && fs.existsSync(whisper.gpu) ? whisper.gpu : whisper.exe;
    await rodar(exe, ['-m', whisper.modelo, '-f', wav, '-l', 'auto', '-osrt', '-of', path.join(tmp, 'falas'), '-ml', '84', '-sow', '-np'], { cwd: path.dirname(exe), signal });
    return lerSrt(fs.readFileSync(path.join(tmp, 'falas.srt'), 'utf8'));
  } catch {
    return [];
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function rodar(exe, args, { cwd, signal } = {}) {
  return new Promise((ok, falha) => {
    const p = spawn(exe, args, { cwd, windowsHide: true, signal });
    p.on('error', falha);
    p.on('close', (c) => (c === 0 ? ok() : falha(new Error(`saiu com código ${c}`))));
  });
}

/** O projeto: { arquivos: [{ id, caminho, nome, tipo, analise?, erro? }], plano, conversa, exportado }, guardado em JSON. */
class ProjetoDoEditor {
  constructor(arquivoJson) {
    this.arquivoJson = arquivoJson;
    try {
      this.dados = JSON.parse(fs.readFileSync(arquivoJson, 'utf8'));
    } catch {
      this.dados = { arquivos: [], plano: null, conversa: [] };
    }
  }

  salvar() {
    fs.mkdirSync(path.dirname(this.arquivoJson), { recursive: true });
    fs.writeFileSync(this.arquivoJson, JSON.stringify(this.dados, null, 2));
    return this.dados;
  }

  adicionar(caminhos = []) {
    for (const caminho of caminhos) {
      const tipo = tipoDe(caminho);
      if (!tipo || this.dados.arquivos.some((a) => a.caminho === caminho)) continue;
      this.dados.arquivos.push({ id: `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, caminho, nome: path.basename(caminho), tipo });
    }
    return this.salvar();
  }

  /**
   * A versão dublada de um vídeo do projeto (fase 4): entra como arquivo novo e herda a análise do original — as
   * mesmas cenas, o que o Qwen3-VL viu e onde a pessoa está —, com as falas da tradução e o volume medido de novo.
   */
  adicionarDublagem(idOrigem, caminho, { falas = [], medidas = null, idioma = '' } = {}) {
    const o = this.dados.arquivos.find((a) => a.id === idOrigem);
    this.adicionar([caminho]);
    const novo = this.dados.arquivos.find((a) => a.caminho === caminho);
    const st = fs.statSync(caminho);
    if (o?.analise && novo) novo.analise = { ...o.analise, marca: `${st.size}:${Math.round(st.mtimeMs)}`, medidas: { ...o.analise.medidas, ...(medidas || {}), cenas: o.analise.medidas.cenas }, falas, dublagem: { de: o.nome, idioma } };
    return this.salvar();
  }

  /**
   * A narração de um vídeo (12/12, src/video/narrar.js): o áudio entra como arquivo novo, já com as falas; e, se o vídeo
   * precisou esperar a voz, a versão dele também. Devolve os ids { video, narracao }.
   */
  adicionarNarracao(idOrigem, r, { medidas }) {
    const o = this.dados.arquivos.find((a) => a.id === idOrigem);
    this.adicionar([r.video, r.narracao].filter(Boolean));
    const novo = (caminho) => this.dados.arquivos.find((a) => a.caminho === caminho);
    const marca = (caminho) => { const st = fs.statSync(caminho); return `${st.size}:${Math.round(st.mtimeMs)}`; };
    const audio = novo(r.narracao);
    audio.narracaoDe = idOrigem;
    audio.analise = { versao: VERSAO_DA_ANALISE, marca: marca(r.narracao), medidas, visto: null, falas: r.falas, posicoes: null, ritmo: null };
    const video = r.video ? novo(r.video) : o;
    if (r.video) {
      const medidasDoVideo = { ...(o.analise?.medidas || o.basico), duracao: r.duracao };
      video.narracaoDe = idOrigem;
      video.basico = { duracao: r.duracao, resolucao: medidasDoVideo.resolucao, fps: medidasDoVideo.fps, semAudio: medidasDoVideo.semAudio };
      // o que a IA já viu vale para a versão mais lenta; só os tempos do som não
      if (o.analise) video.analise = { ...o.analise, marca: marca(r.video), medidas: { ...medidasDoVideo, cenas: [], silencios: [] }, falas: [], acao: [], voz: null };
    }
    this.salvar();
    return { video: video.id, narracao: audio.id };
  }

  remover(id) {
    this.dados.arquivos = this.dados.arquivos.filter((a) => a.id !== id);
    // os trechos do plano com esse arquivo saem junto
    const p = this.dados.plano;
    if (p) Object.assign(p, { video: p.video.filter((t) => t.arquivo !== id), audio: p.audio.filter((t) => t.arquivo !== id) });
    if (p) p.duracao = require('./editor-plano').duracaoDoVideo(p.video);
    return this.salvar();
  }

  limpar() {
    this.dados = { arquivos: [], plano: null, conversa: [] };
    return this.salvar();
  }

  /** Os que faltam analisar (novo, ou o arquivo mudou desde a análise). */
  pendentes() {
    return this.dados.arquivos.filter((a) => {
      try {
        const st = fs.statSync(a.caminho);
        // versão 2 (fase 3): os vídeos ganharam as posições da pessoa (o recorte vertical) — os antigos refazem
        return !a.analise || a.analise.marca !== `${st.size}:${Math.round(st.mtimeMs)}` || (a.tipo === 'video' && (a.analise.versao || 1) < VERSAO_DA_ANALISE);
      } catch {
        return false; // o arquivo sumiu: fica com o erro
      }
    });
  }

  /**
   * Analisa os pendentes, um por vez. deps: { ffmpeg, whisper, verVideo (VerVideo instalado ou null), llamaServer,
   * liberar, signal, emitir({ id, texto }) }. Sem o Qwen3-VL, o vídeo fica só com as medidas e as falas.
   */
  async analisar(deps) {
    const { ffmpeg, signal, emitir = () => {} } = deps;
    const meu = (a) => !deps.so || deps.so === a.id; // só um arquivo (o roteiro da narração), ou todos
    const pendentes = this.pendentes().filter(meu);
    // os já analisados antes da voz separada (12/12) fazem só essa etapa
    const soAVoz = this.dados.arquivos.filter((a) => meu(a) && !pendentes.includes(a) && ((deps.separar && faltaVoz(a)) || faltaRecorte(a)));
    // ponytail: "soAVoz" atualiza tudo que entrou na análise depois (voz, faixas pretas, picos, ritmo) sem rodar o Qwen de novo
    for (const a of soAVoz) {
      if (signal?.aborted) break;
      try {
        if (a.tipo === 'video' && a.analise.medidas.recorte === undefined) a.analise.medidas.recorte = await bordasPretas(ffmpeg, a.caminho, { signal, resolucao: a.analise.medidas.resolucao, duracao: a.analise.medidas.duracao });
        if (faltaRitmoOuAcao(a)) Object.assign(a.analise, await ritmoOuAcao(a, ffmpeg, a.analise.medidas, signal));
        if (deps.separar && faltaVoz(a)) a.analise.voz = await vozDoVideo(a, deps);
      } catch (err) {
        if (signal?.aborted) break;
        a.analise.voz = null; // sem a voz separada: a música abaixa só pelas falas do Whisper
      }
      this.salvar();
      emitir({ id: a.id, texto: 'pronto ✓', fim: true });
    }
    for (const a of pendentes) {
      if (signal?.aborted) break;
      try {
        const st = fs.statSync(a.caminho);
        emitir({ id: a.id, texto: 'Medindo cenas, silêncios e volume…' });
        const medidas = await medir(ffmpeg, a.caminho, { video: a.tipo === 'video', signal });
        let visto = null;
        let falas = [];
        let posicoes = null;
        if (a.tipo === 'video' && deps.verVideo?.instalado()) {
          const r = await deps.verVideo.analisar(a.caminho, { ffmpeg, whisper: deps.whisper, llamaServer: deps.llamaServer, liberar: deps.liberar, signal, posicoes: true, emitir: (p) => emitir({ id: a.id, texto: p.texto }) });
          visto = r.relatorio;
          falas = r.falas;
          posicoes = r.posicoes ? { lista: r.posicoes, passo: r.passo } : null;
        } else if (!medidas.semAudio) {
          emitir({ id: a.id, texto: 'Ouvindo as falas…' });
          falas = await falasDoAudio(a.caminho, { ffmpeg, whisper: deps.whisper, signal });
        }
        if (a.tipo === 'video') medidas.recorte = await bordasPretas(ffmpeg, a.caminho, { signal, resolucao: medidas.resolucao, duracao: medidas.duracao });
        const ritmo = await ritmoOuAcao(a, ffmpeg, medidas, signal);
        a.analise = { versao: VERSAO_DA_ANALISE, marca: `${st.size}:${Math.round(st.mtimeMs)}`, medidas, visto, falas, posicoes, ...ritmo, semVisao: a.tipo === 'video' && !visto };
        if (deps.separar && faltaVoz(a)) a.analise.voz = await vozDoVideo(a, deps).catch((err) => (signal?.aborted ? Promise.reject(err) : null));
        delete a.erro;
      } catch (err) {
        if (signal?.aborted) break;
        a.erro = err.message;
      }
      this.salvar();
      emitir({ id: a.id, texto: a.erro ? `erro: ${a.erro}` : 'pronto ✓', fim: true });
    }
    return this.dados;
  }
}

/**
 * Onde tem voz no vídeo (12/12, o Gemini viu as calls do squad embolando com a música): o Demucs separa a voz do
 * jogo e o silencedetect marca onde ela fala — pega até a call rápida que o Whisper não transcreveu. A música abaixa
 * por esses trechos. null = sem separador (fica só o Whisper).
 */
const faltaRitmoOuAcao = (a) => Boolean(a.analise) && !a.analise.medidas.semAudio && !a.analise.dublagem && (a.tipo === 'video' ? a.analise.acao === undefined : a.analise.ritmo === undefined);
const faltaRecorte = (a) => (a.tipo === 'video' && Boolean(a.analise) && a.analise.medidas.recorte === undefined) || faltaRitmoOuAcao(a);
/** Vídeo: os picos de ação; áudio: o ritmo. */
async function ritmoOuAcao(a, ffmpeg, medidas, signal) {
  if (medidas.semAudio) return {};
  if (a.tipo === 'video') return { acao: picosDeAcao(await ondaDoArquivo(ffmpeg, a.caminho, { porSegundo: 20, signal }), 20) };
  return { ritmo: ritmoDaMusica(await ondaDoArquivo(ffmpeg, a.caminho, { porSegundo: 100, signal }), 100) };
}
const faltaVoz = (a) => a.tipo === 'video' && Boolean(a.analise) && !a.analise.medidas.semAudio && a.analise.voz === undefined;
async function vozDoVideo(a, { ffmpeg, separar, signal, emitir = () => {} }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-voz-'));
  try {
    const voz = path.join(tmp, 'voz.wav');
    await separar(a.caminho, { voz, fundo: path.join(tmp, 'fundo.wav'), signal, emitir: (p) => emitir({ id: a.id, texto: p.texto }) });
    const silencios = await new Promise((ok, falha) => {
      const p = spawn(ffmpeg, ['-hide_banner', '-nostats', '-i', voz, '-af', 'silencedetect=n=-38dB:d=0.35', '-f', 'null', '-'], { windowsHide: true, signal });
      let log = '';
      p.stderr.on('data', (d) => (log += d));
      p.on('error', falha);
      p.on('close', () => ok(lerMedidas(log).silencios));
    });
    return trechosDeVoz(silencios, a.analise.medidas.duracao);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
/**
 * As faixas pretas que já vêm no vídeo (12/12: a gravação do celular do Davi tem uma faixa preta embaixo com a marca
 * do XRecorder dentro — o cropdetect via a marca como imagem e não cortava). Uns 10 quadros em tons de cinza, 160 px
 * de largura: uma linha (ou coluna) é faixa quando 60% ou mais dela é escura em 9 de cada 10 quadros — a marca
 * d'água pequena não salva a linha. Só as faixas encostadas nas bordas. "w:h:x:y" na resolução original, ou null.
 */
function bordasPretas(ffmpeg, arquivo, { signal, resolucao, duracao = 0 } = {}) {
  const [W, H] = String(resolucao || '').split('x').map(Number);
  if (!W || !H) return Promise.resolve(null);
  const w = 160;
  const h = Math.max(2, Math.round((H * w) / W / 2) * 2);
  return new Promise((ok) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', arquivo, '-an', '-vf', `fps=${(10 / Math.max(10, duracao)).toFixed(4)},scale=${w}:${h},format=gray`, '-f', 'rawvideo', '-'], { windowsHide: true, signal });
    const partes = [];
    p.stdout.on('data', (d) => partes.push(d));
    p.on('error', () => ok(null));
    p.on('close', () => {
      const buf = Buffer.concat(partes);
      const n = Math.floor(buf.length / (w * h));
      if (n < 2) return ok(null);
      ok(faixasEscuras(buf, w, h, n, W, H));
    });
  });
}
function faixasEscuras(buf, w, h, n, W, H) {
  const escuraLinha = (y) => {
    let quadros = 0;
    for (let q = 0; q < n; q += 1) {
      let e = 0;
      for (let x = 0; x < w; x += 1) if (buf[q * w * h + y * w + x] < 28) e += 1;
      if (e >= w * 0.6) quadros += 1;
    }
    return quadros >= n * 0.9;
  };
  const escuraColuna = (x, y0, y1) => {
    let quadros = 0;
    for (let q = 0; q < n; q += 1) {
      let e = 0;
      for (let y = y0; y < y1; y += 1) if (buf[q * w * h + y * w + x] < 28) e += 1;
      if (e >= (y1 - y0) * 0.6) quadros += 1;
    }
    return quadros >= n * 0.9;
  };
  let topo = 0;
  while (topo < h / 3 && escuraLinha(topo)) topo += 1;
  let base = 0;
  while (base < h / 3 && escuraLinha(h - 1 - base)) base += 1;
  let esq = 0;
  while (esq < w / 3 && escuraColuna(esq, topo, h - base)) esq += 1;
  let dir = 0;
  while (dir < w / 3 && escuraColuna(w - 1 - dir, topo, h - base)) dir += 1;
  if (topo + base + esq + dir < 2) return null;
  const par = (v) => Math.max(0, Math.round(v / 2) * 2);
  const [y, yb, x, xd] = [par((topo * H) / h), par((base * H) / h), par((esq * W) / w), par((dir * W) / w)];
  const cw = W - x - xd;
  const ch = H - y - yb;
  return cw * ch < W * H * 0.98 ? `${cw}:${ch}:${x}:${y}` : null;
}

/**
 * Os picos de som (12/12, o Gemini: "apertar os offsets pré-kill"): tiro, impacto, grito — onde o som salta bem acima
 * do que vinha no segundo anterior. Picos a menos de 0,6 s viram uma rajada {de, ate}. Para o modelo cortar a espera.
 */
function picosDeAcao(onda, porSegundo = 20) {
  const r = [];
  for (let i = porSegundo; i < onda.length; i += 1) {
    const antes = onda.slice(i - porSegundo, i).sort((x, y) => x - y)[porSegundo >> 1];
    if (!(onda[i] >= 0.25 && onda[i] > antes * 2.2 + 0.05)) continue;
    const t = i / porSegundo;
    const u = r[r.length - 1];
    if (u && t - u.ate < 0.6) u.ate = t;
    else r.push({ de: t, ate: t });
  }
  return r.slice(0, 150).map((x) => ({ de: Math.round(x.de * 10) / 10, ate: Math.round(x.ate * 10) / 10 }));
}

/**
 * O ritmo da música (12/12, o Gemini: "beat-sync"): o envelope a 100/s, o fluxo de energia (só as subidas), a batida
 * pela autocorrelação entre 70 e 180 BPM (refinada entre os passos de 10 ms) e a fase que mais acerta as subidas. E
 * os momentos fortes: onde a energia dos 4 s seguintes mais sobe sobre os 4 s anteriores (o drop), até 3, a 10 s um
 * do outro. Em "Headlights": 100,1 BPM; no drop, 78% das batidas caem numa subida forte.
 * ponytail: autocorrelação simples, sem librosa; música com tempo variando fica com a batida média.
 */
function ritmoDaMusica(env, porSegundo = 100) {
  if (env.length < porSegundo * 8) return null;
  const fluxo = env.map((v, i) => (i ? Math.max(0, v - env[i - 1]) : 0));
  const auto = (lag) => { let soma = 0; for (let i = lag; i < fluxo.length; i += 1) soma += fluxo[i] * fluxo[i - lag]; return soma; };
  let melhor = { lag: 0, valor: -1 };
  for (let lag = Math.round((60 / 180) * porSegundo); lag <= Math.round((60 / 70) * porSegundo); lag += 1) {
    const soma = auto(lag);
    if (soma > melhor.valor) melhor = { lag, valor: soma };
  }
  // entre os passos de 10 ms: a parábola pelos três vizinhos (1% de erro viraria ~1 s de atraso no fim da música)
  const [a0, a1, a2] = [auto(melhor.lag - 1), melhor.valor, auto(melhor.lag + 1)];
  const lag = melhor.lag + (a0 - 2 * a1 + a2 ? (0.5 * (a0 - a2)) / (a0 - 2 * a1 + a2) : 0);
  let fase = { k: 0, valor: -1 };
  for (let k = 0; k < Math.ceil(lag); k += 1) {
    let soma = 0;
    for (let n = 0; k + n * lag < fluxo.length; n += 1) soma += fluxo[Math.round(k + n * lag)] || 0;
    if (soma > fase.valor) fase = { k, valor: soma };
  }
  const media = (a, b) => { let x = 0; for (let i = Math.max(0, a); i < Math.min(env.length, b); i += 1) x += env[i]; return x / Math.max(1, Math.min(env.length, b) - Math.max(0, a)); };
  const subidas = [];
  for (let i = 4 * porSegundo; i < env.length - 4 * porSegundo; i += porSegundo / 4) subidas.push({ t: i / porSegundo, d: media(i, i + 4 * porSegundo) - media(i - 4 * porSegundo, i) });
  const fortes = [];
  for (const x of subidas.sort((a, b) => b.d - a.d)) {
    if (fortes.length >= 3 || x.d < 0.05) break;
    if (fortes.every((f) => Math.abs(f - x.t) >= 10)) fortes.push(x.t);
  }
  const periodo = lag / porSegundo;
  return { bpm: Math.round((60 / periodo) * 10) / 10, periodo: Math.round(periodo * 10000) / 10000, primeira: Math.round((fase.k / porSegundo) * 100) / 100, fortes: fortes.sort((a, b) => a - b).map((t) => Math.round(t * 10) / 10) };
}
/** As batidas entre de e ate (segundos do arquivo). */
function batidas(ritmo, de, ate) {
  if (!ritmo?.periodo) return [];
  const r = [];
  for (let t = ritmo.primeira + Math.max(0, Math.ceil((de - ritmo.primeira) / ritmo.periodo)) * ritmo.periodo; t <= ate + 1e-9; t += ritmo.periodo) r.push(Math.round(t * 1000) / 1000);
  return r;
}

/** O contrário dos silêncios: os trechos com voz (de pelo menos 0,2 s). */
function trechosDeVoz(silencios, duracao) {
  const r = [];
  let pos = 0;
  for (const s of [...silencios].sort((x, y) => x.de - y.de)) {
    if (s.de - pos >= 0.2) r.push({ de: Math.round(pos * 100) / 100, ate: Math.round(s.de * 100) / 100 });
    pos = Math.max(pos, s.ate ?? duracao);
  }
  if (duracao - pos >= 0.2) r.push({ de: Math.round(pos * 100) / 100, ate: Math.round(duracao * 100) / 100 });
  return r;
}

/** Uma linha por arquivo, para a lista da tela. */
function rotuloDaAnalise(a) {
  const m = a.analise?.medidas;
  if (!m) return '';
  return [mmss(m.duracao), m.resolucao, a.tipo === 'video' ? `${m.cenas.length} cenas` : null, a.analise.falas.length ? `${a.analise.falas.length} falas` : 'sem fala', m.lufs != null ? `${m.lufs} LUFS` : null, a.analise.semVisao ? 'sem o Qwen3-VL' : null].filter(Boolean).join(' · ');
}

/**
 * O resumo do projeto para o modelo principal. Cabe em ~`limite` letras: cada arquivo leva a sua parte (o relatório do
 * Qwen3-VL primeiro, depois as falas, cortadas). ponytail: corte por letras; com muitos arquivos longos, a fase 2 pede
 * o detalhe de um trecho quando precisar.
 */
function resumoDoProjeto(arquivos, { limite = 36000 } = {}) {
  const prontos = arquivos.filter((a) => a.analise);
  const parte = Math.floor(limite / Math.max(1, prontos.length));
  return prontos.map((a) => {
    const i = arquivos.indexOf(a); // o número é o da lista inteira, o mesmo que o plano usa
    const { medidas: m, visto, falas } = a.analise;
    const cab = [
      `### Arquivo ${i + 1}: "${a.nome}" (${a.tipo === 'video' ? 'vídeo' : 'áudio'}, ${mmss(m.duracao)}${m.resolucao ? `, ${m.resolucao}` : ''}${m.fps ? `, ${Math.round(m.fps)} fps` : ''})`,
      a.analise.dublagem ? `Versão dublada (${a.analise.dublagem.idioma}) de "${a.analise.dublagem.de}": a mesma imagem e os mesmos tempos, com a fala traduzida.` : null,
      m.semAudio ? 'Sem som.' : `Volume original: ${m.lufs} LUFS (o editor nivela em -20 LUFS antes do volume_db), pico ${m.pico} dBFS. Volume a cada 5 s (LUFS): ${m.curva.join(' ')}`,
      a.tipo === 'video' ? `Trocas de cena em (s): ${m.cenas.slice(0, 80).join(' ')}${m.cenas.length > 80 ? ' …' : ''}` : null,
      m.silencios.length ? `Silêncios: ${m.silencios.slice(0, 30).map((s) => `${mmss(s.de)}–${mmss(s.ate)}`).join(', ')}` : 'Sem silêncios longos.',
      a.analise.acao?.length ? `Picos de som (tiro, impacto, grito — onde a ação acontece): ${a.analise.acao.slice(0, 60).map((x) => (x.ate - x.de >= 0.3 ? `${mmss(x.de)}–${mmss(x.ate)}` : mmss(x.de))).join(', ')}` : null,
      a.analise.voz?.length ? `Voz (separada do resto pelo Demucs, inclui falas rápidas que o Whisper não transcreveu): ${a.analise.voz.slice(0, 40).map((x) => `${mmss(x.de)}–${mmss(x.ate)}`).join(', ')}` : null,
      a.analise.ritmo ? `Ritmo: ~${Math.round(a.analise.ritmo.bpm)} BPM (uma batida a cada ${a.analise.ritmo.periodo.toFixed(2)} s).${a.analise.ritmo.fortes.length ? ` Momentos em que a música explode (drop): ${a.analise.ritmo.fortes.map(mmss).join(', ')}.` : ''}` : null,
    ].filter(Boolean).join('\n');
    let corpo = visto ? `\nO que aparece (Qwen3-VL):\n${visto}` : a.tipo === 'video' ? '\n(As imagens não foram vistas: o Qwen3-VL não está instalado.)' : '';
    const textoDasFalas = falas.map((f) => `[${mmss(f.s)}] ${f.texto}`).join('\n');
    corpo += falas.length ? `\nFalas${a.tipo === 'audio' ? ' ou letra' : ''} (Whisper):\n${textoDasFalas}` : '\nSem fala (instrumental ou ambiente).';
    const sobra = parte - cab.length;
    return `${cab}${corpo.length > sobra ? `${corpo.slice(0, Math.max(0, sobra))}\n[…cortado]` : corpo}`;
  }).join('\n\n');
}

module.exports = { sondar, quadro, faixasEscuras, picosDeAcao, ritmoDaMusica, batidas, faltaVoz, faltaRecorte, bordasPretas, trechosDeVoz, ProjetoDoEditor, medir, ondaDoArquivo, picos, tipoDe, lerMedidas, rotuloDaAnalise, resumoDoProjeto, EXTENSOES_AUDIO };
