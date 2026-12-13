'use strict';

/**
 * Estúdio de voz (11/11, pedido do Davi): texto → arquivo de áudio, com o Qwen3-TTS e o OmniVoice, e todos os
 * ajustes que os modelos aceitam (voz pronta, voz descrita, clonagem, temperatura, passos…) mais os do
 * ffmpeg por cima (velocidade, tom, volume, pausa entre partes, formato) e a legenda .srt.
 *
 * Medido na RTX 5070 Ti (11/11, 3 textos em português, conferidos pelo Whisper): OmniVoice 6–18× o tempo real,
 * ~2 GB na placa, 5% de palavras erradas no texto técnico; Qwen3-TTS 1.7B ~0,5× (mais lento que a fala, sem o
 * flash-attn no Windows), ~4,5 GB, 11%. O Kokoro (a voz do chat) continua para ler as respostas.
 *
 * Cada motor tem o seu ambiente Python (as versões do transformers brigam: o qwen-tts pede 4.57, o omnivoice
 * 5.x), instalado pelo `uv` — que baixa o Python e o PyTorch com CUDA. Instalação só no clique; o `uv` é
 * conferido pelo SHA-256 publicado no GitHub. Os modelos vêm do Hugging Face na 1ª geração (pasta hf).
 *
 * Pasta: <pasta>/{uv, qwen, omni, hf, vozes, servidor.py}. Pode ficar em outro disco (Ajustes).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { textoParaFalar } = require('../fala/voz');
const { porExtenso } = require('../fala/fonemas-pt-br');

// uv 0.13.5 (22/10/2026) — SHA-256 do próprio GitHub (campo digest do arquivo da versão)
const UV = {
  url: 'https://github.com/astral-sh/uv/releases/download/0.13.5/uv-x86_64-pc-windows-msvc.zip',
  sha256: 'a38b8d1902b7cfbc76b423ba1bb456f623f42064cdc72628b6075b89afd1019a',
  bytes: 15264056,
};

const IDIOMAS = [
  ['auto', 'Automático'], ['portuguese', 'Português'], ['english', 'Inglês'], ['spanish', 'Espanhol'], ['french', 'Francês'], ['german', 'Alemão'],
  ['italian', 'Italiano'], ['japanese', 'Japonês'], ['korean', 'Coreano'], ['chinese', 'Chinês'], ['russian', 'Russo'],
];

/** O que cada motor aceita: a tela monta os controles por esta lista (o servidor.py lê as mesmas chaves). */
const MOTORES = {
  omni: {
    nome: 'OmniVoice',
    resumo: 'Rápido (6–18× o tempo real), ~2 GB na placa, 600+ idiomas. Voz descrita por atributos ou clonada.',
    pacotes: ['omnivoice', 'soundfile'],
    gb: 9,
    modos: [['descrita', 'Voz descrita'], ['clonar', 'Clonar uma voz'], ['automatica', 'O modelo escolhe']],
    // os atributos que o OmniVoice entende (omnivoice/utils/voice_design.py), em grupos que se excluem
    descricao: {
      gênero: [['male', 'masculina'], ['female', 'feminina']],
      idade: [['child', 'criança'], ['teenager', 'adolescente'], ['young adult', 'jovem adulto'], ['middle-aged', 'meia-idade'], ['elderly', 'idoso']],
      tom: [['very low pitch', 'muito grave'], ['low pitch', 'grave'], ['moderate pitch', 'médio'], ['high pitch', 'agudo'], ['very high pitch', 'muito agudo']],
      estilo: [['whisper', 'sussurro']],
      sotaque: [['portuguese accent', 'português'], ['american accent', 'americano'], ['british accent', 'britânico'], ['australian accent', 'australiano'], ['canadian accent', 'canadense'], ['indian accent', 'indiano'], ['russian accent', 'russo'], ['japanese accent', 'japonês'], ['korean accent', 'coreano'], ['chinese accent', 'chinês']],
    },
    // sons no meio do texto: [laughter] etc. (omnivoice.py, _NONVERBAL_PATTERN)
    marcas: [['[laughter]', 'risada'], ['[sigh]', 'suspiro'], ['[surprise-oh]', 'surpresa "oh"'], ['[surprise-ah]', 'surpresa "ah"'], ['[question-ah]', 'dúvida "ah?"'], ['[dissatisfaction-hnn]', 'insatisfação "hum"'], ['[confirmation-en]', 'confirmação "uhum"']],
    parametros: [
      { chave: 'velocidadeDoModelo', rotulo: 'Ritmo da fala (do modelo)', min: 0.5, max: 2, passo: 0.05, padrao: 1, ajuda: 'O próprio modelo fala mais rápido ou mais devagar (soa mais natural que acelerar o áudio).' },
      { chave: 'duracao', rotulo: 'Duração fixa (s)', min: 0, max: 120, passo: 0.5, padrao: 0, ajuda: '0 = o modelo decide. Útil para encaixar a fala num trecho do vídeo (vale por parte).' },
      { chave: 'passos', rotulo: 'Passos de geração', min: 8, max: 64, passo: 1, padrao: 32, ajuda: 'Mais passos = mais qualidade e mais tempo.' },
      { chave: 'guia', rotulo: 'Força da voz pedida (guidance)', min: 0, max: 5, passo: 0.1, padrao: 2, ajuda: 'Quanto o modelo segue a descrição ou a voz clonada.' },
      { chave: 'temperatura', rotulo: 'Variação (temperatura)', min: 0, max: 2, passo: 0.05, padrao: 0, ajuda: '0 = sempre igual; mais alto = mais variação de entonação.' },
      { chave: 'temperaturaDePosicao', rotulo: 'Temperatura de posição', min: 0, max: 10, passo: 0.1, padrao: 5, avancado: true },
      { chave: 'deslocamento', rotulo: 'Deslocamento do tempo (t_shift)', min: 0.01, max: 1, passo: 0.01, padrao: 0.1, avancado: true },
      { chave: 'penalidadeDeCamada', rotulo: 'Penalidade de camada', min: 0, max: 10, passo: 0.1, padrao: 5, avancado: true },
      { chave: 'margem', rotulo: 'Silêncio nas pontas (s)', min: 0, max: 1, passo: 0.05, padrao: 0.1, avancado: true },
      { chave: 'suavizar', rotulo: 'Entrada/saída suave (s)', min: 0, max: 1, passo: 0.05, padrao: 0.1, avancado: true },
      { chave: 'limparRuido', rotulo: 'Limpar ruído', tipo: 'sim', padrao: true, avancado: true },
      { chave: 'posProcessar', rotulo: 'Cortar silêncio e suavizar', tipo: 'sim', padrao: true, avancado: true },
      { chave: 'ancoraDaVoz', rotulo: 'Voz clonada mais fluida (âncora)', tipo: 'sim', padrao: true, ajuda: 'A sua gravação lê uma frase calma uma vez, e as narrações clonam essa leitura: o timbre é o seu, o ritmo e a limpeza são os do modelo (menos pausas e som de robô). Desligado: clona direto da gravação.' },
    ],
  },
  qwen: {
    nome: 'Qwen3-TTS',
    // 12/11 (ouvido pelo Davi): em texto corrido soa bem; em siglas e números embola com qualquer voz (5 vozes, instrução
    // de pronúncia e siglas soletradas: de 4% a 16% de palavras erradas, contra ~0% do OmniVoice no mesmo texto)
    resumo: 'Bom em texto corrido; embola siglas e números (use o OmniVoice para texto técnico). Mais lento (~0,5× o tempo real), ~4,5 GB. Vozes prontas com instrução de emoção, voz descrita em texto livre e clonagem.',
    pacotes: ['qwen-tts', 'soundfile'],
    gb: 15,
    modos: [['pronta', 'Voz pronta'], ['descrita', 'Voz descrita (texto livre)'], ['clonar', 'Clonar uma voz']],
    // as 9 vozes do CustomVoice (o idioma é o de origem de cada uma; todas falam os 10 idiomas, com sotaque)
    vozes: [
      ['ryan', 'Ryan — masculina, dinâmica (inglês)'], ['aiden', 'Aiden — masculina, solar, americana (inglês)'],
      ['uncle_fu', 'Uncle Fu — masculina, madura e grave (chinês)'], ['dylan', 'Dylan — masculina, jovem (chinês)'], ['eric', 'Eric — masculina, animada (chinês)'],
      ['vivian', 'Vivian — feminina, jovem e brilhante (chinês)'], ['serena', 'Serena — feminina, calorosa e suave (chinês)'],
      ['ono_anna', 'Ono Anna — feminina, brincalhona (japonês)'], ['sohee', 'Sohee — feminina, calorosa (coreano)'],
    ],
    tamanhos: [['1.7B', '1.7B (melhor, aceita instrução)'], ['0.6B', '0.6B (mais leve)']],
    parametros: [
      { chave: 'temperatura', rotulo: 'Variação (temperatura)', min: 0.1, max: 1.5, passo: 0.05, padrao: 0.9 },
      { chave: 'topP', rotulo: 'Top-p', min: 0.1, max: 1, passo: 0.01, padrao: 1 },
      { chave: 'topK', rotulo: 'Top-k', min: 1, max: 200, passo: 1, padrao: 50 },
      { chave: 'penalidadeDeRepeticao', rotulo: 'Penalidade de repetição', min: 1, max: 2, passo: 0.01, padrao: 1.05 },
      { chave: 'amostrar', rotulo: 'Amostragem (desligada = sempre igual)', tipo: 'sim', padrao: true },
      { chave: 'maxTokens', rotulo: 'Limite de tokens por parte (0 = automático pelo tamanho do texto)', min: 0, max: 8192, passo: 64, padrao: 0, avancado: true },
      { chave: 'temperaturaDoDetalhe', rotulo: 'Temperatura do detalhe (subtalker)', min: 0.1, max: 1.5, passo: 0.05, padrao: 0.9, avancado: true },
      { chave: 'topPDoDetalhe', rotulo: 'Top-p do detalhe', min: 0.1, max: 1, passo: 0.01, padrao: 1, avancado: true },
      { chave: 'topKDoDetalhe', rotulo: 'Top-k do detalhe', min: 1, max: 200, passo: 1, padrao: 50, avancado: true },
      { chave: 'soTimbre', rotulo: 'Clonar só o timbre (sem o texto do áudio)', tipo: 'sim', padrao: false, avancado: true },
    ],
  },
  // 13/12 (Davi: "o supertonic melhorou muito… faz o ajuste no supertonic"): a voz que já fala no chat, agora também nas
  // narrações. O OmniVoice não permite uso comercial (CC-BY-NC); a licença deste (OpenRAIL-M) permite, com regras de uso
  supertonic: {
    nome: 'Supertonic',
    resumo: 'O mais leve: roda no processador (~5× o tempo real), sem usar a placa de vídeo. 4 vozes prontas. A licença permite uso comercial, com regras de uso.',
    gb: 0.5,
    modos: [['pronta', 'Voz pronta']],
    vozes: [['M1', 'Masculina — narração'], ['M5', 'Masculina 2 — narração'], ['F1', 'Feminina — narração'], ['F5', 'Feminina 2 — narração']],
    parametros: [{ chave: 'velocidadeDoModelo', rotulo: 'Ritmo da fala (do modelo)', min: 0.8, max: 1.3, passo: 0.05, padrao: 1, ajuda: 'O próprio modelo fala mais rápido ou mais devagar.' }],
  },
};

