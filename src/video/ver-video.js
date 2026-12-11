'use strict';

/**
 * Ver vídeo (11/12, Davi: "adicione o recurso de ver vídeos ao chat do AuGPT"; testado no trailer do Sintel e nos 5 min
 * do FalleN dublado). O Qwen3-VL 8B (Apache-2.0, a versão oficial do Qwen para o llama.cpp) vê os quadros do vídeo — um
 * a cada poucos segundos, com o tempo de cada um — junto com as falas do Whisper, também com o tempo, e escreve um
 * relatório: resumo, linha do tempo (o que aparece e o que é dito) e o tipo de vídeo. O relatório vai para o modelo
 * principal, que responde ao pedido.
 *
 * O Qwen3-VL ocupa ~15 GB da placa: enquanto ele trabalha, o modelo principal sai da placa (`liberar`) e volta no
 * pedido seguinte. Medido na RTX 5070 Ti: 5 min de vídeo = 60 quadros + 92 falas → 8.900 tokens lidos em 3 s e o
 * relatório escrito a ~80 tokens/s.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { baixarConferindo } = require('../gerador-de-imagens');

const REV = 'f982a07559d4a2f6c8744d840bf6fccab30eea96';
const HF = `https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/${REV}`;
const ARQUIVOS = [
  { nome: 'Qwen3VL-8B-Instruct-Q8_0.gguf', bytes: 8709519456, sha256: '0d264b3941185d00a74f75c4245521dae088ff1efc90ab8d1754e83f5844adb0' },
  { nome: 'mmproj-Qwen3VL-8B-Instruct-F16.gguf', bytes: 1159029824, sha256: 'ca524100ebf825c9a870db1c580d03879e0da0ab2541697e2458e64891cf9d38' },
];
const TAMANHO_GB = ARQUIVOS.reduce((s, a) => s + a.bytes, 0) / 1e9;
const MAX_QUADROS = 60;
const EXTENSOES_VIDEO = new Set(['.mp4', '.mkv', '.mov', '.avi', '.m4v', '.webm']);

class VerVideo {
  /** @param dir a pasta do modelo (pasta dos modelos/qwen3-vl-8b) */
  constructor(dir, { buscar = (...a) => fetch(...a) } = {}) {
    this.dir = dir;
    this.buscar = buscar;
    this.instalando = false;
    this.ocupado = false;
  }

  instalado() {
    return ARQUIVOS.every((a) => fs.existsSync(path.join(this.dir, a.nome)) && fs.statSync(path.join(this.dir, a.nome)).size === a.bytes);
  }

  estado() {
    return { instalado: this.instalado(), instalando: this.instalando, tamanhoGB: Math.round(TAMANHO_GB * 10) / 10, pasta: this.dir };
  }

  async instalar({ emitir = () => {} } = {}) {
    if (this.instalando) throw new Error('a instalação já está em andamento');
    this.instalando = true;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      for (const a of ARQUIVOS) {
        const alvo = path.join(this.dir, a.nome);
        if (fs.existsSync(alvo) && fs.statSync(alvo).size === a.bytes) continue;
        await baixarConferindo(`${HF}/${a.nome}`, alvo, { sha256: a.sha256, buscar: this.buscar, emitir, rotulo: a.nome.startsWith('mmproj') ? 'o leitor de imagens do Qwen3-VL' : 'o Qwen3-VL 8B', total: a.bytes });
      }
      emitir({ texto: 'Pronto ✓', porcento: 100 });
      return this.estado();
    } finally {
      this.instalando = false;
    }
  }

  remover() {
    for (const a of ARQUIVOS) fs.rmSync(path.join(this.dir, a.nome), { force: true });
    return this.estado();
  }

  /**
   * O relatório do vídeo. `liberar()` tira o modelo principal da placa antes de ligar o Qwen3-VL.
   * deps: { ffmpeg, whisper: { exe, gpu, modelo }, llamaServer, liberar, signal, emitir }
   */
  async analisar(video, { ffmpeg, whisper, llamaServer, liberar = async () => {}, signal, emitir = () => {}, idioma = 'pt', posicoes: comPosicoes = false } = {}) {
    if (!this.instalado()) throw new Error('nao-instalado');
    if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('ver vídeos precisa do ffmpeg (Ajustes → Componentes)');
    if (!llamaServer || !fs.existsSync(llamaServer)) throw new Error('ver vídeos precisa do motor llama.cpp (Ajustes → Componentes)');
    if (this.ocupado) throw new Error('já tem um vídeo sendo analisado');
    this.ocupado = true;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-video-'));
    let servidor = null;
    try {
      const segundos = await duracao(ffmpeg, video);
      if (!segundos) throw new Error('não consegui ler o vídeo');
      const passo = passoDosQuadros(segundos);
      emitir({ texto: 'Tirando os quadros do vídeo…' });
      await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-vf', `fps=1/${passo},scale=448:-2`, '-frames:v', String(MAX_QUADROS), path.join(tmp, 'q%03d.jpg')], { signal });
      const quadros = fs.readdirSync(tmp).filter((f) => f.endsWith('.jpg')).sort();
      if (!quadros.length) throw new Error('o vídeo não tem imagem');

      // as falas, com o tempo (o .srt do Whisper; sem Whisper ou sem fala, só as imagens)
      let falas = [];
      if (whisper?.modelo && (whisper.gpu || whisper.exe)) {
        emitir({ texto: 'Ouvindo as falas…' });
        const wav = path.join(tmp, 'audio.wav');
        try {
          await rodar(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { signal });
          const transcrever = (exe) => rodar(exe, ['-m', whisper.modelo, '-f', wav, '-l', 'auto', '-osrt', '-of', path.join(tmp, 'falas'), '-ml', '84', '-sow', '-np'], { cwd: path.dirname(exe), signal });
          await transcrever(whisper.gpu && fs.existsSync(whisper.gpu) ? whisper.gpu : whisper.exe).catch((err) => (whisper.gpu && whisper.exe && !signal?.aborted ? transcrever(whisper.exe) : Promise.reject(err)));
          falas = lerSrt(fs.readFileSync(path.join(tmp, 'falas.srt'), 'utf8'));
        } catch {
          falas = []; // vídeo sem áudio: segue só com as imagens
        }
      }

      emitir({ texto: 'Abrindo espaço na placa para o Qwen3-VL…' });
      await liberar();
      emitir({ texto: 'Carregando o Qwen3-VL…' });
      const porta = await portaLivre();
      servidor = spawn(llamaServer, ['-m', path.join(this.dir, ARQUIVOS[0].nome), '--mmproj', path.join(this.dir, ARQUIVOS[1].nome), '--host', '127.0.0.1', '--port', String(porta), '-c', '32768', '-np', '1', '-fa', 'on', '--fit', 'on', '--fit-target', '256'], { cwd: path.dirname(llamaServer), windowsHide: true, stdio: 'ignore' });
      await esperarPronto(porta, servidor, signal);

      emitir({ texto: `Vendo o vídeo (${quadros.length} quadros${falas.length ? `, ${falas.length} falas` : ''})…` });
      const conteudo = pedidoDoRelatorio({ quadros: quadros.map((f) => fs.readFileSync(path.join(tmp, f)).toString('base64')), falas, passo, segundos, idioma });
      const r = await fetch(`http://127.0.0.1:${porta}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: conteudo }], temperature: 0.3, max_tokens: 4096 }), signal });
      const j = await r.json();
      const relatorio = String(j.choices?.[0]?.message?.content || '').trim();
      if (!relatorio) throw new Error(j.error?.message || 'o Qwen3-VL não respondeu');
      // onde está a pessoa (11/12, Editor IA, fase 3): para o recorte vertical seguir quem aparece
      let posicoes = null;
      if (comPosicoes) {
        posicoes = await posicoesDosQuadros(porta, quadros.map((f) => fs.readFileSync(path.join(tmp, f)).toString('base64')), signal, (n) => emitir({ texto: `Marcando onde está a pessoa… ${n}/${quadros.length}` })).catch((err) => (signal?.aborted ? Promise.reject(err) : null));
      }
      return { relatorio, falas, segundos, quadros: quadros.length, passo, posicoes };
    } finally {
      if (servidor && servidor.exitCode === null) servidor.kill();
      fs.rmSync(tmp, { recursive: true, force: true });
      this.ocupado = false;
    }
  }
}

/**
 * A posição horizontal (0 = esquerda, 100 = direita) da pessoa principal em cada quadro. 11/12: pedir a lista dos 50
 * quadros de uma vez dava 50 (o centro) para todos; a caixa da pessoa (bbox_2d, de 0 a 1000, o jeito que o Qwen3-VL
 * aprendeu a localizar), um quadro por vez, acerta — ~0,5 s cada na RTX 5070 Ti. Sem pessoa ou sem resposta: 50.
 */
async function posicoesDosQuadros(porta, quadros, signal, aoAndar = () => {}) {
  const lista = [];
  for (const [i, b64] of quadros.entries()) {
    let x = 50;
    try {
      const r = await fetch(`http://127.0.0.1:${porta}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal, body: JSON.stringify({ temperature: 0, max_tokens: 80, messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } }, { type: 'text', text: 'Locate the main person in this image (the one the viewer should look at). Output its bbox_2d in JSON.' }] }] }) });
      x = centroDaCaixa((await r.json()).choices?.[0]?.message?.content) ?? 50;
    } catch (err) {
      if (signal?.aborted) throw err;
    }
    lista.push(x);
    aoAndar(i + 1);
  }
  return lista;
}
/** '[{"bbox_2d": [168, 117, 677, 888]…}]' → o centro horizontal, de 0 a 100 (ou null). */
function centroDaCaixa(texto) {
  const m = /bbox_2d"?\s*:\s*\[\s*(\d+(?:\.\d+)?)\s*,\s*\d+(?:\.\d+)?\s*,\s*(\d+(?:\.\d+)?)/.exec(String(texto || ''));
  return m ? Math.max(0, Math.min(100, Math.round((Number(m[1]) + Number(m[2])) / 20))) : null;
}

