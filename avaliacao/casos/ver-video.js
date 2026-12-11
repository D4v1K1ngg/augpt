'use strict';

/**
 * Ver vídeo (11/12, Davi: "adicione o recurso de ver vídeos ao chat do AuGPT"): o Qwen3-VL vê os quadros com o tempo,
 * o Whisper dá as falas com o tempo, e o modelo principal responde pelo relatório. Sem o Qwen3-VL, um aviso.
 */

const fs = require('fs');
const path = require('path');
const vv = require('../../src/video/ver-video');
const midia = require('../../src/agent/audio-no-chat');
const rotas = require('../../src/agent/rotas-do-codigo');

const ler = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

module.exports = [
  {
    nome: 'ver vídeo: quadros com o tempo e as falas de cada trecho; o relatório vira um pedido que a rota do vídeo pega (e a do áudio não)',
    tipo: 'unidade',
    async executar() {
      const falas = vv.lerSrt('1\n00:00:00,000 --> 00:00:06,840\n O jogador mais famoso\n\n2\n00:00:12,960 --> 00:00:15,520\n mas no Brasil todos vieram sob o Fallen.\n\n3\n00:01:05,000 --> 00:01:07,000\n Fim.\n');
      const pedido = vv.pedidoDoRelatorio({ quadros: ['AAA', 'BBB', 'CCC'], falas, passo: 6, segundos: 70 });
      const textos = pedido.filter((p) => p.type === 'text').map((p) => p.text);
      const bloco = vv.textoParaOModelo('fallen.mp4', { relatorio: '1. Resumo: entrevista.', falas, segundos: 300 });
      const objetivo = `onde ele fala do Fallen?${bloco}`;
      const p = midia.pedidoDeVideo(objetivo);
      let escrito = null;
      const r = await midia.responderVideo({ pedido: p, deps: { escrever: async (msgs) => { escrito = msgs; return 'Em 00:12 ele cita o Fallen.'; }, emit: () => {} }, config: {} });
      const semModelo = await midia.responderVideo({ pedido: p, deps: { escrever: async () => '', emit: () => {} }, config: {} });
      return [
        falas.length === 3 && falas[1].s === 12 && falas[2].s === 65 || JSON.stringify(falas),
        vv.passoDosQuadros(52) === 2 && vv.passoDosQuadros(300) === 5 && vv.passoDosQuadros(3600) === 60 || 'passo',
        textos[1] === '[00:00] Fala: "O jogador mais famoso"' || textos[1],
        textos[2] === '[00:06] (sem fala)' || textos[2],
        // o último quadro leva as falas que sobram (depois do último quadro)
        textos[3] === '[00:12] Fala: "mas no Brasil todos vieram sob o Fallen." "Fim."' || textos[3],
        pedido.filter((x) => x.type === 'image_url').length === 3 || 'imagens',
        /não atribua a fala/.test(textos.at(-1)) || 'sem atribuir falas',
        /\[00:12\] mas no Brasil/.test(bloco) || bloco,
        p && p.videos.length === 1 && p.videos[0].duracao === '05:00' && p.pergunta === 'onde ele fala do Fallen?' || JSON.stringify(p),
        midia.pedidoDeAudio(objetivo) === null || 'o áudio pegou o vídeo',
        midia.pedidoDeVideo(`Descreva este vídeo.${bloco}`).pergunta === '' || 'sem pergunta = descrever',
        midia.pedidoDeVideo('oi, tudo bem?') === null || 'sem vídeo',
        rotas.ROTAS?.[0]?.id === 'video_visto' || 'a rota do vídeo é a primeira',
        r.modo === 'video' && r.texto === 'Em 00:12 ele cita o Fallen.' && /Relatório:\n1\. Resumo/.test(escrito?.[1]?.content) && /Cite o tempo/.test(escrito?.[0]?.content) || JSON.stringify(r),
        /1\. Resumo: entrevista/.test(semModelo.texto) || 'sem o modelo, o relatório',
      ];
    },
  },
  {
    nome: 'ver vídeo no app: aviso sem o Qwen3-VL, o modelo principal sai da placa e volta depois, componente com SHA-256',
    tipo: 'unidade',
    executar() {
      const main = ler('electron/main.js');
      const app = ler('renderer/app.js');
      const html = ler('renderer/index.html');
      return [
        vv.ARQUIVOS.every((a) => /^[0-9a-f]{64}$/.test(a.sha256) && a.bytes > 1e9) || 'sha',
        /naoInstalado/.test(main) && /instale o Qwen3-VL 8B em Ajustes → Componentes/.test(app) || 'aviso',
        /async function liberarPlacaParaOVideo\(\) \{[\s\S]{0,300}size_vram > 0[\s\S]{0,300}unloadModel/.test(main) && /liberar: liberarPlacaParaOVideo/.test(main) || 'libera a placa',
        /api\.agent\.aquecer\(\{ forcar: true \}\)/.test(app) || 'o principal volta',
        /videosAnexados\.set\(videoId, origem\)/.test(main) && !/video:analisar[\s\S]{0,200}caminho/.test(main) || 'a tela só conhece o id',
        /if \(modo === 'chat' && !arquivo\.ehTexto && !arquivo\.audio && !arquivo\.video\)/.test(app) || 'a Conversa aceita vídeo',
        /id="btnCompVideoInstalar"/.test(html) || 'componente',
        // o servidor do Qwen3-VL sempre fecha, mesmo com erro
        /finally \{\s*if \(servidor && servidor\.exitCode === null\) servidor\.kill\(\);/.test(ler('src/video/ver-video.js')) || 'fecha',
      ];
    },
  },
];