/** Ajustes do ffmpeg, iguais para os dois motores. */
const ACABAMENTO = [
  { chave: 'velocidade', rotulo: 'Velocidade do áudio', min: 0.5, max: 2, passo: 0.05, padrao: 1 },
  { chave: 'tom', rotulo: 'Tom (semitons)', min: -6, max: 6, passo: 0.5, padrao: 0 },
  { chave: 'volume', rotulo: 'Volume (dB)', min: -12, max: 12, passo: 0.5, padrao: 0 },
  { chave: 'pausa', rotulo: 'Pausa entre parágrafos (s)', min: 0, max: 3, passo: 0.05, padrao: 0.4 },
  // 11/11 (pedido do Davi, "sem aquelas pausas"): o Qwen para 0,3–0,7 s em quase toda vírgula; aqui a pausa mais longa
  // dentro da fala é encurtada para este valor (e as pontas de cada parte são aparadas: a emenda fica só com a pausa acima)
  { chave: 'pausaMaxima', rotulo: 'Pausa máxima dentro da fala (s)', min: 0, max: 1.5, passo: 0.05, padrao: 0.3, ajuda: 'Encurta as paradas longas no meio das frases. 0 = deixa como o modelo fez.' },
  { chave: 'normalizar', rotulo: 'Volume padrão de vídeo (−16 LUFS)', tipo: 'sim', padrao: true },
  { chave: 'porExtenso', rotulo: 'Números e siglas por extenso (português)', tipo: 'sim', padrao: true },
  // 18/11 (vindo da dublagem): o modelo lê nome estrangeiro com as regras do idioma ("Counter-Strike" → "conter estrique")
  { chave: 'pronunciaDeNomes', rotulo: 'Pronúncia de nomes estrangeiros (IA)', tipo: 'sim', padrao: true, ajuda: 'O modelo do chat reescreve nomes e termos em inglês do jeito que se fala ("Counter-Strike" → "Cáunter Istráique"), só para a voz. Leva alguns segundos.' },
];
/**
 * A frase da voz âncora (17/11 na dublagem; 18/11 também na voz clonada do Estúdio): uma fala calma e corrida. A voz
 * descrita (dublagem) ou a gravação do usuário (Estúdio) lê esta frase, e o texto clona essa leitura — o timbre fica, o
 * ritmo e a limpeza passam a ser os do modelo. Medido com a gravação do Davi (frase dramática, 29% de pausa): o mesmo
 * texto foi de 44 s com 13,3 s de silêncio para 36 s com 5,6 s.
 */
// a frase que cria a voz fixa (13/12). A amostra manda no som de tudo o que vem depois: de 4 frases medidas em 4 vozes,
// esta deu o brilho mais estável e a fala mais melodiosa (uma outra deixava a "Personalizada" abafada, −31 dB de agudos)
const FRASE_DA_VOZ = {
  pt: 'Olá! Hoje eu vou contar uma história que mudou o mundo, e que pouca gente conhece de verdade.',
  en: 'Hello! Today I am going to tell you a story that changed the world, and that few people really know.',
  es: '¡Hola! Hoy voy a contar una historia que cambió el mundo, y que poca gente conoce de verdad.',
  fr: "Bonjour ! Aujourd'hui, je vais raconter une histoire qui a changé le monde, et que peu de gens connaissent vraiment.",
  de: 'Hallo! Heute erzähle ich eine Geschichte, die die Welt verändert hat und die nur wenige wirklich kennen.',
  it: 'Ciao! Oggi vi racconto una storia che ha cambiato il mondo, e che poche persone conoscono davvero.',
};
const FRASE_DA_ANCORA = {
  pt: 'Olá! Eu sou o narrador deste vídeo. Vou contar tudo com calma, clareza e boa entonação, do começo ao fim.',
  en: 'Hello! I am the narrator of this video. I will tell you everything calmly, clearly and with good intonation, from start to finish.',
  es: '¡Hola! Soy el narrador de este video. Voy a contarlo todo con calma, claridad y buena entonación, de principio a fin.',
  fr: 'Bonjour ! Je suis le narrateur de cette vidéo. Je vais tout raconter avec calme, clarté et une bonne intonation, du début à la fin.',
  de: 'Hallo! Ich bin der Sprecher dieses Videos. Ich erzähle alles ruhig, klar und mit guter Betonung, vom Anfang bis zum Ende.',
  it: "Ciao! Sono il narratore di questo video. Racconterò tutto con calma, chiarezza e una buona intonazione, dall'inizio alla fine.",
};

// idioma do Estúdio → código do diretor da dublagem; no automático, pelo próprio texto
const CODIGO_DO_IDIOMA = { portuguese: 'pt', english: 'en', spanish: 'es', french: 'fr', german: 'de', italian: 'it', japanese: 'ja', korean: 'ko', chinese: 'zh', russian: 'ru' };

/**
 * O mapa de pronúncia de um texto ({ "Counter-Strike": "Cáunter Istráique" }) pelo modelo do chat — o mesmo diretor da
 * dublagem, frase a frase. Sem modelo, desligado ou com erro: {} (a narração sai como antes).
 */
async function pronunciasDoTexto(o = {}, llm = {}) {
  if (o.pronunciaDeNomes === false || typeof llm.chatStream !== 'function' || !String(o.texto || '').trim()) return {};
  const para = CODIGO_DO_IDIOMA[o.idioma] || require('../legendas').idiomaDoTexto(o.texto) || 'pt';
  const frases = String(o.texto).split(/(?<=[.!?…])\s+|\n+/).map((f) => f.trim()).filter(Boolean);
  try {
    return (await require('../dublagem/diretor').pronuncia(frases, { ...llm, para })).mapa;
  } catch {
    return {};
  }
}

/**
 * O fim de cada parte (18/11, da dublagem: "um corte muito agressivo no fim do 'mim'"): o OmniVoice para de soar em
 * ~50 ms, seco. Um soltar de 120 ms dá a queda natural da voz; soma 0,25 s. (Sem o eco de sala do 1º ajuste: 18/11, o
 * Davi achou a voz clonada "artificial, de robô" — o eco passava pela parte inteira e colore o timbre.)
 */
const SOLTAR_DA_FALA = 'areverse,afade=t=in:d=0.12:curve=qsin,areverse,apad=pad_dur=0.25';
// aac_coder fast (12/12): o padrão do ffmpeg de 30/10 entra em laço infinito com fala mono a 192k (a dublagem parava para sempre)
const FORMATOS = { mp3: ['-c:a', 'libmp3lame', '-b:a', '192k'], wav: ['-c:a', 'pcm_s16le'], ogg: ['-c:a', 'libvorbis', '-q:a', '6'], flac: ['-c:a', 'flac'], m4a: ['-c:a', 'aac', '-aac_coder', 'fast', '-b:a', '192k'] };