/** Um quadro a cada 2 s em vídeo curto; nos longos, o passo cresce para caber em 60 quadros. */
function passoDosQuadros(segundos) {
  return Math.max(2, Math.ceil(segundos / MAX_QUADROS));
}

const mmss = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function lerSrt(texto) {
  return String(texto || '').split(/\r?\n\r?\n/).map((b) => {
    // o fim da fala (11/12, Editor IA): o corte não come palavra
    const m = /(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)/.exec(b);
    const t = b.split(/\r?\n/).filter((l) => l && !/-->/.test(l) && !/^\d+$/.test(l.trim())).join(' ').trim();
    return m && t ? { s: +m[1] * 3600 + +m[2] * 60 + +m[3], texto: t, ini: +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000, fim: +m[5] * 3600 + +m[6] * 60 + +m[7] + +m[8] / 1000 } : null;
  }).filter(Boolean);
}

/** O pedido ao Qwen3-VL: cada quadro com o tempo e as falas ditas até o quadro seguinte. */
function pedidoDoRelatorio({ quadros, falas, passo, segundos, idioma = 'pt' }) {
  const conteudo = [{ type: 'text', text: `Vídeo de ${mmss(segundos)} (mm:ss). A seguir, ${quadros.length} quadros em ordem (um a cada ${passo} s), cada um com o seu tempo e as falas ditas até o quadro seguinte.` }];
  quadros.forEach((b64, i) => {
    const ini = i * passo;
    const ditas = falas.filter((f) => f.s >= ini && (f.s < ini + passo || i === quadros.length - 1)).map((f) => `"${f.texto}"`).join(' ');
    conteudo.push({ type: 'text', text: `[${mmss(ini)}]${ditas ? ` Fala: ${ditas}` : ' (sem fala)'}` });
    conteudo.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } });
  });
  const bloco = segundos > 600 ? '60 a 90 s' : segundos > 120 ? '15 a 30 s' : '5 a 10 s';
  conteudo.push({ type: 'text', text: `Faça um relatório detalhado do vídeo, em ${idioma === 'en' ? 'English' : 'português do Brasil'}:\n1. Resumo: do que se trata, em 3 frases.\n2. Linha do tempo: blocos de ${bloco} com o tempo (mm:ss–mm:ss), o que aparece (pessoas, lugares, ações, textos na tela) e o que é dito naquele trecho. Cubra o vídeo até o fim.\n3. Tipo de vídeo e tom.\nUse só o que está nos quadros e nas falas: não invente nomes, números ou fatos. Se não der para saber quem fala, não atribua a fala a ninguém.` });
  return conteudo;
}

