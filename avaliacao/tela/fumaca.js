'use strict';

/**
 * Teste de fumaça da TELA (19/10, revisão do projeto): a bancada não toca no renderer, e
 * o "raciocínio" e os "Sites consultados" ficaram quebrados dias sem ninguém ver. Este
 * script abre uma cópia isolada do app (dados numa pasta temporária: suas conversas e
 * ajustes não são tocados), faz perguntas que cobrem as rotas principais e confere a tela.
 * Falha se houver erro de JavaScript na página.
 *
 * Uso:  node avaliacao/tela/fumaca.js [--pesquisa]
 *   --pesquisa  também faz uma pergunta que pesquisa na web (precisa do SearXNG/busca)
 * Precisa: o Electron instalado (npm install) e o Ollama com o modelo dos seus Ajustes.
 * Rodar antes de gerar cada instalador.
 */

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RAIZ = path.join(__dirname, '..', '..');
const comPesquisa = process.argv.includes('--pesquisa');
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const dados = fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-fumaca-'));

// a cópia usa o modelo e a busca dos seus Ajustes, sem chaves e sem a tela de boas-vindas
const appData = process.env.APPDATA || path.join(os.homedir(), '.config');
const seu = path.join(appData, 'AuGPT', 'config.json');
const cfg = fs.existsSync(seu) ? JSON.parse(fs.readFileSync(seu, 'utf8')) : {};
Object.assign(cfg, { jinaKey: '', boasVindasConcluida: true, workspace: path.join(dados, 'pasta') });
// FUMACA_HOST=http://ip:11434: testa com o Ollama de outro computador da rede
if (process.env.FUMACA_HOST) cfg.host = process.env.FUMACA_HOST;
// FUMACA_MODELO=qwen3.5:9b: testa com outro modelo (e confere a calibração da placa)
if (process.env.FUMACA_MODELO) cfg.model = process.env.FUMACA_MODELO;
delete cfg.calibracaoGpu; // a cópia calibra do zero
// motor próprio (07/12): a cópia não tem os componentes — usa o llama-server do app de verdade
if (!cfg.llamaServer) cfg.llamaServer = (process.env.FUMACA_VULKAN ? ['llamacpp', 'reranker'] : ['llamacpp-cuda', 'llamacpp', 'reranker']).map((c) => path.join(appData, 'AuGPT', 'componentes', c, 'bin', 'llama-server.exe')).find((p) => fs.existsSync(p));
// 07/12: e a busca embutida do app de verdade (sem ela, toda busca da cópia caía para os buscadores de reserva)
const searxngDoApp = path.join(appData, 'AuGPT', 'searxng-runtime');
if (fs.existsSync(searxngDoApp)) fs.symlinkSync(searxngDoApp, path.join(dados, 'searxng-runtime'), 'junction');
fs.mkdirSync(cfg.workspace, { recursive: true });
fs.writeFileSync(path.join(dados, 'config.json'), JSON.stringify(cfg, null, 2));

const PERGUNTAS = [
  { pedido: 'o que você pode fazer?', rota: 'utilitarios', confere: (t) => /Utilitários/.test(t) },
  // 19/11: a leitura do PC é ferramenta — o modelo escreve a resposta com os dados (a rota gravada é a da pesquisa)
  { pedido: 'quanto espaço livre meu pc tem?', rota: 'pesquisa', confere: (t) => /\d+[.,]?\d*\s*(GB|TB)/i.test(t) && /livre/i.test(t) },
  // memória pelo chat (22/10): guarda, e uma conversa NOVA (sem o histórico) já sabe
  { pedido: 'lembre que meu nome é Zé Teste', rota: 'memoria', confere: (t) => /Anotado ✓/.test(t) },
  { pedido: 'qual é o meu nome?', rota: 'pesquisa', confere: (t) => /Zé Teste/.test(t), novaConversa: true },
  // 07/12 (Davi: "eu pedi para ele baixar um video e ele nao fez"): com o link, o pedido ia para o navegador
  { pedido: "baixa esse video 'https://www.youtube.com/watch?v=WjF8vM8jEjI&t=316s'", rota: 'baixar_midia', confere: (t) => /v[ií]deo|yt-dlp/i.test(t), novaConversa: true },
  // 07/12: preços nas lojas como ferramenta — o cartão das lojas e o texto do modelo, sem pesquisa na web
  ...(comPesquisa ? [{ pedido: 'quanto está a rtx 5080?', rota: 'pesquisa', confere: (t) => /R\$\s?\d/.test(t) && /Menor preço/.test(t), mostrar: true }] : []),
  ...(comPesquisa ? [{ pedido: 'qual a população atual de Vitória-ES?', rota: 'pesquisa', confere: (t) => /habitantes/i.test(t), raciocinio: true }] : []),
  // FUMACA_PERGUNTA="…": mais uma pergunta, com o tempo de cada etapa no fim (07/12: medir a pesquisa no app de verdade)
  ...(process.env.FUMACA_PERGUNTA ? [{ pedido: process.env.FUMACA_PERGUNTA, rota: 'pesquisa', confere: (t) => t.length > 200, tempos: true, mostrar: true }] : []),
];