/** O texto como o motor deve ler: sem markdown e, em português, números e siglas por extenso (como o Kokoro). */
function prepararParte(parte, { porExtenso: extenso = true, idioma = 'auto' } = {}) {
  // aspas, parênteses e travessões a voz lê como pausa ou ênfase fora de hora (18/11, na dublagem); as marcas [x] ficam
  const semMarcas = String(parte).replace(/["“”«»()]/g, '').replace(/\s+[—–]\s+/g, ', ').replace(/[ \t]+/g, ' ');
  const limpo = textoParaFalar(semMarcas, { semAviso: true, maximo: Infinity }) || semMarcas;
  const pt = idioma === 'portuguese' || (idioma === 'auto' && /[ãõçáéíóúâêô]|\b(de|que|não|para|com|uma)\b/i.test(parte));
  // as marcas do OmniVoice ([laughter]) passam intactas
  return extenso && pt ? limpo.split(/(\[[a-z-]+\])/).map((p, i) => (i % 2 ? p : porExtenso(p))).join('') : limpo;
}

const tempoSrt = (s) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const p = (n, t = 2) => String(n).padStart(t, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/**
 * Legenda pelas durações reais de cada parte (sem precisar do Whisper): dentro da parte, as frases dividem o
 * tempo pelo tamanho. A parte pode trazer a própria `pausa` depois dela. `velocidade` do acabamento encurta tudo na mesma proporção.
 */
function legenda(partes, { pausa = 0.4, velocidade = 1 } = {}) {
  const linhas = [];
  let t = 0;
  for (const { texto, segundos, pausa: depois = pausa } of partes) {
    const frases = (texto.match(/[^.!?…]+[.!?…]+["')\]]*|[^.!?…]+$/g) || [texto]).map((f) => f.trim()).filter(Boolean);
    const total = frases.reduce((s, f) => s + f.length, 0) || 1;
    const dur = segundos / velocidade;
    let ini = t;
    for (const f of frases) {
      const fim = ini + (dur * f.length) / total;
      linhas.push(`${linhas.length + 1}\n${tempoSrt(ini)} --> ${tempoSrt(fim)}\n${f}\n`);
      ini = fim;
    }
    t += dur + depois / velocidade;
  }
  return linhas.join('\n');
}

/**
 * Filtros do ffmpeg: velocidade e tom, volume e o volume padrão. Com o rubberband (o ffmpeg do AuGPT tem), velocidade
 * e tom saem do mesmo filtro, com os formantes preservados — o tom mudado não soa "de desenho animado" e a fala
 * acelerada não embola como no atempo. Sem ele, o caminho antigo (asetrate + atempo).
 */
function filtros({ velocidade = 1, tom = 0, volume = 0, normalizar = true } = {}, taxa = 24000, { rubberband = false } = {}) {
  const f = [];
  const fator = 2 ** (Number(tom) / 12);
  const vel = Number(velocidade || 1);
  if (rubberband && (Number(tom) || Math.abs(vel - 1) > 0.001)) {
    f.push(`rubberband=tempo=${vel.toFixed(4)}:pitch=${fator.toFixed(5)}:formant=preserved:pitchq=quality:transients=smooth`);
    if (Number(volume)) f.push(`volume=${Number(volume)}dB`);
    if (normalizar) f.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    return f.join(',');
  }
  if (Number(tom)) f.push(`asetrate=${Math.round(taxa * fator)}`, `aresample=${taxa}`);
  let tempo = Number(velocidade || 1) / (Number(tom) ? fator : 1);
  while (tempo > 2) (f.push('atempo=2'), (tempo /= 2));
  while (tempo < 0.5) (f.push('atempo=0.5'), (tempo /= 0.5));
  if (Math.abs(tempo - 1) > 0.001) f.push(`atempo=${tempo.toFixed(4)}`);
  if (Number(volume)) f.push(`volume=${Number(volume)}dB`);
  if (normalizar) f.push('loudnorm=I=-16:TP=-1.5:LRA=11');
  return f.join(',');
}

/**
 * A gravação de uma voz clonada serve para clonar? (18/11, Davi: a voz clonada "parece robô, não fica fluida".) O
 * OmniVoice copia o RITMO da gravação: com a dele (7 s, uma frase dramática e pausada) o mesmo texto saiu com 13 s de
 * silêncio em 44 s; com uma gravação calma e corrida, 2,8 s em 29 s. Mede a duração, as pausas no meio da fala e as letras
 * por segundo (com o texto dito), e devolve os avisos. WAV PCM 16 bits mono (o referencia.wav do Estúdio); senão, null.
 */
function avaliarReferencia(buf, texto = '') {
  if (!buf || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.readUInt16LE(22) !== 1 || buf.readUInt16LE(34) !== 16) return null;
  const taxa = buf.readUInt32LE(24);
  let pos = 12;
  while (pos + 8 <= buf.length && buf.toString('ascii', pos, pos + 4) !== 'data') pos += 8 + buf.readUInt32LE(pos + 4);
  if (pos + 8 > buf.length) return null;
  const tam = Math.min(buf.readUInt32LE(pos + 4), buf.length - pos - 8) & ~1;
  const a = new Int16Array(buf.buffer.slice(buf.byteOffset + pos + 8, buf.byteOffset + pos + 8 + tam));
  const jan = Math.round(taxa * 0.02);
  const db = [];
  for (let k = 0; k + jan <= a.length; k += jan) {
    let s = 0;
    for (let j = k; j < k + jan; j += 1) s += a[j] * a[j];
    db.push(10 * Math.log10(s / jan / 1073741824 + 1e-12));
  }
  if (db.length < 10) return null;
  const forte = [...db].sort((x, y) => x - y)[Math.floor(db.length * 0.9)];
  const fala = db.map((d) => d > forte - 30);
  const ini = fala.indexOf(true);
  const fim = fala.lastIndexOf(true);
  const segundos = Math.round(((fim - ini + 1) * 20) / 100) / 10;
  const pausas = fala.slice(ini, fim + 1).filter((x) => !x).length / Math.max(1, fim - ini + 1);
  const letras = String(texto || '').replace(/[^\p{L}\p{N}]/gu, '').length;
  const ritmo = letras && segundos ? Math.round((letras / segundos) * 10) / 10 : null;
  const avisos = [];
  if (segundos < 5) avisos.push(`a gravação é curta (${String(segundos).replace(".", ",")} s): de 10 a 20 s a voz sai mais natural`);
  if (pausas > 0.2) avisos.push(`tem muitas pausas (${Math.round(pausas * 100)}% de silêncio no meio): a voz clonada copia o ritmo e fala aos trancos`);
  if (ritmo != null && ritmo < 10) avisos.push('a fala da gravação é lenta ou dramática: a voz clonada fala do mesmo jeito');
  return { segundos, pausas: Math.round(pausas * 100) / 100, ritmo, avisos };
}

/** Quanto da voz está acima de 6 kHz, em dB (WAV 16 bits mono de 24 kHz): −20 é clara, −30 abafada, −12 chiada. */
function brilhoDaVoz(wav) {
  const a = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + 44 + ((wav.length - 44) & ~1)));
  // passa-altas em 6 kHz (um quarto da taxa: cos = 0), duas vezes
  const ganho = 0.5 / (1 + Math.SQRT1_2);
  const volta = (1 - Math.SQRT1_2) / (1 + Math.SQRT1_2);
  let x = Float64Array.from(a);
  const energia = (v) => v.reduce((n, q) => n + q * q, 0);
  const total = energia(x);
  for (let vez = 0; vez < 2; vez += 1) {
    const y = new Float64Array(x.length);
    for (let i = 0; i < x.length; i += 1) y[i] = ganho * (x[i] - 2 * (x[i - 1] || 0) + (x[i - 2] || 0)) - volta * (y[i - 2] || 0);
    x = y;
  }
  return 10 * Math.log10((energia(x) + 1e-9) / (total + 1e-9));
}

/** O quanto o tom sobe e desce na fala, em semitons (do 10% ao 90%): 4 é monótona, 7 é viva. Mesmo WAV de brilhoDaVoz. */
function melodiaDaVoz(wav) {
  const todas = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + 44 + ((wav.length - 44) & ~1)));
  const a = Float64Array.from({ length: todas.length >> 2 }, (_, i) => (todas[4 * i] + todas[4 * i + 1] + todas[4 * i + 2] + todas[4 * i + 3]) / 4); // 6 kHz
  const JANELA = 240; // 40 ms
  const tons = [];
  for (let de = 0; de + JANELA + 101 < a.length; de += 120) {
    const r = [];
    for (let atraso = 13; atraso <= 101; atraso += 1) {
      let xy = 0;
      let xx = 1;
      let yy = 1;
      for (let i = de; i < de + JANELA; i += 1) ((xy += a[i] * a[i + atraso]), (xx += a[i] ** 2), (yy += a[i + atraso] ** 2));
      r.push(xy / Math.sqrt(xx * yy));
    }
    const maior = Math.max(...r);
    if (maior < 0.8) continue; // sem voz (silêncio, s, f)
    // o primeiro pico quase tão alto quanto o maior: o maior pode ser o dobro do período
    const k = r.findIndex((v, i) => i && i < r.length - 1 && v >= maior * 0.93 && v >= r[i - 1] && v >= r[i + 1]);
    if (k < 0) continue;
    const curva = r[k - 1] - 2 * r[k] + r[k + 1];
    tons.push(12 * Math.log2(6000 / (13 + k + (curva ? (r[k - 1] - r[k + 1]) / (2 * curva) : 0))));
  }
  tons.sort((x, y) => x - y);
  const meio = tons[tons.length >> 1];
  const certos = tons.filter((x) => Math.abs(x - meio) < 8); // o resto é oitava lida errado
  return certos.length < 10 ? 0 : certos[Math.floor(certos.length * 0.9)] - certos[Math.floor(certos.length * 0.1)];
}

/** Int16Array mono → WAV. */
function wavDe(amostras, taxa) {
  const cab = Buffer.alloc(44);
  cab.write('RIFF', 0); cab.writeUInt32LE(36 + amostras.byteLength, 4); cab.write('WAVE', 8); cab.write('fmt ', 12);
  cab.writeUInt32LE(16, 16); cab.writeUInt16LE(1, 20); cab.writeUInt16LE(1, 22); cab.writeUInt32LE(taxa, 24);
  cab.writeUInt32LE(taxa * 2, 28); cab.writeUInt16LE(2, 32); cab.writeUInt16LE(16, 34); cab.write('data', 36); cab.writeUInt32LE(amostras.byteLength, 40);
  return Buffer.concat([cab, Buffer.from(amostras.buffer, amostras.byteOffset, amostras.byteLength)]);
}

/**
 * Encurta as pausas de um WAV PCM 16 bits mono (o que o servidor.py grava): mede o volume em janelas de 20 ms; o que
 * fica 22 dB abaixo da fala (o nível de 90% das janelas) por mais de `maxima` segundos vira `maxima` (metade de
 * cada lado, com 10 ms de transição para não estalar). As pontas da parte ficam com 30 ms. Medido (11/11): o filtro
 * silenceremove do ffmpeg não pegava as pausas do Qwen, que têm respiração e chiado acima de −45 dB.
 * Devolve { wav, segundos } ou null (formato inesperado: fica como está).
 */
function encurtarPausas(buf, { maxima = 0.3, abaixoDb = 22, ponta = 0.03 } = {}) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.readUInt16LE(20) !== 1 || buf.readUInt16LE(22) !== 1 || buf.readUInt16LE(34) !== 16) return null;
  const taxa = buf.readUInt32LE(24);
  let pos = 12;
  while (pos + 8 <= buf.length && buf.toString('ascii', pos, pos + 4) !== 'data') pos += 8 + buf.readUInt32LE(pos + 4);
  if (pos + 8 > buf.length) return null;
  const amostras = new Int16Array(buf.buffer.slice(buf.byteOffset + pos + 8, buf.byteOffset + pos + 8 + Math.min(buf.readUInt32LE(pos + 4), buf.length - pos - 8) - (Math.min(buf.readUInt32LE(pos + 4), buf.length - pos - 8) % 2)));
  const jan = Math.round(taxa * 0.02);
  const n = Math.floor(amostras.length / jan);
  if (n < 5) return null;
  const rms = new Float64Array(n);
  for (let j = 0; j < n; j += 1) {
    let soma = 0;
    for (let k = j * jan; k < (j + 1) * jan; k += 1) soma += amostras[k] * amostras[k];
    rms[j] = Math.sqrt(soma / jan);
  }
  const nivel = [...rms].sort((a, b) => a - b)[Math.floor(n * 0.9)];
  const limite = nivel * 10 ** (-abaixoDb / 20);
  const quieta = [...rms].map((v) => v < limite);
  const primeira = quieta.indexOf(false);
  if (primeira < 0) return null;
  const ultima = quieta.lastIndexOf(false);
  // trechos a manter, em amostras
  const manter = [];
  const pontaJ = Math.max(1, Math.round(ponta / 0.02));
  const meiaJ = Math.max(1, Math.round(maxima / 0.04));
  let ini = Math.max(0, primeira - pontaJ);
  for (let j = primeira; j <= ultima; ) {
    if (!quieta[j]) {
      j += 1;
      continue;
    }
    let k = j;
    while (k <= ultima && quieta[k]) k += 1;
    if (k - j > 2 * meiaJ) {
      manter.push([ini * jan, (j + meiaJ) * jan]);
      ini = k - meiaJ;
    }
    j = k;
  }
  manter.push([ini * jan, Math.min(n, ultima + 1 + pontaJ) * jan]);
  const total = manter.reduce((t, [a, b]) => t + (b - a), 0);
  const saida = new Int16Array(total);
  const fade = Math.round(taxa * 0.01);
  let o = 0;
  for (const [a, b] of manter) {
    for (let k = a; k < b; k += 1) {
      const d = Math.min(k - a, b - 1 - k);
      saida[o + k - a] = d < fade ? Math.round((amostras[k] * d) / fade) : amostras[k];
    }
    o += b - a;
  }
  return { wav: wavDe(saida, taxa), segundos: total / taxa };
}

