'use strict';

/**
 * A voz do AuGPT (27/10, Kokoro no processador): o que se fala da resposta, as frases, o .tgz do motor
 * (só o binário do sistema) e a ligação no app. O modelo de verdade é medido fora da bancada (não vem nela).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { textoParaFalar, frasesParaFalar, trechosParaFalar, extrairTgz, ARQUIVOS, MOTOR, Voz } = require('../../src/fala/voz');

const raiz = path.join(__dirname, '../..');
const ler = (f) => fs.readFileSync(path.join(raiz, f), 'utf8');

/** Um .tgz mínimo no formato do npm (ustar), para o extrator. */
function tgz(entradas) {
  const blocos = [];
  for (const [nome, conteudo] of entradas) {
    const dados = Buffer.from(conteudo);
    const cab = Buffer.alloc(512);
    cab.write(`package/${nome}`.slice(0, 100), 0);
    cab.write('0000644\0', 100);
    cab.write(`${dados.length.toString(8).padStart(11, '0')}\0`, 124);
    cab.write('        ', 148);
    cab.write('0', 156);
    cab.write('ustar\0', 257);
    let soma = 0;
    for (const b of cab) soma += b;
    cab.write(`${soma.toString(8).padStart(6, '0')}\0 `, 148);
    blocos.push(cab, dados, Buffer.alloc((512 - (dados.length % 512)) % 512));
  }
  blocos.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocos));
}

