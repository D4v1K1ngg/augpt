'use strict';

/**
 * A voz do AuGPT, no processador. 27/10: o Kokoro-82M ("estilo Jarvis"). 09/12, Davi: o Kokoro soava "um gringo
 * tentando falar português" — mesmo com os fonemas do eSpeak (como ele foi treinado). Ouvidos lado a lado o Piper
 * (sotaque nativo, mas com cortes e erros) e o Supertonic 3, o Davi escolheu o Supertonic 3 (Supertone, OpenRAIL-M,
 * 31 línguas, ONNX): a voz masculina M1 e a feminina F1.
 *
 * Medido no Ryzen 7 7800X3D: ~25 s de fala em ~4 s (6× o tempo real), a 1ª frase em ~0,36 s. Ele lê o texto, letra
 * por letra (não aceita fonemas): os números, as siglas e os sites vêm preparados por fonemas-pt-br.js (textoParaLer).
 * Ajustes ouvidos pelo Davi: a M1 a 1,05× (a 1,0× ela tropeçou: "e, fim no fim"); a F1 a 1,0× — a 1,05× embolava
 * palavras ("aqui ou" → "que ou"); e nas duas o silêncio das pontas aparado e as pausas longas das vírgulas (até
 * 0,44 s, irregulares) limitadas a ~0,2 s, como no OmniVoice do Estúdio.
 *
 * Nada vem no instalador do Windows: Ajustes → Voz (ou o instalador do AuGPT, com o Pipo) baixa, com SHA-256 conferido,
 *   - o motor ONNX (onnxruntime-node, MIT, do npm) — só o binário do seu sistema fica (~34 MB);
 *   - o modelo (Hugging Face, revisão fixa, ~400 MB) e as duas vozes.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { baixarConferindo } = require('../gerador-de-imagens');
const { textoParaLer } = require('./fonemas-pt-br');

const REV = '3cadd1ee6394adea1bd021217a0e650ede09a323';
const HF = `https://huggingface.co/Supertone/supertonic-3/resolve/${REV}`;
const ARQUIVOS = [
  { nome: 'onnx/tts.json', bytes: 8253, sha256: '42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09' },
  { nome: 'onnx/unicode_indexer.json', bytes: 277676, sha256: '9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f' },
  { nome: 'onnx/duration_predictor.onnx', bytes: 3700147, sha256: 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db' },
  { nome: 'onnx/text_encoder.onnx', bytes: 36416150, sha256: 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff' },
  { nome: 'onnx/vector_estimator.onnx', bytes: 256534781, sha256: '883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c' },
  { nome: 'onnx/vocoder.onnx', bytes: 101424195, sha256: '085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba' },
  { nome: 'voice_styles/M1.json', bytes: 291748, sha256: 'e35604687f5d23694b8e91593a93eec0e4eca6c0b02bb8ed69139ab2ea6b0a5b' },
  { nome: 'voice_styles/F1.json', bytes: 292046, sha256: 'bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2' },
];
// as vozes a mais (10/12): pequenas (~290 KB), baixadas quando escolhidas — quem já tinha a voz não baixa tudo de novo
const ESTILOS_A_MAIS = [
  { nome: 'voice_styles/M5.json', bytes: 291469, sha256: 'dd22b92740314321f8ae11c5e87f8dd60d060f15dd3a632b5adf77f471f77af2' },
  { nome: 'voice_styles/F5.json', bytes: 291479, sha256: '45966e73316415626cf41a7d1c6f3b4c70dbc1ba2bee5c1978ef0ce33244fc8d' },
];
// do npm (o sha512 do registro conferido em 27/10; aqui, o SHA-256 dos mesmos arquivos)
const MOTOR = [
  { pacote: 'onnxruntime-common', url: 'https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.21.0.tgz', bytes: 64246, sha256: '9c6126102b312514e64703c0922772974ee5c83e89eb345161226bcfeb67a22c' },
  { pacote: 'onnxruntime-node', url: 'https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.21.0.tgz', bytes: 80019455, sha256: 'c711a4048a8b460a70de25a5008b1628e3773878ef9deec1dd4a4ccab46de01a' },
];
const TAMANHO_MB = Math.round((ARQUIVOS.reduce((s, a) => s + a.bytes, 0) + MOTOR.reduce((s, m) => s + m.bytes, 0)) / 1e6);

// a velocidade de cada voz é a que o Davi aprovou ouvindo (09/12); o ajuste de Ajustes multiplica por cima
const VOZES = {
  M1: { nome: 'Masculina', velocidade: 1.05 },
  F1: { nome: 'Feminina', velocidade: 1.0 },
  // 10/12 (Davi: "quanto as novas vozes eu gostei dessas 'M5' e 'F5'"): baixadas na 1ª vez que forem usadas
  M5: { nome: 'Masculina 2', velocidade: 1.0, sobDemanda: true },
  F5: { nome: 'Feminina 2', velocidade: 1.0, sobDemanda: true },
};
const VOZ_PADRAO = 'M1';
const TAXA = 44100;
const PASSOS = 8; // os passos de refinamento do modelo (16 não melhorou, 09/12)

/* ------------------------------ o pacote do npm (.tgz) ------------------------------ */
/**
 * Extrai do .tgz só o que `quer(caminho)` aceita, sem carregar tudo na memória (o do onnxruntime-node tem
 * 218 MB descompactado, com os binários de todos os sistemas). Formato ustar/pax, o que o npm gera.
 */