const nomeDeArquivo = (t) => String(t || 'narracao').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'narracao';

/*
 * Biblioteca (16/11, Davi: "salvar os meus áudios clonados, assim não tenho que gerar eles todas as vezes"): cada
 * narração ganha um .json ao lado (texto, voz, duração, a chave do pedido). O mesmo pedido de novo — mesmo texto,
 * voz e ajustes — devolve o arquivo que já existe, sem gerar; "novo: true" gera outra versão mesmo assim.
 */
const FORA_DA_CHAVE = new Set(['destino', 'legenda', 'daResposta', 'doChat', 'novo', 'titulo', 'nomeDaVoz', 'pronuncias']);
function chaveDoPedido(o = {}) {
  const pares = Object.keys(o).filter((k) => !FORA_DA_CHAVE.has(k) && o[k] !== undefined).sort().map((k) => [k, o[k]]);
  // com mais de um parágrafo, o áudio de antes de 13/12 tinha várias vozes (ou paradinhas): o mesmo pedido gera de novo
  if (/\n/.test(String(o.texto || '').trim())) pares.push(['leitura', 3]);
  return crypto.createHash('sha1').update(JSON.stringify(pares)).digest('hex').slice(0, 20);
}

/** O nome da voz para a biblioteca: a clonada pelo nome, a pronta pelo nome do Qwen, a descrita pelos atributos. */
function rotuloDaVoz(o = {}, vozes = []) {
  if (o.nomeDaVoz) return String(o.nomeDaVoz).slice(0, 60); // o nome do cartão que a pessoa escolheu ("Narradora")
  if (o.modo === 'clonar') return vozes.find((v) => v.id === o.vozSalva)?.nome || 'voz clonada';
  if (o.modo === 'pronta') return String(([...MOTORES.qwen.vozes, ...MOTORES.supertonic.vozes].find(([id]) => id === o.voz) || [o.voz, o.voz || 'voz pronta'])[1]).split(' — ')[0];
  if (o.modo === 'automatica') return 'voz automática';
  return String(o.instrucao || 'voz descrita').slice(0, 80);
}

class EstudioDeVoz {
  constructor(pasta, { ffmpeg, buscar = (...a) => fetch(...a), baixarConferindo, extrairZip, transcrever = null, whisper = () => null, liberarPlaca = async () => {}, voz = null } = {}) {
    this.pasta = pasta;
    this.ffmpeg = ffmpeg; // caminho do ffmpeg.exe (componente do AuGPT)
    this.buscar = buscar;
    this.baixarConferindo = baixarConferindo || require('../gerador-de-imagens').baixarConferindo;
    this.extrairZip = extrairZip || ((buffer, destino) => require('../searxng-runtime').extrairZipPara(buffer, destino));
    this.transcrever = transcrever;
    this.whisper = whisper; // () => { exe, gpu, modelo }: confere se o modelo leu todas as frases
    this.liberarPlaca = liberarPlaca;
    this.voz = voz; // o Supertonic (src/fala/voz.js), só do Estúdio: o do chat sai da memória sozinho
    this.processos = {};
    this.atual = null;
  }

