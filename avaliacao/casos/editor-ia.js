'use strict';

/**
 * Editor IA, fase 1 (11/12, Davi: "vários arquivos de vídeo, várias trilhas sonoras… o modelo principal pensar: como eu
 * deveria montar esse vídeo? Qual o tema dele?"): as medidas do ffmpeg, o projeto guardado e a proposta.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const e = require('../../src/video/editor-ia');

const ler = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

// o que o ffmpeg escreve (cortado de uma passada real no vídeo do FalleN, 11/12)
const LOG = `  Duration: 00:05:00.02, start: 0.000000, bitrate: 446 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 960x540 [SAR 1:1 DAR 16:9], 305 kb/s, 59.94 fps, 59.94 tbr
[Parsed_showinfo_2 @ 0] n:   0 pts:  858000 pts_time:14.3    duration:   1001
[Parsed_showinfo_2 @ 0] n:   1 pts: 1278000 pts_time:25.4    duration:   1001
[Parsed_showinfo_2 @ 0] n:   2 pts: 1290000 pts_time:25.6    duration:   1001
[Parsed_silencedetect_3 @ 0] silence_end: 26.2785 | silence_duration: 1.802729
[Parsed_ebur128_4 @ 0] t: 0.0999792  TARGET:-23 LUFS    M:-120.7 S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -inf dBFS  TPK: -inf dBFS
[Parsed_ebur128_4 @ 0] t: 5.0999792  TARGET:-23 LUFS    M: -30.1 S: -28.4     I: -31.0 LUFS       LRA:   4.6 LU
[Parsed_ebur128_4 @ 0] t: 5.1999792  TARGET:-23 LUFS    M: -30.1 S: -29.0     I: -31.0 LUFS       LRA:   4.6 LU
[Parsed_ebur128_4 @ 0] Summary:

  Integrated loudness:
    I:         -31.0 LUFS
    Threshold: -41.4 LUFS

  Loudness range:
    LRA:         4.7 LU

  True peak:
    Peak:       -9.0 dBFS`;

module.exports = [
  {
    nome: 'Editor IA: as medidas do ffmpeg (cenas juntas a menos de 0,5 s, silêncios, LUFS, pico, a curva a cada 5 s) e o resumo do projeto para o modelo, com tempo e sem passar do limite',
    tipo: 'unidade',
    executar() {
      const m = e.lerMedidas(LOG);
      const arquivos = [
        { nome: 'fallen.mp4', tipo: 'video', analise: { medidas: m, visto: '1. Resumo: entrevista com um jogador.', falas: [{ s: 112, texto: 'Meu irmão Marcelo foi crucial.' }] } },
        { nome: 'trilha.mp3', tipo: 'audio', analise: { medidas: { ...m, resolucao: null, fps: null, cenas: [] }, visto: null, falas: [] } },
        { nome: 'sem-qwen.mp4', tipo: 'video', analise: { medidas: m, visto: null, falas: Array.from({ length: 2000 }, (_, i) => ({ s: i, texto: 'fala longa de teste' })), semVisao: true } },
      ];
      const resumo = e.resumoDoProjeto(arquivos, { limite: 6000 });
      return [
        m.duracao === 300.02 && m.resolucao === '960x540' && Math.round(m.fps) === 60 || JSON.stringify(m),
        m.cenas.join() === '14.3,25.4' || m.cenas.join(),
        m.silencios.length === 1 && m.silencios[0].de === 24.5 && m.silencios[0].ate === 26.3 || JSON.stringify(m.silencios),
        m.lufs === -31 && m.pico === -9 || `${m.lufs} ${m.pico}`,
        m.curva.join() === '-70,-28' || m.curva.join(),
        e.tipoDe('a.MP4') === 'video' && e.tipoDe('b.mp3') === 'audio' && e.tipoDe('c.txt') === null || 'tipos',
        /Arquivo 1: "fallen\.mp4" \(vídeo, 05:00, 960x540, 60 fps\)/.test(resumo) || resumo.slice(0, 300),
        /\[01:52\] Meu irmão Marcelo/.test(resumo) && /Trocas de cena em \(s\): 14\.3 25\.4/.test(resumo) || 'tempos',
        /Arquivo 2: "trilha\.mp3" \(áudio, 05:00\)[\s\S]*Sem fala \(instrumental/.test(resumo) || 'a música',
        /o Qwen3-VL não está instalado/.test(resumo) && /\[…cortado\]/.test(resumo) && resumo.length < 6800 || `limite ${resumo.length}`,
        e.rotuloDaAnalise(arquivos[0]) === '05:00 · 960x540 · 2 cenas · 1 falas · -31 LUFS' || e.rotuloDaAnalise(arquivos[0]),
      ];
    },
  },
  {
    nome: 'Editor IA: o projeto guarda os arquivos (só vídeo e áudio, sem repetir), analisa só o que mudou, e um arquivo com erro não para os outros',
    tipo: 'unidade',
    async executar() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-editor-teste-'));
      try {
        const a = path.join(dir, 'a.mp4');
        const b = path.join(dir, 'b.mp3');
        fs.writeFileSync(a, 'x');
        fs.writeFileSync(b, 'y');
        const p = new e.ProjetoDoEditor(path.join(dir, 'projeto.json'));
        p.adicionar([a, b, a, path.join(dir, 'c.txt')]);
        const antes = p.pendentes().length;
        // sem ffmpeg de verdade: o primeiro dá erro e o segundo segue
        const vistos = [];
        await p.analisar({ ffmpeg: path.join(dir, 'nao-existe.exe'), emitir: (x) => x.fim && vistos.push(x.id) });
        const deNovo = new e.ProjetoDoEditor(path.join(dir, 'projeto.json'));
        return [
          p.dados.arquivos.length === 2 && antes === 2 || `arquivos ${p.dados.arquivos.length}`,
          vistos.length === 2 && deNovo.dados.arquivos.every((x) => x.erro) || JSON.stringify(deNovo.dados),
          p.remover(p.dados.arquivos[0].id).arquivos.length === 1 && p.limpar().arquivos.length === 0 || 'remover/limpar',
        ];
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    nome: 'Editor IA, fase 2: o código confere o plano do modelo — arquivo errado, áudio na trilha de vídeo e trecho fora saem; corte no meio da frase vai para a borda dela; áudio que passa do fim é aparado; dB limitado',
    tipo: 'unidade',
    executar() {
      const P = require('../../src/video/editor-plano');
      const med = (duracao, extra = {}) => ({ duracao, resolucao: '1920x1080', fps: 30, cenas: [], silencios: [], lufs: -20, pico: -3, curva: [], ...extra });
      const arquivos = [
        { id: 'v', nome: 'entrevista.mp4', tipo: 'video', caminho: 'C:/v.mp4', analise: { medidas: med(300), falas: [{ s: 10, ini: 10.2, fim: 14.8, texto: 'uma frase' }, { s: 20, ini: 20, fim: 40, texto: 'uma frase longa de verdade, '.repeat(9) }] } },
        { id: 'm', nome: 'musica.mp3', tipo: 'audio', caminho: 'C:/m.mp3', analise: { medidas: med(180, { resolucao: null }), falas: [] } },
        { id: 'mudo', nome: 'mudo.mp4', tipo: 'video', caminho: 'C:/mudo.mp4', analise: { medidas: med(30, { semAudio: true }), falas: [] } },
        { id: 'fx', nome: 'efeito.mp3', tipo: 'audio', caminho: 'C:/fx.mp3', analise: { medidas: med(60, { resolucao: null }), falas: [{ s: 10, ini: 10, fim: 15, texto: 'grito' }] } },
      ];
      const bruto = {
        resposta: 'ok', titulo: 'Teste',
        video: [
          { arquivo: 1, de: '00:12', ate: '00:30', volume_db: 0 }, // começo no meio da 1ª frase; fim no meio da longa (10 s até o fim → recua)
          { arquivo: 1, de: '01:00', ate: '00:50' }, // invertido
          { arquivo: 2, de: '0:00', ate: '0:10' }, // áudio na trilha de vídeo
          { arquivo: 7, de: '0', ate: '5' }, // não existe
          { arquivo: 3, de: '0', ate: '400', volume_db: 99 }, // passa do fim do arquivo; dB alto
        ],
        audio: [{ arquivo: 2, de: '00:00', ate: '02:00', entra_em: '00:05', volume_db: -100 }, { arquivo: 2, de: '0', ate: '10', entra_em: '10:00' }],
      };
      const p = P.conferirPlano(bruto, arquivos);
      const avisos = p.avisos.join(' | ');
      const volta = P.conferirPlano(P.planoParaOModelo(p, arquivos), arquivos);
      const msgs = P.mensagensDoPlano({ arquivos, plano: p, conversa: [{ papel: 'usuario', texto: 'faz um vídeo curto' }], pedido: 'música mais baixa' });
      const auto = P.mensagensDoPlano({ arquivos, pedido: '' });
      return [
        p.video.length === 2 || JSON.stringify(p.video),
        p.video[0].de === 10.15 && p.video[0].ate === 19.95 || JSON.stringify(p.video[0]),
        p.video[1].arquivo === 'mudo' && p.video[1].ate === 30 && p.video[1].db === 12 || JSON.stringify(p.video[1]),
        p.duracao === 39.8 || p.duracao,
        p.audio.length === 1 && p.audio[0].em === 5 && p.audio[0].db === -40 && p.audio[0].ate === 34.8 || JSON.stringify(p.audio),
        /só áudio/.test(avisos) && /arquivo 7/.test(avisos) && /inválido/.test(avisos) && /puxei para 00:10/.test(avisos) && /recuei para 00:19/.test(avisos) && /aparei/.test(avisos) && /depois do fim do vídeo/.test(avisos) || avisos,
        // o plano de volta ao modelo e conferido de novo fica igual (a edição à mão passa pelo mesmo caminho)
        JSON.stringify(volta.video) === JSON.stringify(p.video) && JSON.stringify(volta.audio) === JSON.stringify(p.audio) || JSON.stringify(volta),
        P.segundos('01:52.5') === 112.5 && P.segundos('1:00:00') === 3600 && P.segundos(7) === 7 && Number.isNaN(P.segundos('abc')) || 'segundos',
        /Plano atual/.test(msgs[1].content) && /música mais baixa/.test(msgs[1].content) && /Usuário: faz um vídeo curto/.test(msgs[1].content) && /Mude o plano atual só/.test(msgs[1].content) || 'pedido',
        /Modo automático/.test(auto[1].content) && !/Plano atual/.test(auto[1].content) || 'a IA cria',
        P.ESQUEMA.required.join() === 'resposta,titulo,formato,cor,video,audio' || 'esquema',
        // emendados continuam emendados; o que volta sobre o anterior começa no fim dele; voz sobre voz vira aviso
        (() => {
          const q = P.conferirPlano({ titulo: 't', video: [{ arquivo: 1, de: '00:00', ate: '00:30' }, { arquivo: 1, de: '00:30', ate: '01:00' }, { arquivo: 1, de: '00:50', ate: '01:30' }], audio: [{ arquivo: 4, tipo: 'efeito', de: '00:10', ate: '00:15', entra_em: '00:10', volume_db: 0 }] }, arquivos);
          return (q.video[1].de === q.video[0].ate && q.video[2].de === q.video[1].ate && /repetia o fim do anterior/.test(q.avisos.join()) && /fala por cima da fala do vídeo/.test(q.avisos.join())) || JSON.stringify(q);
        })(),
        /duas vozes importantes ao mesmo tempo/.test(auto[0].content) && /"musica" \(abaixa sozinha/.test(auto[0].content) && /20 a 40%/.test(auto[0].content) || 'regras do editor',
        [['Deixa o vídeo com no máximo 1 minuto', 60], ['quero 30 segundos', 30], ['um vídeo de 1min30', 90], ['um minuto e meio', 90], ['3 minutos', 180], ['make it 2 minutes', 120], ['música mais baixa', null], ['Faz um Short vertical da minha gameplay', 60], ['um reels de 30 segundos', 30]].every(([t, s]) => P.duracaoPedida(t) === s) || 'duração pedida',
      ];
    },
  },
  {
    nome: 'Editor IA, fase 3: a exportação — formato e qualidade, recorte vertical na pessoa, mudo ganha silêncio, corte e transições (xfade), cor, música abaixando sob a fala, vídeo abaixando sob a narração, -14 LUFS, NVENC com reserva',
    tipo: 'unidade',
    executar() {
      const P = require('../../src/video/editor-plano');
      const arquivos = {
        v: { caminho: 'C:/v.mp4', analise: { medidas: { resolucao: '1920x1080' }, falas: [{ s: 12, texto: 'oi', ini: 12, fim: 14 }] } },
        mudo: { caminho: 'C:/mudo.mp4', analise: { medidas: { resolucao: '1080x1920', semAudio: true } } },
        m: { caminho: 'C:/m.mp3', analise: { medidas: {} } },
        n: { caminho: 'C:/n.mp3', analise: { medidas: {}, falas: [{ s: 0, texto: 'era uma vez', ini: 0, fim: 3 }] } },
      };
      const porId = (id) => arquivos[id];
      const video = [{ arquivo: 'v', de: 10, ate: 20, db: 0, transicao: 'corte', enquadrar: 80 }, { arquivo: 'mudo', de: 0, ate: 20, db: 0, transicao: 'dissolver', enquadrar: 50 }];
      const audio = [{ arquivo: 'm', tipo: 'musica', de: 5, ate: 25, em: 2.5, db: -8 }, { arquivo: 'n', tipo: 'narracao', de: 0, ate: 5, em: 20, db: 0 }];
      const vertical = { titulo: 't', formato: '9:16', qualidade: '1080p', cor: 'cinema', duracao: 29.5, video, audio };
      const args = P.argumentosDaExportacao(vertical, porId, { saida: 'C:/saida.mp4' });
      const fc = args[args.indexOf('-filter_complex') + 1];
      const deitado = P.argumentosDaExportacao({ ...vertical, formato: '16:9', qualidade: '720p', cor: 'natural', video: video.map((t) => ({ ...t, transicao: 'corte' })), audio: [] }, porId, { saida: 'C:/s.mp4', codificador: 'libx264' });
      const fc2 = deitado[deitado.indexOf('-filter_complex') + 1];
      const falas = P.intervalosDeFala(vertical, porId);
      const plano0 = ler('src/video/editor-plano.js');
      return [
        args.join(' ').includes('-ss 10 -t 10 -i C:/v.mp4') && args.join(' ').includes('-ss 5 -t 20 -i C:/m.mp3') || args.join(' '),
        JSON.stringify(P.tamanhoDaSaida(vertical)) === '{"w":1080,"h":1920}' && JSON.stringify(P.tamanhoDaSaida({ formato: '1:1', qualidade: '720p' })) === '{"w":720,"h":720}' || 'tamanhos',
        // 1920x1080 → 9:16: janela de 608 px em volta de 80% (1536 - 304 = 1232)
        /\[0:v\]crop=608:1080:1232:0,scale=1080:1920/.test(fc) || fc.slice(0, 300),
        // 9:16 num 16:9: a imagem no centro sobre ela mesma desfocada
        /boxblur/.test(fc2) && /overlay=\(W-w\)\/2/.test(fc2) && /scale=1280:720/.test(fc2) || 'vertical num 16:9',
        /anullsrc=r=48000:cl=stereo/.test(args.join(' ')) || 'o mudo ganha silêncio',
        /xfade=transition=fade:duration=0.25:offset=9.75/.test(fc) && /acrossfade=d=0.25/.test(fc) && /concat=n=2:v=1:a=1/.test(fc2) && !/xfade/.test(fc2) || 'transições',
        /eq=contrast=1.12/.test(fc) && !/eq=contrast/.test(fc2) || 'cor',
        JSON.stringify(falas.video) === '[[2,4]]' && JSON.stringify(falas.narracao) === '[[20,23]]' || JSON.stringify(falas),
        /\[mus\]|\[x0\]\[chaveM\]sidechaincompress/.test(fc) && /\[A1\]\[chaveN\]sidechaincompress/.test(fc) && /between\(t\\,2\\,4\)/.test(fc) || fc,
        /loudnorm=I=-14/.test(fc) && /amix=inputs=3:duration=first:normalize=0/.test(fc) || 'mistura final',
        P.duracaoDoVideo(video) === 29.75 && JSON.stringify(P.iniciosNoFinal(video)) === '[0,9.75]' || 'duração com a transição',
        args.includes('h264_nvenc') && deitado.includes('libx264') || 'codificador',
        /catch \(err\) \{\s*if \(signal\?\.aborted\) throw err;[\s\S]{0,120}await rodar\('libx264'\)/.test(plano0) || 'reserva no processador',
      ];
    },
  },
  {
    nome: 'Editor IA, fase 3: o plano — formato, cor e transição conferidos; transição em trecho curto ou emendado vira corte; enquadramento pela posição da pessoa (o manual fica); a caixa do Qwen3-VL vira posição',
    tipo: 'unidade',
    executar() {
      const P = require('../../src/video/editor-plano');
      const { centroDaCaixa } = require('../../src/video/ver-video');
      const arquivos = [{ id: 'a', nome: 'a.mp4', tipo: 'video', caminho: 'C:/a.mp4', analise: { medidas: { duracao: 60, resolucao: '1920x1080' }, falas: [], posicoes: { passo: 10, lista: [20, 20, 80, 80, 80, 50] } } }];
      const bruto = { titulo: 'x', formato: '9:16', cor: 'cinema', video: [{ arquivo: 1, de: '00:00', ate: '00:15', transicao: 'dissolver' }, { arquivo: 1, de: '00:15', ate: '00:20', transicao: 'dissolver' }, { arquivo: 1, de: '00:25', ate: '00:50', transicao: 'escurecer' }, { arquivo: 1, de: '00:52', ate: '00:53', transicao: 'dissolver' }], audio: [] };
      const p = P.conferirPlano(bruto, arquivos);
      const ruim = P.conferirPlano({ ...bruto, formato: '4:3', cor: 'roxo', qualidade: '8k' }, arquivos);
      const ida = P.conferirPlano(P.planoParaOModelo({ ...p, video: p.video.map((t, i) => (i === 2 ? { ...t, enquadrar: 33, enquadrarManual: true } : t)) }, arquivos, { comEnquadrar: true }), arquivos);
      return [
        p.formato === '9:16' && p.cor === 'cinema' && p.qualidade === '1080p' || JSON.stringify(p).slice(0, 200),
        ruim.formato === '16:9' && ruim.cor === 'natural' && ruim.qualidade === '1080p' || 'valores inválidos voltam ao padrão',
        p.video.map((t) => t.transicao).join() === 'corte,corte,escurecer,corte' || p.video.map((t) => t.transicao).join(),
        p.video[0].enquadrar === 20 && p.video[2].enquadrar === 80 || p.video.map((t) => t.enquadrar).join(),
        ida.video[2].enquadrar === 33 && ida.video[0].enquadrar === 20 && !('enquadrar' in P.planoParaOModelo(p, arquivos).video[0]) || 'o manual fica, o automático não volta ao modelo',
        (() => {
          const q = P.conferirPlano({ titulo: 'x', video: [{ arquivo: 1, de: '00:00', ate: '00:10' }], audio: [{ arquivo: 1, tipo: 'narracao', de: '00:00', ate: '00:10', entra_em: '00:00' }, { arquivo: 1, tipo: 'narracao', de: '00:20', ate: '00:30', entra_em: '00:00' }] }, arquivos);
          return (q.audio.length === 0 && q.avisos.filter((x) => /já vai junto com a imagem/.test(x)).length === 1) || JSON.stringify(q);
        })(),
        centroDaCaixa('```json [{"bbox_2d": [592, 149, 998, 907]}]```') === 80 && centroDaCaixa('sem pessoa') === null || 'caixa',
      ];
    },
  },
  {
    nome: 'Editor IA, fase 4: a dublagem — o dublado entra no projeto herdando a análise do original (cenas, o que o Qwen3-VL viu, onde está a pessoa), com as falas traduzidas e o volume novo; o resumo avisa; o app usa a dublagem do Studio',
    tipo: 'unidade',
    executar() {
      const fs = require('fs');
      const os = require('os');
      const path = require('path');
      const { ProjetoDoEditor, resumoDoProjeto } = require('../../src/video/editor-ia');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-dub-'));
      try {
        const orig = path.join(dir, 'v.mp4');
        const dub = path.join(dir, 'v.dublado.en.mp4');
        fs.writeFileSync(orig, 'x');
        fs.writeFileSync(dub, 'yy');
        const p = new ProjetoDoEditor(path.join(dir, 'p.json'));
        p.adicionar([orig]);
        const o = p.dados.arquivos[0];
        o.analise = { versao: 2, marca: '1:1', medidas: { duracao: 30, resolucao: '1920x1080', cenas: [5, 10], silencios: [], lufs: -30, pico: -3, curva: [-30] }, visto: 'um homem fala', falas: [{ s: 1, texto: 'oi', ini: 1, fim: 2 }], posicoes: { passo: 2, lista: [40] } };
        p.adicionarDublagem(o.id, dub, { falas: [{ s: 1, texto: 'hi', ini: 1, fim: 2 }], medidas: { lufs: -16, cenas: [] }, idioma: 'en' });
        const d = p.dados.arquivos[1];
        const resumo = resumoDoProjeto(p.dados.arquivos);
        const main = ler('electron/main.js');
        return [
          p.dados.arquivos.length === 2 && d.caminho === dub || JSON.stringify(p.dados.arquivos),
          d.analise.falas[0].texto === 'hi' && d.analise.visto === 'um homem fala' && d.analise.posicoes.lista[0] === 40 || 'herda a análise',
          d.analise.medidas.lufs === -16 && d.analise.medidas.cenas.join() === '5,10' || JSON.stringify(d.analise.medidas),
          p.pendentes().every((a) => a.caminho !== dub) || 'o dublado não pede análise de novo',
          /Versão dublada \(en\) de "v.mp4"/.test(resumo) || resumo.slice(0, 400),
          /ipcMain\.handle\('editor:dublar'[\s\S]{0,1600}require\('\.\.\/src\/dublagem'\)\.dublar[\s\S]{0,600}adicionarDublagem/.test(main) || 'editor:dublar',
          /dublar: \(opcoes\) => ipcRenderer\.invoke\('editor:dublar'/.test(ler('electron/preload.js')) && /api\.editor\.dublar\(/.test(ler('renderer/editor-ia.js')) || 'ligação',
        ];
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    nome: 'Editor IA, fase 5: à mão — o ajuste manual fica como está (sem puxar para as falas, sem colar no anterior por menos de 0,05 s); a forma de onda em picos de 0 a 1; arrastar e aparar ligados na linha do tempo',
    tipo: 'unidade',
    executar() {
      const P = require('../../src/video/editor-plano');
      const { picos } = require('../../src/video/editor-ia');
      const med = { duracao: 60, resolucao: '1920x1080', cenas: [], silencios: [], lufs: -20, pico: -3, curva: [] };
      const arquivos = [{ id: 'v', nome: 'v.mp4', tipo: 'video', caminho: 'C:/v.mp4', analise: { medidas: med, falas: [{ s: 10, ini: 10, fim: 14, texto: 'uma frase' }] } }];
      const bruto = { titulo: 't', video: [{ arquivo: 1, de: '00:00', ate: '00:12' }, { arquivo: 1, de: '00:12.3', ate: '00:20' }], audio: [] };
      const auto = P.conferirPlano(bruto, arquivos);
      const mao = P.conferirPlano(bruto, arquivos, { manual: true });
      const b = Buffer.alloc(800);
      b.writeInt16LE(16384, 10);
      b.writeInt16LE(-32768, 500);
      const tela = ler('renderer/editor-ia.js');
      return [
        auto.video[0].ate !== 12 || 'o automático encaixa na frase',
        mao.video[0].ate === 12 && mao.video[1].de === 12.3 && !mao.avisos.some((a) => /frase/.test(a)) || JSON.stringify(mao),
        /editor:salvarPlano[\s\S]{0,500}\{ manual: true \}/.test(ler('electron/main.js')) || 'salvar é manual',
        JSON.stringify(picos(b, 200)) === '[0.5,1]' || JSON.stringify(picos(b, 200)),
        /ipcMain\.handle\('editor:onda'/.test(ler('electron/main.js')) && /onda: \(id\) => ipcRenderer\.invoke\('editor:onda'/.test(ler('electron/preload.js')) || 'onda ligada',
        /function arrastavel\(/.test(tela) && /setPointerCapture/.test(tela) && /ed-borda esq/.test(tela) && /async function onda\(/.test(tela) || 'arrastar e aparar',
      ];
    },
  },
  {
    nome: 'Editor IA, 12/12: o nível padrão (cada arquivo a -20 LUFS antes do dB), os momentos de intensidade (conferidos, com rampa) e a prévia automática a cada mudança',
    tipo: 'unidade',
    executar() {
      const P = require('../../src/video/editor-plano');
      const med = (lufs, duracao = 120) => ({ duracao, resolucao: '1920x1080', cenas: [], silencios: [], lufs, pico: -1, curva: [] });
      const arquivos = [
        { id: 'v', nome: 'v.mp4', tipo: 'video', caminho: 'C:/v.mp4', analise: { medidas: med(-31), falas: [] } },
        { id: 'm', nome: 'm.mp3', tipo: 'audio', caminho: 'C:/m.mp3', analise: { medidas: { ...med(-8), resolucao: null }, falas: [] } },
      ];
      const p = P.conferirPlano({ titulo: 't', video: [{ arquivo: 1, de: '00:00', ate: '00:40' }], audio: [{ arquivo: 2, tipo: 'musica', de: '00:00', ate: '00:40', entra_em: '00:05', volume_db: -8, intensidade: [{ de: '00:10', ate: '00:14', volume_db: 2 }, { de: '00:12', ate: '00:20', volume_db: 0 }, { de: '00:02', ate: '00:04', volume_db: 3 }, { de: '00:30', ate: '00:30.5', volume_db: 3 }] }] }, arquivos);
      const porId = (id) => arquivos.find((a) => a.id === id);
      const args = P.argumentosDaExportacao(p, porId, { saida: 'C:/s.mp4' });
      const fc = args[args.indexOf('-filter_complex') + 1];
      const previa = P.argumentosDaExportacao(p, porId, { saida: 'C:/p.mp4', previa: true });
      const fcp = previa[previa.indexOf('-filter_complex') + 1];
      const volta = P.conferirPlano(P.planoParaOModelo(p, arquivos), arquivos, { manual: true });
      const main = ler('electron/main.js');
      return [
        P.ganhoDoNivel(arquivos[0]) === 11 && P.ganhoDoNivel(arquivos[1]) === -12 && P.ganhoDoNivel({ analise: { medidas: { lufs: -70 } } }) === 0 || 'ganho',
        /\[0:a\][^;]*volume=11dB/.test(fc) && /\[1:a\][^;]*volume=-20dB/.test(fc) || fc.slice(0, 600),
        JSON.stringify(p.audio[0].intensidade) === '[{"de":10,"ate":14,"db":2}]' || JSON.stringify(p.audio[0].intensidade),
        /volume=volume=1\+2\.16\*clip\(min\(\(t-10\)\/0\.5\\,\(14-t\)\/0\.5\)\\,0\\,1\):eval=frame/.test(fc) || fc,
        JSON.stringify(volta.audio[0].intensidade) === JSON.stringify(p.audio[0].intensidade) || 'ida e volta',
        /scale=640:360/.test(fcp) && previa.includes('p1') && /scale=1920:1080/.test(fc) || 'prévia em 360p',
        /function montarPrevia\(\)[\s\S]{0,400}previaAbort\?\.abort\(\)/.test(main) && /function trocarPlano\([\s\S]{0,900}montarPrevia\(\)/.test(main) || 'a prévia se refaz a cada mudança',
        /dados\.previa\.pronta/.test(ler('renderer/editor-ia.js')) && /type="range" min="-30" max="12"/.test(ler('renderer/editor-ia.js')) || 'tela',
        /volume_db 0 = o nível padrão/.test(P.mensagensDoPlano({ arquivos, pedido: '' })[0].content) && /"intensidade"/.test(P.mensagensDoPlano({ arquivos, pedido: '' })[0].content) || 'regras',
      ];
    },
  },
  {
    nome: 'Editor IA, 12/12 (rodada do Gemini): voz separada no ducking, faixa preta de um lado só sai (a de cinema fica no mesmo formato), enquadramento inteiro, picos de ação, velocidade por trecho, dissolver de 0,25 s, ritmo da música e cortes na batida',
    tipo: 'unidade',
    executar() {
      const P = require('../../src/video/editor-plano');
      const E = require('../../src/video/editor-ia');
      const med = (extra = {}) => ({ duracao: 60, resolucao: '1920x1080', cenas: [], silencios: [], lufs: -20, pico: -1, curva: [], ...extra });
      // a voz do Demucs entra no ducking
      const arqs = [
        { id: 'v', nome: 'v.mp4', tipo: 'video', caminho: 'C:/v.mp4', analise: { medidas: med(), falas: [], voz: [{ de: 2, ate: 4 }] } },
        { id: 'm', nome: 'm.mp3', tipo: 'audio', caminho: 'C:/m.mp3', analise: { medidas: med({ resolucao: null }), falas: [], ritmo: { bpm: 120, periodo: 0.5, primeira: 0.1, fortes: [] } } },
      ];
      const porId = (id) => arqs.find((a) => a.id === id);
      const falas = P.intervalosDeFala({ video: [{ arquivo: 'v', de: 0, ate: 10, db: 0 }], audio: [] }, porId);
      // a faixa preta
      const img = (res, rec, w, h, o) => P.imagemDoTrecho(0, { enquadrar: 50 }, { analise: { medidas: { resolucao: res, recorte: rec } } }, { w, h }, 'v0', o);
      // velocidade e batida
      const p = P.conferirPlano({ titulo: 't', video: [{ arquivo: 1, de: '00:00', ate: '00:10.15' }, { arquivo: 1, de: '00:20', ate: '00:30', velocidade: 2 }, { arquivo: 1, de: '00:40', ate: '00:42', velocidade: 7 }], audio: [{ arquivo: 2, tipo: 'musica', de: '00:00', ate: '00:40', entra_em: '00:00', volume_db: -8 }] }, arqs);
      const args = P.argumentosDaExportacao({ ...p, formato: '16:9' }, porId, { saida: 'C:/s.mp4' });
      const fc = args[args.indexOf('-filter_complex') + 1];
      const onda = [...Array(40).fill(0.05), 0.9, 0.8, ...Array(30).fill(0.05), 0.7, ...Array(20).fill(0.05)];
      const env = Array.from({ length: 1200 }, (_, i) => (i % 50 < 3 ? 0.9 : 0.1));
      const r = E.ritmoDaMusica(env, 100);
      return [
        JSON.stringify(falas.video) === '[[2,4]]' || JSON.stringify(falas),
        /crop=540:936:0:0,/.test(img('540x960', '540:936:0:0', 1080, 1920)) || 'barra de um lado só sai',
        !/crop=960:408/.test(img('960x540', '960:408:0:66', 1920, 1080)) && /crop=960:408:0:66/.test(img('960x540', '960:408:0:66', 1080, 1920)) || 'faixa de cinema',
        /boxblur/.test(img('1920x1080', null, 1080, 1920, { inteiro: true })) && !/boxblur/.test(img('1920x1080', null, 1080, 1920)) || 'inteiro',
        p.video[1].velocidade === 2 && !('velocidade' in p.video[2]) && p.video[0].ate === 10.1 || JSON.stringify(p.video),
        /p\.video\.length|encaixado/.test(p.avisos.join()) || p.avisos.join(' | '),
        /setpts=\(PTS-STARTPTS\)\/2/.test(fc) && /atempo=2,apad,atrim=0:5/.test(fc) || fc.slice(0, 900),
        (() => {
          const q = P.conferirPlano({ titulo: 't', video: [{ arquivo: 1, de: '00:00', ate: '00:20' }, { arquivo: 1, de: '00:30', ate: '00:30.6' }], audio: [{ arquivo: 2, tipo: 'musica', de: '00:00', ate: '00:20', entra_em: '00:00', volume_db: -8, intensidade: [{ de: '00:00', ate: '00:10', volume_db: -8 }, { de: '00:15', ate: '00:18', volume_db: 2 }] }, { arquivo: 2, tipo: 'musica', de: '00:30', ate: '00:35', entra_em: '00:15', volume_db: -8 }] }, arqs);
          return (q.video.length === 1 && q.audio.length === 1 && q.audio[0].intensidade.length === 1 && /por cima dela mesma/.test(q.avisos.join()) && /curto demais/.test(q.avisos.join())) || JSON.stringify(q);
        })(),
        (() => {
          // 10 quadros 10x20: imagem clara, as 4 últimas linhas pretas com uma "marca d'água" clara em 3 colunas
          const w = 10; const h = 20; const n = 10;
          const buf = Buffer.alloc(w * h * n, 200);
          for (let q = 0; q < n; q += 1) for (let y = 16; y < 20; y += 1) for (let x = 0; x < w; x += 1) buf[q * w * h + y * w + x] = x >= 6 && x < 9 && y === 18 ? 230 : 5;
          const r = E.faixasEscuras(buf, w, h, n, 540, 960);
          const fonte = ler('src/video/editor-ia.js');
          return (r === '540:768:0:0' && /medidas\.recorte = await bordasPretas\(ffmpeg, a\.caminho, \{ signal, resolucao: medidas\.resolucao/.test(fonte) && /bordasPretas\(ffmpeg, a\.caminho, \{ signal, resolucao: a\.analise\.medidas\.resolucao/.test(fonte)) || r;
        })(),
        P.durNoFinal({ de: 20, ate: 30, velocidade: 2 }) === 5 && P.durTransicao({ transicao: 'dissolver' }) === 0.25 || 'durações',
        JSON.stringify(E.picosDeAcao(onda, 20)) === '[{"de":2,"ate":2.1},{"de":3.6,"ate":3.6}]' || JSON.stringify(E.picosDeAcao(onda, 20)),
        r && Math.abs(r.bpm - 120) < 1 && r.primeira < 0.05 || JSON.stringify(r),
        JSON.stringify(E.batidas({ periodo: 0.5, primeira: 0.1 }, 1, 2.2)) === '[1.1,1.6,2.1]' || JSON.stringify(E.batidas({ periodo: 0.5, primeira: 0.1 }, 1, 2.2)),
        /Picos de som/.test(E.resumoDoProjeto([{ ...arqs[0], analise: { ...arqs[0].analise, acao: [{ de: 1, ate: 1 }] } }])) && /Ritmo: ~120 BPM/.test(E.resumoDoProjeto([arqs[1]])) || 'resumo',
      ];
    },
  },
  {
    nome: 'Editor IA no app: a mídia com a biblioteca, o player grande, a linha do tempo com as ferramentas e a conversa no cartão IA; "A IA cria" e o pedido; o principal volta depois da análise',
    tipo: 'unidade',
    executar() {
      const html = ler('renderer/index.html');
      const main = ler('electron/main.js');
      const tela = ler('renderer/editor-ia.js');
      const tela0 = html.slice(html.indexOf('id="viewEditorIA"'), html.indexOf('id="viewEstudio"'));
      return [
        /data-abrir="editor"[\s\S]{0,600}Editor IA/.test(html) && /<script src="editor-ia\.js"><\/script>/.test(html) || 'página',
        /class="editor-midia"[\s\S]*id="edDivisorMidia"[\s\S]*class="editor-previa"[\s\S]*id="edDivisorLinha"[\s\S]*class="editor-linha"[\s\S]*id="edIaAbrir"[\s\S]*id="edIaPainel"[^>]*hidden/.test(tela0) || 'as áreas da tela',
        // todo id que o script usa existe na página
        [...new Set([...tela.matchAll(/\$\('(ed\w+|view\w+)'\)/g)].map((m) => m[1]))].filter((id) => !html.includes(`id="${id}"`) && !['edRegua', 'edAgulha', 'edInTexto'].includes(id)).join(', ') || true,
        /editor: \{ view: 'viewEditorIA', aba: 'navStudio' \}/.test(ler('renderer/app-abas.js')) || 'aba',
        /liberar: liberarPlacaParaOVideo/.test(main) && /api\.agent\.aquecer\(\{ forcar: true \}\)/.test(tela) || 'troca de modelos',
        /\$\('edAuto'\)\.addEventListener\('click', \(\) => pedir\(''\)\)/.test(tela) && /editor:planejar/.test(main) && /A\.ESQUEMA_ACOES/.test(main) || 'os dois modos',
        /ipcMain\.handle\('editor:salvarPlano'[\s\S]{0,300}conferirPlano\(P\.planoParaOModelo/.test(main) || 'a edição à mão é conferida',
        // analisar propõe; quem monta é só "A IA cria" (ou um pedido de corte)
        !/editor\.planejar\(/.test(tela.slice(tela.indexOf("$('edAnalisar').addEventListener"), tela.indexOf('async function pedir('))) && /api\.editor\.propor\(\)/.test(tela) || 'analisar não edita',
        /editor:previa[\s\S]{0,200}editor\(\)\.dados\.arquivos\.find/.test(main) || 'a prévia só do projeto',
      ];
    },
  },
  {
    nome: 'Editor IA, ações (12/12): não corta sem pedido; cortar fecha o espaço e leva os textos; tirar o som só do pedido; "tira a música" não cala o vídeo; um intervalo só muda o meio; a duração pedida é respeitada; a ordem dos fatos',
    tipo: 'unidade',
    executar() {
      const A = require('../../src/video/editor-acoes');
      const P = require('../../src/video/editor-plano');
      const med = { duracao: 60, resolucao: '1920x1080', cenas: [], silencios: [], lufs: -20, pico: -3, curva: [] };
      const arquivos = [
        { id: 'v', nome: 'v.mp4', tipo: 'video', caminho: 'C:/v.mp4', analise: { medidas: med, falas: [], acao: [{ de: 50, ate: 55 }] } },
        { id: 'm', nome: 'm.mp3', tipo: 'audio', caminho: 'C:/m.mp3', analise: { medidas: { ...med, resolucao: null }, falas: [] } },
      ];
      const base = A.aplicarAcoes(A.montagemInicial(arquivos), [{ acao: 'adicionar_audio', arquivo: 2 }, { acao: 'texto', texto: 'Fim', de: 50, ate: 55 }], arquivos).plano;
      const com = (pedido, ...acoes) => A.aplicarAcoes(base, acoes, arquivos, { pedido });
      const ver = (r) => r.plano.video.map((t) => `${t.de}-${t.ate}${t.mudo ? 'm' : ''}`).join(' ');
      const semPedir = com('deixa a música mais baixa', { acao: 'cortar', de: '00:10', ate: '00:20', tempo: 'final' }, { acao: 'volume', trecho: 'A1', volume_db: -14 });
      const corte = com('corta de 10 a 20', { acao: 'cortar', de: '00:10', ate: '00:20', tempo: 'final' });
      const mudo = com('tira o som do vídeo', { acao: 'tirar_som', trecho: 'videos' });
      const musica = com('tira a música', { acao: 'tirar_som', trecho: 'todos' });
      const meio = com('tira o som de 30 a 40', { acao: 'tirar_som', trecho: '00:30-00:40' });
      const repetida = com('põe legenda', { acao: 'adicionar_audio', arquivo: 2 });
      const curto = A.caberEm(base, 20, arquivos);
      const foraDeOrdem = { titulo: 't', video: [{ arquivo: 1, de: '00:40', ate: '00:50' }, { arquivo: 1, de: '00:05', ate: '00:15' }], audio: [] };
      return [
        ver(semPedir) === '0-60' && semPedir.plano.audio[0].db === -14 && semPedir.avisos.some((a) => /não fala em cortar/.test(a)) || 'cortou sem pedir',
        ver(corte) === '0-10 20-60' && corte.plano.textos[0].de === 40 || `${ver(corte)} ${JSON.stringify(corte.plano.textos)}`,
        ver(mudo) === '0-60m' && mudo.plano.audio.length === 1 || 'som do vídeo',
        ver(musica) === '0-60' && !musica.plano.audio.length || 'a música',
        ver(meio) === '0-30 30-40m 40-60' || ver(meio),
        repetida.plano.audio.length === 1 || 'música repetida',
        Math.abs(curto.duracao - 20) < 0.1 && curto.video[0].de <= 50 && curto.video[0].ate >= 55 || JSON.stringify(curto.video),
        P.conferirPlano(foraDeOrdem, arquivos).video.map((t) => Math.round(t.de)).join() === '5,40' || 'a ordem dos fatos',
        ver(com('corta o que não presta', { acao: 'cortar', de: 0, ate: 55, tempo: 'final' })) === '0-60' && ver(com('deixa só o final', { acao: 'cortar', de: 0, ate: 55, tempo: 'final' })) === '55-60' || 'o corte de quase tudo',
        com('põe a música e sobe nos tiros', { acao: 'tirar', trecho: 'A1' }).plano.audio.length === 0 || 'tirar a trilha',
        A.aplicarAcoes(A.montagemInicial(arquivos), [{ acao: 'intensidade', trecho: 'A1', de: 10, ate: 14, volume_db: 0 }, { acao: 'adicionar_audio', arquivo: 2 }], arquivos, { pedido: 'música subindo no tiro' }).plano.audio[0].intensidade.length === 1 || 'a intensidade da música nova',
        ver(com('corta os momentos parados', { acao: 'cortar', de: 40, ate: 52, tempo: 'final' })) === '48.5-56' || ver(com('corta os momentos parados', { acao: 'cortar', de: 40, ate: 52 })),
        com('música subindo nos tiros, e legendas nas falas', { acao: 'ajuste', valor: 'cinema' }).avisos.some((x) => /não achei falas/.test(x)) || 'a legenda pedida',
        // uma "frase" de 14 s do Whisper não estica o corte, e o trecho puxado não repete o anterior
        (() => {
          const longas = [{ ...arquivos[0], analise: { medidas: med, falas: [{ ini: 0, fim: 13.8, texto: 'oi oi oi oi' }, { ini: 13.8, fim: 27.6, texto: 'o cara ali' }, { ini: 27.6, fim: 42, texto: 'que loucura' }] } }];
          const v = P.conferirPlano({ titulo: 't', video: [{ arquivo: 1, de: 2, ate: 8 }, { arquivo: 1, de: 12.5, ate: 20 }, { arquivo: 1, de: 18, ate: 25 }], audio: [] }, longas).video;
          return v.every((t, i) => !i || t.de >= v[i - 1].ate) && v[0].de < 2.1 && v[0].ate <= 8.1 || JSON.stringify(v);
        })(),
        ['tira o áudio do vídeo', 'deixa a música mais baixa', 'coloca um título'].every((x) => !A.pedeCorte(x)) && ['corta de 0:10 a 0:20', 'faz um Short de 30 segundos', 'tira a parte do tchau'].every((x) => A.pedeCorte(x)) || 'pedeCorte',
      ];
    },
  },
  {
    nome: 'Editor IA, biblioteca e exportação (12/12): todo efeito, transição e estilo entra no filtro; o texto é escapado; emoji sai com aviso; H.265, 60 fps e MP3',
    tipo: 'unidade',
    executar() {
      const P = require('../../src/video/editor-plano');
      const F = require('../../src/video/editor-efeitos');
      const med = { duracao: 60, resolucao: '1920x1080', cenas: [], silencios: [], lufs: -20, pico: -3, curva: [] };
      const arquivos = [{ id: 'v', nome: 'v.mp4', tipo: 'video', caminho: 'C:/v.mp4', analise: { medidas: med, falas: [] } }];
      const plano = (extra = {}, trecho = {}) => P.conferirPlano({ titulo: 't', video: [{ arquivo: 1, de: 0, ate: 10 }, { arquivo: 1, de: 20, ate: 30, ...trecho }], audio: [], ...extra }, arquivos, { manual: true });
      const args = (p) => P.argumentosDaExportacao(p, () => arquivos[0], { saida: 'C:/s.mp4' });
      const filtro = (p) => { const a = args(p); return a[a.indexOf('-filter_complex') + 1]; };
      const puro = filtro(plano());
      const emoji = plano({ textos: [{ texto: "100% d'ele 😀", de: 1, ate: 3, estilo: 'titulo' }] });
      const fim = args(plano({ fps: 60, codec: 'hevc' })).join(' ');
      return [
        Object.keys(F.EFEITOS).filter((id) => filtro(plano({}, { efeitos: [id] })) === puro).join() || true,
        Object.keys(F.TRANSICOES).filter((id) => id !== 'corte' && filtro(plano({}, { transicao: id })) === puro).join() || true,
        emoji.textos[0].texto === "100% d'ele" && emoji.avisos.some((a) => /emoji/.test(a)) && /drawtext/.test(filtro(emoji)) || JSON.stringify(emoji.textos),
        /hevc/.test(fim) && /60/.test(fim) || fim.slice(-300),
        /libmp3lame/.test(args(plano({ saida: 'audio' })).join(' ')) || 'mp3',
      ];
    },
  },
];