function extrairTgz(arquivo, destino, quer) {
  return new Promise((ok, falha) => {
    let resto = Buffer.alloc(0);
    let estado = 'cabecalho'; // cabecalho → dados → enchimento → cabecalho…
    let faltam = 0;
    let enchimento = 0;
    let fd = null;
    let pax = null; // o conteúdo do cabeçalho pax (nome longo)
    let nomePax = null;
    const consumir = () => {
      for (;;) {
        if (estado === 'dados') {
          const n = Math.min(faltam, resto.length);
          if (n) {
            if (fd !== null) fs.writeSync(fd, resto, 0, n);
            if (pax) pax.push(Buffer.from(resto.subarray(0, n)));
            resto = resto.subarray(n);
            faltam -= n;
          }
          if (faltam > 0) return;
          if (fd !== null) fs.closeSync(fd);
          fd = null;
          if (pax) nomePax = (/\d+ path=([^\n]+)\n/.exec(Buffer.concat(pax).toString('utf8')) || [])[1] || null;
          pax = null;
          estado = 'enchimento';
          faltam = enchimento;
          continue;
        }
        if (estado === 'enchimento') {
          const n = Math.min(faltam, resto.length);
          resto = resto.subarray(n);
          faltam -= n;
          if (faltam > 0) return;
          estado = 'cabecalho';
          continue;
        }
        if (resto.length < 512) return;
        const cab = resto.subarray(0, 512);
        resto = resto.subarray(512);
        if (cab.every((b) => b === 0)) continue;
        const campo = (i, n) => cab.subarray(i, i + n).toString('utf8').replace(/\0[\s\S]*$/, '');
        const tamanho = parseInt(campo(124, 12).trim() || '0', 8);
        const tipo = String.fromCharCode(cab[156] || 48);
        const prefixo = campo(345, 155);
        const nome = (nomePax || (prefixo ? `${prefixo}/${campo(0, 100)}` : campo(0, 100))).replace(/^package\//, '');
        if (tipo !== 'x') nomePax = null;
        if (tipo === 'x') pax = [];
        else if ((tipo === '0' || tipo === '\0') && !nome.split('/').includes('..') && quer(nome)) {
          const alvo = path.join(destino, nome);
          fs.mkdirSync(path.dirname(alvo), { recursive: true });
          fd = fs.openSync(alvo, 'w');
        }
        estado = 'dados';
        faltam = tamanho;
        enchimento = (512 - (tamanho % 512)) % 512;
      }
    };
    fs.createReadStream(arquivo)
      .pipe(zlib.createGunzip())
      .on('data', (d) => {
        try {
          resto = resto.length ? Buffer.concat([resto, d]) : d;
          consumir();
        } catch (err) {
          falha(err);
        }
      })
      .on('end', () => {
        if (fd !== null) fs.closeSync(fd);
        ok();
      })
      .on('error', falha);
  });
}

/* ------------------------------ o que falar ------------------------------ */
/**
 * A resposta (markdown) vira o que se fala: sem código, tabela, link, imagem, citação e a lista de fontes;
 * resposta longa fica nas primeiras frases (~450 caracteres) e avisa que o resto está na tela.
 */
function textoParaFalar(markdown, opcoes = {}) {
  const texto = textoCorrido(markdown, opcoes);
  if (opcoes.semAviso) return texto;
  // a oferta do fim ("Quer que eu acompanhe…? É só responder sim") também é dita — mesmo depois das fontes ou
  // do corte do resumo —, e a escuta fica ouvindo a resposta (renderer/escuta.js, 27/10)
  const oferta = /(?:^|\n)[ \t]*((?:Quer que eu|Want me to)\b[^\n]*\?[^\n]*?)\s*$/.exec(String(markdown || '').trim())?.[1]?.replace(/[*_`~]/g, '').trim();
  const dito = oferta && !texto.includes(oferta) ? `${texto} ${oferta}` : texto;
  return dito.replace(/É só responder/g, 'É só dizer').replace(/Just reply/g, 'Just say');
}

function textoCorrido(markdown, { maximo = 450, semAviso = false } = {}) {
  let t = String(markdown || '')
    .split(/\n-{3,}\s*\n/)[0] // "---\n**Fontes**"
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[\(?\d+\)?\]\([^)]*\)/g, '') // [(8)](url): citação
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\{yt:[^}]*\}/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ') // tabela
    .replace(/\[\d+\]/g, '')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/[*_`~>]/g, '')
    .replace(/⚠/g, '')
    .replace(/\s*\n+\s*/g, '. ')
    .replace(/\.(\s*\.)+/g, '.')
    .replace(/:\./g, ':')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim();
  if (t.length <= maximo) return t;
  const frases = t.split(/(?<=[.!?…])\s+/).map((f) => `${f} `);
  let dito = '';
  for (const f of frases) {
    if ((dito + f).length > maximo && dito) break;
    dito += f;
  }
  return semAviso ? dito.trim() : `${dito.trim()} Os detalhes estão na tela.`;
}

/** Frases de até ~220 caracteres (frase curta começa a falar antes). */
function frasesParaFalar(texto) {
  // só pontuação seguida de espaço encerra a frase (27/10: "R$ 6.999,90" e "teclado.txt" eram cortados no ponto)
  // 10/12 (Davi, ouvindo a mesma frase cortada e inteira: "as duas frases inteiras ficou muito melhor… as outras parecem
  // com sotaque de português de Portugal"): o ";" não corta mais — a frase vai inteira (até 300 letras, o que o
  // modelo aceita de uma vez)
  const frases = String(texto || '').split(/(?<=[.!?…])\s+/);
  const saida = [];
  for (let f of frases.map((x) => x.trim()).filter(Boolean)) {
    while (f.length > 300) {
      const corte = Math.max(f.lastIndexOf('; ', 300), f.lastIndexOf(', ', 300), f.lastIndexOf(' ', 280));
      saida.push(f.slice(0, corte > 60 ? corte + 1 : 300).trim());
      f = f.slice(corte > 60 ? corte + 1 : 300).trim();
    }
    if (f) saida.push(f);
  }
  return saida;
}

/**
 * As frases em trechos (09/12, Davi: "a voz do Kokoro é muito robótica"): o Kokoro gerando frase por frase recomeça a
 * entonação a cada ponto — no teste, a pergunta "Ficou em dúvida sobre qual escolher?" saía como afirmação (o Whisper
 * ouvia ponto final); no trecho junto com as vizinhas, sai pergunta. Junta as frases até ~`maximo` letras (o modelo
 * aceita ~510 fonemas); com `comecoRapido`, a 1ª frase sai sozinha, para a voz começar logo (~0,3 s).
 */
function trechosParaFalar(texto, { comecoRapido = false, maximo = 300 } = {}) {
  const frases = frasesParaFalar(texto);
  const saida = [];
  if (comecoRapido && frases.length) {
    // 10/12 (Davi: "ele apenas fala (Oi Davi) faz uma pausa longa e depois começa a ler"): o 1º trecho só com
    // "Olá, Davi." durava menos de 1 s e o seguinte (até 260 letras) levava mais que isso para ficar pronto. Agora
    // o 1º junta frases até ~40 letras e o 2º fica curto (~140): cada um fica pronto enquanto o anterior toca.
    let primeiro = frases.shift();
    while (primeiro.length < 40 && frases.length) primeiro = `${primeiro} ${frases.shift()}`;
    saida.push(primeiro);
  }
  let atual = '';
  for (const f of frases) {
    const limite = comecoRapido && saida.length === 1 ? Math.min(160, maximo) : maximo;
    if (atual && atual.length + 1 + f.length > limite) (saida.push(atual), (atual = ''));
    atual = atual ? `${atual} ${f}` : f;
  }
  if (atual) saida.push(atual);
  return saida;
}

/**
 * O silêncio das pontas aparado e as pausas longas encurtadas (09/12: o Supertonic parava até 0,44 s, irregular,
 * nas vírgulas — o Davi ouviu como erro). Janelas de 20 ms; quieto = 22 dB abaixo do nível da fala (como o
 * encurtarPausas do Estúdio). No fim, `depois` de silêncio: a emenda com o trecho seguinte.
 * `meio` (13/12, a narração do Estúdio): o modelo também para no meio da frase, sem vírgula nem nada, e em outro lugar a
 * cada leitura. As `frases` pausas mais longas são as dos pontos e ficam com `maxima`; as outras encurtam para `meio`.
 */
function apararPausas(pcm, taxa, { maxima = 0.2, ponta = 0.03, depois = 0.25, abaixoDb = 22, meio = null, frases = 0 } = {}) {
  const jan = Math.round(taxa * 0.02);
  const n = Math.floor(pcm.length / jan);
  if (n < 3) return pcm;
  const rms = new Float64Array(n);
  for (let j = 0; j < n; j += 1) {
    let s = 0;
    for (let k = j * jan; k < (j + 1) * jan; k += 1) s += pcm[k] * pcm[k];
    rms[j] = Math.sqrt(s / jan);
  }
  const nivel = [...rms].sort((a, b) => a - b)[Math.floor(n * 0.9)];
  const quieta = [...rms].map((v) => v < nivel * 10 ** (-abaixoDb / 20));
  const primeira = quieta.indexOf(false);
  if (primeira < 0) return pcm;
  const ultima = quieta.lastIndexOf(false);
  const pausas = [];
  for (let j = primeira; j <= ultima; j += 1) if (quieta[j]) quieta[j - 1] ? (pausas.at(-1)[1] += 1) : pausas.push([j, 1]);
  const dosPontos = new Set([...pausas].sort((a, b) => b[1] - a[1]).slice(0, frases).map(([j]) => j));
  const meiaDe = (j) => Math.max(1, Math.round((meio == null || dosPontos.has(j) ? maxima : meio) / 0.04));
  const pontaJ = Math.max(1, Math.round(ponta / 0.02));
  const manter = [];
  let ini = Math.max(0, primeira - pontaJ);
  for (let j = primeira; j <= ultima; ) {
    if (!quieta[j]) {
      j += 1;
      continue;
    }
    let k = j;
    while (k <= ultima && quieta[k]) k += 1;
    const meia = meiaDe(j);
    if (k - j > 2 * meia) {
      manter.push([ini * jan, (j + meia) * jan]);
      ini = k - meia;
    }
    j = k;
  }
  manter.push([ini * jan, Math.min(n, ultima + 1 + pontaJ) * jan]);
  const fade = Math.round(taxa * 0.01);
  const total = manter.reduce((t, [a, b]) => t + (b - a), 0);
  const saida = new Float32Array(total + Math.round(taxa * depois));
  let o = 0;
  for (const [a, b] of manter) {
    for (let k = a; k < b; k += 1) {
      const d = Math.min(k - a, b - 1 - k);
      saida[o + k - a] = d < fade ? (pcm[k] * d) / fade : pcm[k];
    }
    o += b - a;
  }
  return saida;
}

/** O texto como o modelo espera (o pré-processamento do código oficial, nodejs/helper.js): NFKD e a etiqueta do idioma. */
function textoDoModelo(texto, idioma) {
  let t = String(texto || '').normalize('NFKD').replace(/\p{Extended_Pictographic}/gu, '');
  for (const [de, para] of [['–', '-'], ['‑', '-'], ['—', '-'], ['_', ' '], ['“', '"'], ['”', '"'], ['‘', "'"], ['’', "'"], ['´', "'"], ['`', "'"], ['[', ' '], [']', ' '], ['|', ' '], ['/', ' '], ['#', ' '], ['→', ' '], ['←', ' ']]) t = t.split(de).join(para);
  t = t.replace(/[♥☆♡©\\]/g, '').replace(/ ([,.!?;:'])/g, '$1').replace(/"{2,}/g, '"').replace(/'{2,}/g, "'").replace(/\s+/g, ' ').trim();
  if (!/[.!?;:,'")\]}…]$/.test(t)) t += '.';
  return `<${idioma}>${t}</${idioma}>`;
}

/* ------------------------------ a voz ------------------------------ */
class Voz {
  /** @param dir pasta do componente (userData/componentes/voz) */
  constructor(dir, { buscar = (...a) => fetch(...a) } = {}) {
    this.dir = dir;
    this.modelo = path.join(dir, 'supertonic');
    this.motor = path.join(dir, 'node_modules');
    this.buscar = buscar;
    this.instalando = false;
    this.sessoes = null;
    this.estilos = new Map();
  }

  binario() {
    return path.join(this.motor, 'onnxruntime-node', 'bin', 'napi-v3', process.platform, process.arch, 'onnxruntime_binding.node');
  }

  instalada() {
    return ARQUIVOS.every((a) => fs.existsSync(path.join(this.modelo, a.nome))) && fs.existsSync(this.binario()) && fs.existsSync(path.join(this.motor, 'onnxruntime-common', 'package.json'));
  }

  estado() {
    // antiga: a voz de antes (Kokoro) ainda no disco — quem já usava vê que precisa baixar a nova
    return { instalada: this.instalada(), antiga: !this.instalada() && fs.existsSync(path.join(this.dir, 'kokoro')), instalando: this.instalando, tamanhoMB: TAMANHO_MB, carregada: Boolean(this.sessoes), vozes: VOZES };
  }

  /** Um clique em Ajustes: baixa e confere tudo; o que já está certo não baixa de novo. */
  async instalar({ emitir = () => {} } = {}) {
    if (this.instalando) throw new Error('a instalação já está em andamento');
    this.instalando = true;
    try {
      fs.mkdirSync(this.modelo, { recursive: true });
      for (const a of ARQUIVOS) {
        const alvo = path.join(this.modelo, a.nome);
        if (fs.existsSync(alvo) && fs.statSync(alvo).size === a.bytes) continue;
        fs.mkdirSync(path.dirname(alvo), { recursive: true });
        await baixarConferindo(`${HF}/${a.nome}`, alvo, { sha256: a.sha256, buscar: this.buscar, emitir, rotulo: a.nome.endsWith('.onnx') ? `o modelo de voz (${path.basename(a.nome, '.onnx')})` : a.nome, total: a.bytes });
      }
      const plataforma = `bin/napi-v3/${process.platform}/${process.arch}/`;
      for (const m of MOTOR) {
        const pronto = m.pacote === 'onnxruntime-node' ? fs.existsSync(this.binario()) : fs.existsSync(path.join(this.motor, m.pacote, 'package.json'));
        if (pronto) continue;
        const tgz = path.join(this.dir, `${m.pacote}.tgz`);
        await baixarConferindo(m.url, tgz, { sha256: m.sha256, buscar: this.buscar, emitir, rotulo: `o motor da voz (${m.pacote})`, total: m.bytes });
        emitir({ texto: `Extraindo ${m.pacote}…`, porcento: null });
        // só o que roda aqui: o JavaScript e o binário deste sistema
        await extrairTgz(tgz, path.join(this.motor, m.pacote), (nome) => nome === 'package.json' || nome.startsWith('dist/') || nome.startsWith(plataforma));
        fs.rmSync(tgz, { force: true });
      }
      if (!this.instalada()) throw new Error(`o motor não tem binário para ${process.platform}/${process.arch}`);
      // a voz de antes (Kokoro, até 09/12) não é mais usada: ~330 MB a menos
      fs.rmSync(path.join(this.dir, 'kokoro'), { recursive: true, force: true });
      fs.rmSync(path.join(this.dir, 'espeak'), { recursive: true, force: true });
      emitir({ texto: 'Voz pronta ✓', porcento: 100 });
      return this.estado();
    } finally {
      this.instalando = false;
    }
  }

  /** Tira o modelo da memória (07/12: fora do Jarvis, a voz não fica carregada); a próxima fala carrega de novo. */
  async liberar() {
    const s = this.sessoes;
    this.sessoes = null;
    this.estilos.clear();
    if (s) await Promise.all(Object.values(s).map((x) => x?.release?.().catch(() => {})));
  }

  /** Carrega os quatro modelos uma vez (~1 s com eles no disco). */
  async carregar() {
    if (this.sessoes) return;
    if (!this.instalada()) throw new Error('a voz não está instalada (Ajustes → Voz e ditado → Voz do AuGPT)');
    const ort = require(path.join(this.motor, 'onnxruntime-node'));
    this.ort = ort;
    const abrir = (n) => ort.InferenceSession.create(path.join(this.modelo, 'onnx', `${n}.onnx`), { executionProviders: ['cpu'] });
    const [dp, texto, vetor, vocoder] = await Promise.all(['duration_predictor', 'text_encoder', 'vector_estimator', 'vocoder'].map(abrir));
    this.cfg = JSON.parse(fs.readFileSync(path.join(this.modelo, 'onnx', 'tts.json'), 'utf8'));
    this.indice = JSON.parse(fs.readFileSync(path.join(this.modelo, 'onnx', 'unicode_indexer.json'), 'utf8'));
    this.sessoes = { dp, texto, vetor, vocoder };
  }

  async estilo(voz) {
    const nome = VOZES[voz] ? voz : VOZ_PADRAO;
    if (!this.estilos.has(nome)) {
      const a = ESTILOS_A_MAIS.find((x) => x.nome === `voice_styles/${nome}.json`);
      const alvo = path.join(this.modelo, 'voice_styles', `${nome}.json`);
      if (a && !(fs.existsSync(alvo) && fs.statSync(alvo).size === a.bytes)) await baixarConferindo(`${HF}/${a.nome}`, alvo, { sha256: a.sha256, buscar: this.buscar, emitir: () => {}, rotulo: a.nome, total: a.bytes });
      const j = JSON.parse(fs.readFileSync(path.join(this.modelo, 'voice_styles', `${nome}.json`), 'utf8'));
      const { Tensor } = this.ort;
      this.estilos.set(nome, { ttl: new Tensor('float32', Float32Array.from(j.style_ttl.data.flat(Infinity)), j.style_ttl.dims), dp: new Tensor('float32', Float32Array.from(j.style_dp.data.flat(Infinity)), j.style_dp.dims) });
    }
    return this.estilos.get(nome);
  }

  /** Um trecho → áudio (Float32Array, 44,1 kHz), já com as pausas aparadas. Segue o nodejs/helper.js oficial. */
  async sintetizar(frase, { voz = VOZ_PADRAO, velocidade = 1, idioma = 'pt', fluida = false } = {}) {
    await this.carregar();
    const texto = (idioma === 'pt' ? textoParaLer(frase) : frase).trim(); // as regras de leitura são do português
    if (!/[\p{L}\p{N}]/u.test(texto)) return new Float32Array(0);
    const { Tensor } = this.ort;
    const { dp, texto: codificador, vetor, vocoder } = this.sessoes;
    const ids = [...textoDoModelo(texto, idioma)].map((c) => this.indice[c.charCodeAt(0)] ?? 0);
    const idsT = new Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]);
    const mascara = new Tensor('float32', new Float32Array(ids.length).fill(1), [1, 1, ids.length]);
    const estilo = await this.estilo(voz);
    const vel = (VOZES[voz] || VOZES[VOZ_PADRAO]).velocidade * Math.min(1.3, Math.max(0.8, Number(velocidade) || 1));
    const duracao = (await dp.run({ text_ids: idsT, style_dp: estilo.dp, text_mask: mascara })).duration.data[0] / vel;
    const emb = (await codificador.run({ text_ids: idsT, style_ttl: estilo.ttl, text_mask: mascara })).text_emb;
    // o ruído inicial (normal) do tamanho da fala; o modelo o refina em PASSOS
    const { sample_rate: taxa, base_chunk_size: base } = this.cfg.ae;
    const { chunk_compress_factor: fator, latent_dim: ldim } = this.cfg.ttl;
    const quadros = Math.ceil((duracao * taxa) / (base * fator));
    const dim = ldim * fator;
    let latente = new Float32Array(dim * quadros);
    for (let i = 0; i < latente.length; i += 1) latente[i] = Math.sqrt(-2 * Math.log(Math.max(1e-10, Math.random()))) * Math.cos(2 * Math.PI * Math.random());
    const mascLat = new Tensor('float32', new Float32Array(quadros).fill(1), [1, 1, quadros]);
    const total = new Tensor('float32', Float32Array.of(PASSOS), [1]);
    for (let passo = 0; passo < PASSOS; passo += 1) {
      const r = await vetor.run({ noisy_latent: new Tensor('float32', latente, [1, dim, quadros]), text_emb: emb, style_ttl: estilo.ttl, text_mask: mascara, latent_mask: mascLat, total_step: total, current_step: new Tensor('float32', Float32Array.of(passo), [1]) });
      latente = Float32Array.from(r.denoised_latent.data);
    }
    const wav = (await vocoder.run({ latent: new Tensor('float32', latente, [1, dim, quadros]) })).wav_tts.data;
    return apararPausas(wav.subarray(0, Math.min(wav.length, Math.floor(duracao * taxa))), taxa, fluida ? { maxima: 0.3, depois: 0, meio: 0.1, frases: (frase.match(/[.!?…:;]["”»)]*\s+(?=\S)/g) || []).length } : {});
  }

  /** Trecho por trecho: o 1º fica pronto em menos de 1 s e já pode tocar enquanto os outros são gerados. */
  async *falar(texto, opcoes = {}) {
    for (const frase of trechosParaFalar(texto, opcoes)) {
      if (opcoes.cancelado?.()) return;
      const pcm = await this.sintetizar(frase, opcoes);
      if (pcm.length) yield { frase, pcm };
    }
  }
}

module.exports = { Voz, VOZES, VOZ_PADRAO, TAXA, textoParaFalar, frasesParaFalar, trechosParaFalar, apararPausas, textoDoModelo, extrairTgz, ARQUIVOS, ESTILOS_A_MAIS, MOTOR };