  python(motor) {
    return path.join(this.pasta, motor, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  }

  instalado(motor) {
    if (motor === 'supertonic') return Boolean(this.voz?.instalada());
    const sp = path.join(this.pasta, motor, 'Lib', 'site-packages');
    const pacote = motor === 'qwen' ? 'qwen_tts' : 'omnivoice';
    return fs.existsSync(this.python(motor)) && fs.existsSync(path.join(sp, pacote));
  }

  estado() {
    return {
      pasta: this.pasta,
      ffmpeg: Boolean(this.ffmpeg && fs.existsSync(this.ffmpeg)),
      motores: Object.fromEntries(Object.entries(MOTORES).map(([id, m]) => [id, { ...m, instalado: this.instalado(id) }])),
      acabamento: ACABAMENTO,
      formatos: Object.keys(FORMATOS),
      idiomas: IDIOMAS,
      vozes: this.vozesSalvas(),
      separador: this.separadorInstalado(),
      gerando: this.atual ? { motor: this.atual.motor } : null,
    };
  }

  uv() {
    return path.join(this.pasta, 'uv', 'uv.exe');
  }

  rodar(exe, args, { emitir = () => {}, rotulo = '' } = {}) {
    return new Promise((ok, falha) => {
      const p = spawn(exe, args, { cwd: this.pasta, windowsHide: true, env: { ...process.env, UV_CACHE_DIR: path.join(this.pasta, 'uv', 'cache'), UV_PYTHON_INSTALL_DIR: path.join(this.pasta, 'uv', 'python'), UV_NO_PROGRESS: '1' } });
      let erro = '';
      const linha = (d) => String(d).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((l) => {
        erro = `${erro}\n${l}`.slice(-2000);
        if (/^(Downloading|Downloaded|Prepared|Installed|Resolved|Using)/i.test(l)) emitir({ texto: `${rotulo}${l.slice(0, 120)}` });
      });
      p.stdout.on('data', linha);
      p.stderr.on('data', linha);
      p.on('error', falha);
      p.on('close', (c) => (c === 0 ? ok() : falha(new Error(`${rotulo}falhou: ${erro.trim().split('\n').slice(-3).join(' ').slice(0, 300)}`))));
    });
  }

  /** O uv (instalador de pacotes do Python), baixado e conferido na 1ª vez. */
  async garantirUv({ emitir = () => {} } = {}) {
    fs.mkdirSync(path.join(this.pasta, 'uv'), { recursive: true });
    if (fs.existsSync(this.uv())) return;
    const zip = path.join(this.pasta, 'uv', 'uv.zip');
    await this.baixarConferindo(UV.url, zip, { sha256: UV.sha256, buscar: this.buscar, emitir, rotulo: 'o instalador uv', total: UV.bytes });
    this.extrairZip(fs.readFileSync(zip), path.join(this.pasta, 'uv'));
    fs.rmSync(zip, { force: true });
    if (!fs.existsSync(this.uv())) throw new Error('o pacote do uv não tem o uv.exe');
  }

  /* ---------------- separar a voz do fundo (17/11, dublagem) ---------------- */
  // O Demucs (htdemucs, Meta) no Python do OmniVoice — o PyTorch com CUDA já está lá: instala só o pacote (~poucos MB) e o
  // modelo baixa na 1ª separação (~80 MB, para <pasta>/hf/torch).

  separadorInstalado() {
    return fs.existsSync(this.python('omni')) && fs.existsSync(path.join(this.pasta, 'omni', 'Lib', 'site-packages', 'demucs'));
  }

  async instalarSeparador({ emitir = () => {} } = {}) {
    if (process.platform !== 'win32') throw new Error('a separação de voz, por enquanto, é só no Windows');
    if (!fs.existsSync(this.python('omni'))) throw new Error('a separação de voz usa o Python do OmniVoice: instale o motor de voz no Estúdio de voz antes');
    await this.garantirUv({ emitir });
    emitir({ texto: 'Instalando o separador de voz (Demucs)…' });
    // sem mexer no PyTorch que o OmniVoice usa: o demucs aceita o que já está instalado
    await this.rodar(this.uv(), ['pip', 'install', '--python', this.python('omni'), 'demucs'], { emitir, rotulo: 'Demucs: ' });
    if (!this.separadorInstalado()) throw new Error('a instalação terminou, mas o demucs não apareceu');
    emitir({ texto: 'Separador de voz instalado ✓ (o modelo baixa na 1ª separação, ~80 MB)', porcento: 100 });
    return this.estado();
  }

  /**
   * Separa a voz do fundo: `entrada` (qualquer áudio/vídeo) → `voz` e `fundo` (WAV 44,1 kHz estéreo). Na placa.
   * O processo do motor de voz fecha antes (a placa fica para o Demucs) e volta sozinho na próxima fala.
   */
  async separar(entrada, { voz, fundo, emitir = () => {}, signal } = {}) {
    if (!this.separadorInstalado()) throw new Error('o separador de voz não está instalado');
    if (!this.ffmpeg || !fs.existsSync(this.ffmpeg)) throw new Error('a separação precisa do ffmpeg (Ajustes → Componentes)');
    for (const m of Object.keys(this.processos)) this.fechar(m);
    await this.liberarPlaca('omni');
    const tmp = fs.mkdtempSync(path.join(this.pasta, 'tmp-'));
    try {
      const wav = path.join(tmp, 'entrada.wav');
      emitir({ texto: 'Separando a voz do fundo… preparando o áudio' });
      await this.ff(['-i', entrada, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', wav]);
      const script = path.join(this.pasta, 'separar.py');
      fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'separar.py')));
      await new Promise((ok, falha) => {
        const p = spawn(this.python('omni'), [script, wav, voz, fundo], { cwd: this.pasta, windowsHide: true, env: { ...process.env, TORCH_HOME: path.join(this.pasta, 'hf', 'torch'), PYTHONIOENCODING: 'utf-8' } });
        let erro = '';
        let ultimo = -1;
        const parar = () => p.kill();
        signal?.addEventListener('abort', parar, { once: true });
        p.stderr.on('data', (d) => {
          const t = String(d);
          erro = `${erro}${t}`.slice(-3000);
          const pct = Number((/PROGRESSO (\d+)/.exec(t) || /(\d+)%\|/.exec(t) || [])[1]);
          if (Number.isFinite(pct) && pct !== ultimo) {
            ultimo = pct;
            emitir({ texto: `Separando a voz do fundo… ${pct}%`, porcento: pct });
          }
        });
        p.on('error', falha);
        p.on('close', (c) => {
          signal?.removeEventListener('abort', parar);
          if (signal?.aborted) return falha(new Error('interrompida'));
          return c === 0 && fs.existsSync(voz) && fs.existsSync(fundo) ? ok() : falha(new Error(`a separação falhou: ${erro.trim().split('\n').slice(-2).join(' ').slice(0, 300)}`));
        });
      });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    return { voz, fundo };
  }

  /** Instala o motor (só no clique): o uv, um Python 3.11 só do estúdio, o PyTorch com CUDA e o pacote do motor. */
  async instalar(motor, { emitir = () => {} } = {}) {
    if (!MOTORES[motor]) throw new Error('motor desconhecido');
    if (motor === 'supertonic') {
      await this.voz.instalar({ emitir });
      return this.estado();
    }
    if (process.platform !== 'win32') throw new Error('o estúdio de voz, por enquanto, é só no Windows');
    await this.garantirUv({ emitir });
    const venv = path.join(this.pasta, motor);
    if (!fs.existsSync(this.python(motor))) {
      emitir({ texto: 'Preparando o Python do estúdio…' });
      await this.rodar(this.uv(), ['venv', '--python', '3.11', venv], { emitir, rotulo: 'Python: ' });
    }
    emitir({ texto: `Baixando o PyTorch com CUDA (~3 GB)…` });
    await this.rodar(this.uv(), ['pip', 'install', '--python', this.python(motor), 'torch', 'torchaudio', '--index-url', 'https://download.pytorch.org/whl/cu128'], { emitir, rotulo: 'PyTorch: ' });
    emitir({ texto: `Instalando o ${MOTORES[motor].nome}…` });
    await this.rodar(this.uv(), ['pip', 'install', '--python', this.python(motor), ...MOTORES[motor].pacotes], { emitir, rotulo: `${MOTORES[motor].nome}: ` });
    if (!this.instalado(motor)) throw new Error('a instalação terminou, mas o pacote não apareceu');
    emitir({ texto: `${MOTORES[motor].nome} instalado ✓ (o modelo baixa na 1ª geração)`, porcento: 100 });
    return this.estado();
  }

  /** O processo do motor, aberto uma vez e reaproveitado; fecha sozinho depois de 10 min parado (libera a placa). */
  processo(motor) {
    const vivo = this.processos[motor];
    if (vivo && !vivo.morto) return vivo;
    fs.mkdirSync(path.join(this.pasta, 'hf'), { recursive: true });
    const script = path.join(this.pasta, 'servidor.py');
    fs.writeFileSync(script, fs.readFileSync(path.join(__dirname, 'servidor.py')));
    const p = spawn(this.python(motor), ['-u', script, motor], {
      cwd: this.pasta,
      windowsHide: true,
      env: { ...process.env, HF_HOME: path.join(this.pasta, 'hf'), PYTHONIOENCODING: 'utf-8', HF_HUB_DISABLE_SYMLINKS_WARNING: '1', TRANSFORMERS_VERBOSITY: 'error' },
    });
    const estado = { p, morto: false, espera: new Map(), seq: 0, buffer: '', log: '' };
    estado.pronto = new Promise((ok, falha) => {
      estado.aoPronto = ok;
      estado.aoFalhar = falha;
    });
    p.stdout.on('data', (d) => {
      estado.buffer += d;
      let i;
      while ((i = estado.buffer.indexOf('\n')) >= 0) {
        const linha = estado.buffer.slice(0, i);
        estado.buffer = estado.buffer.slice(i + 1);
        let m;
        try {
          m = JSON.parse(linha);
        } catch {
          continue;
        }
        if (m.pronto) estado.aoPronto();
        const w = estado.espera.get(m.id);
        if (!w) continue;
        if (m.progresso) w.emitir(m);
        else (estado.espera.delete(m.id), m.ok ? w.ok(m) : w.falha(new Error(m.erro || 'falhou')));
      }
    });
    p.stderr.on('data', (d) => (estado.log = `${estado.log}${d}`.slice(-4000)));
    const acabou = (err) => {
      estado.morto = true;
      const motivo = new Error(`o ${MOTORES[motor].nome} ${err instanceof Error ? 'não abriu' : 'fechou'}: ${err instanceof Error ? err.message : estado.log.trim().split('\n').slice(-2).join(' ').slice(0, 300)}`);
      estado.aoFalhar(motivo);
      for (const w of estado.espera.values()) w.falha(motivo);
      estado.espera.clear();
    };
    p.on('close', acabou);
    p.on('error', acabou); // sem o Python no lugar, sem isto o erro derrubava o app
    this.processos[motor] = estado;
    return estado;
  }

  async pedir(motor, msg, emitir = () => {}) {
    const e = this.processo(motor);
    await e.pronto;
    clearTimeout(e.ocioso);
    const id = ++e.seq;
    const r = await new Promise((ok, falha) => {
      e.espera.set(id, { ok, falha, emitir });
      e.p.stdin.write(`${JSON.stringify({ ...msg, id })}\n`);
    });
    e.ocioso = setTimeout(() => this.fechar(motor), 10 * 60 * 1000);
    return r;
  }

  fechar(motor) {
    const e = this.processos[motor];
    if (e) clearTimeout(e.ocioso);
    if (e && !e.morto) e.p.kill();
    delete this.processos[motor];
  }

  /** Cancela a geração em andamento (o processo fecha; o próximo pedido abre outro). */
  cancelar() {
    if (this.atual) this.fechar(this.atual.motor);
    this.atual = null;
  }

  /** O ffmpeg tem o filtro rubberband? (o do AuGPT tem; um ffmpeg mais simples, não) */
  temRubberband() {
    this._rubberband ??= new Promise((ok) => execFile(this.ffmpeg, ['-hide_banner', '-filters'], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, saida) => ok(!err && /\brubberband\b/.test(String(saida)))));
    return this._rubberband;
  }

