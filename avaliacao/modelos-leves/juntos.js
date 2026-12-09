'use strict';

/**
 * Os dois juntos por um bom tempo (09/12, CONTEXTO-PIPO: "o PC do Davi já travou o Windows numa combinação
 * parecida"): o modelo principal na placa escrevendo respostas longas sem parar, como numa pesquisa, e o modelo
 * leve na CPU respondendo uma fala a cada ~15 s, como o Jarvis. A cada 30 s anota a RAM livre do Windows, a VRAM,
 * a memória de cada servidor e os tempos; erro, resposta vazia ou servidor que caiu ficam no registro.
 *
 * Uso: node avaliacao/modelos-leves/juntos.js <leve.gguf> <principal.gguf> <minutos> <saida.json>
 */

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sistemaDaVozParalela } = require('../../src/fala/voz-paralela');

const SERVIDOR = path.join(process.env.APPDATA, 'AuGPT', 'componentes', 'llamacpp-cuda', 'bin', 'llama-server.exe');
const [leve, principal, minutos = '30', saida] = process.argv.slice(2);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

function ligar(arquivo, porta, args) {
  const proc = spawn(SERVIDOR, ['-m', arquivo, '--port', String(porta), '--host', '127.0.0.1', '--jinja', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
  proc.log = '';
  proc.stderr.on('data', (d) => (proc.log = (proc.log + d).slice(-3000)));
  return proc;
}
async function pronto(proc, porta) {
  for (let i = 0; i < 600; i += 1) {
    await esperar(500);
    if (proc.exitCode != null) throw new Error(`o servidor ${porta} saiu: ${proc.log.slice(-500)}`);
    try {
      if ((await fetch(`http://127.0.0.1:${porta}/health`)).ok) return;
    } catch {}
  }
  throw new Error(`o servidor ${porta} não ficou pronto`);
}
async function chat(porta, mensagens, maximo, extra = {}) {
  const t0 = Date.now();
  const r = await (await fetch(`http://127.0.0.1:${porta}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: mensagens, max_tokens: maximo, temperature: 0.6, ...extra }), signal: AbortSignal.timeout(180000) })).json();
  return { ms: Date.now() - t0, tokens: r.usage?.completion_tokens || 0, vazio: !r.choices?.[0]?.message?.content?.trim() };
}
const mb = (pid) => {
  try {
    return Math.round(Number(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`], { encoding: 'utf8' })) / 2 ** 20);
  } catch {
    return null;
  }
};
const vram = () => {
  try {
    return execFileSync('nvidia-smi', ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8' }).trim().split(',').map((x) => Number(x));
  } catch {
    return null;
  }
};

// material parecido com o de uma pesquisa (~8 mil tokens): trechos de páginas do cache do app
function material() {
  const pasta = path.join(process.env.APPDATA, 'AuGPT', 'cache-paginas');
  let texto = '';
  for (const f of fs.existsSync(pasta) ? fs.readdirSync(pasta) : []) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(pasta, f), 'utf8'));
      texto += `\n\n${String(p.pagina?.texto || '').slice(0, 4000)}`;
    } catch {}
    if (texto.length > 30000) break;
  }
  return texto || 'Fones intra-auriculares para jogos. '.repeat(1200);
}

(async () => {
  const pL = ligar(leve, 18501, ['-ngl', '0', '-c', '4096']);
  const pP = ligar(principal, 18502, ['--fit', 'on', '--fit-target', '256', '-c', '16384']);
  await Promise.all([pronto(pL, 18501), pronto(pP, 18502)]);
  const fim = Date.now() + Number(minutos) * 60000;
  const reg = { leve, principal, minutos: Number(minutos), amostras: [], leveRespostas: [], principalRespostas: [], erros: [] };
  const sistema = sistemaDaVozParalela({ nome: 'Pipo', usuario: 'Davi', objetivo: 'melhores fones para PUBG até R$ 300', andamento: 'Lendo as páginas', segundos: 60 });
  const falas = ['conta uma piada', 'tô cansado hoje', 'você gosta de música?', 'me conta uma curiosidade', 'valeu!', 'o que você acha de gatos?'];
  const doc = material();

  // o principal escrevendo sem parar
  const principalLoop = (async () => {
    while (Date.now() < fim) {
      try {
        const r = await chat(18502, [{ role: 'user', content: `Com base no material abaixo, escreva uma resposta completa e organizada sobre o que ele diz.\n\n${doc}` }], 700, { chat_template_kwargs: { enable_thinking: false } });
        reg.principalRespostas.push(r);
      } catch (e) {
        reg.erros.push({ quem: 'principal', em: Date.now(), erro: e.message });
        await esperar(5000);
      }
    }
  })();
  // o leve, uma fala a cada ~15 s
  const leveLoop = (async () => {
    for (let i = 0; Date.now() < fim; i += 1) {
      try {
        const r = await chat(18501, [{ role: 'system', content: sistema }, { role: 'user', content: falas[i % falas.length] }], 120, { chat_template_kwargs: { enable_thinking: false } });
        reg.leveRespostas.push(r);
      } catch (e) {
        reg.erros.push({ quem: 'leve', em: Date.now(), erro: e.message });
      }
      await esperar(15000);
    }
  })();
  // as amostras
  const amostrar = (async () => {
    while (Date.now() < fim) {
      reg.amostras.push({ em: Date.now(), ramLivreMB: Math.round(os.freemem() / 2 ** 20), vram: vram(), leveMB: mb(pL.pid), principalMB: mb(pP.pid), vivos: [pL.exitCode == null, pP.exitCode == null] });
      fs.writeFileSync(saida, JSON.stringify(reg, null, 1));
      await esperar(30000);
    }
  })();
  await Promise.all([principalLoop, leveLoop, amostrar]);
  pL.kill();
  pP.kill();
  fs.writeFileSync(saida, JSON.stringify(reg, null, 1));
  const ms = (xs) => xs.map((x) => x.ms).sort((a, b) => a - b);
  const p = (xs, q) => xs[Math.min(xs.length - 1, Math.floor(xs.length * q))];
  const l = ms(reg.leveRespostas);
  const pr = reg.principalRespostas;
  console.log(`leve: ${l.length} respostas, mediana ${p(l, 0.5)} ms, p95 ${p(l, 0.95)} ms, vazias ${reg.leveRespostas.filter((x) => x.vazio).length}`);
  console.log(`principal: ${pr.length} respostas, ${Math.round(pr.reduce((s, x) => s + x.tokens, 0) / (pr.reduce((s, x) => s + x.ms, 0) / 1000))} tok/s em média (com a leitura do material)`);
  console.log(`RAM livre mínima ${Math.min(...reg.amostras.map((a) => a.ramLivreMB))} MB · VRAM máx ${Math.max(...reg.amostras.map((a) => a.vram?.[0] || 0))} MB · leve máx ${Math.max(...reg.amostras.map((a) => a.leveMB || 0))} MB · principal máx ${Math.max(...reg.amostras.map((a) => a.principalMB || 0))} MB`);
  console.log(`erros: ${reg.erros.length}${reg.erros.length ? ` (${reg.erros.slice(0, 3).map((e) => `${e.quem}: ${e.erro}`).join(' | ')})` : ''} · servidores vivos no fim: ${reg.amostras.at(-1)?.vivos}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
