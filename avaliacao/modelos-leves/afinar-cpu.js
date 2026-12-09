'use strict';

/**
 * Afinar o modelo da voz na CPU (09/12, Davi: "é possível 'otimizar' o gemma 4 E2B na cpu? assim como fizemos nos
 * outros modelos"): o mesmo modelo, ligado com opções diferentes do llama-server, respondendo às mesmas falas da voz
 * em paralelo (as instruções reais, com o tempo da pesquisa mudando a cada fala, como no app). Mede a leitura das
 * instruções, a escrita, o tempo total por fala e a RAM.
 *
 * Uso: node avaliacao/modelos-leves/afinar-cpu.js <modelo.gguf> [rascunho.gguf]
 */

const { spawn, execFileSync } = require('child_process');
const path = require('path');
const { sistemaDaVozParalela } = require('../../src/fala/voz-paralela');

const SERVIDOR = path.join(process.env.APPDATA, 'AuGPT', 'componentes', 'llamacpp-cuda', 'bin', 'llama-server.exe');
const [modelo, rascunho] = process.argv.slice(2);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

const VARIANTES = [
  { nome: 'hoje no app (-c 9216)', args: ['-c', '9216'] },
  { nome: '-c 2048', args: ['-c', '2048'] },
  { nome: '-c 2048 -t 4', args: ['-c', '2048', '-t', '4'] },
  { nome: '-c 2048 -t 6', args: ['-c', '2048', '-t', '6'] },
  { nome: '-c 2048 -t 8', args: ['-c', '2048', '-t', '8'] },
  { nome: '-c 2048 -t 16', args: ['-c', '2048', '-t', '16'] },
  { nome: '-c 2048 cache q8_0', args: ['-c', '2048', '-ctk', 'q8_0', '-ctv', 'q8_0'] },
  { nome: '-c 2048 n-gramas', args: ['-c', '2048', '--spec-type', 'ngram-mod'] },
  ...(rascunho
    ? [2, 3, 4].map((n) => ({ nome: `-c 2048 rascunho MTP (n-max ${n})`, args: ['-c', '2048', '--spec-type', 'draft-mtp', '--model-draft', rascunho, '-ngld', '0', '--spec-draft-n-max', String(n)] }))
    : []),
];
const FALAS = ['conta uma piada', 'tô cansado hoje, foi um dia puxado', 'o que você acha de café com leite?', 'me conta uma curiosidade leve', 'tô nervoso com a prova de amanhã', 'valeu pela ajuda até agora', 'você gosta de videogame?', 'bom dia, tudo bem?'];

const mb = (pid) => {
  try {
    return Math.round(Number(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`], { encoding: 'utf8' })) / 2 ** 20);
  } catch {
    return null;
  }
};

async function rodar(v, porta) {
  const proc = spawn(SERVIDOR, ['-m', modelo, '-ngl', '0', '--jinja', '--host', '127.0.0.1', '--port', String(porta), ...v.args], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  proc.stderr.on('data', (d) => (log = (log + d).slice(-3000)));
  const t0 = Date.now();
  for (;;) {
    await esperar(250);
    if (proc.exitCode != null) return { ...v, erro: log.slice(-400) };
    try {
      if ((await fetch(`http://127.0.0.1:${porta}/health`)).ok) break;
    } catch {}
  }
  const carga = Date.now() - t0;
  const pedir = async (fala, segundos) => {
    const t = Date.now();
    const r = await (await fetch(`http://127.0.0.1:${porta}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'system', content: sistemaDaVozParalela({ nome: 'Pipo', usuario: 'Davi', objetivo: 'Quais os melhores fones intra-auriculares para PUBG até R$ 300?', andamento: 'Lendo as páginas encontradas 6 buscas, 3 páginas em 3 sites', segundos }) }, { role: 'user', content: fala }], max_tokens: 120, temperature: 0.6, chat_template_kwargs: { enable_thinking: false } }) })).json();
    return { ms: Date.now() - t, leitura: r.timings?.prompt_ms || 0, lidos: r.timings?.prompt_n || 0, escrita: r.timings?.predicted_per_second || 0, tokens: r.usage?.completion_tokens || 0, aceitos: r.timings?.draft_n_accepted, rascunhos: r.timings?.draft_n };
  };
  await pedir('oi', 5);
  const medidas = [];
  for (const [i, f] of FALAS.entries()) medidas.push(await pedir(f, 20 + i * 15));
  const ram = mb(proc.pid);
  proc.kill();
  await esperar(1000);
  const med = (k) => medidas.reduce((s, x) => s + x[k], 0) / medidas.length;
  const aceitos = medidas.reduce((s, x) => s + (x.aceitos || 0), 0);
  const rascunhos = medidas.reduce((s, x) => s + (x.rascunhos || 0), 0);
  return { ...v, carga, ram, total: med('ms'), leitura: med('leitura'), lidos: med('lidos'), escrita: med('escrita'), tokens: med('tokens'), aceite: rascunhos ? aceitos / rascunhos : null };
}

(async () => {
  const linhas = [];
  for (const [i, v] of VARIANTES.entries()) {
    const r = await rodar(v, 18600 + i);
    linhas.push(r);
    console.log(r.erro ? `${v.nome}: ERRO ${r.erro}` : `${v.nome.padEnd(34)} total ${(r.total / 1000).toFixed(2)} s · leitura ${Math.round(r.leitura)} ms (${Math.round(r.lidos)} tok) · escrita ${r.escrita.toFixed(1)} tok/s · ${r.tokens.toFixed(0)} tok · RAM ${r.ram} MB · carga ${(r.carga / 1000).toFixed(1)} s${r.aceite != null ? ` · aceite ${(r.aceite * 100).toFixed(0)}%` : ''}`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