  ff(args) {
    return new Promise((ok, falha) =>
      execFile(this.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, _o, stderr) => (err ? falha(new Error(String(stderr || err.message).trim().slice(0, 300))) : ok()))
    );
  }

  /**
   * Gera o arquivo. `o`: { texto, motor, modo, voz, idioma, instrucao, vozSalva, semente, formato, destino, ...parâmetros
   * do motor e do acabamento }. Devolve { arquivo, legenda, segundos, partes, tempo }.
   */
  async gerar(o = {}, { emitir = () => {} } = {}) {
    const motor = MOTORES[o.motor] ? o.motor : 'omni';
    if (!this.instalado(motor)) throw new Error(`o ${MOTORES[motor].nome} não está instalado`);
    if (!this.ffmpeg || !fs.existsSync(this.ffmpeg)) throw new Error('o estúdio precisa do ffmpeg (Ajustes → Componentes)');
    // já está na biblioteca: o mesmo arquivo, sem gerar de novo
    const chave = this.chave(o);
    if (!o.novo) {
      const ja = this.biblioteca().find((a) => a.chave === chave);
      if (ja) return { arquivo: ja.arquivo, legenda: ja.legenda ? ja.arquivo.replace(/\.[^.]+$/, '.srt') : null, segundos: ja.segundos, partes: 0, tempo: 0, motor, reaproveitado: true, titulo: ja.titulo };
    }
    if (this.atual) throw new Error('já tem uma narração sendo gerada');
    const L = require('../dublagem/leitura');
    // o que a voz não lê (link solto, marca do modelo) não entra na conferência
    const lida = (t) => textoParaFalar(t, { semAviso: true, maximo: Infinity }).replace(/\[[a-z-]+\]/g, '').trim();
    const frases = L.frasesDoTexto(o.texto).filter((f) => lida(f.texto));
    if (!frases.length) throw new Error('escreva o texto da narração');
    const ancora = await this.ancoraSePrecisa(motor, o, { emitir });
    const continuaDe = await this.vozFixa(o, { emitir });
    const minha = (this.atual = { motor });
    const tmp = fs.mkdtempSync(path.join(this.pasta, 'tmp-'));
    try {
      const inicio = Date.now();
      // a grafia falada dos nomes estrangeiros (o mapa vem de quem chama, pelo modelo do chat) vale só para a voz
      const ditos = o.pronuncias && Object.keys(o.pronuncias).length ? require('../dublagem/diretor').aplicarPronuncia(frases.map((f) => f.texto), o.pronuncias) : frases.map((f) => f.texto);
      const falar = (...a) => {
        if (this.atual !== minha) throw new Error('interrompida');
        return this.falas(...a);
      };
      // a âncora da voz clonada foi escolhida pelo idioma do texto inteiro; os blocos usam a mesma
      const opcoes = { ...o, motor, texto: undefined, pronuncias: undefined, ...(ancora ? { referenciaFixa: ancora } : {}), ...(continuaDe ? { continuaDe } : {}) };
      const para = CODIGO_DO_IDIOMA[o.idioma] || require('../legendas').idiomaDoTexto(String(o.texto)) || 'pt';
      const r = await L.lerRoteiro({ porParagrafo: true, frases: frases.map((f, i) => ({ dito: ditos[i], escrito: lida(f.texto), fimDeParagrafo: f.fimDeParagrafo })), opcoes, para, pasta: tmp }, { ffmpeg: this.ffmpeg, whisper: this.whisper(), falar: (a, b, c) => falar(a, b, { ...c, dentroDe: minha }), emitir });
      if (this.atual !== minha) throw new Error('interrompida');
      emitir({ texto: 'Juntando as partes e aplicando o acabamento…' });
      // um pedaço por parágrafo, com a pausa pedida entre eles; o bloco que parte um parágrafo no meio fica com a pausa de frase
      const entre = Math.max(0, Number(o.pausa ?? 0.4));
      const pedacos = [];
      for (const b of r.blocos) {
        let de = 0;
        b.indices.forEach((i, k) => {
          const ultima = k === b.indices.length - 1;
          if (!ultima && !(b.cortes && frases[i].fimDeParagrafo)) return;
          const som = L.aparar(b.amostras.subarray(b.cortes ? b.cortes[de] : 0, ultima ? b.amostras.length : b.cortes[k + 1]), r.taxa);
          pedacos.push({ som, texto: b.indices.slice(de, k + 1).map((x) => frases[x].texto).join(' '), segundos: som.length / r.taxa, pausa: frases[i].fimDeParagrafo ? entre : Math.min(entre, 0.2) });
          de = k + 1;
        });
      }
      pedacos.at(-1).pausa = 0;
      const tudo = new Int16Array(pedacos.reduce((n, p) => n + p.som.length + Math.round(p.pausa * r.taxa), 0));
      pedacos.reduce((em, p) => (tudo.set(p.som, em), em + p.som.length + Math.round(p.pausa * r.taxa)), 0);
      const inteiro = path.join(tmp, 'inteiro.wav');
      await L.gravarWav(this.ffmpeg, tudo, r.taxa, inteiro);
      const formato = FORMATOS[o.formato] ? o.formato : 'mp3';
      const pastaDestino = o.destino || path.join(this.pasta, 'narracoes');
      fs.mkdirSync(pastaDestino, { recursive: true });
      const base = path.join(pastaDestino, `${nomeDeArquivo(frases[0].texto)}-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}`);
      const arquivo = `${base}.${formato}`;
      const af = filtros(o, r.taxa, { rubberband: await this.temRubberband() });
      // -ar: o loudnorm sobe a taxa para 192 kHz (arquivo 8× maior, e alguns players engasgam); volta para 48 kHz
      await this.ff(['-i', inteiro, ...(af ? ['-af', af] : []), '-ar', '48000', ...FORMATOS[formato], arquivo]);
      const velocidade = Number(o.velocidade || 1);
      const segundos = tudo.length / r.taxa / velocidade;
      let srt = null;
      if (o.legenda !== false) {
        srt = `${base}.srt`;
        fs.writeFileSync(srt, legenda(pedacos, { velocidade }));
      }
      // a 1ª frase; curta demais ("Olá!"), o começo do texto até umas 8 palavras
      const frase = frases[0].texto;
      const titulo = String(o.titulo || (frase.length >= 15 ? frase : String(o.texto).trim().split(/\s+/).slice(0, 8).join(' '))).replace(/\s+/g, ' ').trim().slice(0, 80);
      fs.writeFileSync(`${base}.json`, JSON.stringify({ titulo, texto: String(o.texto).slice(0, 20000), motor, modo: o.modo, voz: rotuloDaVoz(o, this.vozesSalvas()), vozSalva: o.modo === 'clonar' ? o.vozSalva : undefined, chave: this.chave(o), segundos, criada: new Date().toISOString(), doChat: Boolean(o.doChat), favorito: false }, null, 2));
      return { arquivo, legenda: srt, segundos, partes: r.blocos.length, conferido: r.conferido, tempo: (Date.now() - inicio) / 1000, motor, titulo };
    } finally {
      if (this.atual === minha) this.atual = null;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  /**
   * A âncora da voz clonada (18/11, Davi: "a voz clonada não mantém a qualidade da nativa, fica com tom robótico"): a
   * gravação lê FRASE_DA_ANCORA uma vez por voz e idioma (2 leituras, fica a com menos pausa), guardada na pasta da voz;
   * as narrações clonam essa leitura. Só no OmniVoice, com voz salva e a opção ligada. Devolve { audio, texto } ou null.
   */
  async ancoraSePrecisa(motor, o, { emitir = () => {} } = {}) {
    if (motor !== 'omni' || o.modo !== 'clonar' || o.referenciaFixa?.audio || o.ancoraDaVoz === false || !o.vozSalva) return null;
    const v = this.vozesSalvas().find((x) => x.id === o.vozSalva);
    if (!v) return null;
    const pedido = CODIGO_DO_IDIOMA[o.idioma] || require('../legendas').idiomaDoTexto(String(o.texto || '')) || 'pt';
    const codigo = FRASE_DA_ANCORA[pedido] ? pedido : 'en';
    const frase = FRASE_DA_ANCORA[codigo];
    const arq = path.join(path.dirname(v.audio), `ancora-${codigo}.wav`);
    if (!fs.existsSync(arq)) {
      emitir({ texto: 'Preparando a voz clonada (só na primeira vez)…' });
      const base = { ...o, ancoraDaVoz: false, velocidadeDoModelo: 1.1, pausaMaxima: 0, duracao: undefined, legenda: false, pronuncias: undefined };
      let melhor = Infinity;
      for (const semente of [1, 2]) {
        const r = await this.falas({ ...base, semente }, [frase]);
        try {
          const pausas = avaliarReferencia(fs.readFileSync(r.partes[0].arquivo), frase)?.pausas ?? 1;
          if (pausas < melhor) (fs.copyFileSync(r.partes[0].arquivo, arq), (melhor = pausas));
        } finally {
          fs.rmSync(r.tmp, { recursive: true, force: true });
        }
      }
    }
    return { audio: arq, texto: frase };
  }

  /* ---------------- a voz fixa (13/12) ---------------- */
  // Davi: "sim, fixe a voz". A voz descrita é uma pessoa nova a cada geração; aqui ela nasce uma vez, numa frase de ~6 s, e
  // tudo (Estúdio, narração, dublagem, chat) imita essa frase. "Sortear outra" troca a pessoa; a de antes fica guardada.

  dirDaVozFixa() {
    return path.join(this.pasta, 'vozes-fixas');
  }

  modoDaVoz(o) {
    return o.modo || (MOTORES[o.motor] && o.motor !== 'omni' ? 'pronta' : 'descrita');
  }

  nomeDaVozFixa(o) {
    const instrucao = String(o.instrucao || '').toLowerCase().replace(/\s+/g, ' ').trim();
    return crypto.createHash('sha1').update(JSON.stringify([MOTORES[o.motor] ? o.motor : 'omni', instrucao])).digest('hex').slice(0, 16);
  }

  /** Os arquivos desta voz: um por idioma ('' = os de agora, '.antes' = os da voz anterior). */
  arquivosDaVozFixa(o, sufixo = '') {
    const dir = this.dirDaVozFixa();
    const nome = new RegExp(`^${this.nomeDaVozFixa(o)}-([a-z]{2})${sufixo.replace('.', '\\.')}\\.wav$`);
    return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).flatMap((n) => (nome.test(n) ? [{ arquivo: path.join(dir, n), codigo: nome.exec(n)[1] }] : []));
  }

  /** { audio, texto } da voz fixa, criada na 1ª vez; null nas vozes que já são fixas (clonada, pronta). A "Surpresa" é nova a cada texto. */
  async vozFixa(o, { para, nova = false, emitir = () => {} } = {}) {
    const motor = MOTORES[o.motor] ? o.motor : 'omni';
    const modo = this.modoDaVoz(o);
    if (modo === 'clonar' || modo === 'pronta') return null;
    const codigo = this.idiomaDaVoz(o, para);
    const texto = FRASE_DA_VOZ[codigo];
    const audio = path.join(this.dirDaVozFixa(), `${modo === 'automatica' ? 'surpresa' : `${this.nomeDaVozFixa(o)}-${codigo}`}.wav`);
    if (!nova && modo !== 'automatica' && fs.existsSync(audio)) return { audio, texto };
    emitir({ texto: 'Criando a voz…' });
    // a mesma pessoa em outro idioma: imita a que já existe
    const irma = nova || modo === 'automatica' ? null : this.arquivosDaVozFixa(o)[0];
    const base = { ...o, motor, modo, texto: undefined, pronuncias: undefined, duracao: undefined, velocidadeDoModelo: 1, pausaMaxima: 0, continuaDe: irma ? { audio: irma.arquivo, texto: FRASE_DA_VOZ[irma.codigo] } : undefined };
    const inicio = crypto.randomInt(1e9);
    let melhor = null;
    for (let k = 0; k < 8; k += 1) { // ~1 s cada
      const r = await this.falas({ ...base, semente: inicio + k }, [texto]);
      try {
        const wav = fs.readFileSync(r.partes[0].arquivo);
        // a narração copia a amostra: nem abafada, nem chiada, sem pausas e com melodia
        const defeito = 3 * Math.max(0, Math.abs(brilhoDaVoz(wav) + 21) - 2) + 1.5 * Math.abs(melodiaDaVoz(wav) - 8) + 20 * (avaliarReferencia(wav, texto)?.pausas ?? 1);
        if (!melhor || defeito < melhor.defeito) melhor = { wav, defeito };
      } finally {
        fs.rmSync(r.tmp, { recursive: true, force: true });
      }
    }
    fs.mkdirSync(path.dirname(audio), { recursive: true });
    fs.writeFileSync(audio, melhor.wav);
    return { audio, texto };
  }

  idiomaDaVoz(o, para) {
    const c = para || CODIGO_DO_IDIOMA[o.idioma] || require('../legendas').idiomaDoTexto(String(o.texto || '')) || 'pt';
    return FRASE_DA_VOZ[c] ? c : 'en';
  }

  /** Outra pessoa para esta voz; a de agora fica guardada (voltarVoz). */
  async sortearVoz(o, { emitir } = {}) {
    if (this.atual) throw new Error('o Estúdio de voz já está gerando um áudio');
    if (this.modoDaVoz(o) !== 'descrita') throw new Error('só a voz descrita pode ser sorteada');
    const agora = this.arquivosDaVozFixa(o).map(({ arquivo }) => ({ arquivo, wav: fs.readFileSync(arquivo) }));
    const { audio } = await this.vozFixa(o, { nova: true, emitir }); // falhou ou fechou o app: a de agora continua lá
    // os outros idiomas são da pessoa antiga: nascem de novo, da nova, quando forem usados
    for (const { arquivo } of [...this.arquivosDaVozFixa(o), ...(agora.length ? this.arquivosDaVozFixa(o, '.antes') : [])]) if (arquivo !== audio) fs.rmSync(arquivo);
    for (const a of agora) fs.writeFileSync(a.arquivo.replace(/\.wav$/, '.antes.wav'), a.wav);
    return this.estadoDaVoz(o);
  }

  /** Troca a voz de agora pela anterior (e vice-versa). */
  voltarVoz(o) {
    if (this.atual) throw new Error('o Estúdio de voz já está gerando um áudio');
    const antes = this.arquivosDaVozFixa(o, '.antes').map(({ arquivo }) => ({ arquivo, wav: fs.readFileSync(arquivo) }));
    if (!antes.length) throw new Error('não há voz anterior');
    const agora = this.arquivosDaVozFixa(o).map(({ arquivo }) => ({ arquivo, wav: fs.readFileSync(arquivo) }));
    for (const { arquivo } of [...antes, ...agora]) fs.rmSync(arquivo);
    for (const a of antes) fs.writeFileSync(a.arquivo.replace('.antes.wav', '.wav'), a.wav);
    for (const a of agora) fs.writeFileSync(a.arquivo.replace(/\.wav$/, '.antes.wav'), a.wav);
    return this.estadoDaVoz(o);
  }

  estadoDaVoz(o) {
    const lista = this.arquivosDaVozFixa(o);
    const audio = (lista.find((a) => a.codigo === this.idiomaDaVoz(o)) || lista[0])?.arquivo || null;
    return { audio, anterior: this.arquivosDaVozFixa(o, '.antes').length > 0 };
  }

  /** A chave do pedido na biblioteca, com a pessoa que fala: sorteou outra voz, o mesmo texto gera de novo. */
  chave(o) {
    const pedido = { ...o, motor: MOTORES[o.motor] ? o.motor : 'omni' };
    if (this.modoDaVoz(pedido) !== 'descrita') return chaveDoPedido(pedido);
    const arq = path.join(this.dirDaVozFixa(), `${this.nomeDaVozFixa(pedido)}-${this.idiomaDaVoz(pedido)}.wav`);
    return chaveDoPedido({ ...pedido, vozFixa: fs.existsSync(arq) ? crypto.createHash('sha1').update(fs.readFileSync(arq)).digest('hex') : 'nova' });
  }

  /**
   * Dublagem (16/11): uma fala por texto, SEM juntar — cada uma num WAV com a duração, para o código encaixar no tempo
   * do vídeo. As pausas longas dentro de cada fala encurtam como no gerar(). Quem chama apaga `tmp`.
   */
  async falas(o = {}, textos = [], { emitir = () => {}, duracoes = null, dentroDe = null } = {}) {
    const motor = MOTORES[o.motor] ? o.motor : 'omni';
    if (!this.instalado(motor)) throw new Error(`o ${MOTORES[motor].nome} não está instalado (Estúdio de voz)`);
    if (!textos.length) throw new Error('nada para falar');
    // um modo que não existe era ignorado pelo modelo, que sorteava uma voz (12/12)
    if (o.modo && !MOTORES[motor].modos.some(([id]) => id === o.modo)) throw new Error(`o ${MOTORES[motor].nome} não tem o modo de voz "${o.modo}"`);
    if (this.atual && this.atual !== dentroDe) throw new Error('o Estúdio de voz já está gerando um áudio');
    const ancora = await this.ancoraSePrecisa(motor, o, { emitir });
    const minha = (this.atual = dentroDe || { motor }); // dentroDe: o gerar() lê em blocos e segura a vez até o fim
    const tmp = fs.mkdtempSync(path.join(this.pasta, 'tmp-'));
    try {
      if (motor !== 'supertonic') await this.liberarPlaca(motor);
      let referencia = null;
      if (o.modo === 'clonar' && o.referenciaFixa?.audio) {
        referencia = { audio: o.referenciaFixa.audio, texto: o.referenciaFixa.texto }; // a voz âncora da dublagem
      } else if (o.modo === 'clonar') {
        const v = this.vozesSalvas().find((x) => x.id === o.vozSalva);
        if (!v) throw new Error('escolha uma voz salva para clonar');
        referencia = ancora || { audio: v.audio, texto: v.texto };
      } else if (o.continuaDe?.audio) {
        // a voz descrita imita a voz fixa; o texto dela, como foi dito (números por extenso)
        referencia = { audio: o.continuaDe.audio, texto: prepararParte(o.continuaDe.texto, { porExtenso: o.porExtenso !== false, idioma: o.idioma }) };
      }
      const partes = textos.map((t) => prepararParte(t, { porExtenso: o.porExtenso !== false, idioma: o.idioma }));
      // 17/11: com a duração de cada fala (dublagem), o modelo fala no tempo do trecho — as pausas não são encurtadas depois
      const r = motor === 'supertonic'
        ? await this.falarNoProcessador(o, partes, { tmp, emitir, parou: () => this.atual !== minha })
        : await this.pedir(motor, { tipo: 'gerar', ...o, motor: undefined, texto: undefined, partes, referencia, saida: path.join(tmp, 'parte'), ...(duracoes ? { duracoes } : {}) }, (m) => emitir({ texto: m.progresso, parte: m.parte, de: m.de }));
      const maxima = duracoes ? 0 : Number(o.pausaMaxima ?? 0.3);
      if (maxima > 0) {
        for (const p of r.partes) {
          const novo = encurtarPausas(fs.readFileSync(p.arquivo), { maxima });
          if (novo) (fs.writeFileSync(p.arquivo, novo.wav), (p.segundos = novo.segundos));
        }
      }
      return { tmp, taxa: r.taxa, partes: r.partes };
    } catch (err) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw err;
    } finally {
      if (!dentroDe && this.atual === minha) this.atual = null;
    }
  }

  /** As partes lidas pelo Supertonic, no formato do servidor.py: { taxa, partes: [{ arquivo, segundos }] }. */
  async falarNoProcessador(o, partes, { tmp, emitir, parou }) {
    const { TAXA, trechosParaFalar } = require('../fala/voz');
    const idioma = CODIGO_DO_IDIOMA[o.idioma] || require('../legendas').idiomaDoTexto(partes.join(' ')) || 'pt';
    if (idioma === 'zh') throw new Error('o Supertonic não fala chinês: escolha outra voz');
    clearTimeout(this.vozOciosa);
    const feitas = [];
    for (const [i, texto] of partes.entries()) {
      emitir({ progresso: `Gerando a parte ${i + 1} de ${partes.length}…`, texto: `Gerando a parte ${i + 1} de ${partes.length}…`, parte: i + 1, de: partes.length });
      const sons = [];
      for (const trecho of trechosParaFalar(texto)) {
        const som = await this.voz.sintetizar(trecho, { voz: o.voz, velocidade: o.velocidadeDoModelo, idioma, fluida: true });
        if (parou()) throw new Error('interrompida');
        if (sons.length) sons.push(new Float32Array(Math.round(TAXA * 0.25)));
        sons.push(som);
      }
      const pcm = Int16Array.from(sons.flatMap((x) => [...x]), (x) => Math.max(-1, Math.min(1, x)) * 32767);
      const arquivo = path.join(tmp, `parte-${String(i + 1).padStart(3, '0')}.wav`);
      fs.writeFileSync(arquivo, wavDe(pcm, TAXA));
      feitas.push({ arquivo, segundos: pcm.length / TAXA });
    }
    this.vozOciosa = setTimeout(() => this.voz.liberar().catch(() => {}), 2 * 60 * 1000); // ~400 MB de memória
    this.vozOciosa.unref?.();
    return { taxa: TAXA, partes: feitas };
  }

  /* ---------------- biblioteca (16/11) ---------------- */

  dirNarracoes() {
    return path.join(this.pasta, 'narracoes');
  }

  /** O arquivo está na pasta das narrações? (a tela só mexe no que é da biblioteca) */
  naBiblioteca(arquivo) {
    const rel = path.relative(path.resolve(this.dirNarracoes()), path.resolve(String(arquivo || '')));
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel) && !rel.includes(path.sep);
  }

  /** As narrações da pasta, da mais nova para a mais antiga; as de antes da biblioteca (sem .json) entram pelo nome. */
  biblioteca() {
    const dir = this.dirNarracoes();
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
      .filter((n) => FORMATOS[path.extname(n).slice(1).toLowerCase()])
      .map((n) => {
        const arquivo = path.join(dir, n);
        const base = arquivo.replace(/\.[^.]+$/, '');
        let j = {};
        try {
          j = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
        } catch {
          /* narração de antes da biblioteca */
        }
        let criada = j.criada;
        try {
          criada ||= fs.statSync(arquivo).mtime.toISOString();
        } catch {
          return null;
        }
        return {
          arquivo, criada, titulo: j.titulo || n.replace(/-\d{14}\.[^.]+$/, '').replace(/-/g, ' '), texto: j.texto || '', voz: j.voz || '', motor: j.motor || '',
          modo: j.modo || '', doChat: Boolean(j.doChat), favorito: Boolean(j.favorito), segundos: Number(j.segundos) || 0, chave: j.chave || '', legenda: fs.existsSync(`${base}.srt`),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.criada.localeCompare(a.criada));
  }

  /** Renomear e favoritar. */
  atualizarAudio(arquivo, { titulo, favorito } = {}) {
    if (!this.naBiblioteca(arquivo) || !fs.existsSync(arquivo)) throw new Error('áudio fora da biblioteca');
    const json = arquivo.replace(/\.[^.]+$/, '.json');
    let j = {};
    try {
      j = JSON.parse(fs.readFileSync(json, 'utf8'));
    } catch {
      j = { criada: fs.statSync(arquivo).mtime.toISOString() };
    }
    if (typeof titulo === 'string' && titulo.trim()) j.titulo = titulo.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (typeof favorito === 'boolean') j.favorito = favorito;
    fs.writeFileSync(json, JSON.stringify(j, null, 2));
    return this.biblioteca().find((a) => a.arquivo === arquivo);
  }

  /** Os arquivos de uma narração (áudio, legenda e .json) — quem chama manda para a lixeira. */
  arquivosDoAudio(arquivo) {
    if (!this.naBiblioteca(arquivo)) return [];
    const base = arquivo.replace(/\.[^.]+$/, '');
    return [arquivo, `${base}.srt`, `${base}.json`].filter((a) => fs.existsSync(a));
  }

  /* ---------------- vozes salvas (para clonar) ---------------- */

  dirVozes() {
    return path.join(this.pasta, 'vozes');
  }

  vozesSalvas() {
    if (!fs.existsSync(this.dirVozes())) return [];
    return fs.readdirSync(this.dirVozes()).map((id) => {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(this.dirVozes(), id, 'voz.json'), 'utf8'));
        const audio = path.join(this.dirVozes(), id, 'referencia.wav');
        // se a gravação serve para clonar (medida uma vez por voz, também nas que já existiam)
        if (!this.qualidades) this.qualidades = new Map();
        if (!this.qualidades.has(audio)) this.qualidades.set(audio, fs.existsSync(audio) ? avaliarReferencia(fs.readFileSync(audio), j.texto) : null);
        return { id, ...j, audio, qualidade: this.qualidades.get(audio) };
      } catch {
        return null;
      }
    }).filter(Boolean);
  }

  /**
   * Salva uma voz para clonar. Só com a confirmação de que a voz é da pessoa ou que ela tem autorização: clonar a voz
   * de alguém sem permissão serve para golpe. O áudio vira WAV 24 kHz mono, até 20 s; sem o texto, o Whisper transcreve.
   */
  async salvarVoz({ nome, origem, texto = '', autorizada = false } = {}) {
    if (!autorizada) throw new Error('confirme que a voz é sua ou que você tem autorização da pessoa');
    if (!origem || !fs.existsSync(origem)) throw new Error('escolha o áudio da voz');
    if (!this.ffmpeg || !fs.existsSync(this.ffmpeg)) throw new Error('o estúdio precisa do ffmpeg (Ajustes → Componentes)');
    const id = `${nomeDeArquivo(nome)}-${Date.now().toString(36)}`;
    const dir = path.join(this.dirVozes(), id);
    fs.mkdirSync(dir, { recursive: true });
    const wav = path.join(dir, 'referencia.wav');
    try {
      await this.ff(['-i', origem, '-t', '20', '-ac', '1', '-ar', '24000', wav]);
      let transcrito = String(texto || '').trim();
      if (!transcrito && this.transcrever) {
        const w16 = path.join(dir, 'ref16k.wav');
        await this.ff(['-i', wav, '-ac', '1', '-ar', '16000', w16]);
        transcrito = String((await this.transcrever(w16).catch(() => ({ texto: '' }))).texto || '').trim();
        fs.rmSync(w16, { force: true });
      }
      fs.writeFileSync(path.join(dir, 'voz.json'), JSON.stringify({ nome: String(nome || 'Minha voz').slice(0, 60), texto: transcrito, autorizada: true, criada: new Date().toISOString() }, null, 2));
    } catch (err) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    return this.vozesSalvas().find((v) => v.id === id);
  }

  /** Renomear a voz clonada (16/11: as 7 vozes do Davi se chamavam todas "Minha voz"). */
  renomearVoz(id, nome) {
    const json = path.join(this.dirVozes(), path.basename(String(id || '')), 'voz.json');
    const novo = String(nome || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!id || !novo || !fs.existsSync(json)) throw new Error('voz não encontrada');
    const j = JSON.parse(fs.readFileSync(json, 'utf8'));
    fs.writeFileSync(json, JSON.stringify({ ...j, nome: novo }, null, 2));
    return this.vozesSalvas();
  }

  apagarVoz(id) {
    const dir = path.join(this.dirVozes(), path.basename(String(id || '')));
    if (id && fs.existsSync(path.join(dir, 'voz.json'))) fs.rmSync(dir, { recursive: true, force: true });
    return this.vozesSalvas();
  }
}