let encerrar = () => {};
process.on('SIGINT', () => (encerrar(), process.exit(130)));
process.on('SIGTERM', () => (encerrar(), process.exit(143)));
const falhas = [];
const conferir = (ok, msg) => {
  console.log(`  ${ok ? '✓' : '✗'} ${msg}`);
  if (!ok) falhas.push(msg);
};

(async () => {
  const electron = require(path.join(RAIZ, 'node_modules', 'electron'));
  // porta escolhida pelo Electron (0) e lida do DevToolsActivePort: uma cópia esquecida aberta
  // não captura o teste seguinte
  const app = spawn(electron, [RAIZ, `--user-data-dir=${dados}`, '--remote-debugging-port=0', '--sem-abertura'], { stdio: 'ignore' });
  encerrar = () => {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(app.pid), '/T', '/F'], { stdio: 'ignore' });
      else app.kill('SIGKILL');
    } catch {}
  };
  let alvo;
  for (let i = 0; i < 60 && !alvo; i += 1) {
    await esperar(500);
    try {
      const porta = fs.readFileSync(path.join(dados, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
      alvo = (await (await fetch(`http://127.0.0.1:${porta}/json`)).json()).find((t) => t.type === 'page' && /index\.html/.test(t.url));
    } catch {}
  }
  if (!alvo) throw new Error('o app não abriu');
  const ws = new WebSocket(alvo.webSocketDebuggerUrl);
  await new Promise((ok) => ws.addEventListener('open', ok));
  let id = 0;
  const pend = new Map();
  const errosDaPagina = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) (pend.get(m.id)(m), pend.delete(m.id));
    if (m.method === 'Runtime.exceptionThrown') errosDaPagina.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errosDaPagina.push(m.params.args.map((a) => a.value || a.description).join(' '));
  });
  // cada comando com prazo: página travada vira falha, não espera eterna
  const cdp = (method, params = {}) => new Promise((ok, falhou) => {
    id += 1;
    const meu = id;
    const prazo = setTimeout(() => (pend.delete(meu), falhou(new Error(`a página não respondeu a ${method}`))), 30000);
    pend.set(meu, (m) => (clearTimeout(prazo), ok(m)));
    ws.send(JSON.stringify({ id: meu, method, params }));
  });
  const js = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await cdp('Runtime.enable');
  // recarrega com a escuta já ligada: erro no carregamento dos scripts da tela também conta
  await cdp('Page.enable');
  await cdp('Page.reload', { ignoreCache: true });
  await esperar(3000);
  // pronto = o seletor de modelo preenchido (antes disso o app recusa o pedido)
  for (let i = 0; i < 120 && !(await js("!!document.getElementById('modelo').value")); i += 1) await esperar(500);
  if (!(await js("!!document.getElementById('modelo').value"))) throw new Error('nenhum modelo do Ollama apareceu no seletor (o Ollama está aberto?)');
  await js("document.getElementById('boasVindas').hidden = true; trocarAba('agente'); true");
  const ultimo = "[...document.querySelectorAll('#viewAgente .msg.turno')].pop()";

  console.log('Aba Utilitários');
  await js("document.getElementById('navUtilitarios').click(); true");
  await esperar(1500);
  conferir((await js("document.querySelectorAll('.util-card').length")) >= 20, 'os cartões aparecem');
  // cada aba carrega o seu código ao abrir (Ajustes lê o Ollama, Execuções lê o histórico…)
  for (const [aba, nome] of [['navConfig', 'Ajustes'], ['navExecucoes', 'Execuções'], ['navSkills', 'Skills'], ['navConversa', 'Conversa']]) {
    const antes = errosDaPagina.length;
    await js(`document.getElementById('${aba}').click(); true`);
    await esperar(2500);
    conferir(errosDaPagina.length === antes, `a aba ${nome} abre sem erro`);
  }
  await js("trocarAba('agente'); true");

  for (const p of PERGUNTAS) {
    console.log(`Pergunta: ${p.pedido}`);
    if (p.novaConversa) {
      await js("novaConversa('agente'); true");
      await esperar(800);
    }
    await js(`(() => { const e = document.getElementById('entradaAgente'); e.value = ${JSON.stringify(p.pedido)}; e.dispatchEvent(new Event('input')); document.getElementById('btnEnviarAgente').click(); return true; })()`);
    const t0 = Date.now();
    await esperar(2000);
    while (Date.now() - t0 < 5 * 60 * 1000 && (await js("document.getElementById('btnEnviarAgente').classList.contains('parando')"))) await esperar(1500);
    const texto = await js(`${ultimo}.querySelector('.resposta').innerText`);
    if (process.env.FUMACA_DEBUG) console.log('   [debug]', await js("document.querySelectorAll('#viewAgente .msg.turno').length"), JSON.stringify(String(texto).slice(0, 200)), await js("document.getElementById('agenteMensagens').innerText.slice(0, 300)"));
    if (p.mostrar) console.log(p.tempos ? `   texto do modelo:\n${texto}` : `   texto do modelo (fim): ${String(texto || '').replace(/\s+/g, ' ').slice(-500)}`);
    conferir(p.confere(texto || ""),`a resposta saiu (${Math.round((Date.now() - t0) / 1000)} s)${p.confere(texto || "") ? "" : ` — veio: ${String(texto || "").replace(/\s+/g, " ").slice(0, 300)}`}`);
    if (p.raciocinio) {
      conferir((await js(`${ultimo}.querySelectorAll('.atividade-etapas li').length`)) >= 2, 'o cartão "Atividade do agente" mostra as etapas');
      conferir((await js(`${ultimo}.querySelectorAll('.trilha .no').length`)) === (await js(`[...${ultimo}.querySelectorAll('.trilha .no')].filter((n) => n.querySelector('.cartao')).length`)), 'a trilha do raciocínio não tem passo vazio');
    }
    await esperar(1500);
  }

  console.log('Caixa de mensagem');
  await js("(() => { const s = document.getElementById('modoNaCaixa'); s.value = 'rapido'; s.dispatchEvent(new Event('change')); return true; })()");
  await esperar(800);
  conferir((await js('config.modoDePesquisa')) === 'rapido', 'o raciocínio troca pela caixa no meio da conversa');

  // o registro de cada execução diz qual rota respondeu
  const registros = fs.existsSync(path.join(dados, 'execucoes')) ? fs.readdirSync(path.join(dados, 'execucoes')).map((f) => JSON.parse(fs.readFileSync(path.join(dados, 'execucoes', f), 'utf8'))) : [];
  for (const p of PERGUNTAS) {
    const r = registros.find((x) => x.pedido === p.pedido);
    conferir(r?.rota === p.rota, `registro: "${p.pedido}" pela rota ${p.rota} (gravou ${r?.rota})`);
    if (p.tempos && r) console.log(`   ${Math.round(r.duracaoMs / 1000)} s · etapas ${JSON.stringify(r.tempos?.etapas)} · buscadores ${JSON.stringify(r.tempos?.buscadores)} · modelo por tarefa ${JSON.stringify(r.tempos?.modeloPorTarefa)} · 1ª palavra ${r.tempos?.primeiraPalavraMs} ms`);
  }
  if (process.env.FUMACA_MODELO) {
    // a calibração roda depois de uma resposta, se o modelo transbordou para a RAM
    await esperar(20000);
    const c = JSON.parse(fs.readFileSync(path.join(dados, 'config.json'), 'utf8')).calibracaoGpu || {};
    const minha = Object.entries(c).find(([k]) => k.endsWith(`|${cfg.model}`));
    console.log(`  · calibração da placa: ${minha ? JSON.stringify(minha[1]) : 'não precisou (o modelo já cabe inteiro)'}`);
  }
  conferir(!errosDaPagina.length, `sem erro de JavaScript na página${errosDaPagina.length ? `: ${errosDaPagina.slice(0, 3).join(' | ')}` : ''}`);

  ws.close();
  encerrar();
  await esperar(800);
  // o link para a busca do app sai antes (apagar a pasta não pode descer pelo link até a instalação de verdade)
  try {
    fs.unlinkSync(path.join(dados, 'searxng-runtime'));
  } catch {
    // sem o link
  }
  // FUMACA_GUARDAR=pasta: os registros das execuções vão para lá antes de apagar (ler a resposta crua, as fontes)
  if (process.env.FUMACA_GUARDAR) fs.cpSync(path.join(dados, 'execucoes'), process.env.FUMACA_GUARDAR, { recursive: true });
  fs.rmSync(dados, { recursive: true, force: true });
  console.log(falhas.length ? `\n${falhas.length} falha(s)` : '\ntudo certo');
  process.exit(falhas.length ? 1 : 0);
})().catch((e) => {
  console.error('ERRO', e.message);
  encerrar();
  process.exit(1);
});