/** O que vai para o modelo principal: o relatório e as falas com o tempo (a transcrição inteira, até ~12 mil letras). */
function textoParaOModelo(nome, { relatorio, falas, segundos }) {
  const transcricao = falas.map((f) => `[${mmss(f.s)}] ${f.texto}`).join('\n').slice(0, 12000);
  return `\n\nVídeo "${nome}" (${mmss(segundos)}), visto pelo Qwen3-VL:\n"""\n${relatorio}\n"""${transcricao ? `\n\nFalas do vídeo, com o tempo (Whisper):\n"""\n${transcricao}\n"""` : ''}`;
}

function rodar(exe, args, { cwd, signal } = {}) {
  return new Promise((ok, falha) => {
    const p = spawn(exe, args, { cwd, windowsHide: true, signal });
    let erro = '';
    p.stderr?.on('data', (d) => (erro = (erro + d).slice(-2000)));
    p.on('error', falha);
    p.on('close', (c) => (c === 0 ? ok() : falha(new Error(erro.trim().split('\n').pop() || `saiu com código ${c}`))));
  });
}

function duracao(ffmpeg, video) {
  return new Promise((ok) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-i', video], { windowsHide: true });
    let s = '';
    p.stderr.on('data', (d) => (s += d));
    p.on('close', () => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s);
      ok(m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0);
    });
    p.on('error', () => ok(0));
  });
}

function portaLivre() {
  return new Promise((ok, falha) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
    s.on('error', falha);
  });
}

async function esperarPronto(porta, processo, signal, prazoMs = 180000) {
  const fim = Date.now() + prazoMs;
  while (Date.now() < fim) {
    if (signal?.aborted) throw new Error('cancelado');
    if (processo.exitCode !== null) throw new Error('o Qwen3-VL não abriu (falta memória na placa?)');
    try {
      const r = await fetch(`http://127.0.0.1:${porta}/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch {
      // ainda carregando
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('o Qwen3-VL demorou demais para abrir');
}

module.exports = { centroDaCaixa, VerVideo, ARQUIVOS, EXTENSOES_VIDEO, passoDosQuadros, lerSrt, pedidoDoRelatorio, textoParaOModelo, mmss };