/** Texto com siglas e números o bastante para o Qwen embolar ("RTX 5070 Ti", "GDDR7", "1440p"): 3 ou mais. */
const SIGLAS_E_NUMEROS = /\b[A-Z]{2,}[A-Z0-9]*\b|\b\d+(?:[.,]\d+)?\s?[a-zA-Z%]{0,3}\b/g;
const cheioDeSiglas = (texto) => (String(texto || '').match(SIGLAS_E_NUMEROS) || []).length >= 3;

/**
 * A resposta do chat (12/11, botão 🔊): o texto inteiro que se fala — sem código, tabela, link, citação e lista de
 * fontes (textoParaFalar) e sem emoji, que o modelo leria como ruído; os parágrafos ficam (viram as partes).
 */
const textoDaResposta = (markdown) =>
  String(markdown || '')
    .split(/\n-{3,}\s*\n/)[0]
    .split(/\n\s*\n/)
    .map((p) => textoParaFalar(p, { semAviso: true, maximo: Infinity }).replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '').replace(/\s+/g, ' ').trim())
    .filter((p) => /[\p{L}\d]/u.test(p))
    .join('\n\n');

module.exports = { brilhoDaVoz, melodiaDaVoz, FRASE_DA_ANCORA, avaliarReferencia, SOLTAR_DA_FALA, pronunciasDoTexto, chaveDoPedido, rotuloDaVoz, textoDaResposta, cheioDeSiglas, encurtarPausas, EstudioDeVoz, MOTORES, ACABAMENTO, FORMATOS, IDIOMAS, UV, prepararParte, legenda, filtros, tempoSrt, nomeDeArquivo };