module.exports = [
  {
    nome: 'voz: da resposta só se fala o texto (sem código, tabela, link, citação e fontes); resposta longa fica nas primeiras frases e avisa que o resto está na tela',
    tipo: 'unidade',
    executar() {
      const clima = textoParaFalar('Agora em **Vitória, ES**: **28 °C**, céu limpo.\n\n```clima {"x":1}```\n\n---\n**Fontes**\n1. [x](https://x)');
      const longo = textoParaFalar(`${'A placa é boa para jogos em 4K e tem bastante memória. '.repeat(15)}`);
      const tabela = textoParaFalar('Veja a comparação:\n\n| Placa | Preço |\n|---|---|\n| RTX 5080 | R$ 6.999 |\n\nA melhor é a RTX 5080 [1] [(8)](https://uol.com.br).');
      return [
        clima === 'Agora em Vitória, ES: 28 °C, céu limpo.' || clima,
        (longo.length < 560 && /Os detalhes estão na tela\.$/.test(longo)) || longo,
        (!/\||https|\[|RTX 5080 \|/.test(tabela) && /A melhor é a RTX 5080\./.test(tabela)) || tabela,
        frasesParaFalar('Primeira frase. Segunda frase! Terceira?').length === 3 || 'frases',
        // 27/10: o ponto de número e de arquivo não corta a frase
        JSON.stringify(frasesParaFalar('Custa R$ 6.999,90 hoje. Salvei em teclado.txt agora!')) === JSON.stringify(['Custa R$ 6.999,90 hoje.', 'Salvei em teclado.txt agora!']) || JSON.stringify(frasesParaFalar('Custa R$ 6.999,90 hoje. Salvei em teclado.txt agora!')),
        frasesParaFalar('palavra '.repeat(80)).every((f) => f.length <= 300) && frasesParaFalar('Vou ao porto; porém chove. Fim.').length === 2 || 'frase longa é cortada (até 300 letras); o ";" não corta',
      ];
    },
  },
  {
    nome: 'voz: o motor vem do .tgz do npm só com o JavaScript e o binário deste sistema (os outros sistemas e "../" ficam de fora)',
    tipo: 'unidade',
    async executar() {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-voz-'));
      try {
        const arquivo = path.join(dir, 'p.tgz');
        const meu = `bin/napi-v3/${process.platform}/${process.arch}/onnxruntime_binding.node`;
        fs.writeFileSync(arquivo, tgz([['package.json', '{"name":"x"}'], ['dist/index.js', 'module.exports=1'], [meu, 'binario'], ['bin/napi-v3/linux/x64/libonnxruntime.so', 'outro sistema'], ['../fora.txt', 'nao'], ['README.md', 'leia']]));
        const destino = path.join(dir, 'saida');
        const plataforma = `bin/napi-v3/${process.platform}/${process.arch}/`;
        await extrairTgz(arquivo, destino, (n) => n === 'package.json' || n.startsWith('dist/') || n.startsWith(plataforma));
        return [
          fs.readFileSync(path.join(destino, meu), 'utf8') === 'binario' || 'binário deste sistema',
          fs.existsSync(path.join(destino, 'dist/index.js')) && fs.existsSync(path.join(destino, 'package.json')) || 'dist e package.json',
          !fs.existsSync(path.join(destino, 'bin/napi-v3/linux')) || 'outro sistema entrou',
          !fs.existsSync(path.join(dir, 'fora.txt')) && !fs.existsSync(path.join(destino, 'README.md')) || '"../" ou arquivo fora da lista',
        ];
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  },
  {
    nome: 'voz: tudo o que é baixado tem SHA-256 e revisão fixa; nada instalado sem o clique',
    tipo: 'unidade',
    executar() {
      const v = new Voz(path.join(os.tmpdir(), 'augpt-voz-nao-existe'));
      return [
        [...ARQUIVOS, ...MOTOR].every((a) => /^[0-9a-f]{64}$/.test(a.sha256) && a.bytes > 0) || 'SHA-256',
        /const REV = '[0-9a-f]{40}';/.test(ler('src/fala/voz.js')) && /resolve\/\$\{REV\}/.test(ler('src/fala/voz.js')) || 'revisão fixa',
        v.instalada() === false || 'sem instalar',
      ];
    },
  },
  {
    nome: 'voz no app: fala quando você chamou pela voz (padrão), sempre ou nunca; "Ei Jarvis" e pedido novo calam a fala; "para" diz "Parei"; a seção em Ajustes',
    tipo: 'unidade',
    executar() {
      const ler = (f) => fs.readFileSync(path.join(raiz, f), 'utf8');
      const fala = ler('renderer/fala.js');
      const escuta = ler('renderer/escuta.js');
      return [
        /vozFalar: 'voz'/.test(ler('src/config.js')) || 'padrão',
        /quando !== 'nunca' && \(quando === 'sempre' \|\| window\.falaPorVoz\.pedidoPorVoz\)/.test(fala) || 'quando falar',
        // 27/10: a fala começa durante a escrita — não em preço, produto ou o que muda com o tempo; reescrita cala
        /if \(d\.produto\) turnoDaFala\.podeAntes = false;/.test(fala) && fala.includes("if (/R\\$|US\\$|€|%/.test(corrido)) turnoDaFala.podeAntes = false;") || 'produto e preço esperam o fim',
        /manipuladores\['resposta-reinicia'\][\s\S]{0,200}parar\(\);/.test(fala) || 'reescrita cala',
        /fins\.length >= 1 && corrido\.length >= 80/.test(fala) && /\.split\(\/```\|\\n\\s\*\\\|\|\\n-\{3,\}\/\)\[0\]/.test(fala) || 'só texto corrido, 1ª frase',
        /falar\(corrido\.slice\(0, fins\[fins\.length - 1\]\.index \+ 1\), \{ parcial: true \}\)/.test(fala) || 'parcial',
        /const comeco = await turnoDaFala\.comeco;[\s\S]{0,120}if \(atual !== null && atual === comeco\?\.id\) \{\s*seguir = porVoz;\s*api\.voz\.falar\(d\.resumo, \{ continuar: true \}\)/.test(fala) || 'continua sem repetir; parada não recomeça',
        /window\.falaPorVoz\.pedidoPorVoz = true/.test(escuta) || 'pedido pela voz marca',
        /g\.calouAFala = Boolean\(window\.falaPorVoz\?\.falando\(\)\);\s*window\.falaPorVoz\?\.parar\(\);/.test(escuta) || 'a chamada cala a fala',
        /window\.falaPorVoz\?\.parar\(\); \/\/ a voz do AuGPT/.test(ler('renderer/app-abas.js')) || 'pedido novo cala',
        (/id="btnVozInstalar"/.test(ler('renderer/index.html')) && /<script src="fala.js"><\/script>/.test(ler('renderer/index.html'))) || 'Ajustes e script',
        /ipcMain\.handle\('voz:falar'/.test(ler('electron/main.js')) && /voz = new Voz\(/.test(ler('electron/main.js')) || 'processo principal',
        /const iguais = falado\.every\(\(f, i\) => semEspaco\(f\) === semEspaco\(frases\[i\]\)\);/.test(ler('electron/main.js')) || 'continuar confere o que já foi dito',
        textoParaFalar('Uma frase. '.repeat(80), { semAviso: true }).endsWith('frase.') || 'parcial sem o aviso do fim',
      ];
    },
  },
  {
    nome: 'conversa estilo Jarvis: a oferta do fim é dita ("É só dizer sim"), "Um momento." quando a resposta demora, e depois da fala a escuta ouve a réplica sem o nome (some em silêncio)',
    tipo: 'unidade',
    executar() {
      const oferta = textoParaFalar('A RTX 60 ainda não tem data.\n\n---\n**Fontes**\n1. [x](https://x)\n\nQuer que eu acompanhe **RTX 60** e te avise? É só responder **"sim"**.');
      const curta = textoParaFalar('Curta.\n\nQuer que eu pesquise **x**? É só responder **"sim"**.');
      const fala = ler('renderer/fala.js');
      const escuta = ler('renderer/escuta.js');
      return [
        oferta === 'A RTX 60 ainda não tem data. Quer que eu acompanhe RTX 60 e te avise? É só dizer "sim".' || oferta,
        curta === 'Curta. Quer que eu pesquise x? É só dizer "sim".' || curta,
        textoParaFalar('Uma frase. Quer que eu pesquise x?', { semAviso: true }) === 'Uma frase. Quer que eu pesquise x?' || 'parcial não repete',
        /conversaContinua: true/.test(ler('src/config.js')) && /id="cfgConversaContinua"/.test(ler('renderer/index.html')) || 'padrão e Ajustes',
        /if \(seguir\) \{\s*seguir = false;\s*window\.dispatchEvent\(new Event\('augpt-fala-terminou'\)\);/.test(fala) || 'avisa o fim da fala',
        /seguir = false; \/\/ parou no meio/.test(fala) || 'parar não abre a réplica',
        /if \(!deveFalar\(\) \|\| atual !== null \|\| !agente\.rodando\) return;/.test(fala) && /setTimeout\(\(\) => window\.falaPorVoz\?\.confirmar\?\.\(\), 1200\)/.test(escuta) || '"Um momento."',
        /window\.addEventListener\('augpt-fala-terminou'[\s\S]{0,200}e\.estado !== 'esperando' \|\| config\?\.conversaContinua === false/.test(escuta) || 'réplica só esperando e ligada',
        /e\.replica && t - e\.chamadaEm > ESPERA_A_REPLICA\) \{\s*avisar\(''\);/.test(escuta) && /!r\.pedido && replica\) \{\s*avisar\(''\);/.test(escuta) || 'réplica some em silêncio',
        /e\.replica = false;/.test(escuta) || 'voltar a esperar zera a réplica',
      ];
    },
  },
  {
    nome: 'voz mais natural (09/12): as frases saem em trechos (a entonação de pergunta não se perde no ponto); o 1º trecho sai sozinho para começar logo, com ~40 letras (10/12: só "Olá, Davi." deixava uma pausa longa) e o 2º curto',
    tipo: 'unidade',
    executar() {
      const t = 'Oi, Davi! Ficou em dúvida? Pode perguntar. O recomendado é o Qwen.';
      const longo = Array.from({ length: 12 }, (_, i) => `Esta é a frase número ${i} do texto longo.`).join(' ');
      const main = ler('electron/main.js');
      return [
        JSON.stringify(trechosParaFalar(t)) === JSON.stringify([t]) || trechosParaFalar(t),
        JSON.stringify(trechosParaFalar(t, { comecoRapido: true })) === JSON.stringify(['Oi, Davi! Ficou em dúvida? Pode perguntar.', 'O recomendado é o Qwen.']) || trechosParaFalar(t, { comecoRapido: true }),
        trechosParaFalar(longo).every((x) => x.length <= 300) && trechosParaFalar(longo).join(' ') === longo || 'trecho longo dividido sem perder nada',
        main.includes("voz.falar(frases.join(' '), { ...opcoes, comecoRapido })") && main.includes('const comecoRapido = !falado.length;') || 'o app manda o lote junto',
      ];
    },
  },
  {
    nome: 'voz Supertonic (09/12, Davi trocou o Kokoro): M1 a 1,05× e F1 a 1,0× (as que ele aprovou ouvindo); as pausas longas viram ~0,2 s e o silêncio das pontas sai; o texto chega com a etiqueta do idioma e os números por extenso; quem tinha a voz feminina do Kokoro fica com a F1; ao instalar, a voz antiga sai do disco',
    tipo: 'unidade',
    executar() {
      const { VOZES, VOZ_PADRAO, TAXA, apararPausas, textoDoModelo } = require('../../src/fala/voz');
      const { textoParaLer } = require('../../src/fala/fonemas-pt-br');
      const taxa = 1000;
      const som = (seg) => Float32Array.from({ length: Math.round(seg * taxa) }, (_, k) => 0.5 * Math.sin(k));
      const junto = (...p) => { const o = new Float32Array(p.reduce((a, x) => a + x.length, 0)); let n = 0; for (const x of p) { o.set(x, n); n += x.length; } return o; };
      const pcm = junto(new Float32Array(500), som(1), new Float32Array(600), som(1), new Float32Array(100), som(1), new Float32Array(400));
      const a = apararPausas(pcm, taxa, { depois: 0 });
      const main = ler('electron/main.js');
      const voz = ler('src/fala/voz.js');
      return [
        VOZES.M1.velocidade === 1.05 && VOZES.F1.velocidade === 1 && VOZ_PADRAO === 'M1' && TAXA === 44100 || 'as vozes',
        Math.abs(a.length / taxa - 3.38) < 0.03 || a.length / taxa,
        textoDoModelo('Oi — Davi [1]', 'pt') === '<pt>Oi - Davi 1.</pt>' || textoDoModelo('Oi — Davi [1]', 'pt'),
        textoDoModelo('ação', 'pt').length === '<pt>ação.</pt>'.normalize('NFKD').length || 'NFKD',
        textoParaLer('A RTX custa R$ 10.') === 'A érre tê xis custa dez reais.' || textoParaLer('A RTX custa R$ 10.'),
        main.includes("config.save({ vozNome: config.data.vozNome === 'pf_dora' ? 'F1' : VOZ_PADRAO })") || 'voz salva antiga',
        main.includes("taxa: require('../src/fala/voz').TAXA") || 'a taxa vai para a tela',
        voz.includes("fs.rmSync(path.join(this.dir, 'kokoro')") && !fs.existsSync(path.join(__dirname, '../../src/fala/espeak.js')) || 'o Kokoro e o eSpeak saem',
      ];
    },
  },
  {
    nome: 'voz pelo Jarvis (10/12, Davi): o "Pipo" vira "Jarvis" ("Ei Pipo" o Whisper ouvia "PEOPLE"); a resposta do chat é reescrita como fala pelo modelo leve (Gemma 4 E2B) e dita aos pedaços — sem listas, tabelas e citações, sem cumprimento; sem o modelo leve, o resumo de antes; com ele, nada de ler a escrita aos pedaços',
    tipo: 'unidade',
    executar() {
      const { sistemaDaFalaDaResposta, respostaParaResumir } = require('../../src/fala/voz-paralela');
      const { trechosParaFalar } = require('../../src/fala/voz');
      const main = ler('electron/main.js');
      const fala = ler('renderer/fala.js');
      const longo = trechosParaFalar('Olá, Davi. ' + 'Esta é uma frase de exemplo com umas palavras. '.repeat(8), { comecoRapido: true });
      const md = 'A cotação [1]:\n\n| Tipo | Valor |\n|---|---|\n| Comercial | R$ 5,71 |\n\nVeja [aqui](https://x.com).\n\n---\n**Fontes**\n1. x';
      return [
        respostaParaResumir(md) === 'A cotação :\n\n| Tipo | Valor |\n\n| Comercial | R$ 5,71 |\n\nVeja aqui.' || respostaParaResumir(md),
        /Não cumprimente/.test(sistemaDaFalaDaResposta()) && /não invente/.test(sistemaDaFalaDaResposta()) && /Você é o Jarvis/.test(sistemaDaFalaDaResposta()) || 'o pedido ao modelo leve',
        longo[0].length >= 40 && longo[1].length <= 140 || longo,
        main.includes("ipcMain.handle('voz:falarResposta'") && main.includes('const aosPoucos = falaAosPoucos();') || 'a fala aos pedaços',
        main.includes("if (nomeAntigo) config.save({ nomeDaChamada: 'Jarvis' });") && main.includes('aplicarNomeDaChamada({ zerar: nomeAntigo });') || 'o Pipo salvo vira Jarvis',
        fala.includes('deveFalar() && !config.modeloDaVoz) {') && fala.includes('const r = await api.voz.falarResposta({ texto: d.resumo })') || 'a tela usa a fala reescrita',
        !/\bPipo\b/.test(ler('renderer/index.html').replace(/<!--[\s\S]*?-->/g, '')) && !/['"]Pipo['"]/.test(ler('renderer/boas-vindas.js')) || 'a tela diz Jarvis',
      ];
    },
  },
];
