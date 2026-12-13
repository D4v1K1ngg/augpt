'use strict';

/**
 * Narrar um vídeo sem som (12/12, Davi: "prepara o Studio IA para narrar vídeos sem sons"; "o modelo está mudando a voz
 * ao decorrer do vídeo"): as frases escritas na imagem, a leitura de uma vez cortada em frases, o encaixe no tempo do
 * vídeo e a troca na linha do tempo. src/video/narrar.js.
 */

const fs = require('fs');
const path = require('path');
const N = require('../../src/video/narrar');
const ler = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

const FRASES = ['26 de abril de 1986, 1h23 da madrugada.', 'Na usina de Chernobyl, um teste de segurança saiu do controle.', 'O reator 4 explodiu e lançou radiação pelos céus da Europa.', 'Enquanto isso, Pripyat ainda dormia.'];
// uma linha do TSV do Tesseract: nível, página, bloco, parágrafo, linha, palavra, x, y, l, a, confiança, texto
const tsv = (linhas) => linhas.flatMap(([texto, conf, topo], b) => texto.split(' ').map((p, i) => ['5', 1, b + 1, 1, 1, i + 1, 100 * i, topo, 90, 30, conf, p].join('\t'))).join('\n');

module.exports = [
  {
    nome: 'Narrar vídeo, o texto da imagem (12/12): a frase com o tempo dela; ruído do desenho, chamada em maiúsculas, título fixo e placar de jogo ficam de fora',
    tipo: 'unidade',
    executar() {
      const quadro = N.legendaDoQuadro(tsv([['il, Á |', 40, 5], [FRASES[0], 94, 100], ['ia Y', 80, 150], ['1H23 DA MADRUGADA', 93, 200]]));
      // 4 quadros por segundo; um quadro mal lido no meio da segunda frase
      const textos = [...Array(3).fill(''), ...Array(14).fill(FRASES[0]), ...Array(5).fill(FRASES[1]), 'ora ruim demais', ...Array(9).fill(FRASES[1]), ...Array(20).fill('')].map((t) => (t ? [t] : []));
      const f = N.frasesDosQuadros(textos, 4);
      const fixo = N.frasesDosQuadros([...Array(60)].map((_, i) => (i > 20 && i < 34 ? [FRASES[1], 'Canal do Davi oficial'] : ['Canal do Davi oficial'])), 4);
      return [
        quadro.join() === FRASES[0] || quadro,
        N.legendaDoQuadro(tsv([['REATOR QUATRO EXPLODIU', 92, 10]])).join() === 'REATOR QUATRO EXPLODIU' || 'legenda toda em maiúsculas',
        (f.length === 2 && f[0].s === 0.75 && f[0].fim === 4.25 && f[1].s === 4.25 && f[1].fim === 8 && f[1].texto === FRASES[1]) || JSON.stringify(f),
        (fixo.length === 1 && fixo[0].texto === FRASES[1]) || JSON.stringify(fixo),
        N.ehLegenda(f, 15) && !N.ehLegenda([{ s: 4, fim: 5.5 }], 60),
      ];
    },
  },
  {
    nome: 'Narrar vídeo, a voz (12/12): lê de uma vez e corta nas frases pelas palavras ouvidas, mesmo com número escrito de outro jeito; leitura errada é recusada',
    tipo: 'unidade',
    executar() {
      const ouvir = (t) => t.split(' ').map((texto, i) => ({ ini: i, fim: i + 0.9, texto }));
      const certo = N.dividirPalavras(ouvir(FRASES.join(' ')), FRASES);
      const numero = N.dividirPalavras(ouvir('Quase 50 mil moradores. Só 36 horas depois chegaram os ônibus.'), ['Quase cinquenta mil moradores.', 'Só trinta e seis horas depois chegaram os ônibus.']);
      const taxa = 24000;
      const som = Int16Array.from({ length: taxa }, (_, i) => (i > 6000 && i < 18000 ? 8000 * Math.sin(i / 10) : 0));
      const a = N.aparar(som, taxa);
      return [
        JSON.stringify(certo?.inicios) === '[0,8,19,30]' || JSON.stringify(certo),
        JSON.stringify(numero?.inicios) === '[0,4]' || JSON.stringify(numero),
        N.dividirPalavras(ouvir('uma coisa completamente diferente do que eu pedi aqui agora'), FRASES).notas.every((x) => x < 0.45) || 'aceitou a leitura errada',
        (a.length > 12000 && a.length < 15500 && Math.abs(a[0]) < 5 && a.at(-1) === 0) || a.length,
        /modos\.some/.test(ler('src/estudio-de-voz/index.js')) || 'um modo de voz que não existe precisa dar erro',
      ];
    },
  },
  {
    nome: 'Narrar vídeo, o encaixe (12/12): o vídeo espera a voz só onde a frase não cabe; sem espera, a voz acelera igual em todas; a última frase nunca é cortada',
    tipo: 'unidade',
    executar() {
      const inicios = [0.75, 4.5, 8.25, 11.75];
      const dur = [5.3, 3.5, 3.7, 2.2];
      const e = N.encaixarNarracao(inicios, dur, 15);
      const c = N.encaixarNarracao(inicios, dur, 15, { espera: false });
      const cabe = N.encaixarNarracao(inicios, [2, 2, 2, 2], 15);
      const fim = N.encaixarNarracao([0, 13], [2, 4], 15, { espera: false });
      const lento = N.encaixarNarracao([0, 1], [5, 1], 10);
      const soma = e.trechos.reduce((t, x) => t + (x.ate - x.de) * x.fator + x.segurar, 0);
      const args = N.argumentosDaEspera('C:/v.mp4', 'C:/s.mp4', e.trechos, { comSom: true }).join(' ');
      return [
        (e.trechos[0].fator === 1 && e.trechos[1].fator > 1.4 && e.trechos[4].fator === 1 && Math.abs(soma - e.duracao) < 0.05) || JSON.stringify(e),
        e.em.every((s, i) => s + dur[i] <= (e.em[i + 1] ?? e.duracao) + 0.01) || JSON.stringify(e.em),
        (c.velocidade === 1.25 && c.trechos === null && c.em.every((s, i) => i === 0 || s >= c.em[i - 1] + dur[i - 1] / 1.25)) || JSON.stringify(c),
        (cabe.trechos === null && cabe.duracao === 15 && cabe.velocidade === 1) || JSON.stringify(cabe),
        (fim.trechos?.[0].segurar > 1 && fim.duracao > 16) || JSON.stringify(fim),
        (lento.trechos[0].fator === 2 && lento.trechos[0].segurar > 3) || JSON.stringify(lento),
        /atempo=0\.\d+/.test(args) && /concat=n=5:v=1:a=1/.test(args),
      ];
    },
  },
  {
    nome: 'Narrar vídeo, o roteiro e a linha do tempo (12/12): falas fora do vídeo saem; narrar de novo troca a narração; o que vem depois anda junto',
    tipo: 'unidade',
    executar() {
      const falas = N.conferirFalas([{ inicio: '00:08', texto: ' depois ' }, { s: 0.75, texto: 'antes' }, { inicio: '00:40', texto: 'fora' }, { s: 2, texto: ' … ' }, { s: 0.75, texto: 'junto' }], 15);
      const dur = { v: 15, v2: 17.3, w: 10, n1: 17, n2: 16 };
      const P = require('../../src/video/editor-plano');
      const base = { video: [{ arquivo: 'v', de: 0, ate: 15, db: 0, transicao: 'corte' }, { arquivo: 'w', de: 0, ate: 10, db: 0, transicao: 'corte' }], audio: [{ arquivo: 'm', tipo: 'musica', de: 0, ate: 5, em: 16, db: -8 }], textos: [{ texto: 'x', de: 20, ate: 22 }], duracao: 25 };
      const por = (p, ids, antigas, video, duracao, narracao) => N.porNaLinhaDoTempo(p, { ids, antigas, video, duracao, narracao, duracaoDaNarracao: dur[narracao], duracaoDe: (x) => dur[x], inicios: P.iniciosNoFinal(p.video) });
      const um = por(base, ['v'], [], 'v2', 17.3, 'n1');
      const dois = por({ ...um.plano, duracao: 27.3 }, ['v', 'v2'], ['n1'], 'v', 15, 'n2');
      const cortado = por({ ...base, video: [{ arquivo: 'v', de: 2, ate: 6, db: 0, transicao: 'corte' }], audio: [], duracao: 4 }, ['v'], [], 'v2', 17.3, 'n1');
      const pedido = N.mensagensDoRoteiro({ nome: 'a.mp4', duracao: 20, visto: 'uma rua', pedido: 'tom de suspense' }).map((m) => m.content).join('\n');
      const main = ler('electron/main.js');
      return [
        (falas.length === 3 && falas[0].texto === 'antes' && falas[1].s > 0.75 && falas[2].s === 8) || JSON.stringify(falas),
        (um.trocado && um.plano.video[0].arquivo === 'v2' && um.plano.audio[0].em === 18.3 && um.plano.textos[0].de === 22.3 && um.plano.audio[1].em === 0) || JSON.stringify(um),
        (dois.plano.audio.length === 2 && dois.plano.audio[1].arquivo === 'n2' && dois.plano.audio[0].em === 16 && dois.plano.video[0].arquivo === 'v') || JSON.stringify(dois),
        (!cortado.trocado && cortado.plano.video.length === 2 && cortado.plano.audio[0].em === 4) || JSON.stringify(cortado),
        /tom de suspense/.test(pedido) && /no máximo 221 letras/.test(pedido) || pedido.slice(0, 900),
        ["'editor:roteiro'", "'editor:narrar'"].every((c) => main.includes(c) && ler('electron/preload.js').includes(c)),
        /id="siNarrar"/.test(ler('renderer/index.html')) && /id="dlgNarrar"/.test(ler('renderer/index.html')),
        !/'-c:a', 'aac', '-b:a'/.test(['src/dublagem/index.js', 'src/estudio-de-voz/index.js', 'src/video/editor-plano.js', 'src/video/narrar.js'].map(ler).join('\n')) || 'o AAC sem aac_coder fast trava o ffmpeg com fala mono',
      ];
    },
  },
  {
    nome: 'A voz da narração e da dublagem é a do Estúdio (13/12, Davi: "por que a qualidade não se compara com a do Estúdio de voz"): lida de uma vez na voz escolhida, sem clonar uma gravação curta; a frase pulada é refeita; −16 LUFS',
    tipo: 'unidade',
    async executar() {
      const L = require('../../src/dublagem/leitura');
      const ouvir = (t) => t.split(' ').map((texto, i) => ({ ini: i, fim: i + 0.9, texto }));
      // o modelo pulou a 2ª frase (aconteceu com o Narrador): ela fica sem nota, e as vizinhas continuam no lugar
      const ditas = ['Ninguém avisou sobre o perigo naquela manhã de sábado.', 'As crianças foram para a escola no dia seguinte.', 'Muitas famílias passearam nas ruas como em qualquer outro dia.'];
      const p = L.dividirPalavras(ouvir(`${ditas[0]} ${ditas[2]}`), ditas);
      const saiu = p.notas.map((n, k) => L.saiuNaLeitura(n, ditas[k]));
      const semWhisper = await L.lerDeUmaVez({ ditos: ditas, escritos: ditas, opcoes: {}, para: 'pt', pasta: '.' }, { ffmpeg: 'x', whisper: null, estudio: {} });
      const dub = ler('src/dublagem/index.js');
      const nar = ler('src/video/narrar.js');
      return [
        saiu.join() === 'true,false,true' || JSON.stringify(p),
        semWhisper === null || 'sem o Whisper, vai frase a frase',
        [dub, nar].every((x) => /await lerDeUmaVez\(/.test(x) && /NIVEL_DA_VOZ/.test(x)) || 'as duas pela mesma leitura, no nível do Estúdio',
        /const opcoes = \{ \.\.\.voz, legenda: false, /.test(nar) && /para !== 'pt' && IDIOMA_DO_ESTUDIO/.test(dub) || 'as mesmas opções do Estúdio: outra margem ou idioma sorteia outra voz',
        !/margem: 0\.05/.test(dub + nar) || 'a margem própria mudava a voz',
      ];
    },
  },
  {
    nome: 'Uma voz só para o texto inteiro (13/12, Davi: "a depender de como ele é formatado eu tenho várias vozes diferentes narrando cada trecho"): títulos, listas, linhas em branco e separadores não trocam a voz; todos os blocos imitam a voz fixa; no Estúdio, um parágrafo por vez',
    tipo: 'unidade',
    async executar() {
      const os = require('os');
      const L = require('../../src/dublagem/leitura');
      const f = L.frasesDoTexto('# Título sem ponto\n\nOlá. O Dr. Silva chegou — tarde. Choveu.\n---\n- item um\n1. Primeiro passo\nEsta linha foi quebrada\nno meio da frase.\n\n***\n| a | b |\n🎉\nCAPÍTULO 1 — A CIDADE');
      const texto = Array.from({ length: 60 }, (_, i) => `Este é o parágrafo de número ${i}, com uma frase.${i % 3 ? '' : ' E mais uma, curta.'}`).join('\n\n');
      const frases = L.frasesDoTexto(texto);
      const blocos = L.emBlocos(frases);
      const tam = blocos.map((b) => b.reduce((n, i) => n + frases[i].texto.length + 1, 0));
      const titulo = L.emBlocos(L.frasesDoTexto(`Título\n\n${'Uma frase comum de teste aqui. '.repeat(12)}`))[0];
      // um modelo de mentira: guarda os pedidos e devolve meio segundo de som por texto
      const ff = [path.join(process.env.APPDATA || '', 'augpt/componentes/ffmpeg/ffmpeg.exe')].find((x) => fs.existsSync(x));
      const pedidos = [];
      if (ff) {
        const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-umavoz-'));
        const falar = async (o, textos) => {
          const tmp = fs.mkdtempSync(path.join(pasta, 'tmp-'));
          pedidos.push({ continua: Boolean(o.continuaDe), ritmo: o.velocidadeDoModelo, n: textos.length });
          const partes = [];
          for (const [k] of textos.entries()) {
            const arquivo = path.join(tmp, `${k}.wav`);
            await L.gravarWav(ff, Int16Array.from({ length: 12000 }, (_, i) => 6000 * Math.sin(i / 9)), 24000, arquivo);
            partes.push({ arquivo, segundos: 0.5 });
          }
          return { tmp, taxa: 24000, partes };
        };
        const entrada = frases.map((x) => ({ dito: x.texto, escrito: x.texto, fimDeParagrafo: x.fimDeParagrafo }));
        await L.lerRoteiro({ frases: entrada, opcoes: { modo: 'descrita', velocidadeDoModelo: 1.2, continuaDe: { audio: 'x', texto: 'y' } }, para: 'pt', pasta, porParagrafo: true }, { ffmpeg: ff, whisper: null, falar });
        await L.lerRoteiro({ frases: entrada, opcoes: { modo: 'clonar', velocidadeDoModelo: 1.2 }, para: 'pt', pasta }, { ffmpeg: ff, whisper: null, falar });
        fs.rmSync(pasta, { recursive: true, force: true });
      }
      const py = ler('src/estudio-de-voz/servidor.py');
      return [
        f.map((x) => x.texto).join('|') === 'Título sem ponto|Olá. O Dr. Silva chegou — tarde.|Choveu.|item um|Primeiro passo|Esta linha foi quebrada no meio da frase.|CAPÍTULO 1 — A CIDADE' || f.map((x) => x.texto).join('|'),
        (blocos.flat().length === frases.length && blocos.length < 12 && tam.every((n) => n <= 410 && n > 60)) || tam.join(),
        titulo.length > 5 || 'o 1º bloco não pode ser só o título: ele dá a voz aos outros',
        L.semGritar('CAPÍTULO 2 — O REATOR RBMK-1000') === 'Capítulo 2 — o reator RBMK-1000' && L.semGritar('A NASA e a ONU') === 'A NASA e a ONU' || L.semGritar('CAPÍTULO 2 — O REATOR RBMK-1000'),
        !ff || (JSON.stringify(pedidos) === JSON.stringify([{ continua: true, ritmo: 1.2, n: 60 }, { continua: false, ritmo: 1.2, n: blocos.length }])) || JSON.stringify(pedidos),
        /if modo == 'clonar' or ref\.get\('audio'\):/.test(py) && /modo == 'descrita' and \(o\.get\('referencia'\) or \{\}\)\.get\('audio'\)/.test(py) || 'os dois motores imitam a voz fixa',
        /L\.lerRoteiro\(/.test(ler('src/estudio-de-voz/index.js')) && /whisper: whisperInstalado,/.test(ler('electron/main.js')) || 'o Estúdio lê pelo mesmo caminho e confere as frases',
      ];
    },
  },
];
