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

  remover(id) {
    this.dados.arquivos = this.dados.arquivos.filter((a) => a.id !== id);
    // os trechos do plano com esse arquivo saem junto
    const p = this.dados.plano;
    if (p) Object.assign(p, { video: p.video.filter((t) => t.arquivo !== id), audio: p.audio.filter((t) => t.arquivo !== id) });
    if (p) p.duracao = Math.round(p.video.reduce((s, t) => s + (t.ate - t.de), 0) * 100) / 100;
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
    for (const a of this.pendentes()) {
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
        a.analise = { versao: VERSAO_DA_ANALISE, marca: `${st.size}:${Math.round(st.mtimeMs)}`, medidas, visto, falas, posicoes, semVisao: a.tipo === 'video' && !visto };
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
  return prontos.map((a, i) => {
    const { medidas: m, visto, falas } = a.analise;
    const cab = [
      `### Arquivo ${i + 1}: "${a.nome}" (${a.tipo === 'video' ? 'vídeo' : 'áudio'}, ${mmss(m.duracao)}${m.resolucao ? `, ${m.resolucao}` : ''}${m.fps ? `, ${Math.round(m.fps)} fps` : ''})`,
      a.analise.dublagem ? `Versão dublada (${a.analise.dublagem.idioma}) de "${a.analise.dublagem.de}": a mesma imagem e os mesmos tempos, com a fala traduzida.` : null,
      m.semAudio ? 'Sem som.' : `Volume original: ${m.lufs} LUFS (o editor nivela em -20 LUFS antes do volume_db), pico ${m.pico} dBFS. Volume a cada 5 s (LUFS): ${m.curva.join(' ')}`,
      a.tipo === 'video' ? `Trocas de cena em (s): ${m.cenas.slice(0, 80).join(' ')}${m.cenas.length > 80 ? ' …' : ''}` : null,
      m.silencios.length ? `Silêncios: ${m.silencios.slice(0, 30).map((s) => `${mmss(s.de)}–${mmss(s.ate)}`).join(', ')}` : 'Sem silêncios longos.',
    ].filter(Boolean).join('\n');
    let corpo = visto ? `\nO que aparece (Qwen3-VL):\n${visto}` : a.tipo === 'video' ? '\n(As imagens não foram vistas: o Qwen3-VL não está instalado.)' : '';
    const textoDasFalas = falas.map((f) => `[${mmss(f.s)}] ${f.texto}`).join('\n');
    corpo += falas.length ? `\nFalas${a.tipo === 'audio' ? ' ou letra' : ''} (Whisper):\n${textoDasFalas}` : '\nSem fala (instrumental ou ambiente).';
    const sobra = parte - cab.length;
    return `${cab}${corpo.length > sobra ? `${corpo.slice(0, Math.max(0, sobra))}\n[…cortado]` : corpo}`;
  }).join('\n\n');
}

module.exports = { ProjetoDoEditor, medir, ondaDoArquivo, picos, tipoDe, lerMedidas, rotuloDaAnalise, resumoDoProjeto, EXTENSOES_AUDIO };
