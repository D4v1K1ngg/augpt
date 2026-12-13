'use strict';

/**
 * Estúdio de voz (11/11): texto → arquivo de áudio com o Qwen3-TTS e o OmniVoice. O que a bancada confere sem a placa:
 * a divisão do texto, o texto preparado para falar, a legenda, os filtros do ffmpeg, a trava da clonagem (só com
 * autorização) e que apagar uma voz não sai da pasta das vozes. A geração de verdade foi conferida à parte
 * (RTX 5070 Ti, os dois motores, os três modos).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const e = require('../../src/estudio-de-voz');

module.exports = [
  {
    nome: 'estúdio de voz: números e siglas por extenso em português, marcas do OmniVoice intactas; inglês fica como está',
    tipo: 'unidade',
    executar() {
      const longo = `${'Esta é uma frase de teste com algumas palavras. '.repeat(12)}Fim.`;
      const pt = e.prepararParte('A RTX 5070 Ti custa R$ 6.499 [laughter] hoje.', { idioma: 'portuguese' });
      return [
        e.prepararParte('O reator RBMK-1000, em ABRIL DE 1986.', { idioma: 'portuguese' }) === 'O reator RBMK mil, em ABRIL DE mil novecentos e oitenta e seis.' || e.prepararParte('O reator RBMK-1000, em ABRIL DE 1986.', { idioma: 'portuguese' }),
        /seis mil quatrocentos e noventa e nove reais/.test(pt) && /cinquenta setenta/.test(pt) && /\[laughter\]/.test(pt) || pt,
        e.prepararParte('Segundo, com **negrito**.', { idioma: 'portuguese' }) === 'Segundo, com negrito.' || 'markdown',
        e.prepararParte('It costs 300 dollars.', { idioma: 'english' }) === 'It costs 300 dollars.' || 'inglês mexido',
        e.prepararParte('Custa R$ 10.', { idioma: 'portuguese', porExtenso: false }) === 'Custa R$ 10.' || 'por extenso desligado',
        e.prepararParte(longo, { idioma: 'portuguese' }).length > 450 || 'o texto foi cortado (o corte de 450 do chat não vale aqui)',
      ];
    },
  },
  {
    nome: 'estúdio de voz: legenda pelas durações das partes (frases dividem o tempo, pausa entre partes, velocidade encurta); filtros do ffmpeg (tom mantém a duração, atempo encadeado fora de 0,5–2)',
    tipo: 'unidade',
    executar() {
      const srt = e.legenda([{ texto: 'Olá. Tudo bem?', segundos: 2 }, { texto: 'Fim.', segundos: 1 }], { pausa: 0.5 });
      const rapido = e.legenda([{ texto: 'Um.', segundos: 4 }], { pausa: 0, velocidade: 2 });
      return [
        /1\n00:00:00,000 --> 00:00:00,615\nOlá\./.test(srt) && /3\n00:00:02,500 --> 00:00:03,500\nFim\./.test(srt) || srt,
        /00:00:00,000 --> 00:00:02,000/.test(rapido) || rapido,
        e.filtros({ velocidade: 1, tom: 0, volume: 0, normalizar: false }) === '' || 'sem ajuste, sem filtro',
        e.filtros({ velocidade: 3, normalizar: false }) === 'atempo=2,atempo=1.5000' || e.filtros({ velocidade: 3, normalizar: false }),
        /^asetrate=\d+,aresample=24000,atempo=0\.\d+$/.test(e.filtros({ tom: 2, normalizar: false })) || e.filtros({ tom: 2, normalizar: false }),
        /loudnorm=I=-16/.test(e.filtros({})) || 'volume padrão de vídeo',
        e.tempoSrt(3725.5) === '01:02:05,500' || e.tempoSrt(3725.5),
      ];
    },
  },
  {
    nome: 'estúdio de voz: clonar só com autorização; apagar voz não sai da pasta das vozes; motor não instalado e texto vazio dão erro claro; o que a tela monta vem da lista dos motores',
    tipo: 'unidade',
    async executar() {
      const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-estudio-'));
      const fora = path.join(pasta, 'importante.txt');
      fs.writeFileSync(fora, 'não apagar');
      const s = new e.EstudioDeVoz(pasta, { ffmpeg: path.join(pasta, 'ffmpeg.exe') });
      const erro = async (f) => {
        try {
          await f();
          return '';
        } catch (err) {
          return err.message;
        }
      };
      const semAutorizacao = await erro(() => s.salvarVoz({ nome: 'x', origem: fora }));
      fs.mkdirSync(path.join(pasta, 'vozes', 'a'), { recursive: true });
      fs.writeFileSync(path.join(pasta, 'vozes', 'a', 'voz.json'), JSON.stringify({ nome: 'A', texto: 'oi', autorizada: true }));
      const antes = s.vozesSalvas().length;
      s.apagarVoz('..');
      s.apagarVoz('../..');
      const naoSaiu = fs.existsSync(fora) && s.vozesSalvas().length === antes;
      s.apagarVoz('a');
      const st = s.estado();
      const resultado = [
        /autoriza/.test(semAutorizacao) || `sem autorização: ${semAutorizacao}`,
        antes === 1 && naoSaiu && s.vozesSalvas().length === 0 || 'apagar voz',
        /não está instalado/.test(await erro(() => s.gerar({ motor: 'qwen', texto: 'oi' }))) || 'motor não instalado',
        !st.motores.omni.instalado && st.motores.qwen.vozes.length === 9 && st.motores.omni.descricao.idade.length === 5 || 'estado',
        e.UV.sha256.length === 64 && /\/0\.13\.5\//.test(e.UV.url) || 'uv com versão e SHA-256 fixos',
        ['omni', 'qwen'].every((m) => e.MOTORES[m].parametros.every((p) => p.chave && p.rotulo && (p.tipo === 'sim' || (p.min < p.max && p.padrao >= p.min && p.padrao <= p.max)))) || 'parâmetros com faixa e padrão válidos',
      ];
      fs.rmSync(pasta, { recursive: true, force: true });
      return resultado;
    },
  },
  {
    nome: 'estúdio de voz (fluidez): pausa longa no meio da fala vira a pausa máxima, a curta (vírgula, consoante) fica, as pontas saem; formato inesperado fica como está; velocidade e tom pelo rubberband',
    tipo: 'unidade',
    executar() {
      // 24 kHz: fala (seno alto) 1 s · respiração baixa 1,2 s · fala 0,5 s · pausa curta 0,15 s · fala 0,5 s, com 0,4 s de silêncio nas pontas
      const taxa = 24000;
      const trechos = [[0.4, 0], [1, 8000], [1.2, 150], [0.5, 8000], [0.15, 150], [0.5, 8000], [0.4, 0]];
      const amostras = [];
      for (const [seg, amp] of trechos) for (let i = 0; i < Math.round(seg * taxa); i += 1) amostras.push(Math.round(amp * Math.sin(i / 3)));
      const dados = Buffer.from(new Int16Array(amostras).buffer);
      const cab = Buffer.alloc(44);
      cab.write('RIFF', 0); cab.writeUInt32LE(36 + dados.length, 4); cab.write('WAVE', 8); cab.write('fmt ', 12);
      cab.writeUInt32LE(16, 16); cab.writeUInt16LE(1, 20); cab.writeUInt16LE(1, 22); cab.writeUInt32LE(taxa, 24);
      cab.writeUInt32LE(taxa * 2, 28); cab.writeUInt16LE(2, 32); cab.writeUInt16LE(16, 34); cab.write('data', 36); cab.writeUInt32LE(dados.length, 40);
      const r = e.encurtarPausas(Buffer.concat([cab, dados]), { maxima: 0.3 });
      // esperado: 1 + 0,3 + 0,5 + 0,15 + 0,5 + 2 × 0,03 (pontas) ≈ 2,51 s (antes: 4,15 s)
      const fala = (r.wav.length - 44) / 2;
      return [
        r && Math.abs(r.segundos - 2.51) < 0.06 || `duração ${r?.segundos}`,
        fala === Math.round(r.segundos * taxa) && r.wav.readUInt32LE(40) === fala * 2 || 'cabeçalho do WAV',
        e.encurtarPausas(Buffer.from('não é wav'), { maxima: 0.3 }) === null || 'formato inesperado',
        /^rubberband=tempo=1.1000:pitch=0.94387:formant=preserved/.test(e.filtros({ velocidade: 1.1, tom: -1 }, 24000, { rubberband: true })) || e.filtros({ velocidade: 1.1, tom: -1 }, 24000, { rubberband: true }),
        e.ACABAMENTO.some((p) => p.chave === 'pausaMaxima' && p.padrao === 0.3) || 'ajuste da pausa máxima na tela',
      ];
    },
  },
  {
    nome: 'estúdio de voz: texto com siglas e números avisa que o Qwen embola (o OmniVoice lê melhor); narração comum não avisa; nenhum caractere de controle no código do estúdio (12/11: um "\b" virou backspace e a checagem do rubberband respondia sempre "não")',
    tipo: 'unidade',
    executar() {
      const raiz = path.join(__dirname, '..', '..');
      const arquivos = ['src/estudio-de-voz/index.js', 'src/estudio-de-voz/servidor.py', 'renderer/estudio.js'];
      const sujos = arquivos.filter((a) => /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(fs.readFileSync(path.join(raiz, a), 'utf8')));
      return [
        e.cheioDeSiglas('A RTX 5070 Ti tem 16 GB de memória GDDR7 e roda em 1440p.') || 'texto técnico',
        !e.cheioDeSiglas('Neste vídeo, vamos montar um PC gamer do zero. Primeiro, escolhemos a placa-mãe.') || 'narração comum',
        !sujos.length || `caractere de controle em: ${sujos.join(', ')}`,
        /embola siglas/.test(e.MOTORES.qwen.resumo) || 'o resumo do Qwen avisa',
      ];
    },
  },
  {
    nome: 'estúdio: 🔊 da resposta — sem citação, link, emoji, tabela, código e lista de fontes; os parágrafos ficam; o botão vai nas respostas do agente, da conversa e do histórico',
    tipo: 'unidade',
    executar() {
      const e = require('../../src/estudio-de-voz');
      const fs = require('fs');
      const t = e.textoDaResposta('Use um **cabo Ethernet** [(8)](https://x.com/a).\n\n### 📡 No roteador\nO **QoS** ajuda [(3)](https://b.com).\n\n| a | b |\n|---|---|\n\n```\ncode\n```\n\n---\n**Fontes**\n1. x');
      const r = (f) => fs.readFileSync(require('path').join(__dirname, '../../renderer', f), 'utf8');
      return [
        t === 'Use um cabo Ethernet.\n\nNo roteador. O QoS ajuda.' || JSON.stringify(t),
        /botaoDeAudio\?\.\(t\.resposta/.test(r('app-eventos.js')) && /botaoDeAudio\?\.\(corpo, m\.content/.test(r('app-historico.js')) && /botaoDeAudio\?\.\(chat\.alvo/.test(r('app-abas.js')) || 'o botão nas três telas',
        /daResposta/.test(fs.readFileSync(require('path').join(__dirname, '../../electron/main.js'), 'utf8')) || 'o processo principal limpa o texto',
      ];
    },
  },
  {
    nome: 'A voz fixa (13/12, Davi: "sim, fixe a voz"): a voz descrita nasce uma vez e é a mesma em todos os textos; sortear troca a pessoa, a anterior volta; o áudio guardado é o da pessoa certa; se o sorteio falha, nada muda',
    tipo: 'unidade',
    async executar() {
      const fs = require('fs');
      const path = require('path');
      const { EstudioDeVoz } = require('../../src/estudio-de-voz');
      const pasta = fs.mkdtempSync(path.join(require('os').tmpdir(), 'augpt-vozfixa-'));
      try {
        const e = new EstudioDeVoz(pasta, {});
        let n = 0;
        let quebrar = false;
        const imitou = [];
        e.falas = async (o) => {
          if (quebrar) throw new Error('fechou');
          imitou.push(Boolean(o.continuaDe));
          const tmp = fs.mkdtempSync(path.join(pasta, 'tmp-'));
          const arquivo = path.join(tmp, 'a.wav');
          fs.writeFileSync(arquivo, `voz ${(n += 1)}`);
          return { tmp, taxa: 24000, partes: [{ arquivo, segundos: 6 }] };
        };
        const o = { motor: 'omni', modo: 'descrita', instrucao: 'male, low pitch', idioma: 'portuguese', texto: 'Um texto.' };
        const lida = async (x = o) => fs.readFileSync((await e.vozFixa(x)).audio, 'utf8');
        const brilho = (hz) => require('../../src/estudio-de-voz').brilhoDaVoz(Buffer.concat([Buffer.alloc(44), Buffer.from(Int16Array.from({ length: 24000 }, (_, i) => 9000 * Math.sin((2 * Math.PI * hz * i) / 24000)).buffer)]));
        // um tom que sobe `st` semitons em 2 s, a partir de 110 Hz
        const melodia = (st) => {
          let fase = 0;
          return require('../../src/estudio-de-voz').melodiaDaVoz(Buffer.concat([Buffer.alloc(44), Buffer.from(Int16Array.from({ length: 48000 }, (_, i) => 9000 * Math.sin((fase += (2 * Math.PI * 110 * 2 ** ((st * i) / 48000 / 12)) / 24000))).buffer)]));
        };
        const semVoz = e.chave(o);
        const a = await lida();
        const chaveA = e.chave(o);
        const deNovo = await lida({ ...o, texto: 'Outro texto.', idioma: 'auto', velocidadeDoModelo: 1.3 });
        const outra = await lida({ ...o, instrucao: 'female' });
        imitou.length = 0;
        await e.vozFixa({ ...o, idioma: 'english' });
        const ingles = imitou.every(Boolean);
        const estado = await e.sortearVoz(o);
        const b = await lida();
        const chaveB = e.chave(o);
        quebrar = true;
        const falhou = await e.sortearVoz(o).then(() => false, () => true);
        const depois = await lida();
        quebrar = false;
        e.voltarVoz(o);
        const voltou = await lida();
        return [
          (brilho(1000) < -25 && Math.abs(brilho(9000)) < 1) || `brilho: ${brilho(1000)} / ${brilho(9000)}`,
          Math.abs(melodia(12) - 9.6) < 1 && melodia(0) < 0.3 || `melodia: ${melodia(12)} / ${melodia(0)}`,
          (a === deNovo && a !== outra) || `${a} / ${deNovo} / ${outra}`,
          ingles || 'a mesma pessoa em inglês imita a voz em português',
          (b !== a && estado.anterior === true) || `sorteou ${b}`,
          (falhou && depois === b) || 'o sorteio que falha não perde a voz',
          (voltou === a && e.chave(o) === chaveA) || `voltou ${voltou}`,
          new Set([semVoz, chaveA, chaveB]).size === 3 || 'a chave muda com a pessoa',
          (await e.vozFixa({ modo: 'clonar' })) === null && (await e.vozFixa({ motor: 'qwen', modo: 'pronta' })) === null || 'clonada e pronta já são fixas',
          !fs.readdirSync(pasta).some((x) => x.startsWith('tmp-')) || 'sobrou pasta temporária',
        ];
      } finally {
        fs.rmSync(pasta, { recursive: true, force: true });
      }
    },
  },
  {
    nome: 'Supertonic no Estúdio (13/12, Davi: "o supertonic melhorou muito… faz o ajuste no supertonic"): a pausa do ponto fica, a do meio da frase encolhe (a do chat não muda); sem placa e sem Python; cancelar para; chinês avisa',
    tipo: 'unidade',
    async executar() {
      const fs = require('fs');
      const path = require('path');
      const { EstudioDeVoz } = require('../../src/estudio-de-voz');
      const { apararPausas, TAXA } = require('../../src/fala/voz');
      // fala 0,5 s, para 0,3 (meio), fala, para 0,5 (ponto), fala
      const som = (seg, alto) => Array.from({ length: TAXA * seg }, (_, i) => (alto ? 0.5 * Math.sin(i / 20) : 0));
      const pcm = Float32Array.from([...som(0.5, 1), ...som(0.3, 0), ...som(0.5, 1), ...som(0.5, 0), ...som(0.5, 1)]);
      const dura = (o) => apararPausas(pcm, TAXA, { depois: 0, ...o }).length / TAXA;
      const pasta = fs.mkdtempSync(path.join(require('os').tmpdir(), 'augpt-leve-'));
      try {
        let placa = false;
        const pedidos = [];
        const voz = { instalada: () => true, liberar: async () => {}, sintetizar: async (texto, o) => (pedidos.push({ texto, ...o }), new Float32Array(TAXA / 2).fill(0.1)) };
        const e = new EstudioDeVoz(pasta, { voz, liberarPlaca: async () => (placa = true) });
        const o = { motor: 'supertonic', modo: 'pronta', voz: 'F1', idioma: 'auto', velocidadeDoModelo: 1.1, pausaMaxima: 0 };
        const r = await e.falas(o, ['Uma frase de teste em português.', 'E outra frase, para completar.']);
        const ok = r.taxa === TAXA && r.partes.length === 2 && Math.abs(r.partes[0].segundos - 0.5) < 0.01 && fs.readFileSync(r.partes[1].arquivo).length === 44 + TAXA;
        const chines = await e.falas({ ...o, idioma: 'chinese' }, ['x']).then(() => '', (err) => err.message);
        voz.sintetizar = async () => (e.cancelar(), new Float32Array(10));
        const parou = await e.falas(o, ['a', 'b']).then(() => '', (err) => err.message);
        clearTimeout(e.vozOciosa);
        return [
          Math.abs(dura({ maxima: 0.3, meio: 0.1, frases: 1 }) - 1.9) < 0.07 || `narração: ${dura({ maxima: 0.3, meio: 0.1, frases: 1 })}`,
          Math.abs(dura({}) - 1.9) < 0.07 || `chat: ${dura({})}`,
          Math.abs(dura({ maxima: 0.3, meio: 0.1, frases: 0 }) - 1.7) < 0.07 || 'sem ponto, as duas encolhem',
          (ok && !placa) || 'WAV de 44,1 kHz, sem tirar o modelo do chat da placa',
          (pedidos[0].voz === 'F1' && pedidos[0].idioma === 'pt' && pedidos[0].velocidade === 1.1 && pedidos[0].fluida) || JSON.stringify(pedidos[0]),
          /não fala chinês/.test(chines) || chines,
          parou === 'interrompida' || `cancelar: ${parou}`,
          e.atual === null || 'a vez ficou presa',
        ];
      } finally {
        fs.rmSync(pasta, { recursive: true, force: true });
      }
    },
  },
];
