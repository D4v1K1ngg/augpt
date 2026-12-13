'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, session, protocol, net } = require('electron');
const { pathToFileURL } = require('url');
const imagens = require('../src/tools/imagens');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');

const { Config } = require('../src/config');
const ollama = require('../src/llm/ollama');
const { montarQuadroDeModelos } = require('../src/modelos-carregados');
const { Agent } = require('../src/agent/loop');
const { Sandbox, podeAbrirComAppPadrao } = require('../src/tools/sandbox');
const { Memory } = require('../src/agent/memory');
const { renderizar } = require('./render');
const { SessaoNavegador } = require('./navegador');
const { negarPermissoes, soMicrofoneDe } = require('./sessao-segura');
const { Skills } = require('../src/skills');
const tools = require('../src/tools');
const { Conversas } = require('../src/conversas');
const { Registro, Registros } = require('../src/registro');
const { MemoriaOperacional } = require('../src/agent/memoria-operacional');
const { MemoriaCentral } = require('../src/agent/memoria-central');
const { GerenciadorMCP } = require('../src/mcp');
const ooxml = require('../src/formatos/ooxml');
const busca = require('../src/tools/search');
const agendador = require('../src/agent/agendador');
const { RuntimeSearXNG } = require('../src/searxng-runtime');
const ollamaRuntime = require('../src/ollama-runtime');
const hardware = require('../src/agent/hardware');
const primeiroUso = require('../src/primeiro-uso');
const ollamaRemoto = require('../src/ollama-remoto');
const calibracaoGpu = require('../src/calibracao-gpu');
const verificadorDeHardware = require('../src/verificador-de-hardware');
const instaladorOllama = require('../src/instalador-ollama');
const { YtDlp } = require('../src/ytdlp');
const ytdlp = () => new YtDlp(path.join(app.getPath('userData'), 'componentes'));
// ffmpeg (30/10): junta vídeo e áudio em 1080p e converte para MP3 nos downloads (src/ffmpeg.js)
const { Ffmpeg } = require('../src/ffmpeg');
const ffmpeg = () => new Ffmpeg(path.join(app.getPath('userData'), 'componentes', 'ffmpeg'));
const { Tesseract } = require('../src/tesseract');
const tesseract = () => new Tesseract(path.join(app.getPath('userData'), 'componentes'));
const reranker = () => require('../src/reranker').rerankerDe(app.getPath('userData'));
const openscad = () => require('../src/cad/openscad').openscadDe(app.getPath('userData'));
const { GeradorDeImagens, recomendar: recomendarGerador, pastaPadrao: pastaDoGerador } = require('../src/gerador-de-imagens');
const gerador = () => new GeradorDeImagens(pastaDoGerador(app.getPath('userData')));

let win = null;

// Revisão de 25/10: uma instância só. Duas (o atalho e o "npm start", ou dois cliques) usavam a mesma
// pasta de dados e disputavam a configuração, a agenda e os avisos (o lembrete saía duas vezes).
// Abrir de novo traz a janela que já está aberta para a frente.
if (!app.requestSingleInstanceLock()) {
  console.log('O AuGPT já está aberto — a janela dele foi trazida para a frente.');
  app.exit(0);
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
}

// Revisão de 25/10: erro que ninguém tratou no processo principal fica registrado (antes: só no
// terminal, ou a caixa de erro do Electron). userData/diagnostico/erros.log, até 512 KB (+ um .1).
function registrarErro(tipo, erro) {
  console.error(tipo, erro);
  try {
    const dir = path.join(app.getPath('userData'), 'diagnostico');
    const arquivo = path.join(dir, 'erros.log');
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(arquivo) && fs.statSync(arquivo).size > 512 * 1024) fs.renameSync(arquivo, `${arquivo}.1`);
    fs.appendFileSync(arquivo, `${new Date().toISOString()} ${tipo}: ${erro?.stack || erro}\n`);
  } catch {
    // sem disco: fica só no terminal
  }
}
process.on('unhandledRejection', (erro) => registrarErro('promessa sem tratamento', erro));
process.on('uncaughtException', (erro) => registrarErro('exceção sem tratamento', erro));

let janelaExecucoes = null; // pedido de Davi 2026-09-23: "Visualizar Execuções" ganhou janela própria
let config = null;
let agent = null;
let skills = null;
let pastasDeFerramentas = null;
let conversas = null;
let remoto = null; // acesso pelo celular (src/remoto.js), só com a opção ligada
let mcp = null;
let navegador = null;
let registros = null;
let registroAtual = null;
let conversaAbort = null;
let searxngRuntime = null;
// Evita perguntar de novo a cada checagem de saúde (20s) enquanto o Ollama
// continuar offline e o usuário já tiver visto a oferta uma vez nesta
// sessão. Volta a false assim que ficar online de novo, então um NOVO
// episódio offline mais tarde na sessão volta a oferecer — ver
// ipcMain.handle('ollama:health', ...) abaixo.
let ofertaOllamaJaMostrada = false;
// Contagem de falhas seguidas do polling de saúde (`ollama:health`, a cada
// 20s) — a decisão de quando isso já é "caiu de verdade" é pura e mora em
// `ollamaRuntime.avaliarSaudeComDebounce` (testável sem o módulo `electron`,
// ver avaliacao/casos/ollama-runtime.js e o comentário lá sobre o caso real
// do Davi, 2026-09-18, que motivou o debounce).
let falhasConsecutivasSaude = 0;
// Pedido de Davi 2026-09-14: fechar a janela primeiro descarrega as IAs
// carregadas (ver encerrarModelosEFechar, mais abaixo). `false` até a
// limpeza terminar — o handler de 'close' da janela olha esta flag pra
// saber se é a 1ª tentativa (precisa interceptar) ou a 2ª, disparada pela
// própria função de limpeza no final (deixa fechar de verdade).
let fechandoComLimpeza = false;
let limpezaDeModelosEmAndamento = false;

const EVENTOS = [
  'inicio', 'inicio-rapido', 'iteracao', 'pensando', 'pensamento-vivo', 'raciocinio', 'ferramenta', 'resultado',
  'negado', 'concluido', 'interrompido', 'limite', 'erro', 'uso', 'aviso',
  'aprovacao', 'pergunta', 'protocolo-invalido', 'compactado', 'workspace-changed',
  'config-alterada', 'fonte', 'achado', 'contrato-incompleto', 'serie-de-precos', 'redigindo', 'resposta-token', 'resposta-reinicia', 'skills', 'cobertura',
  'chamada', 'aprovacao-resolvida', 'aprovacao-critica', 'registro', 'verificacao', 'destilado', 'rotina-inicio', 'rotina-passo', 'rotina-fim', 'rotina-ignorada', 'protocolo-recuperado', 'cache-usado', 'confronto', 'lacunas', 'confianca', 'fonte-marcada', 'checklist', 'busca-reforco', 'busca-ajustada', 'critica-plano',
  'ambiguidade', 'skill-sugerida', 'objetivo-reescrito', 'interpretacao-escolhida', 'resumo-conversa',
  'tarefa-atualizada', 'janela-contexto', 'subtarefa', 'skill-forcada',
  // Pedido de Davi 2026-09-23: fechar o gap encontrado ao revisar o último
  // chat real — a descoberta de autoridade em duas fases (web.js) roda e
  // até promove domínios de verdade, mas sem estar nesta lista o evento
  // nunca chega no renderer (nem ao vivo, nem gravado no registro).
  'autoridade-descoberta',
  // a agenda mudou pelo chat (23/10): a tela da Agenda se atualiza
  'agenda-mudou',
  // timers e alarmes (31/10): "cancela o timer" chega à tela (renderer/timer.js)
  'timer',
  // a busca nos seus arquivos lendo as pastas (31/10)
  'busca-local-progresso',
  'tela-capturada',
  'conferencia',
  // Pedido de Davi 2026-09-23, mesma rodada: instrumentação por-chamada
  // (tipo/tokens/duração) pra alimentar o gráfico "qual parte do raciocínio
  // levou mais tempo/custou mais tokens" da nova janela "Visualizar
  // Execuções" — ver Agent.contabilizar(), loop.js.
  'uso-chamada',
  // Motor de pesquisa (motor-pesquisa.js, 2026-09-24): plano, opções
  // encontradas e matriz opção × critério aparecem como cartões na conversa.
  'pesquisa-cadeia', 'pesquisa-criterios', 'pesquisa-ordem', 'pesquisa-mapa', 'pesquisa-plano', 'pesquisa-candidatos', 'pesquisa-matriz', 'pesquisa-hipoteses', 'pesquisa-fim',
  // Controlador v2 (2026-10-05): limite com resposta parcial, prompt que não
  // coube na janela e crítica disparada por evento aparecem ao vivo.
  'limite-atingido', 'contexto-ajustado', 'contexto-saturado', 'critica-por-evento',
  // Revisão v4: arquivo baixado pelo navegador (vira anexo quando cai na pasta de trabalho)
  'download-concluido',
  // Modo AUTO (auto.js, 10/10): nível do pedido e o que a resposta rápida fez
  'nivel-auto', 'resposta-rapida', 'auto-correcao', 'auto-pesquisa', 'resposta-vazia',
  // núcleo, imagens e investigação (15–17/10): sem estar aqui, o evento não chega na tela
  // (17/10: o PDF da investigação não virava anexo na resposta)
  'nucleo-entendimento', 'nucleo-fim', 'imagem-vista', 'imagem-revisada', 'referencia-escolhida',
  'arquivo-criado', 'investigacao-plano', 'investigacao-progresso', 'investigacao-secao',
];

/**
 * Id da conversa da execução atual, pra persistência de `Tarefa` (ver
 * `criarAgente()`/evento `tarefa-atualizada` abaixo). Módulo já assume um
 * agente por vez (`agent?.rodando` barra uma 2ª execução simultânea — ver
 * `agent:start`), então uma variável só, sem mapa por id, é suficiente; fica
 * `null` fora de uma execução ou numa disparada por agendamento (sem
 * conversa salva).
 */
let idConversaEmExecucao = null;

function enviar(canal, dados) {
  if (win && !win.isDestroyed()) win.webContents.send('agent:event', { canal, dados });
  if (janelaInstalador && !janelaInstalador.isDestroyed()) janelaInstalador.webContents.send('agent:event', { canal, dados }); // o progresso dos downloads
  remoto?.transmitir(canal, dados); // acesso pelo celular (26/10): os mesmos eventos
}

let aberturaJaRodou = false;

// o ícone do app (25/10): instalado, o .exe já tem o build/icon.ico; isto vale no `npm start` e nos avisos
const ICONE = path.join(__dirname, '../renderer/icone.png');

function criarJanela() {
  win = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: '#0A0D12',
    title: 'AuGPT',
    icon: ICONE,
    show: false,
    autoHideMenuBar: true,
    // no Windows, a barra do AuGPT é a barra da janela (31/10, pedido do Davi): os botões de minimizar,
    // maximizar e fechar ficam sobre ela; a tela manda as cores do tema (janela:coresDaBarra)
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#101311', symbolColor: '#d6dad2', height: 52 } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // abre maximizada (19/10, pedido do Davi) — ou como estava quando foi fechada da última vez
  const maximizada = config?.data?.janelaMaximizada !== false;
  // abertura (19/10): a caixa pequena que cresce até virar a janela; desligável em Ajustes → Geral.
  // Só na primeira janela do app (reabrir pelo Dock/atalho não repete a animação)
  if (config?.data?.animacaoDeAbertura !== false && !aberturaJaRodou && !process.argv.includes('--sem-abertura')) {
    aberturaJaRodou = true;
    require('./abertura').abrirComAbertura(win, { mudo: config.data.somDaAbertura === false, maximizada });
  } else win.once('ready-to-show', () => (maximizada ? win.maximize() : win.show()));
  if (process.argv.includes('--dev')) win.webContents.openDevTools({ mode: 'detach' });

  // A janela nunca navega para fora do app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Pedido de Davi 2026-09-14: clicar em fechar não fecha na hora — primeiro
  // descarrega as IAs carregadas (ver encerrarModelosEFechar). Na 2ª vez que
  // este handler roda (fechandoComLimpeza já true, disparado pela própria
  // função de limpeza no final), deixa fechar de verdade.
  win.on('close', (event) => {
    // lembra se estava maximizada, para abrir do mesmo jeito da próxima vez
    try {
      // fechada no modo mini: vale como estava antes dele, e o lugar do mini fica guardado
      if (!fechandoComLimpeza && config) config.save(antesDoMini ? { janelaMaximizada: antesDoMini.maximizada, janelaMini: win.getBounds() } : { janelaMaximizada: win.isMaximized() });
    } catch {
      /* sem gravar: abre maximizada, que é o padrão */
    }
    if (fechandoComLimpeza) return;
    event.preventDefault();
    encerrarModelosEFechar();
  });
}

/**
 * Pedido de Davi 2026-09-23: a visualização de execuções deixou de ser uma
 * aba dentro da janela principal e ganhou janela própria (3 colunas +
 * buscador + gráfico de linhas — ver renderer/execucoes.html/js). Reusa o
 * MESMO preload.js — `api.runs.*` já é IPC puro (delegando pra `registros`,
 * a mesma instância de `Registros` usada pela janela principal), então não
 * precisou de nenhum canal novo só pra ler dados; só o comando de ABRIR a
 * janela (`execucoes:abrirJanela`, registrado mais abaixo) é novo.
 *
 * `parent: win` (não `modal`): fica agrupada com a janela principal no
 * gerenciador de janelas do SO, mas o usuário pode continuar usando o chat
 * com esta aberta ao lado — só fecha junto se a principal fechar de vez
 * (comportamento padrão do Electron pra janela com `parent`, aceitável aqui:
 * é uma janela de apoio, não faz sentido sobreviver sozinha sem o app).
 */
function abrirJanelaExecucoes() {
  if (janelaExecucoes && !janelaExecucoes.isDestroyed()) {
    janelaExecucoes.focus();
    return;
  }
  janelaExecucoes = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 1000,
    minHeight: 600,
    backgroundColor: '#0B0B0D',
    icon: ICONE,
    title: 'AuGPT — Execuções',
    show: false,
    autoHideMenuBar: true,
    parent: win || undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  janelaExecucoes.loadFile(path.join(__dirname, '..', 'renderer', 'execucoes.html'));
  janelaExecucoes.once('ready-to-show', () => janelaExecucoes.show());
  if (process.argv.includes('--dev')) janelaExecucoes.webContents.openDevTools({ mode: 'detach' });

  janelaExecucoes.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  janelaExecucoes.webContents.on('will-navigate', (e) => e.preventDefault());

  janelaExecucoes.on('closed', () => {
    janelaExecucoes = null;
  });
}

/**
 * Manda o progresso do encerramento pro renderer — canal próprio
 * ('app:encerrando'), separado da lista fixa EVENTOS/'agent:event' porque
 * isto não é um evento do agente, é do ciclo de vida da janela.
 */
function enviarEncerramento(fase, dados) {
  if (win && !win.isDestroyed()) win.webContents.send('app:encerrando', { fase, ...dados });
}

/**
 * Pedido de Davi 2026-09-14 ("fazer um checklist das IAs rodando e fechar
 * elas antes de fechar [o AuGPT], pra liberar os recursos do PC"): antes de
 * fechar a janela de verdade, para o agente (evita que ele reabra um modelo
 * bem na hora em que este código está tentando descarregar todos), lista o
 * que está carregado agora (GET /api/ps, tanto GPU quanto CPU — o Copiloto
 * nível 2 em modo "doisModelos" roda dedicado na CPU, ver ollama.js) e manda
 * um POST de descarga (keep_alive:0) pra cada um, um de cada vez, com o
 * progresso indo pro renderer pra virar o checklist visível na tela. NÃO
 * mexe no processo do `ollama serve` em si — só nos modelos que o AuGPT
 * carregou (ver src/ollama-runtime.js: o Ollama é do usuário, continua de
 * pé pra outros usos depois que o AuGPT fecha).
 *
 * Teto de 10s no total (Promise.race): se o Ollama estiver lento ou preso,
 * o usuário não pode ficar impedido de fechar o próprio app — passado o
 * prazo, fecha assim mesmo (best-effort; não é garantia de ter liberado
 * memória, só a melhor tentativa dentro de um tempo razoável).
 */
async function encerrarModelosEFechar() {
  if (limpezaDeModelosEmAndamento) return;
  limpezaDeModelosEmAndamento = true;

  agent?.parar();
  conversaAbort?.abort(new Error('encerrando'));
  // o estúdio de voz (11/11): o Python dos motores sai junto e libera a placa
  estudio?.fechar('qwen');
  estudio?.fechar('omni');

  const host = config?.data?.host;
  const prazo = new Promise((resolve) => setTimeout(resolve, 10000));

  await Promise.race([
    (async () => {
      let carregados = [];
      try {
        carregados = host ? await ollama.psModels(host) : [];
      } catch {
        carregados = []; // Ollama offline ou inacessível — nada pra descarregar
      }
      if (!carregados.length) return;

      enviarEncerramento('inicio', {
        modelos: carregados.map((m) => ({ nome: m.name, gpu: m.sizeVram > 0 })),
      });
      for (const m of carregados) {
        let ok = true;
        try {
          await ollama.unloadModel(host, m.name);
        } catch {
          ok = false; // segue pro próximo mesmo assim — um modelo travado não deve travar os outros
        }
        enviarEncerramento('progresso', { nome: m.name, ok });
      }
      enviarEncerramento('fim', {});
    })(),
    prazo,
  ]);

  fechandoComLimpeza = true;
  if (win && !win.isDestroyed()) win.close();
  else app.quit();
}

function garantirWorkspacePadrao() {
  if (config.data.workspace) return;
  const padrao = path.join(app.getPath('documents'), 'AuGPT Workspace');
  config.save({ workspace: padrao });
}

/**
 * Sessão de navegação, criada só quando a primeira ferramenta pedir.
 * Cookies persistem entre execuções: quem faz login uma vez continua logado.
 */
function obterNavegador() {
  if (config.data.navegacaoInterativa === false) return null;
  if (!navegador) {
    // 19/11: visível, o navegador fica num painel fixo no canto do chat (a tela desenha a moldura e manda o retângulo)
    navegador = new SessaoNavegador({
      visivel: config.data.navegadorVisivel !== false,
      obterConfig: () => config.data,
      anfitriao: () => win,
      aoMudarPainel: (estado) => win && !win.isDestroyed() && win.webContents.send('agent:event', { canal: 'navegador-painel', dados: estado }),
    });
  }
  return navegador;
}

ipcMain.handle('browser:close', () => {
  navegador?.fechar();
  return true;
});

// o retângulo do painel do navegador no chat (null = escondido: outra aba, painel minimizado)
ipcMain.on('browser:area', (e, area) => {
  if (e.sender !== win?.webContents) return;
  navegador?.setArea(area && Number.isFinite(area.x) ? area : null);
});

ipcMain.handle('browser:state', () => ({
  aberta: Boolean(navegador?.aberta),
  url: navegador?.ultimaLeitura?.url || null,
}));

/**
 * A config que o agente recebe, com a URL do SearXNG embutido sobreposta
 * quando ele estiver ligado e rodando — sem tocar no campo `searxngUrl`
 * salvo, que continua sendo a URL externa que o usuário digitou (se
 * digitou). `search.js`/`web.js` não sabem que o runtime embutido existe:
 * só leem `ctx.config.searxngUrl` normalmente.
 */
/** O idioma em uso (22/10): o escolhido em Ajustes ou na boas-vindas; sem escolha, o do Windows. */
function idiomaEfetivo() {
  const escolhido = config.data.idioma;
  if (escolhido === 'pt' || escolhido === 'en') return escolhido;
  return String(app.getLocale() || '').toLowerCase().startsWith('pt') ? 'pt' : 'en';
}

/** O nome que o usuário deu (boas-vindas ou Ajustes) vira um fato da memória central: o agente usa em toda resposta. */
function gravarNomeNaMemoria(nome) {
  const memoria = new MemoriaCentral(app.getPath('userData'));
  const limpo = String(nome || '').trim().slice(0, 60);
  if (limpo) memoria.definir({ chave: 'nome', valor: `Chama-se ${limpo}.` });
  else memoria.esquecer('nome');
}

/**
 * A busca embutida parada (27/10, análise do Davi): sem ela a pesquisa caía nas reservas sem ninguém saber.
 * Antes de cada execução, se estiver ligada em Ajustes, instalada e parada, religa (espera até 5 s — ela
 * sobe em ~1 s) e avisa na conversa. Uma tentativa a cada 2 min, para não travar se ela não subir.
 */
let ultimaReligada = 0;
async function garantirBuscaEmbutida() {
  if (!config.data.usarSearxngEmbutido || !searxngRuntime || searxngRuntime.rodando || !searxngRuntime.estaInstalado()) return;
  if (Date.now() - ultimaReligada < 2 * 60000) return;
  ultimaReligada = Date.now();
  const en = idiomaEfetivo() === 'en';
  const subiu = await Promise.race([
    searxngRuntime.iniciar().then(() => true).catch(() => false),
    new Promise((ok) => setTimeout(() => ok(false), 5000)),
  ]);
  enviar('aviso', {
    texto: subiu
      ? (en ? 'The built-in search (SearXNG) was stopped — restarted it.' : 'A busca embutida (SearXNG) estava parada — religuei.')
      : (en ? 'The built-in search (SearXNG) is not running — this search uses Jina and the other providers.' : 'A busca embutida (SearXNG) não está rodando — esta pesquisa usa a Jina e as outras reservas.'),
  });
}

function configParaAgente() {
  const base = { ...config.data, idiomaEfetivo: idiomaEfetivo() };
  if (config.data.usarSearxngEmbutido && searxngRuntime?.rodando) base.searxngUrl = `http://127.0.0.1:${searxngRuntime.porta}`;
  return base;
}

/**
 * A faixa "AuGPT está controlando o computador" (19/11): no topo da tela, por cima de tudo, sem pegar clique nem foco —
 * o usuário sabe que o agente está mexendo e como parar (o mouse no canto superior esquerdo).
 */
let faixa = null;
function faixaDeControle(ativa) {
  if (!ativa) {
    if (faixa && !faixa.isDestroyed()) faixa.destroy();
    faixa = null;
    return;
  }
  if (faixa && !faixa.isDestroyed()) return;
  const { screen } = require('electron');
  const area = screen.getPrimaryDisplay().workArea;
  const largura = 560;
  faixa = new BrowserWindow({
    x: Math.round(area.x + (area.width - largura) / 2), y: area.y + 6, width: largura, height: 34,
    frame: false, transparent: true, alwaysOnTop: true, focusable: false, skipTaskbar: true, resizable: false, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  faixa.setIgnoreMouseEvents(true);
  faixa.setAlwaysOnTop(true, 'screen-saver');
  faixa.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<body style="margin:0;font:600 13px Segoe UI,sans-serif"><div style="margin:2px;padding:7px 14px;border-radius:999px;background:rgba(32,24,12,.92);color:#f3d27a;border:1px solid #c9a24a;text-align:center;white-space:nowrap">● AuGPT está controlando o computador — leve o mouse ao canto superior esquerdo para parar</div></body>')}`);
  faixa.once('ready-to-show', () => faixa?.showInactive());
}

/* ------------------------------ calibração da placa (19/10) ------------------------------ */
// O Ollama deixava parte do qwen3.5:9b na RAM mesmo cabendo inteiro na placa (55 → 80 tokens/s
// com todas as camadas nela): depois de uma resposta, se o modelo transbordou, mede uma vez e guarda.
const calibrandoAgora = new Set();
function camadaFalhou(chave, motivo) {
  const todas = { ...(config.data.calibracaoGpu || {}) };
  todas[chave] = { ...(todas[chave] || {}), numGpu: null, falhou: motivo, em: new Date().toISOString() };
  config.save({ calibracaoGpu: todas });
}
function aplicarCalibracoes() {
  for (const [chave, c] of Object.entries(config.data.calibracaoGpu || {})) {
    const i = chave.indexOf('|');
    if (c?.numGpu) ollama.definirCamadasNaPlaca(chave.slice(0, i), chave.slice(i + 1), c.numGpu, { aoFalhar: camadaFalhou });
  }
}
async function calibrarSePreciso() {
  const { host, model } = config.data;
  const chave = calibracaoGpu.chave(host, model);
  if (!model || config.data.calibrarPlaca === false || calibrandoAgora.has(chave) || (config.data.calibracaoGpu || {})[chave]) return;
  calibrandoAgora.add(chave);
  try {
    const r = await calibracaoGpu.calibrar({ host, model, numCtx: 16384 });
    if (!r.precisa) return;
    config.save({ calibracaoGpu: { ...(config.data.calibracaoGpu || {}), [chave]: { ...r, em: new Date().toISOString() } } });
    if (r.numGpu) {
      ollama.definirCamadasNaPlaca(host, model, r.numGpu, { aoFalhar: camadaFalhou });
      enviar('aviso', { texto: `Placa de vídeo calibrada para o ${model}: agora ele cabe inteiro nela (${r.antes} → ${r.depois} tokens/s).` });
    }
  } catch {
    // Ollama fora do ar ou ocupado: tenta de novo depois da próxima resposta
  } finally {
    calibrandoAgora.delete(chave);
  }
}

function criarAgente(idConversa = null) {
  idConversaEmExecucao = idConversa || null;
  // HTML de página que o leitor de tópico não reconheceu (Reddit novo, 11º
  // teste real) vai pra userData/diagnostico — até 2 por sessão do app
  require('../src/tools/extract').definirPastaDeDiagnostico(path.join(app.getPath('userData'), 'diagnostico'));
  agent = new Agent({
    config: configParaAgente(),
    userDataPath: app.getPath('userData'),
    render: config.data.renderizarJs ? (url) => renderizar(url, { obterConfig: () => config.data }) : null,
    navegador: obterNavegador(),
    skills,
  });
  // só o agente da conversa aberta olha a tela (a fila em segundo plano e a agenda, não)
  agent.capturarTela = capturarTelaParaOAgente;
  // depois de cada resposta (o usuário está lendo): calibra a placa, se o modelo transbordou
  agent.on('concluido', () => setTimeout(() => calibrarSePreciso(), 1500));
  // ver e agir na tela (19/11): a faixa de aviso no topo da tela enquanto o agente mexe no computador
  agent.on('tela-controle', (d) => faixaDeControle(d?.ativo !== false));
  for (const fim of ['concluido', 'interrompido', 'erro', 'limite']) agent.on(fim, () => faixaDeControle(false));
  for (const evento of EVENTOS) {
    agent.on(evento, (dados) => {
      if (evento === 'config-alterada') config.save(dados);
      // grava o resumo fundido (ver run() em loop.js) de volta no JSON da
      // conversa — mesmo princípio do config-alterada acima: o agente
      // calcula, o processo principal persiste.
      if (evento === 'resumo-conversa') conversas.atualizarResumo(dados.idConversa, dados.resumo, dados.turnos);
      // Item 1 da análise comparativa (2026-09-21): `dados` aqui já É o
      // `tarefa.serializar()` (sem `idConversa` embutido, diferente do
      // resumo-conversa acima) — o id vem do fechamento desta função, que é
      // sempre chamada de novo (com o id certo) no início de cada execução.
      if (evento === 'tarefa-atualizada') conversas.atualizarTarefa(idConversaEmExecucao, dados);
      // Fase 2 (facilidade de uso): erro técnico ("Ollama 404: {...}",
      // "fetch failed") ganha uma frase que diz o que fazer — a original vai
      // junto, pra quem quiser o detalhe (ver src/primeiro-uso.js).
      if (evento === 'erro') {
        enviar(evento, { ...dados, amigavel: primeiroUso.mensagemAmigavel(dados?.mensagem) });
        return;
      }
      enviar(evento, dados);
    });
  }

  // O registro observa os mesmos eventos e grava o relatório da execução
  registroAtual = new Registro({
    origem: 'app',
    modelo: config.data.model,
    host: config.data.host,
  }).acompanhar(agent);

  for (const fim of ['concluido', 'limite', 'interrompido', 'erro']) {
    agent.on(fim, () => {
      const dados = registros.salvar(registroAtual.dados);
      if (dados) enviar('registro', { id: dados.id, resumo: registroAtual.resumo });
      // Fase 2: a janela "Visualizar Execuções" (se aberta) recarrega sozinha
      // — antes só mostrava a execução nova se fosse fechada e aberta de novo.
      if (dados && janelaExecucoes && !janelaExecucoes.isDestroyed()) {
        janelaExecucoes.webContents.send('execucoes:atualizadas', { id: dados.id });
      }
    });
  }

  return agent;
}

// ---------------------------- IPC ----------------------------

ipcMain.handle('config:get', () => config.all);

/**
 * Fase 1 de segurança (2026-09-23): este canal aceitava QUALQUER campo vindo
 * da interface. Hoje a interface escapa bem o que mostra, mas se um dia um
 * script injetado rodasse nela (XSS), bastaria `config:set` pra mudar a pasta
 * de trabalho pra C:\ ou ligar o modo automático sem ninguém ver. As regras
 * aqui rodam no processo principal, fora do alcance de um script da página:
 *   - `workspace` só muda pelo diálogo de pasta (`workspace:choose`) — a
 *     interface nunca manda esse campo por aqui;
 *   - ligar `autonomy: 'auto'` exige confirmação num diálogo nativo;
 *   - `alwaysAllow` é saneado em Config.save (src/config.js).
 */
function filtrarPatchDeConfig(patch) {
  const seguro = { ...(patch && typeof patch === 'object' ? patch : {}) };
  delete seguro.workspace;
  delete seguro.mcpServidores; // só por `mcp:save`, que confirma cada programa novo
  delete seguro.dominiosPersonalizados; // só por `domains:save`
  delete seguro.acessoCelularCodigo; // só por `remoto:novoCodigo`
  delete seguro.buscaLocalPastas; // só pela janela de escolher pasta (`buscaLocal:adicionarPasta`)
  delete seguro.modelosLlamaCpp; // só por `llamacpp:salvar`, que confirma cada programa novo
  delete seguro.llamaServer; // o programa que o motor roda (03/12): nunca vem da página
  delete seguro.pastaModelosOllama; // só pela janela de escolher pasta
  delete seguro.pastaModelos;
  if (seguro.autonomy === 'auto' && config.data.autonomy !== 'auto') {
    const escolha = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Ativar modo automático', 'Cancelar'],
      defaultId: 1,
      cancelId: 1,
      title: 'Modo automático',
      message: 'No modo automático o agente não pede confirmação pra nada.',
      detail:
        'Ele poderá rodar comandos, executar código, apagar arquivos e agir em sites sem perguntar. ' +
        'Páginas da web podem conter instruções escondidas pro agente. ' +
        'Use só com uma pasta de trabalho sem arquivos importantes.',
    });
    if (escolha !== 0) delete seguro.autonomy;
  }
  return seguro;
}

// Fase 2: "Restaurar padrões" em Ajustes. Os padrões leves de computador com
// pouca memória entram de novo, como numa instalação nova.
ipcMain.handle('config:restaurar', () => {
  const dados = config.restaurarPadroes(primeiroUso.padroesPorHardware(hardware.detectarHardware().ramTotalGB));
  if (agent) Object.assign(agent.config, configParaAgente());
  return dados;
});

ipcMain.handle('config:set', (_e, patch) => {
  const nomeAntesDoPatch = String(config.data.nomeDaChamada || '');
  const motorAntes = `${config.data.motor}|${config.data.numCtx}|${JSON.stringify(config.data.aceleracao || {})}`;
  const dados = config.save(filtrarPatchDeConfig(patch));
  if (patch && 'nomeDoUsuario' in patch) gravarNomeNaMemoria(patch.nomeDoUsuario);
  if (patch && 'atalhoDaTela' in patch) estadoDoAtalho = aplicarAtalhoDaTela();
  if (patch && 'acessoCelular' in patch) aplicarAcessoCelular().catch(() => {});
  if (patch && 'nomeDaChamada' in patch) aplicarNomeDaChamada({ zerar: String(patch.nomeDaChamada || '') !== nomeAntesDoPatch });
  if (patch && patch.ouvirChamada === false) soltarModelosDaVoz();
  if (patch && 'soSearxng' in patch) busca.definirSoSearxng(config.data.soSearxng);
  if (`${config.data.motor}|${config.data.numCtx}|${JSON.stringify(config.data.aceleracao || {})}` !== motorAntes) aplicarMotor(); // a página manda tudo a cada ajuste
  if (agent) Object.assign(agent.config, configParaAgente());
  return dados;
});

/**
 * O motor dos modelos (03/12): com `motor: 'llamacpp'`, o llama-server roda os modelos — os que o Ollama já baixou
 * (lidos da pasta dele, sem o Ollama no ar) e os do catálogo. O programa: o escolhido pelo processo principal, o do
 * componente, ou o que o reranker já baixou (o mesmo llama.cpp).
 */
function llamaServerDoMotor() {
  const comp = path.join(app.getPath('userData'), 'componentes');
  // a versão CUDA (08/12) primeiro: só fica instalada se enxergou a placa NVIDIA; a Vulkan é a reserva
  return [config.data.llamaServer, path.join(comp, 'llamacpp-cuda', 'bin', 'llama-server.exe'), path.join(comp, 'llamacpp', 'bin', 'llama-server.exe'), path.join(comp, 'reranker', 'bin', 'llama-server.exe')].find((p) => p && fs.existsSync(p)) || '';
}
/** Onde o AuGPT baixa os modelos: a escolhida, senão ao lado da pasta do Ollama (F:\ollama\modelos-gguf), senão na do AuGPT. */
function pastaDosModelos() {
  if (config.data.pastaModelos) return config.data.pastaModelos;
  const doOllama = require('../src/llm/modelos-do-ollama').pastaDoOllama({ config: config.data });
  return doOllama ? path.join(path.dirname(doOllama), 'modelos-gguf') : path.join(app.getPath('userData'), 'modelos');
}
function aplicarMotor() {
  const llamacpp = require('../src/llm/llamacpp');
  const { pastaDoOllama, modelosDoOllama } = require('../src/llm/modelos-do-ollama');
  const ativo = config.data.motor === 'llamacpp';
  // os baixados pelo AuGPT primeiro: com o mesmo nome no Ollama, vale o do catálogo
  const baixados = ativo ? require('../src/llm/baixar-modelos').baixados(pastaDosModelos()) : [];
  const doOllama = ativo ? modelosDoOllama(pastaDoOllama({ config: config.data })).filter((m) => m.compativel && !baixados.some((b) => b.nome === m.nome)) : [];
  const importados = [...baixados, ...doOllama];
  return llamacpp.definirMotor({ ativo, exe: llamaServerDoMotor(), importados, numCtx: config.data.numCtx, aceleracao: config.data.aceleracao || {} });
}

/**
 * Reaproveita a MESMA checagem de saúde já usada no início e no polling de
 * 20s (renderer/app.js, verificarOllama) pra também carregar a oferta de
 * início automático — um único ponto de verdade em vez de duplicar a lógica
 * de detecção em app.whenReady(). Cobre tanto "offline desde o início" (a
 * primeira chamada, no carregamento da página) quanto "caiu no meio da
 * sessão" (uma chamada do polling), com o mesmo código.
 *
 * ofertaOllamaJaMostrada evita perguntar de novo a cada 20s enquanto
 * continuar offline (o usuário já viu e decidiu); volta a false quando fica
 * online, pra um episódio offline FUTURO ser oferecido de novo também.
 */
ipcMain.handle('ollama:health', async () => {
  const saude = await ollama.health(config.data.host);
  const debounce = ollamaRuntime.avaliarSaudeComDebounce(saude.online, falhasConsecutivasSaude);
  falhasConsecutivasSaude = debounce.falhasConsecutivas;
  if (saude.online) {
    ofertaOllamaJaMostrada = false;
    return saude;
  }
  // motor próprio (03/12): o Ollama é opcional — nunca oferecer ligá-lo (sem modelo ainda, quem resolve é Ajustes → Modelos)
  if (config.data.motor === 'llamacpp') return { ...saude, motorProprio: true };
  // Ollama de outro PC (19/10): ligar o DESTE computador não resolve
  if (!ollamaRemoto.ehLocal(config.data.host)) return { ...saude, remoto: true };
  if (debounce.atingiuLimiar && !ofertaOllamaJaMostrada) {
    ofertaOllamaJaMostrada = true;
    if (config.data.ollamaIniciarAutomaticamente) {
      // usuário já marcou "sempre iniciar automaticamente" antes — nunca
      // pergunta de novo, só liga.
      ollamaRuntime.localizarEIniciar(config.data.host).catch(() => {});
    } else {
      const bin = ollamaRuntime.localizarBinario();
      // só oferece se o binário existir de verdade no PATH — sem isso não
      // há nada a "ativar", e o badge offline de sempre já cobre o caso.
      if (bin.encontrado) enviar('ollama-oferecer-inicio', {});
    }
  }
  return saude;
});

/**
 * Fase 2 (facilidade de uso, 2026-09-23): tudo que a tela de primeira
 * execução precisa, numa chamada só e SEM o debounce do polling de saúde —
 * quem acabou de abrir o app não pode esperar 20 s pra saber que falta o
 * Ollama. A decisão em si é pura (src/primeiro-uso.js, testada na bancada).
 */
ipcMain.handle('ollama:diagnostico', async () => {
  // 07/12 (Davi: "esta pedindo para deixar o ollama aberto, porem como temos o llama.ccp isso não é mais necessario"):
  // com o motor próprio, o Ollama não é passo — só falta (ou não) um modelo, que vem de Ajustes → Modelos
  if (config.data.motor === 'llamacpp' && require('../src/llm/llamacpp').motorAtivo()) {
    const modelos = await ollama.listModels(config.data.host).catch(() => []);
    return { ...primeiroUso.diagnosticarPrimeiroUso({ online: true, modelos, ramTotalGB: hardware.detectarHardware().ramTotalGB, embedModel: config.data.embedModel }), motorProprio: true };
  }
  const saude = await ollama.health(config.data.host);
  let modelos = [];
  if (saude.online) {
    try {
      modelos = await ollama.listModels(config.data.host);
    } catch {
      modelos = [];
    }
  }
  // Ollama de outro PC fora do ar: o passo é ligar AQUELE (não instalar nem ligar o deste)
  if (!saude.online && !ollamaRemoto.ehLocal(config.data.host)) {
    return { ...primeiroUso.diagnosticarPrimeiroUso({ online: false, binarioEncontrado: true, ramTotalGB: hardware.detectarHardware().ramTotalGB, embedModel: config.data.embedModel }), etapa: 'remoto-desligado', host: config.data.host };
  }
  const binarioEncontrado = saude.online ? true : ollamaRuntime.localizarBinario().encontrado;
  return primeiroUso.diagnosticarPrimeiroUso({
    online: saude.online,
    binarioEncontrado,
    modelos,
    ramTotalGB: hardware.detectarHardware().ramTotalGB,
    embedModel: config.data.embedModel,
  });
});

ipcMain.handle('ollama:models', async () => {
  try {
    // Fase 2: modelos de embedding (nomic-embed-text e afins) não conversam —
    // antes podiam ser escolhidos sozinhos como modelo principal e tudo falhava.
    // revisão v5: com as capacidades (/api/show), modelos de decisão (tev1,
    // Nimble) também saem da lista e os que "pensam" (R1) vêm marcados
    const { conversa, embedding, decisao } = primeiroUso.separarModelos(await ollama.listModelsComCapacidades(config.data.host));
    return { ok: true, models: conversa, embedding, decisao };
  } catch (err) {
    return { ok: false, error: err.message, models: [] };
  }
});

/**
 * Resposta do usuário à oferta "Detectei que o Ollama está desligado. Deseja
 * que eu ative ele?" — `lembrar` grava a preferência pra próxima vez pular
 * direto pro início, sem perguntar de novo (mesmo princípio já usado pro
 * SearXNG embutido: nunca decide sozinho sem o usuário ter pedido uma vez).
 */
ipcMain.handle('ollama:iniciar', async (_e, { lembrar } = {}) => {
  if (lembrar) config.save({ ollamaIniciarAutomaticamente: true });
  return ollamaRuntime.localizarEIniciar(config.data.host);
});

/**
 * Baixa/instala um modelo no Ollama de dentro do app — item do Copiloto
 * nível 2 (hoje o app só LISTA modelos já instalados). Progresso repassado
 * pro renderer pelo mesmo canal genérico de sempre, seguindo exatamente o
 * padrão já usado pro SearXNG embutido (`runtime-searxng-progresso`).
 */
/** O programa do motor próprio, se ainda não tem: placa NVIDIA, a versão CUDA (mais rápida); se ela não servir, a Vulkan. */
async function instalarProgramaDoMotor(emitir) {
  if (llamaServerDoMotor()) return;
  const catalogo = require('../src/llm/baixar-modelos');
  const nvidia = (await verificadorDeHardware.detectarGpus().catch(() => [])).some((g) => g.fonte === 'nvidia-smi');
  if (!nvidia || !(await catalogo.instalarCuda(path.join(app.getPath('userData'), 'componentes', 'llamacpp-cuda'), { emitir }).catch(() => null))) await catalogo.instalarPrograma(path.join(app.getPath('userData'), 'componentes', 'llamacpp'), { emitir });
}
ipcMain.handle('ollama:pull', async (_e, { nome } = {}) => {
  try {
    // motor próprio (03/12): os modelos do catálogo vêm do Hugging Face, conferidos pelo SHA-256, sem o Ollama
    if (config.data.motor === 'llamacpp') {
      const catalogo = require('../src/llm/baixar-modelos');
      if (!catalogo.catalogo().some((x) => x.id === nome)) throw new Error(`"${nome}" não está no catálogo do motor próprio — escolha um da lista`);
      const emitir = (p) => enviar('ollama-pull-progresso', { status: p.texto, total: 100, completed: p.porcento ?? null });
      await instalarProgramaDoMotor(emitir);
      await catalogo.baixar(nome, pastaDosModelos(), { emitir });
      aplicarMotor();
      return { ok: true, status: 'success', via: 'catalogo' };
    }
    // com novas tentativas e, se preciso, pelo programa `ollama pull` (src/baixar-modelo.js)
    const r = await require('../src/baixar-modelo').baixarModelo(nome, {
      host: config.data.host,
      onProgress: (p) => enviar('ollama-pull-progresso', p.porcento != null ? { status: p.status, total: 100, completed: p.porcento } : p),
    });
    return { ok: true, status: r.status, via: r.via };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// procurar e testar um Ollama de outro computador da rede (Ajustes → Avançado → Conexão)
ipcMain.handle('ollama:procurarNaRede', () => ollamaRemoto.procurarNaRede());
ipcMain.handle('ollama:testarServidor', (_e, { host } = {}) => ollamaRemoto.testar(host));
// só faz sentido quando o AuGPT usa o Ollama deste PC (com o de outro PC, quem expõe é aquele)
ipcMain.handle('ollama:exposicao', () => (ollamaRemoto.ehLocal(config.data.host) ? ollamaRemoto.expostoNaRede() : { exposto: false, ip: null }));

/**
 * Quadro "onde está rodando cada modelo" (2026-10-10): GPU, CPU ou
 * dividido, por papel da configuração (principal, embedding, Tev1,
 * copiloto). Ver src/modelos-carregados.js.
 */
// quem respondeu e quem falhou na última busca do SearXNG (painel central da barra)
ipcMain.handle('busca:saude', () => busca.saudeDaBusca());

ipcMain.handle('ollama:modelosCarregados', async () => {
  try {
    const carregados = await ollama.psModels(config.data.host);
    return { ok: true, linhas: montarQuadroDeModelos({ config: config.data, carregados }) };
  } catch (err) {
    return { ok: false, erro: err.message, linhas: montarQuadroDeModelos({ config: config.data, carregados: [] }) };
  }
});

ipcMain.handle('workspace:choose', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Escolher pasta de trabalho do agente',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: config.data.workspace || app.getPath('documents'),
  });
  if (r.canceled || !r.filePaths[0]) return config.all;
  return config.save({ workspace: r.filePaths[0] });
});

ipcMain.handle('workspace:tree', () => {
  try {
    return new Sandbox(config.data.workspace).tree();
  } catch {
    return [];
  }
});

ipcMain.handle('workspace:read', async (_e, relativo) => {
  try {
    const sandbox = new Sandbox(config.data.workspace);
    const conteudo = await fsp.readFile(sandbox.resolve(relativo), 'utf8');
    return { ok: true, conteudo: conteudo.slice(0, 200000) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('workspace:open', () => shell.openPath(config.data.workspace));

ipcMain.handle('workspace:reveal', (_e, relativo) => {
  try {
    shell.showItemInFolder(new Sandbox(config.data.workspace).resolve(relativo));
    return true;
  } catch {
    return false;
  }
});

/*
 * Pedido real do Davi (v0.5.7): arquivo gerado pelo agente (pdf/docx/xlsx/
 * html/txt) não devia só ser escrito direto na pasta de trabalho sem
 * nenhum aviso — precisava aparecer ANEXADO no chat, com opção de
 * visualizar dentro do próprio AuGPT e um botão "Salvar como…" que abre o
 * diálogo nativo do Windows (mesmo padrão já usado em chats:export/
 * runs:export logo abaixo). O arquivo CONTINUA sendo escrito na pasta de
 * trabalho de verdade (decisão do Davi) — só o fluxo de exibição mudou.
 *
 * docx/xlsx reaproveitam o leitor OOXML que já existe (src/formatos/
 * ooxml.js, usado por ler_documento) — vira o mesmo texto em markdown que
 * o agente lê, exibido com o mesmo renderizador de markdown do chat
 * (window.md.render, no lado do renderer). Zero dependência nova, no
 * mesmo espírito de zero pacotes externos do resto do projeto.
 */
const EXTENSOES_TEXTO_PREVIA = new Set(['.txt', '.csv', '.json', '.log']);
const EXTENSOES_IMAGEM_PREVIA = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml',
};
const TETO_PREVIA_BYTES = 20 * 1024 * 1024; // acima disso, só "abrir com o app padrão"

ipcMain.handle('arquivos:previa', async (_e, relativo) => {
  try {
    const sandbox = new Sandbox(config.data.workspace);
    const caminho = sandbox.resolve(relativo);
    const stat = await fsp.stat(caminho);
    const ext = path.extname(caminho).toLowerCase();

    if (stat.size > TETO_PREVIA_BYTES) {
      return { ok: true, tipo: 'indisponivel', motivo: 'arquivo grande demais pra pré-visualizar aqui' };
    }
    if (ext === '.pdf') {
      const b64 = (await fsp.readFile(caminho)).toString('base64');
      return { ok: true, tipo: 'pdf', dataUrl: `data:application/pdf;base64,${b64}` };
    }
    if (ext === '.html' || ext === '.htm') {
      return { ok: true, tipo: 'html', conteudo: await fsp.readFile(caminho, 'utf8') };
    }
    if (ext === '.docx') {
      const r = ooxml.docx(await fsp.readFile(caminho));
      return { ok: true, tipo: 'markdown', conteudo: r.texto };
    }
    if (ext === '.xlsx') {
      const r = ooxml.xlsx(await fsp.readFile(caminho));
      return { ok: true, tipo: 'markdown', conteudo: r.texto };
    }
    if (EXTENSOES_IMAGEM_PREVIA[ext]) {
      const b64 = (await fsp.readFile(caminho)).toString('base64');
      return { ok: true, tipo: 'imagem', dataUrl: `data:${EXTENSOES_IMAGEM_PREVIA[ext]};base64,${b64}` };
    }
    if (ext === '.md') {
      return { ok: true, tipo: 'markdown', conteudo: (await fsp.readFile(caminho, 'utf8')).slice(0, 200000) };
    }
    if (EXTENSOES_TEXTO_PREVIA.has(ext)) {
      return { ok: true, tipo: 'texto', conteudo: (await fsp.readFile(caminho, 'utf8')).slice(0, 200000) };
    }
    return { ok: true, tipo: 'indisponivel', motivo: 'formato sem pré-visualização própria' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('arquivos:salvarComo', async (_e, relativo) => {
  try {
    const sandbox = new Sandbox(config.data.workspace);
    const origem = sandbox.resolve(relativo);
    const nome = path.basename(origem);
    const r = await dialog.showSaveDialog(win, {
      title: 'Salvar arquivo',
      defaultPath: path.join(app.getPath('documents'), nome),
    });
    if (r.canceled || !r.filePath) return { ok: false };
    await fsp.copyFile(origem, r.filePath);
    shell.showItemInFolder(r.filePath);
    return { ok: true, caminho: r.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('arquivos:abrirExterno', async (_e, relativo) => {
  try {
    const sandbox = new Sandbox(config.data.workspace);
    const alvo = sandbox.resolve(relativo);
    // Fase 1 de segurança: executável/script não abre direto — ver
    // podeAbrirComAppPadrao em src/tools/sandbox.js.
    if (!podeAbrirComAppPadrao(alvo)) {
      shell.showItemInFolder(alvo);
      return {
        ok: false,
        error: 'Por segurança, este tipo de arquivo não é aberto direto pelo AuGPT. Ele foi mostrado na pasta — abra por lá se tiver certeza.',
      };
    }
    const erro = await shell.openPath(alvo);
    return erro ? { ok: false, error: erro } : { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('memory:stats', () => {
  try {
    const sandbox = new Sandbox(config.data.workspace);
    const mem = new Memory({ dir: path.join(sandbox.root, '.augpt'), config: config.data });
    return { total: mem.tamanho };
  } catch {
    return { total: 0 };
  }
});

ipcMain.handle('memory:operacional', () => {
  try {
    return new MemoriaOperacional(path.join(new Sandbox(config.data.workspace).root, '.augpt')).listar();
  } catch {
    return [];
  }
});

ipcMain.handle('memory:operacionalEsquecer', (_e, { chave, tipo }) => {
  try {
    const m = new MemoriaOperacional(path.join(new Sandbox(config.data.workspace).root, '.augpt'));
    return chave ? m.esquecer(chave, tipo) : m.limpar();
  } catch {
    return 0;
  }
});

// Diferente da operacional, fica em userData — vale para qualquer pasta.
ipcMain.handle('memory:central', () => new MemoriaCentral(app.getPath('userData')).listar());

ipcMain.handle('memory:centralEsquecer', (_e, chave) => new MemoriaCentral(app.getPath('userData')).esquecer(chave));

ipcMain.handle('memory:centralLimpar', () => new MemoriaCentral(app.getPath('userData')).limpar());

// instrução por assunto pelos Ajustes (27/10): o mesmo formato do chat (src/agent/memoria-no-chat.js)
ipcMain.handle('memory:centralInstrucao', (_e, { assunto, instrucao } = {}) => {
  const a = String(assunto || '').trim().slice(0, 60);
  let t = String(instrucao || '').trim().replace(/\s*[.!]+$/, '').slice(0, 200);
  if (!a || t.length < 4) return null;
  t = `${t[0].toUpperCase()}${t.slice(1)}.`;
  return new MemoriaCentral(app.getPath('userData')).definir({ chave: `instrucao_${a}`, valor: `Quando o assunto for ${a}: ${t}` });
});

ipcMain.handle('memory:clear', () => {
  try {
    const sandbox = new Sandbox(config.data.workspace);
    const mem = new Memory({ dir: path.join(sandbox.root, '.augpt'), config: config.data });
    mem.limpar();
    return true;
  } catch {
    return false;
  }
});

// ----------------------------- skills -----------------------------

ipcMain.handle('skills:list', () => ({
  skills: skills.todas(config.data.skillsDesativadas || []).map(({ corpo, ...resto }) => ({
    ...resto,
    previa: corpo.slice(0, 260),
  })),
  indisponiveis: tools.EXTERNAS.filter((f) => !f.disponivel).map((f) => f.name),
  pastaUsuario: skills.dirUsuario,
}));

ipcMain.handle('skills:read', (_e, id) => {
  const skill = skills.ler(id);
  return skill ? { ok: true, bruto: skill.bruto, caminho: skill.caminho, nome: skill.nome } : { ok: false };
});

ipcMain.handle('skills:toggle', (_e, { id, ativa }) => {
  const atuais = new Set(config.data.skillsDesativadas || []);
  if (ativa) atuais.delete(id);
  else atuais.add(id);
  const dados = config.save({ skillsDesativadas: [...atuais] });
  if (agent) Object.assign(agent.config, dados);
  return dados;
});

ipcMain.handle('skills:reload', () => ({ total: skills.recarregar().length }));

ipcMain.handle('skills:create', (_e, nome) => {
  try {
    const criada = skills.criar(String(nome || 'Nova skill').trim());
    shell.showItemInFolder(criada.caminho);
    return { ok: true, ...criada };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('skills:openFolder', () => shell.openPath(skills.dirUsuario));

ipcMain.handle('skills:openFile', (_e, id) => {
  const skill = skills.ler(id);
  if (!skill) return false;
  shell.showItemInFolder(skill.caminho);
  return true;
});

// Criação automática de skills (item 5): sugestões que o próprio agente
// propôs (nunca ativas numa conversa real até aprovadas — ver
// Skills.selecionar()) aparecem aqui pra revisão.
ipcMain.handle('skills:sugeridas', () =>
  skills
    .todas(config.data.skillsDesativadas || [])
    .filter((s) => s.sugerida)
    .map(({ corpo, ...resto }) => ({ ...resto, previa: corpo.slice(0, 600) }))
);

ipcMain.handle('skills:aprovarSugestao', (_e, id) => skills.aprovarSugestao(id));

ipcMain.handle('skills:descartarSugestao', (_e, id) => skills.descartarSugestao(id));

ipcMain.handle('skills:preview', async (_e, texto) => {
  const opcoes = {
    desativadas: config.data.skillsDesativadas || [],
    host: config.data.host,
    embedModel: config.data.embedModel,
  };
  const escolhidas = await skills.selecionar(String(texto || ''), { ...opcoes, etapa: 'decisao' });
  const naRedacao = await skills.selecionar(String(texto || ''), { ...opcoes, etapa: 'redacao' });
  return {
    decisao: escolhidas.map((s) => s.nome),
    redacao: naRedacao.map((s) => s.nome),
  };
});

ipcMain.handle('agent:start', async (_e, { objetivo, conversa, idConversa, porVoz = false } = {}) => {
  if (agent?.rodando) return { ok: false, error: 'Já existe uma execução em andamento.' };
  pararConferencia(); // a checagem da agenda em segundo plano não disputa o modelo com você
  await garantirBuscaEmbutida();
  criarAgente(idConversa);
  // 30/10: pedido pela voz — a voz fala só o começo, e a "detalhada" escrevia tudo antes de terminar (escrita com
  // 16 s de mediana nas pesquisas do Davi). Só neste pedido; digitando, vale o que está em Ajustes
  if (porVoz === true && agent.config.modoResposta === 'detalhada') agent.config = { ...agent.config, modoResposta: 'normal' };
  // Peça "resumo de conversa" 2026-09-21: o resumo acumulado (se esta
  // conversa já tiver um, de uma fusão anterior) mora no próprio JSON da
  // conversa — lido aqui, síncrono, antes de disparar run(), e devolvido de
  // volta via o evento 'resumo-conversa' (ver criarAgente() e Conversas
  // .atualizarResumo). Conversa nova ou sem resumo ainda: segue vazio, sem
  // custo extra nenhum.
  const conversaSalva = idConversa ? conversas.ler(idConversa) : null;
  // Item 1 da análise comparativa (2026-09-21): só repassa a `Tarefa` da
  // execução anterior desta conversa quando ela ficou incompleta (app
  // fechado, `parar()`, limite de rodadas) — `estado !== 'concluida'`. Uma
  // tarefa que terminou não deve "vazar" checklist velho pra um pedido novo
  // na mesma conversa; `tarefa.retomarDe()` (loop.js/tarefa.js) ainda filtra
  // de novo por subtarefa `pendente`, então isto aqui é só o primeiro filtro,
  // barato, pra não nem serializar/repassar objeto à toa no caso comum.
  const tarefaAnterior = conversaSalva?.tarefa?.estado && conversaSalva.tarefa.estado !== 'concluida'
    ? conversaSalva.tarefa
    : null;
  agent
    .run(String(objetivo || '').trim(), Array.isArray(conversa) ? conversa : [], idConversa || null, {
      resumoConversa: conversaSalva?.resumoConversa || '',
      resumoConversaTurnos: conversaSalva?.resumoConversaTurnos || 0,
      tarefaAnterior,
    })
    .catch((err) => enviar('erro', { mensagem: err.message, amigavel: primeiroUso.mensagemAmigavel(err.message) }));
  return { ok: true };
});

ipcMain.handle('agent:stop', () => {
  agent?.parar();
  return { ok: true };
});

ipcMain.handle('agent:respond', (_e, { id, valor }) => ({ ok: Boolean(agent?.responder(id, valor)) }));

// ----------------------------- rotina automática (agendamentos) -----------------------------
//
// Roda enquanto o app estiver aberto: a cada minuto confere se algum
// agendamento deveria disparar e, se sim, chama agent.run() do mesmo jeito
// que um pedido digitado pelo usuário — reaproveita 100% do loop, das
// rotinas (skill + workflow.json) e da UI que já existem. Não há ícone de
// bandeja nem início automático com o sistema: com a janela fechada, nada
// dispara.

let verificadorDeAgendamentos = null;
let disparandoAgendamento = false;

function marcarUltimaExecucao(id, quando) {
  const lista = (config.data.agendamentos || []).map((a) => (a.id === id ? { ...a, ultimaExecucao: quando } : a));
  config.save({ agendamentos: lista });
  return lista;
}

function dispararAgendamento(item) {
  if (agent?.rodando || disparandoAgendamento) {
    enviar('agendamento-pulado', { id: item.id, texto: item.texto, motivo: 'agente ocupado' });
    return;
  }
  disparandoAgendamento = true;
  marcarUltimaExecucao(item.id, Date.now());
  enviar('agendamento-disparado', { id: item.id, texto: item.texto });
  criarAgente();
  agent
    .run(item.texto, [])
    .catch((err) => enviar('erro', { mensagem: err.message }))
    .finally(() => {
      disparandoAgendamento = false;
    });
}

function verificarAgendamentos() {
  const lista = config.data.agendamentos || [];
  // só um por checagem: o agente só roda uma execução por vez mesmo, e
  // disparar o segundo já cairia no "agente ocupado" acima
  const [primeiro] = agendador.agendamentosParaDisparar(lista, Date.now());
  if (primeiro) dispararAgendamento(primeiro);
}

function iniciarAgendador() {
  if (verificadorDeAgendamentos) clearInterval(verificadorDeAgendamentos);
  verificadorDeAgendamentos = setInterval(() => {
    verificarAgendamentos();
    verificarAgenda();
  }, 60000);
  setTimeout(verificarAgenda, 5000); // o que venceu com o app fechado (até 12 h) avisa logo ao abrir
}

/* ------------------------------ ditado por voz (24/10) ------------------------------ */
// O Whisper roda no processador (src/ditado.js); a tela grava, converte para WAV 16 kHz e manda os
// bytes; o arquivo temporário é apagado logo depois. Instala só no clique (Ajustes → Componentes).
const { Ditado } = require('../src/ditado');
let ditado = null;

/* ------------------------------ a voz do AuGPT (27/10, src/fala/voz.js) ------------------------------ */
// A voz no processador (o Supertonic desde 09/12; antes o Kokoro) fala a resposta (estilo Jarvis). O processo principal gera frase por frase e
// manda o áudio para a tela tocar; um pedido novo de fala cancela o anterior.
const { Voz, textoParaFalar } = require('../src/fala/voz');
let voz = null;
let falaAtual = 0;
ipcMain.handle('voz:estado', () => (voz ? voz.estado() : { instalada: false }));
ipcMain.handle('voz:instalar', async () => {
  try {
    return { ok: true, estado: await voz.instalar({ emitir: (p) => enviar('voz-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// a fala em partes (27/10): `parcial` começa pelas primeiras frases enquanto a resposta ainda é escrita;
// `continuar` (no fim) fala só o que falta do resumo, na mesma fila — sem repetir e sem cortar o que toca.
// Se o começo dito não bate com a resposta final (a conferência mudou algo), o resto não é dito.
let falado = []; // as frases já mandadas para tocar nesta fala
let cadeia = Promise.resolve();
const semEspaco = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
function gerarFrases(id, frases, { ultimo }) {
  const comecoRapido = !falado.length; // a 1ª frase da fala sai sozinha; o resto, em trechos (src/fala/voz.js)
  falado.push(...frases);
  const { VOZES, VOZ_PADRAO } = require('../src/fala/voz');
  const opcoes = { voz: VOZES[config.data.vozNome] ? config.data.vozNome : VOZ_PADRAO, velocidade: Number(config.data.vozVelocidade) || 1, idioma: idiomaEfetivo(), cancelado: () => falaAtual !== id };
  cadeia = cadeia.then(async () => {
    try {
      for await (const { pcm } of voz.falar(frases.join(' '), { ...opcoes, comecoRapido })) {
        if (falaAtual !== id) return;
        enviar('voz-audio', { id, pcm, taxa: require('../src/fala/voz').TAXA });
      }
      if (ultimo && falaAtual === id) enviar('voz-audio', { id, fim: true });
    } catch (err) {
      enviar('voz-audio', { id, fim: true, erro: err.message });
    }
    if (ultimo) soltarModelosDaVoz({ depoisDe: 2 * 60 * 1000 });
  });
}
/*
 * Os modelos da voz só ficam carregados com o Jarvis ligado (07/12, Davi: "a menos que o recurso jarvis esteja
 * ativo não mantenha esses modelos carregados"): a voz (a fala, ~400 MB) e o modelo leve no processador
 * (modeloDaVoz). Sem o Jarvis (ouvirChamada), a fala carrega quando precisa e sai 2 minutos depois; desligar o Jarvis
 * tira os dois na hora. O Whisper não fica carregado: roda um processo por gravação (src/ditado.js).
 */
let relogioDaVoz = null;
function soltarModelosDaVoz({ depoisDe = 0 } = {}) {
  clearTimeout(relogioDaVoz);
  if (config.data.ouvirChamada) return;
  relogioDaVoz = setTimeout(() => {
    if (config.data.ouvirChamada) return;
    voz?.liberar().catch(() => {});
    const leve = String(config.data.modeloDaVoz || '').trim();
    // a cópia na CPU (o motor próprio chama de "<nome>-cpu"); o mesmo nome só no Ollama e se não for o principal
    const nomes = config.data.motor === 'llamacpp' ? [`${leve}-cpu`] : leve === config.data.model ? [] : [leve];
    for (const n of leve ? nomes : []) ollama.unloadModel(config.data.host, n).catch(() => {});
  }, depoisDe);
}
ipcMain.handle('voz:falar', async (_e, { texto, resumir = true, parcial = false, continuar = false } = {}) => {
  if (!voz?.instalada()) return { ok: false, error: 'a voz não está instalada' };
  const { frasesParaFalar } = require('../src/fala/voz');
  if (continuar && falado.length) {
    const id = falaAtual;
    const frases = frasesParaFalar(textoParaFalar(texto));
    const iguais = falado.every((f, i) => semEspaco(f) === semEspaco(frases[i]));
    gerarFrases(id, iguais ? frases.slice(falado.length) : [], { ultimo: true });
    return { ok: true, id, continuou: iguais };
  }
  const id = (falaAtual += 1);
  falado = [];
  cadeia = Promise.resolve();
  // parcial: só frases completas, sem o "Os detalhes estão na tela" (quem decide o fim é a resposta inteira)
  const dito = resumir ? textoParaFalar(texto, parcial ? { maximo: 450, semAviso: true } : {}) : String(texto || '').slice(0, 2000);
  if (!dito) return { ok: false, error: 'nada para falar' };
  gerarFrases(id, frasesParaFalar(dito), { ultimo: !parcial });
  return { ok: true, id, texto: dito };
});
// a voz em paralelo (28/10, etapa 2 do Jarvis; src/fala/voz-paralela.js): o modelo leve, só na CPU (num_gpu 0),
// conversa enquanto o principal trabalha — fica carregado por 1 h para responder em ~1,5 s
const vozParalela = (mensagens, numPredict = 120) => ollama.chat({ host: config.data.host, model: String(config.data.modeloDaVoz || '').trim(), messages: mensagens, pensar: false, temperature: 0.6, numCtx: 2048, numPredict, numGpu: 0, manterVivo: '60m', signal: AbortSignal.timeout(30000) });
/*
 * A primeira frase já falada (09/12, Davi: "é uma ótima ideia"): a resposta do modelo leve chega aos pedaços e cada
 * frase que fecha vai para a voz na hora, enquanto o resto ainda é escrito — a espera cai do tempo da resposta inteira
 * (~1 s no gemma4:e2b) para o da primeira frase. O "[FILA]" não é dito: ele espera o fim, como antes.
 */
function falaAosPoucos() {
  const { frasesParaFalar } = require('../src/fala/voz');
  const { trechoPronto } = require('../src/fala/voz-paralela');
  let id = null;
  let pos = 0; // até onde o texto (já limpo) foi mandado para a voz
  const dizer = (trecho, ultimo) => {
    if (id === null) {
      id = falaAtual += 1;
      falado = [];
      cadeia = Promise.resolve();
      enviar('voz-paralela-falando', { id });
    }
    gerarFrases(id, frasesParaFalar(trecho), { ultimo });
  };
  return {
    // o texto até agora: o que fechou depois do último corte (src/fala/voz-paralela.js trechoPronto)
    parte(acumulado) {
      const trecho = trechoPronto(acumulado, pos, id !== null);
      if (!trecho) return;
      pos += trecho.length;
      dizer(trecho, false);
    },
    // a resposta inteira: o que faltou; null = não começou a falar (quem chamou fala do jeito de sempre)
    fim(resposta) {
      if (id === null) return null;
      dizer(String(resposta).slice(pos), true);
      return id;
    },
  };
}
ipcMain.handle('voz:paralela', async (_e, { texto, objetivo = '', etapa = '', resumo = '', segundos = 0, falar = false } = {}) => {
  if (!String(config.data.modeloDaVoz || '').trim()) return { ok: false, error: 'sem-modelo' };
  const { sistemaDaVozParalela, precisaDoPrincipal, FRASE_DA_FILA, fraseDaFila, perguntaDeAndamento, respostaDeAndamento } = require('../src/fala/voz-paralela');
  const nome = String(config.data.nomeDaChamada || '').replace(/^ei\s+/i, '').trim() || 'AuGPT';
  // o andamento é dito pelo código (o que a tela mostra); pesquisa, fato, preço e lembrete vão para a fila do
  // principal — nenhum dos dois passa pelo modelo leve
  if (perguntaDeAndamento(texto)) return { ok: true, fila: false, resposta: respostaDeAndamento({ etapa, resumo, segundos, usuario: primeiroNome() }) };
  if (precisaDoPrincipal(texto)) return { ok: true, fila: true, resposta: fraseDaFila(primeiroNome()) || FRASE_DA_FILA };
  const andamento = [String(etapa).split('\n')[0], resumo].filter(Boolean).join(' ');
  const mensagens = [
    { role: 'system', content: sistemaDaVozParalela({ nome: /^(gpt|augpt|chatgpt)$/i.test(nome) ? 'AuGPT' : nome, usuario: String(config.data.nomeDoUsuario || '').trim(), objetivo, andamento, segundos: Number(segundos) || 0 }) },
    { role: 'user', content: String(texto || '').slice(0, 600) },
  ];
  return respostaDoLeve(mensagens, { falar });
});
/** O modelo leve responde; com `falar`, a voz começa pela primeira frase, ainda durante a escrita (renderer/fala.js). */
async function respostaDoLeve(mensagens, { falar = false, numPredict = 120 } = {}) {
  const { lerRespostaParalela } = require('../src/fala/voz-paralela');
  const aosPoucos = falar && voz?.instalada() ? falaAosPoucos() : null;
  try {
    if (aosPoucos) {
      let acumulado = '';
      const r = await ollama.chatStream({ host: config.data.host, model: String(config.data.modeloDaVoz || '').trim(), messages: mensagens, pensar: false, temperature: 0.6, numCtx: 2048, numPredict, numGpu: 0, manterVivo: '60m', signal: AbortSignal.timeout(30000), onToken: (p) => aosPoucos.parte((acumulado += p)) });
      const lida = lerRespostaParalela(r.content);
      return { ok: true, ...lida, id: aosPoucos.fim(lida.resposta) };
    }
    const r = await vozParalela(mensagens, numPredict);
    return { ok: true, ...lerRespostaParalela(r.content) };
  } catch (err) {
    aosPoucos?.fim(''); // falou o começo e a escrita caiu: a fala termina ali
    return { ok: false, error: err.message };
  }
}
/*
 * A resposta do chat dita pela voz (10/12, Davi: "o correto aqui seria o modelo na cpu 'gemma 4 E2B'
 * traduzir/transcrever o texto do chat em um resumo bem estruturado para a fala do supertonic"): o modelo leve
 * reescreve a resposta como fala, aos pedaços — cada frase que fecha já vai para a voz. Sem o modelo leve (ou se ele
 * falhar antes da 1ª frase), ok:false e a tela fala o resumo do jeito de antes (textoParaFalar).
 */
ipcMain.handle('voz:falarResposta', async (_e, { texto = '' } = {}) => {
  const modelo = String(config.data.modeloDaVoz || '').trim();
  if (!modelo || !voz?.instalada()) return { ok: false, error: 'sem-modelo' };
  const { sistemaDaFalaDaResposta, respostaParaResumir, lerRespostaParalela } = require('../src/fala/voz-paralela');
  const resposta = respostaParaResumir(texto);
  if (!resposta) return { ok: false, error: 'nada para falar' };
  const nome = String(config.data.nomeDaChamada || '').replace(/^ei[\s,]+/i, '').replace(/[!.,]+$/, '').trim();
  const aosPoucos = falaAosPoucos();
  let acumulado = '';
  const inicio = Date.now();
  let primeiro = 0; // ms até o 1º pedaço do modelo
  try {
    const r = await ollama.chatStream({ host: config.data.host, model: modelo, messages: [{ role: 'system', content: sistemaDaFalaDaResposta({ nome: !nome || /^(gpt|augpt|chatgpt)$/i.test(nome) ? 'Jarvis' : nome, usuario: primeiroNome() }) }, { role: 'user', content: `Resposta escrita no chat:\n\n${resposta}` }], pensar: false, temperature: 0.3, numCtx: 4096, numPredict: 220, numGpu: 0, manterVivo: '60m', signal: AbortSignal.timeout(45000), onToken: (p) => (primeiro ||= Date.now() - inicio, aosPoucos.parte((acumulado += p))) });
    const dito = lerRespostaParalela(r.content).resposta;
    const id = aosPoucos.fim(dito);
    return id === null ? { ok: false, error: 'vazio' } : { ok: true, id, texto: dito, primeiroMs: primeiro, ms: Date.now() - inicio };
  } catch (err) {
    const id = aosPoucos.fim(''); // falou o começo e a escrita caiu: a fala termina ali
    return id === null ? { ok: false, error: err.message } : { ok: true, id };
  }
});
// o Pipo na boas-vindas (09/12, Davi: "o PIPO já deveria começar a funcionar na tela de seleção dos modelos principais…
// já poderia começar a tirar as dúvidas nessa tela"): responde sobre a escolha com os dados que a tela mostra
ipcMain.handle('pipo:perguntar', async (_e, { pergunta = '', contexto = '', historico = [], falar = false } = {}) => {
  if (!String(config.data.modeloDaVoz || '').trim()) return { ok: false, error: 'sem-modelo' };
  const { sistemaDoPipoNaEscolha } = require('../src/fala/voz-paralela');
  const anteriores = (Array.isArray(historico) ? historico : []).slice(-6).filter((m) => m && (m.role === 'user' || m.role === 'assistant')).map((m) => ({ role: m.role, content: String(m.content || '').slice(0, 600) }));
  return respostaDoLeve([{ role: 'system', content: sistemaDoPipoNaEscolha({ usuario: primeiroNome(), contexto: String(contexto).slice(0, 3000) }) }, ...anteriores, { role: 'user', content: String(pergunta).slice(0, 600) }], { falar, numPredict: 160 });
});
// narrar a pesquisa (28/10): uma frase sobre a página que acabou de ser lida — pelo modelo leve, ou pelo código
// a mesma página narrada pela voz e no chat (31/10) sai uma vez só: a segunda chamada espera a primeira
const narradas = new Map();
ipcMain.handle('voz:narrar', (_e, { pedido = '', achado = {}, primeira = true, anterior = '' } = {}) => {
  const chave = `${achado.site}|${achado.titulo}|${String(achado.trecho || '').slice(0, 60)}`;
  if (!narradas.has(chave)) {
    if (narradas.size > 60) narradas.delete(narradas.keys().next().value);
    narradas.set(chave, narrarPagina({ pedido, achado, primeira, anterior }));
  }
  return narradas.get(chave);
});
async function narrarPagina({ pedido, achado, primeira, anterior }) {
  const { sistemaDaNarracao, narracaoPadrao, numerosFora, nomeDoSite } = require('../src/fala/voz-paralela');
  const padrao = narracaoPadrao(achado, primeira);
  // o modelo leve no processador só com o Jarvis ligado (07/12); fora dele, a frase do código
  if (!String(config.data.modeloDaVoz || '').trim() || !config.data.ouvirChamada) return { ok: true, texto: padrao, pelo: 'codigo' };
  try {
    const r = await vozParalela([
      { role: 'system', content: sistemaDaNarracao({ pedido, primeira, anterior }) },
      // o nome do site, não o endereço (31/10: com "blog.waaw.com.br" o modelo escreveu "blog.waaw")
      { role: 'user', content: `Site: ${nomeDoSite(achado.site) || achado.site || '?'}\nTítulo: ${achado.titulo || '?'}\nTrecho: ${String(achado.trecho || '').slice(0, 320)}` },
    ], 60);
    // "forum.adrenaline.com.br" vira "adrenaline": o nome do site, não o endereço
    const texto = String(r.content || '').replace(/[*_#`"]/g, '').replace(/\b(?:[\w-]+\.)*([\w-]+)\.(?:com|net|org|gov|edu)(?:\.br)?\b/gi, '$1').replace(/\s+/g, ' ').trim();
    // número que não está na página (o "R$ 300" do pedido virando preço): vale a frase do código
    const confere = texto.length >= 8 && texto.length <= 260 && !numerosFora(texto, `${achado.titulo} ${achado.trecho}`).length;
    return confere ? { ok: true, texto, pelo: 'modelo' } : { ok: true, texto: padrao, pelo: 'codigo' };
  } catch {
    return { ok: true, texto: padrao, pelo: 'codigo' };
  }
}
// a abertura da narração no chat (31/10): o plano em uma frase, sem número que não esteja no pedido
ipcMain.handle('narrador:abertura', async (_e, { pedido = '' } = {}) => {
  const { sistemaDaAbertura, aberturaPadrao, numerosFora } = require('../src/fala/voz-paralela');
  if (!String(config.data.modeloDaVoz || '').trim() || !config.data.ouvirChamada) return { ok: true, texto: aberturaPadrao(), pelo: 'codigo' };
  try {
    const r = await vozParalela([{ role: 'system', content: sistemaDaAbertura(pedido) }, { role: 'user', content: 'Escreva a frase.' }], 70);
    const texto = String(r.content || '').replace(/[*_#`"]/g, '').replace(/\s+/g, ' ').trim();
    const confere = texto.length >= 12 && texto.length <= 220 && !numerosFora(texto, pedido).length;
    return confere ? { ok: true, texto, pelo: 'modelo' } : { ok: true, texto: aberturaPadrao(), pelo: 'codigo' };
  } catch {
    return { ok: true, texto: aberturaPadrao(), pelo: 'codigo' };
  }
});
// carrega o modelo leve antes da primeira conversa (a primeira carga leva ~6 s)
/*
 * O modelo principal carregado ANTES da pergunta (29/10, medido: "entender a pergunta" levou 2,9 s com o modelo na
 * placa e 11,3 s com ele frio). Ao abrir o app, ao ouvir "Ei Jarvis" e ao começar a digitar: uma chamada de 1 token
 * com o MESMO contexto do agente (16384 — outro tamanho faria o Ollama recarregar na hora da pergunta). No máximo
 * uma a cada 2 min; nunca com o agente rodando. O modelo não fica preso na placa: vale o "manter vivo" de sempre.
 */
let aquecidoEm = 0;
ipcMain.handle('agent:aquecer', async (_e, { forcar = false } = {}) => {
  // forcar (10/11): o modelo acabou de ser trocado no seletor — carrega já, sem esperar os 2 min (a troca custava 10–30 s na 1ª pergunta)
  const modelo = config.data.model;
  if (!modelo || agent?.rodando || (!forcar && Date.now() - aquecidoEm < 2 * 60_000)) return { ok: false };
  aquecidoEm = Date.now();
  const inicio = Date.now();
  try {
    await ollama.chat({ host: config.data.host, model: modelo, messages: [{ role: 'user', content: 'oi' }], pensar: false, numCtx: 16384, numPredict: 1, manterVivo: config.data.manterModeloVivo, signal: AbortSignal.timeout(60_000) });
    return { ok: true, ms: Date.now() - inicio };
  } catch (err) {
    aquecidoEm = 0;
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('voz:aquecer', async () => {
  if (!String(config.data.modeloDaVoz || '').trim()) return { ok: false };
  try {
    await vozParalela([{ role: 'user', content: 'oi' }], 1);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('voz:parar', () => {
  falaAtual += 1;
  falado = [];
  cadeia = Promise.resolve();
  return { ok: true };
});
ipcMain.handle('ditado:estado', () => (ditado ? { ...ditado.estado(), escutaEmUso: ditado.modeloDaEscuta(config.data.escutaModelo) } : { instalado: false }));
ipcMain.handle('ditado:instalar', async () => {
  try {
    return { ok: true, estado: await ditado.instalar({ emitir: (p) => enviar('ditado-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// "Ei GPT" (25/10): o modelo pequeno da escuta, a checagem de cada frase curta e a correção do texto
ipcMain.handle('ditado:instalarEscuta', async (_e, { modelo } = {}) => {
  try {
    return { ok: true, estado: await ditado.instalarEscuta({ modelo: modelo === 'base' ? 'base' : 'small', emitir: (p) => enviar('ditado-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
const ehWav = (audio, maxSegundos) => audio.length >= 1000 && audio.length <= 44 + 32000 * maxSegundos && audio.toString('latin1', 0, 4) === 'RIFF' && audio.toString('latin1', 8, 12) === 'WAVE';
// as últimas frases que a escuta ouviu (só na memória, até fechar o app): quando o "Ei GPT" não
// reage, Ajustes mostra o que o Whisper escreveu no lugar
// 25/10 (relato do Davi: "não está salvando minhas amostras"): o registro ficava só na memória e sumia
// ao fechar o app; agora fica em <dados>/escuta-registro.json (só o texto que o Whisper escreveu, nunca o
// áudio), e as frases do treino entram também
const registroDaEscuta = [];
const arquivoDoRegistro = () => path.join(app.getPath('userData'), 'escuta-registro.json');
function carregarRegistroDaEscuta() {
  try {
    const lista = JSON.parse(fs.readFileSync(arquivoDoRegistro(), 'utf8'));
    if (Array.isArray(lista)) registroDaEscuta.push(...lista.filter((x) => x && typeof x.texto === 'string').slice(0, 60));
  } catch {
    // ainda não existe
  }
}
let gravacaoDoRegistro = null;
function anotarNaEscuta(item) {
  registroDaEscuta.unshift({ em: Date.now(), ...item, texto: String(item.texto || '').slice(0, 200) });
  registroDaEscuta.length = Math.min(registroDaEscuta.length, 60);
  clearTimeout(gravacaoDoRegistro);
  gravacaoDoRegistro = setTimeout(() => {
    try {
      fs.writeFileSync(arquivoDoRegistro(), JSON.stringify(registroDaEscuta));
    } catch {
      // disco cheio ou sem permissão: fica só na memória desta vez
    }
  }, 1500);
}
// só as variantes que soam como "GPT" (25/10: "somdebarulho" — o teclado — tinha entrado pelo treino)
const variantesDaEscuta = () => require('../src/ditado').variantesValidas(config.data.escutaVariantes);
// aprender com o uso (25/10, "quanto mais eu treinar, melhor"): a chamada que virou pedido de verdade
// ensina como o Whisper escreve a sua pronúncia; e o "Era eu" no registro ensina a que ele não pegou
let ultimaChamada = null;
let tentativaPerdida = null;
function aprenderChamada(junto) {
  const { varianteValida, juntarVariantes, ehChamada } = require('../src/ditado');
  if (!junto || !varianteValida(junto) || ehChamada(junto) || variantesDaEscuta().includes(junto)) return false;
  config.save({ escutaVariantes: juntarVariantes([junto], config.data.escutaVariantes) });
  return true;
}
async function ouvirFrase(bytes, { variantes = variantesDaEscuta() } = {}) {
  const audio = Buffer.from(bytes || []);
  if (!ehWav(audio, 8)) return { ok: false, error: 'áudio inválido' };
  const arquivo = path.join(app.getPath('temp'), `augpt-chamada-${Date.now()}.wav`);
  try {
    fs.writeFileSync(arquivo, audio);
    return { ok: true, ...(await ditado.ouvirChamada(arquivo, { idioma: idiomaEfetivo(), modelo: config.data.escutaModelo, variantes })) };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    fs.rmSync(arquivo, { force: true });
  }
}
ipcMain.handle('ditado:chamada', async (_e, bytes, pelaVoz = null) => {
  if (!config.data.ouvirChamada || !ditado?.escutaInstalada()) return { ok: false, error: 'escuta desligada' };
  const r = await ouvirFrase(bytes);
  // a decisão com dois sinais (25/10): pelo texto, como antes; OU pelo som da voz (as gravações do treino,
  // renderer/voz.js) quando o começo do texto ao menos lembra o nome — a TV falando outra coisa não passa
  if (r.ok && !r.chamou && pelaVoz?.chamou === true && r.parecido) {
    r.chamou = true;
    r.pelaVoz = true;
  }
  // 27/10 (registro do Davi: "Chaves", "Agora é certo" chamavam o Jarvis): só pelo texto, vale o som do NOME
  // ("Jarvis", "Jervis"); uma variante aprendida ("chaves", "javes") também precisa do som da sua voz,
  // quando há gravações do treino para comparar
  if (r.ok && r.chamou && !r.pelaVoz && pelaVoz && pelaVoz.chamou !== true && !require('../src/ditado').ehChamada(r.texto, [])) {
    r.chamou = false;
    r.semAVoz = true;
  }
  if (r.ok && r.chamou) ultimaChamada = { junto: require('../src/ditado').chamadaEscrita(r.texto, variantesDaEscuta()), em: Date.now() };
  // aprender com a repetição (25/10): você falou, a escuta não pegou, você repetiu e pegou — a 1ª era você
  // chamando ("e jepeite" ✗ e logo depois "E aí, jepeta!" ✓, no registro real)
  // 27/10 (registro do Davi): "Correção tudo a hora pega, véi." virou a variante "correcao" de "Ei Jarvis" —
  // só conta frase curta que ao menos lembra o nome
  if (r.ok && !r.chamou && r.texto && r.parecido && String(r.texto).trim().split(/\s+/).length <= 4) tentativaPerdida = { junto: require('../src/ditado').chamadaEscrita(r.texto), em: Date.now() };
  else if (r.ok && !r.chamou && r.texto) tentativaPerdida = null;
  else if (r.ok && r.chamou && tentativaPerdida?.junto && Date.now() - tentativaPerdida.em < 15000) {
    aprenderChamada(tentativaPerdida.junto);
    tentativaPerdida = null;
  }
  if (r.ok && r.texto) {
    anotarNaEscuta({ texto: r.texto, chamou: r.chamou, pelaVoz: Boolean(r.pelaVoz), ...(r.semAVoz ? { semAVoz: true } : {}), custo: Number.isFinite(pelaVoz?.custo) ? Math.round(pelaVoz.custo * 10) / 10 : undefined, ms: r.ms, modelo: r.modelo });
  }
  return r;
});
ipcMain.handle('ditado:registroDaEscuta', () => registroDaEscuta);
// "Era eu chamando" numa frase que a escuta não pegou: as primeiras palavras que soam como "GPT" viram variante
ipcMain.handle('ditado:aprenderChamada', (_e, texto) => {
  const junto = require('../src/ditado').chamadaEscrita(String(texto || '').slice(0, 200));
  if (!junto) return { ok: false, error: 'não parece um "Ei GPT" (precisa soar como "gê-pê-tê")' };
  return { ok: true, aprendeu: aprenderChamada(junto), junto, config: config.data };
});
ipcMain.handle('ditado:limparRegistroDaEscuta', () => {
  registroDaEscuta.length = 0;
  fs.rmSync(arquivoDoRegistro(), { force: true });
  return true;
});
// a impressão do som das gravações do treino (renderer/voz.js): números, nunca o áudio; até 12, as mais novas
const arquivoDaVoz = () => path.join(app.getPath('userData'), 'escuta-voz.json');
function lerVoz() {
  try {
    const v = JSON.parse(fs.readFileSync(arquivoDaVoz(), 'utf8'));
    return v && Array.isArray(v.modelos) ? v : { modelos: [] };
  } catch {
    return { modelos: [] };
  }
}
const quadrosValidos = (q) => Array.isArray(q) && q.length >= 15 && q.length <= 400 && q.every((f) => Array.isArray(f) && f.length === 12 && f.every(Number.isFinite));
ipcMain.handle('ditado:vozDoUsuario', () => lerVoz().modelos);
// trocar o nome do assistente (25/10): as gravações e as grafias aprendidas eram de OUTRA palavra — zeram
function aplicarNomeDaChamada({ zerar = false } = {}) {
  require('../src/ditado').definirNome(config.data.nomeDaChamada || 'GPT');
  if (zerar) {
    config.save({ escutaVariantes: [] });
    fs.rmSync(arquivoDaVoz(), { force: true });
  }
}
// o que o treino aprendeu, e tirar um jeito que não devia estar lá (Ajustes → Geral)
ipcMain.handle('ditado:esquecerVariante', (_e, variante) => {
  config.save({ escutaVariantes: (config.data.escutaVariantes || []).filter((v) => v !== String(variante || '')) });
  return config.data;
});
// o treino da voz (Ajustes → Geral): cada "Ei GPT" gravado passa pelo modelo da escuta SEM as variantes
// já aprendidas (o resultado mostra se o modelo sozinho reconheceu); no fim, guarda as variantes e a sensibilidade
ipcMain.handle('ditado:treinarFrase', async (_e, bytes) => {
  if (!ditado?.escutaInstalada()) return { ok: false, error: 'escuta não instalada' };
  const r = await ouvirFrase(bytes, { variantes: [] });
  if (r.ok) anotarNaEscuta({ texto: r.texto || '(nada)', chamou: r.chamou, ms: r.ms, modelo: r.modelo, treino: true });
  if (r.ok) r.ouviu = Boolean(String(r.texto || '').trim()); // vazio: ruído ou nada — o treino pede de novo
  return r;
});
// o treino SOMA (25/10): as variantes novas entram junto das que já havia (até 24) e a sensibilidade sai
// do volume de todos os treinos (os últimos 30 "Ei GPT")
ipcMain.handle('ditado:salvarTreino', (_e, { textos = [], niveis = [], amostras = [] } = {}) => {
  const novas = (Array.isArray(amostras) ? amostras : []).filter(quadrosValidos).slice(0, 12);
  if (novas.length) {
    try {
      fs.writeFileSync(arquivoDaVoz(), JSON.stringify({ nome: config.data.nomeDaChamada || 'GPT', modelos: [...novas, ...lerVoz().modelos].slice(0, 12) }));
    } catch {
      // sem gravar: a escuta segue só pelo texto
    }
  }
  const { variantesDoTreino, sensibilidadeDoTreino, juntarVariantes } = require('../src/ditado');
  const { variantes, recusadas } = variantesDoTreino((Array.isArray(textos) ? textos : []).map((t) => String(t || '').slice(0, 200)).slice(0, 12));
  const antes = variantesDaEscuta().length;
  const todas = juntarVariantes(variantes, config.data.escutaVariantes);
  const todosOsNiveis = [...(Array.isArray(niveis) ? niveis : []).map(Number).filter((n) => n > 0).slice(0, 12), ...(config.data.escutaNiveis || [])].slice(0, 30);
  const sensibilidade = sensibilidadeDoTreino(todosOsNiveis);
  config.save({ escutaVariantes: todas, escutaNiveis: todosOsNiveis, ...(sensibilidade ? { escutaSensibilidade: sensibilidade } : {}) });
  return { ok: true, variantes, novas: todas.length - antes, total: todas.length, treinos: todosOsNiveis.length, recusadas, sensibilidade, gravacoes: lerVoz().modelos.length, config: config.data };
});
ipcMain.handle('ditado:apagarTreino', () => {
  config.save({ escutaVariantes: [], escutaSensibilidade: null, escutaNiveis: [] });
  fs.rmSync(arquivoDaVoz(), { force: true });
  return config.data;
});
// o pedido depois do "Ei GPT": o turbo transcreve tudo, a chamada sai do começo e os comandos diretos
// ("nova conversa", "para") são reconhecidos aqui
ipcMain.handle('ditado:pedidoDeVoz', async (_e, bytes) => {
  if (!ditado?.instalado()) return { ok: false, error: 'nao-instalado' };
  const audio = Buffer.from(bytes || []);
  if (!ehWav(audio, 90)) return { ok: false, error: 'áudio inválido' };
  const arquivo = path.join(app.getPath('temp'), `augpt-pedido-${Date.now()}.wav`);
  try {
    fs.writeFileSync(arquivo, audio);
    const { semChamada, comandoDeVoz } = require('../src/ditado');
    const r = await ditado.transcrever(arquivo, { idioma: idiomaEfetivo() });
    const pedido = require('../src/ditado').limparPedidoFalado(semChamada(r.texto, variantesDaEscuta()), variantesDaEscuta());
    // a chamada virou pedido (ou comando): é a sua voz — o jeito que o Whisper escreveu fica aprendido
    if (ultimaChamada && Date.now() - ultimaChamada.em < 120000 && (pedido || comandoDeVoz(pedido))) aprenderChamada(ultimaChamada.junto);
    ultimaChamada = null;
    return { ok: true, texto: r.texto, pedido, comando: comandoDeVoz(pedido), ms: r.ms };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    fs.rmSync(arquivo, { force: true });
  }
});
// a correção pelo modelo (Ajustes → Geral): só ortografia e palavras ouvidas errado; na dúvida, fica o original
ipcMain.handle('ditado:corrigir', async (_e, texto, contexto = '') => {
  const original = String(texto || '').slice(0, 2000).trim();
  // 30/10: soa como uma das respostas que o AuGPT sugeriu ("Pais testa." → "pode testar")? vira ela, na hora, sem o
  // modelo (que mantinha o "Pais testa." mesmo sabendo da pergunta) — vale até com a correção desligada
  const sugerida = original ? require('../src/ditado').respostaSugeridaParecida(original, contexto) : null;
  if (sugerida) return { ok: true, texto: sugerida, corrigiu: sugerida !== original, sugerida: true };
  if (!original || config.data.ditadoCorrigir === false) return { ok: true, texto: original, corrigiu: false };
  const { pedidoDeCorrecao, correcaoAceitavel } = require('../src/ditado');
  try {
    const cfg = configParaAgente();
    const r = await ollama.chat({ host: cfg.host, model: cfg.model, messages: [{ role: 'user', content: pedidoDeCorrecao(original, idiomaEfetivo(), String(contexto || '').slice(-1500)) }], pensar: false, temperature: 0.1, numPredict: 400, numCtx: 4096, signal: AbortSignal.timeout(20000) });
    const corrigido = correcaoAceitavel(original, r.content);
    return { ok: true, texto: corrigido || original, corrigiu: Boolean(corrigido && corrigido !== original) };
  } catch (err) {
    return { ok: true, texto: original, corrigiu: false, aviso: err.message };
  }
});
/* ------------------------------ "o que tem na minha tela?" (25/10) ------------------------------ */
// Ctrl+Alt+A (de qualquer lugar do Windows), o botão da caixa do Agente ou "Ei GPT, o que é isso na
// tela?": o AuGPT sai da frente, fotografa a tela onde está o mouse e você escolhe a área (Enter = a tela
// inteira; Esc cancela). A imagem vai para a pasta de trabalho como anexo — o mesmo caminho do "+",
// que o agente já sabe olhar. Nada sai do computador.
const ATALHO_DA_TELA = 'Control+Alt+A';
let capturando = false;
const esperarMs = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** A foto da tela onde está o mouse, com o AuGPT fora da frente. → { imagem, display, voltar } */
async function fotografarTela() {
  const { desktopCapturer, screen } = require('electron');
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const estavaNaFrente = Boolean(win && !win.isDestroyed() && win.isVisible() && !win.isMinimized());
  if (estavaNaFrente) {
    win.hide();
    await esperarMs(280); // a janela some de verdade antes da foto
  }
  const escala = display.scaleFactor || 1;
  const fontes = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(display.size.width * escala), height: Math.round(display.size.height * escala) } });
  const fonte = fontes.find((f) => String(f.display_id) === String(display.id)) || fontes[0];
  if (!fonte || fonte.thumbnail.isEmpty()) throw new Error('o Windows não deixou fotografar a tela');
  return { imagem: fonte.thumbnail, display, voltar: () => estavaNaFrente && win && !win.isDestroyed() && (win.show(), win.focus()) };
}

/** A tela congelada por cima de tudo; você arrasta a área. → { x, y, width, height } (em pontos da tela), 'tudo' ou null */
function escolherArea(imagem, display) {
  return new Promise((ok) => {
    const janela = new BrowserWindow({
      ...display.bounds,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#000000',
      webPreferences: { preload: path.join(__dirname, 'recorte-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    janela.setAlwaysOnTop(true, 'screen-saver');
    janela.setBounds(display.bounds);
    let terminou = false;
    const terminar = (r) => {
      if (terminou) return;
      terminou = true;
      ipcMain.removeHandler('recorte:imagem');
      ipcMain.removeAllListeners('recorte:escolha');
      if (!janela.isDestroyed()) janela.close();
      ok(r);
    };
    ipcMain.handle('recorte:imagem', (e) => (e.sender === janela.webContents ? { imagem: imagem.toDataURL(), idioma: idiomaEfetivo() } : null));
    ipcMain.on('recorte:escolha', (e, r) => {
      if (e.sender !== janela.webContents) return;
      const ok2 = r === 'tudo' || (r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width >= 8 && r.height >= 8);
      terminar(ok2 ? r : null);
    });
    janela.on('closed', () => terminar(null));
    janela.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    janela.webContents.on('will-navigate', (e) => e.preventDefault());
    janela.loadFile(path.join(__dirname, '../renderer/recorte.html'));
    janela.once('ready-to-show', () => {
      janela.show();
      janela.focus();
    });
  });
}

/** Captura e anexa: com `inteira`, sem escolher área (pela voz). Avisa a tela com 'tela-capturada'. */
/** A captura vira um PNG na pasta de trabalho, como um anexo. */
function salvarCaptura(imagem) {
  const sandbox = new Sandbox(config.data.workspace);
  const agora = new Date();
  const dois = (n) => String(n).padStart(2, '0');
  const nome = `captura-${agora.getFullYear()}-${dois(agora.getMonth() + 1)}-${dois(agora.getDate())}-${dois(agora.getHours())}${dois(agora.getMinutes())}${dois(agora.getSeconds())}.png`;
  const destino = sandbox.resolve(nome);
  const png = imagem.toPNG();
  fs.writeFileSync(destino, png);
  return { nome, relativo: sandbox.relative(destino), tamanho: png.length, ehTexto: false, texto: null, captura: true };
}

/**
 * O agente pediu para olhar a tela (27/10, relato do Davi: "o que é isso na minha tela?" digitado não
 * capturava nada). A tela inteira, sem escolher área; a janela do AuGPT some um instante, como no
 * Ctrl+Alt+A, e volta. → caminho relativo do PNG, ou null.
 */
async function capturarTelaParaOAgente() {
  if (capturando) return null;
  capturando = true;
  try {
    const foto = await fotografarTela();
    foto.voltar();
    const anexo = salvarCaptura(foto.imagem);
    enviar('tela-olhada', { anexo });
    return anexo.relativo;
  } catch (err) {
    enviar('aviso', { texto: `não consegui fotografar a tela: ${err.message}` });
    return null;
  } finally {
    capturando = false;
  }
}

async function capturarParaOChat({ inteira = false, pergunta = '' } = {}) {
  if (capturando) return { ok: false, error: 'já há uma captura em andamento' };
  capturando = true;
  let voltar = () => {};
  try {
    const foto = await fotografarTela();
    voltar = foto.voltar;
    let imagem = foto.imagem;
    if (!inteira) {
      const area = await escolherArea(imagem, foto.display);
      if (!area) {
        if (win && !win.isDestroyed()) (win.show(), win.focus());
        return { ok: false, cancelado: true };
      }
      if (area !== 'tudo') {
        const s = imagem.getSize().width / foto.display.bounds.width;
        imagem = imagem.crop({ x: Math.round(area.x * s), y: Math.round(area.y * s), width: Math.round(area.width * s), height: Math.round(area.height * s) });
      }
    }
    const anexo = salvarCaptura(imagem);
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    enviar('tela-capturada', { anexo, pergunta: String(pergunta || '').slice(0, 2000) });
    return { ok: true, anexo };
  } catch (err) {
    voltar();
    return { ok: false, error: err.message };
  } finally {
    capturando = false;
  }
}
ipcMain.handle('tela:capturar', (_e, opcoes = {}) => capturarParaOChat({ inteira: opcoes.inteira === true, pergunta: opcoes.pergunta }));

/** O atalho Ctrl+Alt+A, ligado em Ajustes → Geral (padrão: ligado). → true, false, ou 'ocupado' (outro programa já usa) */
function aplicarAtalhoDaTela() {
  const { globalShortcut } = require('electron');
  if (globalShortcut.isRegistered(ATALHO_DA_TELA)) globalShortcut.unregister(ATALHO_DA_TELA);
  if (config.data.atalhoDaTela === false) return false;
  return globalShortcut.register(ATALHO_DA_TELA, () => capturarParaOChat()) ? true : 'ocupado';
}
let estadoDoAtalho = false;
ipcMain.handle('tela:atalho', () => ({ atalho: 'Ctrl+Alt+A', estado: estadoDoAtalho }));

// as cores dos botões do Windows na barra do topo, no tema da tela (31/10)
let coresDaBarra = { color: '#101311', symbolColor: '#d6dad2' };
const alturaDaBarra = () => (antesDoMini ? 40 : 52);
ipcMain.handle('janela:coresDaBarra', (e, { fundo, simbolos } = {}) => {
  const cor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || '').trim()) ? String(c).trim() : null);
  if (!win || win.isDestroyed() || e.sender !== win.webContents || process.platform !== 'win32' || !cor(fundo) || !cor(simbolos)) return false;
  try {
    coresDaBarra = { color: cor(fundo), symbolColor: cor(simbolos) };
    win.setTitleBarOverlay({ ...coresDaBarra, height: alturaDaBarra() });
    return true;
  } catch {
    return false;
  }
});

/*
 * Mini AuGPT (5/11, pedido do Davi: "igual ao picture in picture do Firefox"): a MESMA janela vira um cartão
 * de chat pequeno, sempre por cima das outras, no canto da tela — a conversa, o agente e a voz continuam os
 * mesmos (os eventos do agente vão para esta janela). Ao voltar, a janela volta ao tamanho e ao lugar de antes.
 * O tamanho e o lugar do mini ficam guardados (config.janelaMini) para a próxima vez.
 */
let antesDoMini = null;
const MINI = { largura: 380, altura: 600, minLargura: 320, minAltura: 420 };
function lugarDoMini() {
  const { screen } = require('electron');
  const salvo = config?.data?.janelaMini;
  // o lugar guardado só vale se ainda cabe numa tela (o monitor pode ter mudado)
  if (salvo && screen.getAllDisplays().some(({ workArea: a }) => salvo.x >= a.x - 8 && salvo.y >= a.y - 8 && salvo.x + 120 <= a.x + a.width && salvo.y + 120 <= a.y + a.height)) {
    return { x: Math.round(salvo.x), y: Math.round(salvo.y), width: Math.max(MINI.minLargura, Math.round(salvo.width)), height: Math.max(MINI.minAltura, Math.round(salvo.height)) };
  }
  const a = screen.getDisplayMatching(win.getBounds()).workArea;
  return { x: a.x + a.width - MINI.largura - 16, y: a.y + a.height - MINI.altura - 16, width: MINI.largura, height: MINI.altura };
}
function modoMini(ligar) {
  if (!win || win.isDestroyed()) return false;
  if (ligar && !antesDoMini) {
    antesDoMini = { maximizada: win.isMaximized(), bounds: win.isMaximized() || win.isFullScreen() ? win.getNormalBounds() : win.getBounds() };
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    win.setMinimumSize(MINI.minLargura, MINI.minAltura);
    win.setBounds(lugarDoMini());
    win.setAlwaysOnTop(true, 'floating');
  } else if (!ligar && antesDoMini) {
    try {
      config?.save({ janelaMini: win.getBounds() });
    } catch {
      /* sem gravar: o mini volta ao canto da próxima vez */
    }
    const antes = antesDoMini;
    antesDoMini = null;
    win.setAlwaysOnTop(false);
    win.setMinimumSize(1040, 680);
    win.setBounds(antes.bounds);
    if (antes.maximizada) win.maximize();
  }
  if (process.platform === 'win32') {
    try {
      win.setTitleBarOverlay({ ...coresDaBarra, height: alturaDaBarra() });
    } catch {
      /* versão do Windows sem a barra integrada */
    }
  }
  return Boolean(antesDoMini);
}
ipcMain.handle('janela:mini', (e, { ligar } = {}) => (win && !win.isDestroyed() && e.sender === win.webContents ? modoMini(Boolean(ligar)) : false));

ipcMain.handle('janela:trazer', () => {
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return true;
});
ipcMain.handle('ditado:transcrever', async (_e, bytes) => {
  if (!ditado?.instalado()) return { ok: false, error: 'nao-instalado' };
  const audio = Buffer.from(bytes || []);
  // só WAV, até 3 minutos (16 kHz × 16 bits × mono)
  if (audio.length < 1000 || audio.length > 44 + 32000 * 180 || audio.toString('latin1', 0, 4) !== 'RIFF' || audio.toString('latin1', 8, 12) !== 'WAVE') return { ok: false, error: 'áudio inválido' };
  const arquivo = path.join(app.getPath('temp'), `augpt-ditado-${Date.now()}.wav`);
  try {
    fs.writeFileSync(arquivo, audio);
    return { ok: true, ...(await ditado.transcrever(arquivo, { idioma: idiomaEfetivo() })) };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    fs.rmSync(arquivo, { force: true });
  }
});

/* ------------------------------ agenda (23/10, bloco 2) ------------------------------ */
// Lembretes avisam pelo Windows na hora (com o AuGPT aberto); assuntos acompanhados são conferidos
// uma vez por dia, em segundo plano, por um agente separado que não aparece no chat — só com o
// agente parado, e para assim que você manda uma mensagem.
const { Agenda, conferirAssunto } = require('../src/agenda');
const calendarioNoChat = require('../src/agent/calendario-no-chat');
let agenda = null;
let conferindo = null; // o agente da checagem em andamento
const inicioDoApp = Date.now();

function avisar(titulo, corpo, item, aoClicar = () => enviar('agenda-abrir', { id: item?.id })) {
  try {
    const { Notification } = require('electron');
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: titulo, body: corpo, silent: false, icon: ICONE });
    n.on('click', () => {
      const janela = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index.html'));
      if (janela) {
        if (janela.isMinimized()) janela.restore();
        janela.show();
        janela.focus();
      }
      aoClicar();
    });
    n.show();
  } catch (err) {
    console.warn('aviso da agenda:', err.message);
  }
}

/*
 * Avisos falados (27/10, fase 2 da conversa estilo Jarvis): além do aviso do Windows, a voz do AuGPT diz o
 * aviso — só com a voz instalada, em português, fora do horário de silêncio e com o PC livre (sem tela cheia,
 * "não incomodar" ou outro programa com o microfone aberto; src/pc-ocupado.js). Ajustes → Voz do AuGPT.
 */
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const dataFalada = (iso) => {
  const [a, m, d] = String(iso).split('-').map(Number);
  return MESES[m - 1] ? `${d} de ${MESES[m - 1]} de ${a}` : String(iso);
};
// o primeiro nome do usuário, para a voz chamar pelo nome (28/10: "parece um robô")
const primeiroNome = () => String(config.data.nomeDoUsuario || '').trim().split(/\s+/)[0] || '';
const virgulaNome = () => (primeiroNome() ? `, ${primeiroNome()}` : '');
async function falarAviso(texto) {
  const c = config.data;
  if (!texto || c.avisosFalados === false || idiomaEfetivo() === 'en' || !voz?.instalada()) return;
  const { emSilencio, estadoDoPc } = require('../src/pc-ocupado');
  if (emSilencio(new Date(), c.silencioDe, c.silencioAte)) return;
  const pc = await estadoDoPc();
  if (!pc.livre) return;
  enviar('aviso-falado', { texto });
}

function verificarAgenda() {
  if (!agenda) return;
  const en = idiomaEfetivo() === 'en';
  for (const item of agenda.paraAvisar(new Date())) {
    agenda.atualizar(item.id, { avisado: true });
    const quando = item.diaInteiro ? (en ? 'today' : 'hoje') : String(item.quando).slice(11, 16);
    avisar(en ? `AuGPT reminder · ${quando}` : `Lembrete do AuGPT · ${quando}`, item.titulo, item);
    falarAviso(`${primeiroNome() ? `${primeiroNome()}, p` : 'P'}assando pra te lembrar: ${item.titulo}.`);
    enviar('agenda-mudou', { avisado: item.id });
  }
  // um assunto por vez, com o agente parado e o app aberto há 3 min (não disputa a abertura)
  if (conferindo || agent?.rodando || fundo?.ocupada || disparandoAgendamento || Date.now() - inicioDoApp < 3 * 60000) return;
  const [proximo] = agenda.paraConferir(Date.now());
  if (proximo) conferirAcompanhamento(proximo).catch((err) => console.warn('acompanhamento:', err.message));
}

/** Alerta de preço (24/10): só as lojas (src/tools/precos.js), sem modelo; avisa abaixo do valor. */
async function conferirPreco(item) {
  const assunto = item.acompanhar.assunto;
  const marcador = { parar() {} };
  conferindo = marcador;
  enviar('agenda-conferindo', { id: item.id, conferindo: true });
  const en = idiomaEfetivo() === 'en';
  const reais = (v) => `R$ ${Number(v).toLocaleString(en ? 'en-US' : 'pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  try {
    const precos = require('../src/tools/precos');
    const r = await precos.buscarOfertas(assunto).catch((err) => ({ erro: err.message, ofertas: [] }));
    const menor = precos.menorConfiavel(r.ofertas || []);
    const aconteceu = Boolean(menor && menor.preco <= item.acompanhar.limite);
    agenda.atualizar(item.id, {
      acompanhar: {
        ultimaVerificacao: Date.now(),
        erro: r.erro || (menor ? null : en ? 'no offer for this exact product' : 'nenhuma oferta do produto exato'),
        menor: menor?.preco ?? null,
        link: menor?.link ?? null,
        resumo: menor ? (en ? `lowest today: ${reais(menor.preco)} at ${menor.loja}` : `menor hoje: ${reais(menor.preco)} na ${menor.loja}`) : '',
        ...(aconteceu ? { status: 'aconteceu' } : {}),
      },
    });
    if (aconteceu) {
      avisar(en ? `Price drop: ${assunto}` : `Baixou: ${assunto}`, `${reais(menor.preco)} — ${menor.loja}`, item);
      falarAviso(`Boa notícia${virgulaNome()}! Baixou o preço de ${assunto}: ${reais(menor.preco)} na ${menor.loja}.`);
    }
  } finally {
    if (conferindo === marcador) conferindo = null;
    enviar('agenda-conferindo', { id: item.id, conferindo: false });
    enviar('agenda-mudou', {});
  }
}

async function conferirAcompanhamento(item) {
  if (item.acompanhar?.limite) return conferirPreco(item);
  const assunto = item.acompanhar?.assunto || item.titulo;
  const cfg = { ...configParaAgente(), modoDePesquisa: 'normal', imagensNasRespostas: false, ondeComprar: false };
  const silencioso = new Agent({ config: cfg, userDataPath: app.getPath('userData'), render: null, navegador: null, skills });
  conferindo = silencioso;
  enviar('agenda-conferindo', { id: item.id, conferindo: true });
  let texto = '';
  let falha = '';
  silencioso.on('concluido', (d) => (texto = d?.resumo || ''));
  silencioso.on('erro', (d) => (falha = d?.mensagem || 'erro'));
  silencioso.on('interrompido', () => (falha ||= 'interrompida'));
  try {
    const r = await conferirAssunto(assunto, {
      pesquisar: async (pergunta) => {
        await silencioso.run(pergunta, []);
        if (!texto && falha) throw new Error(falha);
        return texto;
      },
      // pensar: false — fora da execução do agente, o qwen3.5 gastava os 300 tokens pensando e não respondia
      julgar: async (prompt) => (await ollama.chat({ host: cfg.host, model: cfg.model, messages: [{ role: 'user', content: prompt }], json: true, pensar: false, temperature: 0.1, numPredict: 300, numCtx: 8192 })).content,
      hoje: new Date().toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' }),
    }).catch((err) => ({ erro: err.message }));
    if (conferindo !== silencioso) return; // interrompida: tenta de novo na próxima
    const mudancas = { acompanhar: { ultimaVerificacao: Date.now(), erro: r.erro || null, ...(r.erro ? {} : { resumo: r.resumo, data: r.data }) } };
    if (r?.aconteceu) mudancas.acompanhar.status = 'aconteceu';
    const antes = item.acompanhar || {};
    agenda.atualizar(item.id, mudancas);
    const en = idiomaEfetivo() === 'en';
    if (r?.aconteceu) {
      avisar(en ? `News: ${assunto}` : `Novidade: ${assunto}`, r.resumo || (en ? 'It happened.' : 'Aconteceu.'), item);
      falarAviso(`Olha só${virgulaNome()}, tem novidade sobre ${assunto}. ${r.resumo || ''}`.trim());
    } else if (r?.data && r.data !== antes.data) {
      avisar(en ? `Date confirmed: ${assunto}` : `Data confirmada: ${assunto}`, `${r.data.split('-').reverse().join('/')} — ${r.resumo}`, item);
      falarAviso(`Saiu a data${virgulaNome()}! ${assunto}: ${dataFalada(r.data)}.`);
    }
  } finally {
    if (conferindo === silencioso) conferindo = null;
    enviar('agenda-conferindo', { id: item.id, conferindo: false });
    enviar('agenda-mudou', {});
  }
}
/** Mensagem nova do usuário: a checagem em segundo plano sai da frente (volta na próxima vez). */
function pararConferencia() {
  if (!conferindo) return;
  const a = conferindo;
  conferindo = null;
  try {
    a.parar();
  } catch {
    /* já parou */
  }
}

ipcMain.handle('agenda:listar', () => {
  const ano = new Date().getFullYear();
  const feriados = {};
  for (let a = ano - 1; a <= ano + 1; a += 1) for (const d of calendarioNoChat.datasDoAno(a)) (feriados[d.iso] ||= []).push([d.nome, d.tipo, d.en]);
  return { itens: agenda ? agenda.listar() : [], feriados, conferindo: conferindo ? true : false };
});
ipcMain.handle('agenda:adicionar', (_e, dados) => {
  const item = agenda?.adicionar(dados || {});
  return item ? { ok: true, item } : { ok: false, error: 'Escreva o que anotar.' };
});
ipcMain.handle('agenda:atualizar', (_e, { id, mudancas } = {}) => {
  // só os campos que a tela muda
  const permitido = {};
  for (const k of ['titulo', 'quando', 'diaInteiro', 'avisarAntes', 'feito']) if (mudancas && k in mudancas) permitido[k] = mudancas[k];
  if (mudancas?.status && ['ativo', 'pausado'].includes(mudancas.status)) permitido.acompanhar = { status: mudancas.status };
  return { ok: Boolean(agenda?.atualizar(id, permitido)) };
});
ipcMain.handle('agenda:remover', (_e, id) => ({ ok: Boolean(agenda?.remover(id)) }));
ipcMain.handle('agenda:conferirAgora', async (_e, id) => {
  const item = agenda?.listar().find((i) => i.id === id && i.tipo === 'acompanhar');
  if (!item) return { ok: false, error: 'item não encontrado' };
  if (conferindo || agent?.rodando) return { ok: false, error: idiomaEfetivo() === 'en' ? 'busy — try again in a moment' : 'ocupado — tente daqui a pouco' };
  conferirAcompanhamento(item).catch(() => {});
  return { ok: true };
});

ipcMain.handle('agendamentos:list', () => config.data.agendamentos || []);

ipcMain.handle('agendamentos:add', (_e, dados) => {
  const item = agendador.criarAgendamento(dados);
  if (!item.texto) return { ok: false, error: 'Informe o pedido que a rotina deve enviar.' };
  const lista = [...(config.data.agendamentos || []), item];
  config.save({ agendamentos: lista });
  return { ok: true, agendamentos: lista };
});

ipcMain.handle('agendamentos:toggle', (_e, { id, ativo }) => {
  const lista = (config.data.agendamentos || []).map((a) => (a.id === id ? { ...a, ativo: Boolean(ativo) } : a));
  config.save({ agendamentos: lista });
  return lista;
});

ipcMain.handle('agendamentos:remove', (_e, id) => {
  const lista = (config.data.agendamentos || []).filter((a) => a.id !== id);
  config.save({ agendamentos: lista });
  return lista;
});

// ----------------------------- execuções -----------------------------

// Pedido de Davi 2026-09-23: abre a janela dedicada "Visualizar Execuções".
ipcMain.handle('execucoes:abrirJanela', () => {
  abrirJanelaExecucoes();
  return true;
});

ipcMain.handle('runs:list', (_e, filtro) => registros.listar(filtro || {}));
ipcMain.handle('runs:read', (_e, id) => registros.ler(id));
ipcMain.handle('runs:stats', (_e, filtro) => registros.estatisticas(filtro || {}));
ipcMain.handle('runs:rate', (_e, { id, nota }) => registros.avaliar(id, nota));
ipcMain.handle('runs:delete', (_e, id) => registros.excluir(id));
ipcMain.handle('runs:clear', (_e, origem) => registros.limpar(origem || null));

ipcMain.handle('runs:export', async (_e, ids) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Exportar execuções',
    defaultPath: path.join(app.getPath('documents'), `augpt-execucoes-${Date.now()}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  // com ids, só as execuções filtradas na tela (Fase 1, 16/10)
  const escolhidas = Array.isArray(ids) ? new Set(ids) : null;
  fs.writeFileSync(r.filePath, JSON.stringify(registros.todas().filter((x) => !escolhidas || escolhidas.has(x.id)), null, 2), 'utf8');
  shell.showItemInFolder(r.filePath);
  return { ok: true };
});

// ----------------------------- conversas -----------------------------

ipcMain.handle('chats:list', () => conversas.listar());
ipcMain.handle('chats:read', (_e, id) => conversas.ler(id));
ipcMain.handle('chats:save', (_e, conversa) => {
  const gravada = conversas.salvar(conversa);
  if (gravada?.id) remoto?.transmitir('conversa-salva', { id: gravada.id, titulo: gravada.titulo });
  return gravada;
});

/* ------------------------------ tarefas em segundo plano (27/10) ------------------------------ */
// Uma fila num agente separado (src/segundo-plano.js): você continua usando o AuGPT; no fim, a resposta
// vira conversa salva e sai o aviso no Windows e no celular. Sem o navegador interativo (é da conversa
// aberta), e a checagem da agenda espera a fila.
const { FilaDeFundo, pedidoDeFundo } = require('../src/segundo-plano');
const fundo = new FilaDeFundo({
  criarAgente: () => {
    const a = new Agent({ config: configParaAgente(), userDataPath: app.getPath('userData'), render: config.data.renderizarJs ? (url) => renderizar(url, { obterConfig: () => config.data }) : null, navegador: null, skills });
    const reg = new Registro({ origem: 'segundo-plano', modelo: config.data.model, host: config.data.host }).acompanhar(a);
    for (const fim of ['concluido', 'limite', 'interrompido', 'erro']) a.on(fim, () => registros.salvar(reg.dados));
    a.on('arquivo-criado', () => enviar('arvore-mudou', {}));
    return a;
  },
  salvar: (item, resposta) => {
    const g = conversas.salvar({ id: null, modo: 'agente', mensagens: [{ role: 'user', content: item.objetivo }, { role: 'assistant', content: resposta }] });
    enviar('conversas-mudaram', {});
    if (g?.id) remoto?.transmitir('conversa-salva', { id: g.id, titulo: g.titulo });
    return g;
  },
  avisar: (item) => {
    const en = idiomaEfetivo() === 'en';
    const titulo = item.titulo || item.objetivo.slice(0, 60);
    const [cab, corpo] = item.estado === 'pronta' ? [en ? 'Task done' : 'Tarefa pronta', titulo]
      : item.estado === 'esperando' ? [en ? 'A task needs your approval' : 'Uma tarefa precisa da sua aprovação', `${titulo} — ${item.aprovacao?.nome || ''}`]
        : [en ? 'Task failed' : 'A tarefa não terminou', `${titulo} — ${item.erro || ''}`];
    avisar(`AuGPT · ${cab}`, corpo, item, () => enviar('fundo-abrir', { id: item.id, idConversa: item.idConversa || null }));
    falarAviso(item.estado === 'pronta' ? `Prontinho${virgulaNome()}! Terminei a tarefa: ${titulo}.` : item.estado === 'esperando' ? `${primeiroNome() ? `${primeiroNome()}, u` : 'U'}ma tarefa precisa da sua aprovação: ${titulo}.` : `Poxa${virgulaNome()}, a tarefa "${titulo}" não terminou. Dá uma olhada no AuGPT quando puder.`);
    remoto?.transmitir('fundo-aviso', { id: item.id, estado: item.estado, titulo, idConversa: item.idConversa || null });
  },
  mudou: (lista) => {
    enviar('fundo-mudou', { lista });
    remoto?.transmitir('fundo-mudou', { lista });
  },
});
ipcMain.handle('fundo:listar', () => fundo.listar());
ipcMain.handle('fundo:detectar', (_e, texto) => pedidoDeFundo(texto));
ipcMain.handle('fundo:adicionar', (_e, objetivo) => ({ id: fundo.adicionar(objetivo) }));
ipcMain.handle('fundo:responder', (_e, { id, valor } = {}) => ({ ok: fundo.responder(id, valor) }));
ipcMain.handle('fundo:remover', (_e, id) => ({ ok: fundo.remover(id) }));

/* ------------------------------ acesso pelo celular (26/10, fase 1) ------------------------------ */
// O celular usa o AuGPT pela rede da casa (src/remoto.js): o pedido vai para a tela do PC, que roda como
// se você tivesse digitado lá; os eventos do agente voltam pelo enviar(). Desligado por padrão.
let erroDoRemoto = null;
async function aplicarAcessoCelular() {
  const { AcessoRemoto, novoCodigo } = require('../src/remoto');
  if (!config.data.acessoCelular) {
    if (remoto) await remoto.desligar();
    remoto = null;
    erroDoRemoto = null;
    return;
  }
  if (!config.data.acessoCelularCodigo) config.save({ acessoCelularCodigo: novoCodigo() });
  if (remoto?.ligado()) return;
  remoto = new AcessoRemoto({
    codigo: config.data.acessoCelularCodigo,
    porta: Number(config.data.acessoCelularPorta) || undefined,
    dirTela: path.join(__dirname, '../renderer'),
    dirImagens: path.join(app.getPath('userData'), 'imagens'),
    estado: () => ({ rodando: Boolean(agent?.rodando), idConversa: idConversaEmExecucao, versao: app.getVersion(), nome: config.data.nomeDaChamada || 'GPT', idioma: idiomaEfetivo() }),
    pedir: ({ texto, idConversa }) => {
      if (!win || win.isDestroyed()) return { ok: false, erro: 'Abra o AuGPT no computador.' };
      enviar('remoto-pedido', { texto, idConversa });
      return { ok: true };
    },
    // respondido pelo celular: o cartão do PC (e de outro celular) fecha
    responder: (id, valor) => {
      const ok = Boolean(agent?.responder(id, valor));
      if (ok) enviar('remoto-respondeu', { id, valor: valor === 'aprovar' || valor === 'negar' ? valor : 'texto' });
      return ok;
    },
    parar: () => agent?.parar(),
    fundo,
    listarConversas: () => conversas.listar(),
    lerConversa: (id) => conversas.ler(id),
    servirMapa: (url) => mapaTiles.servir(url, { dir: path.join(app.getPath('userData'), 'mapa'), agente: `AuGPT/${app.getVersion()} (+https://github.com/D4v1K1ngg/augpt)` }),
    servirCaixa: (url) => caixa.responderCaixa(url),
  });
  try {
    await remoto.ligar();
    erroDoRemoto = null;
  } catch (err) {
    erroDoRemoto = err.code === 'EADDRINUSE' ? `a porta ${remoto.o.porta} já está em uso por outro programa` : err.message;
    remoto = null;
  }
}
const estadoDoRemoto = () => ({ ligado: Boolean(remoto?.ligado()), enderecos: remoto?.ligado() ? remoto.enderecos() : [], erro: erroDoRemoto });
ipcMain.handle('remoto:estado', () => estadoDoRemoto());
ipcMain.handle('remoto:novoCodigo', () => {
  const { novoCodigo } = require('../src/remoto');
  const codigo = novoCodigo();
  config.save({ acessoCelularCodigo: codigo });
  remoto?.trocarCodigo(codigo);
  return estadoDoRemoto();
});
ipcMain.handle('chats:rename', (_e, { id, titulo }) => conversas.renomear(id, titulo));
ipcMain.handle('chats:pin', (_e, { id, sim }) => conversas.fixar(id, sim !== false));
ipcMain.handle('chats:delete', (_e, ids) =>
  Array.isArray(ids) ? conversas.excluirVarias(ids) : conversas.excluir(ids)
);

/**
 * Item 2 da análise comparativa (2026-09-21, "comando manual de
 * compactação", inspirado no /compact do deer-flow): compacta a conversa
 * AGORA, sem esperar a próxima execução — útil antes de mandar uma pergunta
 * longa numa conversa já cheia. Reaproveita `fundirResumoConversa()` (mesma
 * lógica que já roda sozinha no início de `run()` — ver `Agent.run()`,
 * `loop.js`) e o MESMO listener `'resumo-conversa'` que `criarAgente()` já
 * liga a `conversas.atualizarResumo()` — nenhuma gravação duplicada aqui.
 * `criarAgente(idConversa)` cria um `Agent` novo só pra ter acesso a
 * `fundirResumoConversa()`/config/ollama; `.run()` nunca é chamado, então
 * `agent.rodando` nunca vira `true` — a próxima execução de verdade
 * (`agent:start`) segue funcionando normalmente depois.
 */
ipcMain.handle('chats:compact', async (_e, { idConversa } = {}) => {
  if (agent?.rodando) return { ok: false, error: 'Já existe uma execução em andamento.' };
  if (!idConversa) return { ok: false, error: 'Conversa ainda não foi salva.' };
  const conversaSalva = conversas.ler(idConversa);
  if (!conversaSalva) return { ok: false, error: 'Conversa não encontrada.' };
  criarAgente(idConversa);
  try {
    const antes = conversaSalva.resumoConversaTurnos || 0;
    const resultado = await agent.fundirResumoConversa(conversaSalva.mensagens || [], idConversa, {
      resumoConversa: conversaSalva.resumoConversa || '',
      resumoConversaTurnos: antes,
    });
    return { ok: true, compactou: resultado.resumoConversaTurnos > antes };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('chats:export', async (_e, id) => {
  const conteudo = conversas.exportar(id);
  if (!conteudo) return { ok: false };
  const r = await dialog.showSaveDialog(win, {
    title: 'Exportar conversa',
    defaultPath: path.join(app.getPath('documents'), conteudo.nome),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false };
  fs.writeFileSync(r.filePath, conteudo.texto, 'utf8');
  shell.showItemInFolder(r.filePath);
  return { ok: true, caminho: r.filePath };
});

// ----------------------------- domínios -----------------------------

ipcMain.handle('domains:stats', () => ({
  ...busca.estatisticasDeDominios(),
  seus: config.data.dominiosPersonalizados || [],
}));

ipcMain.handle('domains:save', (_e, lista) => {
  config.save({ dominiosPersonalizados: Array.isArray(lista) ? lista : [] });
  busca.definirPersonalizados(config.data.dominiosPersonalizados);
  if (agent) Object.assign(agent.config, config.data);
  return config.data.dominiosPersonalizados;
});

ipcMain.handle('domains:lookup', (_e, dominio) => {
  const url = /^https?:\/\//i.test(dominio) ? dominio : `https://${String(dominio).trim()}`;
  try {
    const q = busca.qualidadeDoDominio(url);
    return { ok: true, ...q, bloqueado: busca.estaBloqueado(new URL(url).hostname) };
  } catch (err) {
    return { ok: false, erro: err.message };
  }
});

// ----------------------------- MCP -----------------------------

/**
 * Conecta os servidores configurados e registra as ferramentas deles.
 * Falha de servidor não impede o app de abrir — vira problema listado no painel.
 */
async function conectarMCP() {
  try {
    const ferramentas = await mcp.conectar(config.data.mcpServidores || []);
    tools.registrarRemotas(ferramentas);
    if (mcp.problemas.length) console.warn('Servidores MCP com problema:', mcp.problemas);
    return { ferramentas: ferramentas.length, problemas: mcp.problemas, estado: mcp.estado() };
  } catch (err) {
    console.warn('MCP:', err.message);
    return { ferramentas: 0, problemas: [err.message], estado: [] };
  }
}

ipcMain.handle('mcp:list', () => ({
  servidores: config.data.mcpServidores || [],
  estado: mcp.estado(),
  problemas: mcp.problemas,
}));

/**
 * Fase 1 de segurança (2026-09-23): um servidor MCP é um PROGRAMA que o app
 * inicia com as permissões do usuário. Antes, `mcp:test`/`mcp:save` iniciavam
 * qualquer comando que a interface mandasse — se um script injetado rodasse na
 * interface, era execução direta. Agora todo comando novo ou alterado passa
 * por um diálogo nativo do processo principal (fora do alcance da página)
 * mostrando exatamente o que vai rodar. Aprovado uma vez, não pergunta de novo
 * nesta sessão; servidores já salvos não pedem de novo.
 */
const assinaturaMCP = (s) => JSON.stringify({ comando: s?.comando || '', argumentos: s?.argumentos || [], env: s?.env || {} });
const mcpAprovadosNestaSessao = new Set();

function confirmarServidorMCP(servidor) {
  const assinatura = assinaturaMCP(servidor);
  const jaSalvo = (config.data.mcpServidores || []).some((s) => assinaturaMCP(s) === assinatura);
  if (jaSalvo || mcpAprovadosNestaSessao.has(assinatura)) return true;
  const linha = [servidor?.comando, ...(servidor?.argumentos || [])].filter(Boolean).join(' ');
  const escolha = dialog.showMessageBoxSync(win, {
    type: 'warning',
    buttons: ['Iniciar este programa', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    title: 'Servidor MCP',
    message: `Iniciar o servidor MCP "${servidor?.nome || 'sem nome'}"?`,
    detail: `Comando:\n${linha}\n\nEle vai rodar com as mesmas permissões que você tem neste computador. Só continue se você confia nele.`,
  });
  if (escolha !== 0) return false;
  mcpAprovadosNestaSessao.add(assinatura);
  return true;
}

ipcMain.handle('mcp:save', async (_e, servidores) => {
  const lista = (Array.isArray(servidores) ? servidores : []).map((s) =>
    s?.ativo !== false && !confirmarServidorMCP(s) ? { ...s, ativo: false } : s
  );
  config.save({ mcpServidores: lista });
  if (agent) Object.assign(agent.config, config.data);
  return conectarMCP();
});

/* ------------------------- modelos pelo llama.cpp (22/11) -------------------------
 * O modelo que o Ollama ainda não roda (o Inkling 2 Mini no Windows) vai pelo llama-server que o usuário escolher:
 * src/llm/llamacpp.js liga no primeiro uso e responde no formato do Ollama. O programa roda com as permissões do
 * usuário: como no MCP, cada programa novo (ou mudado) é confirmado antes de entrar na lista.
 */
const llamacppAprovados = new Set();
function confirmarLlamaCpp(m) {
  const linha = [m?.servidor, '-m', m?.arquivo, m?.mmproj ? `--mmproj ${m.mmproj}` : '', m?.argumentos].filter(Boolean).join(' ');
  const jaSalvo = (config.data.modelosLlamaCpp || []).some((x) => ['servidor', 'arquivo', 'mmproj', 'argumentos'].every((k) => String(x[k] || '') === String(m?.[k] || '')));
  if (jaSalvo || llamacppAprovados.has(linha)) return true;
  const escolha = dialog.showMessageBoxSync(win, {
    type: 'warning',
    buttons: ['Usar este programa', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    title: 'Modelo pelo llama.cpp',
    message: `Usar o modelo "${m?.nome || 'sem nome'}" pelo llama.cpp?`,
    detail: `O AuGPT vai iniciar este programa quando o modelo for usado:
${linha}

Ele roda com as mesmas permissões que você tem neste computador. Só continue se você confia nele.`,
  });
  if (escolha !== 0) return false;
  llamacppAprovados.add(linha);
  return true;
}
ipcMain.handle('llamacpp:estado', () => require('../src/llm/llamacpp').estado());
// a aceleração de cada modelo (07/12): MTP, drafter do Gemma ou n-gramas — a escolha fica em config.aceleracao
ipcMain.handle('motor:aceleracoes', () => require('../src/llm/llamacpp').aceleracoes());
ipcMain.handle('llamacpp:escolherArquivo', async (_e, tipo) => {
  const filtros = tipo === 'servidor' ? [{ name: 'llama-server', extensions: ['exe'] }] : [{ name: 'Modelo GGUF', extensions: ['gguf'] }];
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: filtros });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('llamacpp:salvar', (_e, lista) => {
  const llamacpp = require('../src/llm/llamacpp');
  // Strata (06/12): o item { nome, strata } entra só pelo config.json; daqui ele volta como estava (a tela manda de volta
  // o que listou, com o Python do Strata no lugar do llama-server) — e um que não estava salvo não entra pela página
  const strataSalvos = (config.data.modelosLlamaCpp || []).filter((x) => x?.strata);
  const todos = (Array.isArray(lista) ? lista : []).filter((m) => m && typeof m === 'object');
  const doStrata = todos.filter((m) => m.strata).map((m) => strataSalvos.find((x) => x.nome === m.nome)).filter(Boolean);
  const pedidos = todos.filter((m) => !m.strata);
  for (const m of pedidos) {
    for (const campo of ['servidor', 'arquivo', ...(m.mmproj ? ['mmproj'] : [])]) {
      if (!fs.existsSync(String(m[campo] || ''))) return { ok: false, error: `não achei o arquivo: ${m[campo] || '(vazio)'}` };
    }
    if (!/^llama-server(\.exe)?$/i.test(path.basename(String(m.servidor)))) return { ok: false, error: 'o programa precisa ser o llama-server do llama.cpp' };
  }
  const aprovados = [...doStrata, ...pedidos.filter(confirmarLlamaCpp)];
  config.save({ modelosLlamaCpp: aprovados });
  llamacpp.definirModelos(aprovados);
  return { ok: true, modelos: llamacpp.estado(), recusados: pedidos.length + doStrata.length - aprovados.length };
});

ipcMain.handle('mcp:test', (_e, servidor) => {
  if (!confirmarServidorMCP(servidor)) return { ok: false, erro: 'Cancelado: o programa não foi iniciado.' };
  return mcp.testar(servidor);
});
ipcMain.handle('mcp:reconnect', () => conectarMCP());

// ----------------------------- SearXNG embutido -----------------------------
//
// Alternativa ao Docker/instalação manual: baixa um Python (Windows) ou usa o
// do sistema (Linux/Mac) + o código do SearXNG, e sobe como um processo local
// gerenciado pelo app. É a única parte do AuGPT que fala com a internet fora
// do Ollama — instala pelo conteúdo adicional da boas-vindas (que diz o que é e o porquê) ou
// pelo botão em Ajustes.

/* ------------------------------ boas-vindas (15/10) ------------------------------ */
// Tela de boas-vindas: verifica o computador, o Ollama, os modelos e a busca
// embutida. Desde 08/12 o conteúdo adicional (motor, modelos de apoio, busca) baixa
// sozinho na tela, com o porquê de cada um; o modelo principal, no clique (renderer/boas-vindas.js).

ipcMain.handle('boasVindas:verificar', async () => {
  const computador = await verificadorDeHardware.verificarComputador();
  const saude = await ollama.health(config.data.host);
  let modelos = [];
  if (saude.online) {
    try {
      modelos = (await ollama.listModels(config.data.host)).map((m) => m.name);
    } catch {
      modelos = [];
    }
  }
  // motor próprio (03/12): o que conta é a pasta dos modelos (e os que o Ollama já baixou), não o Ollama no ar
  let motor = null;
  if (config.data.motor === 'llamacpp') {
    const { pastaDoOllama, modelosDoOllama } = require('../src/llm/modelos-do-ollama');
    const pasta = pastaDosModelos();
    const doOllama = modelosDoOllama(pastaDoOllama({ config: config.data })).filter((m) => m.compativel);
    const baixados = require('../src/llm/baixar-modelos').baixados(pasta);
    modelos = [...new Set([...modelos, ...baixados.map((m) => m.nome), ...doOllama.map((m) => m.nome)])];
    // o programa que vem com o primeiro modelo (ollama:pull): a versão CUDA nas placas NVIDIA (~580 MB), a Vulkan nas outras (~40 MB)
    const nvidia = (computador.gpus || []).some((g) => g.fonte === 'nvidia-smi');
    motor = { pasta, livreGB: verificadorDeHardware.espacoLivreGB(pasta), doOllama: doOllama.length, programa: Boolean(llamaServerDoMotor()), nvidia, programaMB: nvidia ? 580 : 40 };
    computador.discoLivreGB = motor.livreGB;
  }
  return {
    computador,
    motor,
    recomendacao: verificadorDeHardware.recomendarModelos(computador),
    ollama: { online: saude.online, instalado: saude.online || ollamaRuntime.localizarBinario().encontrado },
    modelos,
    busca: searxngRuntime.estado(),
    concluida: config.data.boasVindasConcluida === true,
    plataforma: process.platform,
  };
});

ipcMain.handle('boasVindas:instalarOllama', async () =>
  instaladorOllama.instalarOllama({
    emitir: (p) => enviar('ollama-instalacao-progresso', p),
    ligar: () => ollamaRuntime.localizarEIniciar(config.data.host),
  })
);

// a pasta dos modelos do motor próprio: só pela janela do Windows (nunca um caminho vindo da página)
ipcMain.handle('boasVindas:escolherPastaModelos', async () => {
  const r = await dialog.showOpenDialog(win || janelaInstalador, { title: 'Pasta dos modelos de IA', defaultPath: pastaDosModelos(), properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  config.save({ pastaModelos: r.filePaths[0] });
  aplicarMotor();
  return { ok: true, pasta: r.filePaths[0] };
});

/*
 * O instalador (09/12, Davi: "vamos manter a identidade visual… os modelos de embeddings, SearXNG serão instalados de
 * forma automática… o reranker deverá aparecer como uma escolha opcional… o Gemma 4 E2B como 'PIPO'… possível
 * selecionar ou não"): o Setup.exe (NSIS) só copia o app; na primeira abertura esta janela baixa o que faz o AuGPT
 * funcionar e os opcionais, e no fim abre o app (com a boas-vindas, que fica só com o modelo principal).
 */
let janelaInstalador = null;
function abrirInstalador(query = {}) {
  janelaInstalador = new BrowserWindow({
    width: 1000,
    height: 640,
    resizable: false,
    maximizable: false,
    frame: false,
    backgroundColor: '#0b0806',
    title: 'Instalador do AuGPT',
    icon: ICONE,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  janelaInstalador.loadFile(path.join(__dirname, '..', 'renderer', 'instalador.html'), { query });
  janelaInstalador.once('ready-to-show', () => janelaInstalador.show());
  janelaInstalador.on('closed', () => (janelaInstalador = null));
  if (process.argv.includes('--dev')) janelaInstalador.webContents.openDevTools({ mode: 'detach' });
}
const ATALHO_NA_AREA = () => path.join(app.getPath('desktop'), 'AuGPT.lnk');
ipcMain.handle('instalador:estado', () => ({
  versao: app.getVersion(),
  atalho: fs.existsSync(ATALHO_NA_AREA()),
  comWindows: app.isPackaged ? app.getLoginItemSettings().openAtLogin : false,
  reranker: reranker().estado(),
  // o Pipo: o modelo leve (catálogo do motor próprio), a fala (Supertonic), o ditado (Whisper) e o modelo pequeno da escuta
  pipo: {
    modeloMB: Math.round((require('../src/llm/baixar-modelos').catalogo().find((m) => m.id === 'gemma4:e2b-it-qat')?.bytes || 0) / 1e6),
    voz: voz?.estado() || null,
    ditado: ditado?.estado() || null,
  },
}));
// atalho e "abrir com o Windows" só no app instalado (no npm start o executável é o do Electron)
ipcMain.handle('instalador:opcoes', (_e, { atalho, comWindows } = {}) => {
  if (!app.isPackaged || process.platform !== 'win32') return { ok: true, simulado: true };
  if (atalho === true) shell.writeShortcutLink(ATALHO_NA_AREA(), { target: process.execPath, icon: process.execPath, iconIndex: 0, appUserModelId: 'com.davi.augpt' });
  if (atalho === false) fs.rmSync(ATALHO_NA_AREA(), { force: true });
  if (typeof comWindows === 'boolean') app.setLoginItemSettings({ openAtLogin: comWindows });
  return { ok: true };
});
// o motor sozinho (quem já tinha os modelos de apoio no Ollama não baixaria o programa com nenhum modelo)
ipcMain.handle('instalador:motor', async () => {
  try {
    await instalarProgramaDoMotor((p) => enviar('ollama-pull-progresso', { status: p.texto, total: 100, completed: p.porcento ?? null }));
    aplicarMotor();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('instalador:janela', (_e, acao) => {
  if (acao === 'minimizar') janelaInstalador?.minimize();
  if (acao === 'fechar') janelaInstalador?.close();
});
// fim: grava o que foi instalado, liga a busca e abre o app (a boas-vindas escolhe o modelo principal)
ipcMain.handle('instalador:concluir', async (_e, { pipo = false } = {}) => {
  config.save({
    instaladorConcluido: true,
    embedModel: 'nomic-embed-text',
    // o Pipo: o modelo leve conversa pela voz enquanto o principal pesquisa — só com a voz e a escuta instaladas
    ...(pipo ? { modeloDaVoz: 'gemma4:e2b-it-qat', ouvirChamada: Boolean(voz?.instalada() && ditado?.instalado()), ...(/^(gpt)?$/i.test(config.data.nomeDaChamada || '') ? { nomeDaChamada: 'Jarvis' } : {}) } : {}),
    ...(searxngRuntime.estaInstalado() ? { usarSearxngEmbutido: true } : {}),
  });
  if (config.data.usarSearxngEmbutido && searxngRuntime.estaInstalado() && !searxngRuntime.rodando) searxngRuntime.iniciar().catch(() => {});
  aplicarNomeDaChamada(); // a escuta passa a atender pelo "Jarvis"
  if (agent) Object.assign(agent.config, configParaAgente());
  if (!win || win.isDestroyed()) criarJanela();
  janelaInstalador?.close();
  return { ok: true };
});

ipcMain.handle('boasVindas:ligarOllama', () => ollamaRuntime.localizarEIniciar(config.data.host));

// fim: grava o modelo escolhido e liga a busca embutida, se ela foi instalada
ipcMain.handle('boasVindas:concluir', async (_e, { modelo, nome, idioma } = {}) => {
  const usarBusca = searxngRuntime.estaInstalado();
  if (typeof nome === 'string') gravarNomeNaMemoria(nome);
  config.save({
    ...(modelo ? { model: modelo } : {}),
    ...(typeof nome === 'string' ? { nomeDoUsuario: nome.trim().slice(0, 60) } : {}),
    ...(idioma === 'pt' || idioma === 'en' || idioma === '' ? { idioma } : {}),
    embedModel: 'nomic-embed-text',
    modoDePesquisa: config.data.modoDePesquisa || 'automatico',
    boasVindasConcluida: true,
    ...(usarBusca ? { usarSearxngEmbutido: true } : {}),
  });
  if (usarBusca && !searxngRuntime.rodando) {
    try {
      await searxngRuntime.iniciar();
    } catch {
      /* a busca liga na próxima abertura; o agente usa as reservas enquanto isso */
    }
  }
  if (agent) Object.assign(agent.config, configParaAgente());
  return config.data;
});

/* ------------------------------ atualizar o AuGPT (21/10) ------------------------------ */
// Confere as Releases do GitHub; baixar e instalar só no clique (src/atualizador.js).
const atualizador = require('../src/atualizador');
ipcMain.handle('atualizacao:verificar', async () => {
  try {
    return { ok: true, empacotado: app.isPackaged, ...(await atualizador.verificar({ atual: app.getVersion() })) };
  } catch (err) {
    return { ok: false, error: err.message, atual: app.getVersion() };
  }
});
ipcMain.handle('atualizacao:instalar', async () => {
  // rodando do código (npm start): quem atualiza é o git pull
  if (!app.isPackaged) return { ok: false, error: 'o AuGPT está rodando do código-fonte — atualize com "git pull" na pasta do projeto' };
  try {
    const info = await atualizador.verificar({ atual: app.getVersion() });
    if (!info.disponivel) return { ok: false, error: 'você já está na versão mais nova' };
    // 09/12 (Davi: "adote essa nova tela do instalador para quando formos atualizar o AuGPT"): o download aparece na
    // janela do instalador, no lugar da principal; se falhar, a principal volta
    if (!janelaInstalador || janelaInstalador.isDestroyed()) abrirInstalador({ modo: 'atualizar', versao: info.versao, de: app.getVersion() });
    win?.hide();
    let exe;
    try {
      exe = await atualizador.baixar(info, { dir: path.join(app.getPath('temp'), 'augpt-atualizacao'), emitir: (p) => enviar('atualizacao-progresso', p) });
    } catch (err) {
      janelaInstalador?.close();
      win?.show();
      throw err;
    }
    // o instalador (NSIS) troca os arquivos com o app fechado e abre a versão nova no fim
    require('child_process').spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => app.quit(), 800);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

/* Novidades (23/10, pedido do Davi): na primeira abertura de uma versão nova, a janela "Novidades"
   abre sozinha com o que mudou (dados/novidades.json). Instalação nova não: lá abre a de boas-vindas. */
let novidadesPendentes = null;
function conferirVersaoNova() {
  const atual = app.getVersion();
  const anterior = config.data.ultimaVersaoVista || '';
  if (anterior === atual) return;
  config.save({ ultimaVersaoVista: atual });
  // sem `anterior`: veio de uma versão sem esta janela (mostra só a atual) ou é instalação nova
  if (!config.novo && (anterior || config.data.boasVindasConcluida)) novidadesPendentes = { de: anterior || null };
}
function lerNovidades() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'dados', 'novidades.json'), 'utf8'));
  } catch {
    return [];
  }
}
ipcMain.handle('novidades:pendentes', () => {
  const p = novidadesPendentes;
  novidadesPendentes = null;
  return p && { atual: app.getVersion(), notas: atualizador.novidadesEntre(lerNovidades(), p.de, app.getVersion()) };
});
// sem versão: o histórico da instalada; com a versão nova da faixa: as notas dela, lidas da tag no GitHub
ipcMain.handle('novidades:ler', async (_e, { versao } = {}) => {
  const atual = app.getVersion();
  if (!versao || versao === atual) return { ok: true, atual, notas: atualizador.novidadesEntre(lerNovidades(), '0', atual) };
  try {
    return { ok: true, atual, versao, notas: atualizador.novidadesEntre(await atualizador.novidadesRemotas(versao), atual, versao) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
/* Imagens das respostas (23/10, pedido do Davi): baixar uma cópia e abrir a fonte original. */
const dirImagens = () => path.join(app.getPath('userData'), 'imagens');
const salvasPeloApp = new Set(); // os arquivos que o "Salvar como" gravou nesta sessão
ipcMain.handle('imagem:origem', (_e, { nome } = {}) => imagens.origemDe(dirImagens(), nome));
ipcMain.handle('imagem:salvar', async (e, { nome, sugestao } = {}) => {
  if (!imagens.NOME_VALIDO.test(String(nome))) return { ok: false, error: 'imagem inválida' };
  const ext = path.extname(nome);
  const base = String(sugestao || '').normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\w -]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'imagem-augpt';
  const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
    defaultPath: path.join(app.getPath('downloads'), `${base}${ext}`),
    filters: [{ name: ext === '.stl' ? 'Peça 3D (STL)' : 'Imagem', extensions: [ext.slice(1)] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, cancelado: true };
  try {
    await fsp.copyFile(path.join(dirImagens(), nome), r.filePath);
    salvasPeloApp.add(r.filePath);
    return { ok: true, caminho: r.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// revisão de 25/10: só mostra o arquivo que o próprio "Salvar como" acabou de gravar (antes, qualquer caminho)
ipcMain.handle('imagem:mostrarNaPasta', (_e, { caminho } = {}) => (caminho && salvasPeloApp.has(caminho) ? (shell.showItemInFolder(caminho), true) : false));
function procurarAtualizacaoAoAbrir() {
  if (!app.isPackaged || config.data.procurarAtualizacoes === false) return;
  setTimeout(async () => {
    try {
      const info = await atualizador.verificar({ atual: app.getVersion() });
      if (info.disponivel && info.versao !== config.data.atualizacaoIgnorada) enviar('atualizacao-disponivel', info);
    } catch {
      // sem internet ou GitHub fora: tenta de novo na próxima abertura
    }
  }, 15000);
}

/* ------------------------------ componentes (Ajustes, 16/10) ------------------------------ */
// Versões do que o AuGPT usa por fora; atualizar só quando o usuário clica.
// aba Utilitários (19/10): os cartões vêm do catálogo do agente, com o que está instalado
ipcMain.handle('utilitarios:listar', () => require('../src/agent/capacidades').utilitarios({ instalados: { imagem: gerador().instalado(), youtube: ytdlp().instalado(), peca3d: openscad().instalado() } }));

ipcMain.handle('componentes:estado', async () => {
  const computador = await verificadorDeHardware.verificarComputador();
  const [o, y, t, g, f] = await Promise.all([instaladorOllama.versoesDoOllama(config.data.host), ytdlp().estado(), tesseract().estado(), gerador().estado(computador), ffmpeg().estado()]);
  const modeloDasPaginas = await require('../src/agent/embed-paginas').modeloDasPaginas(config.data);
  return { ollama: o, ytdlp: y, tesseract: t, imagem: g, ffmpeg: f, busca: searxngRuntime.estado(), reranker: { ...reranker().estado(), ligado: config.data.reranker === true, quantos: config.data.rerankerQuantos, modeloDasPaginas }, openscad: openscad().estado(), verVideo: verVideo().estado(), cuda: estadoDoCuda((await verificadorDeHardware.detectarGpus().catch(() => [])).some((g) => g.fonte === 'nvidia-smi')) };
});

// ffmpeg (30/10): instala/atualiza conferindo o SHA-256; a versão de antes fica guardada — igual ao yt-dlp
ipcMain.handle('componentes:instalarFfmpeg', async () => {
  try {
    return { ok: true, estado: await ffmpeg().instalar({ emitir: (p) => enviar('ffmpeg-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
/*
 * Baixar vídeos e músicas (30/10, src/midia.js): no clique do cartão ```midia. Salva em Downloads\AuGPT. "Mostrar na
 * pasta" e "Abrir" só valem para o que o próprio AuGPT baixou (guardado aqui por id) — o cartão não passa caminho.
 */
const pastaDeDownloads = () => path.join(app.getPath('downloads'), 'AuGPT');
const midiaBaixada = new Map(); // id do cartão → caminho do arquivo baixado
const midiaBaixando = new Map(); // id → AbortController
ipcMain.handle('midia:estado', () => ({ ytdlp: ytdlp().instalado(), ffmpeg: ffmpeg().instalado(), pasta: pastaDeDownloads() }));
ipcMain.handle('midia:baixar', async (_e, { id, url, tipo } = {}) => {
  const chave = String(id || '');
  if (!chave || midiaBaixando.has(chave)) return { ok: false, error: 'já está baixando' };
  if (!ytdlp().instalado()) return { ok: false, error: 'instale o yt-dlp em Ajustes → Componentes' };
  const { Midia } = require('../src/midia');
  const controle = new AbortController();
  midiaBaixando.set(chave, controle);
  try {
    const m = new Midia({ ytdlp: ytdlp().caminho, ffmpegDir: ffmpeg().dir, pasta: pastaDeDownloads() });
    const r = await m.baixar(String(url || ''), { tipo: tipo === 'audio' ? 'audio' : 'video', signal: controle.signal, emitir: (p) => enviar('midia-progresso', { id: chave, ...p }) });
    midiaBaixada.set(chave, r.arquivo);
    return { ok: true, nome: path.basename(r.arquivo), bytes: r.bytes, pasta: pastaDeDownloads() };
  } catch (err) {
    const mudou = require('../src/ytdlp').pareceMudancaDoYouTube(err.message);
    return { ok: false, error: mudou ? `${err.message} — o YouTube pode ter mudado: atualize o yt-dlp em Ajustes → Componentes` : err.message };
  } finally {
    midiaBaixando.delete(chave);
  }
});
ipcMain.handle('midia:cancelar', (_e, id) => {
  midiaBaixando.get(String(id || ''))?.abort();
  return { ok: true };
});
ipcMain.handle('midia:mostrar', (_e, id) => {
  const arquivo = midiaBaixada.get(String(id || ''));
  if (!arquivo || !fs.existsSync(arquivo)) return { ok: false, error: 'o arquivo não está mais lá' };
  shell.showItemInFolder(arquivo);
  return { ok: true };
});
ipcMain.handle('midia:abrir', async (_e, id) => {
  const arquivo = midiaBaixada.get(String(id || ''));
  // só o que o AuGPT baixou, e só vídeo ou áudio
  if (!arquivo || !fs.existsSync(arquivo) || !/\.(mp4|mp3|m4a|webm|mkv|opus)$/i.test(arquivo)) return { ok: false, error: 'o arquivo não está mais lá' };
  const erro = await shell.openPath(arquivo);
  return erro ? { ok: false, error: erro } : { ok: true };
});

// o aviso do Windows do timer (31/10): a janela não tem permissão de notificação (negarPermissoes) — sai daqui
ipcMain.handle('timer:avisar', (_e, { titulo, corpo } = {}) => {
  avisar(String(titulo || 'AuGPT').slice(0, 120), String(corpo || '').slice(0, 300), null, () => enviar('timer', { acao: 'parar-som' }));
  return true;
});

/* ------------------------------ busca nos seus arquivos (31/10, src/busca-local.js) ------------------------------ */
// Só as pastas que você escolhe em Ajustes; a leitura roda em segundo plano (2 min depois de abrir e a cada 6 h),
// pausa com jogo ou apresentação em tela cheia e com o agente trabalhando. Abrir e Mostrar na pasta: só o que
// está no índice e dentro das pastas escolhidas.
const { BuscaLocal, DOCUMENTOS: DOCS_DA_BUSCA, IMAGENS: IMGS_DA_BUSCA } = require('../src/busca-local');
let buscaLocal = null;
let buscaLocalAbort = null;
const pastasDaBusca = () => (Array.isArray(config.data.buscaLocalPastas) ? config.data.buscaLocalPastas.filter((p) => typeof p === 'string' && p) : []);
function criarBuscaLocal() {
  const { vetorDe } = require('../src/agent/embeddings');
  const { estadoDoPc } = require('../src/pc-ocupado');
  buscaLocal = BuscaLocal.de(path.join(app.getPath('userData'), 'busca-local'), {
    vetor: (t) => vetorDe(t, { host: config.data.host, embedModel: config.data.embedModel || 'nomic-embed-text' }),
    ocr: (arquivo) => (tesseract().instalado() ? tesseract().lerTexto(arquivo) : ''),
    ocupado: async () => Boolean(agent?.rodando) || /tela cheia|jogo|apresenta/.test((await estadoDoPc()).motivo || ''),
  });
}
function atualizarBuscaLocal() {
  const pastas = pastasDaBusca().filter((p) => fs.existsSync(p));
  if (!buscaLocal || !pastas.length) return Promise.resolve(null);
  buscaLocalAbort = new AbortController();
  return buscaLocal.atualizar(pastas, { comImagens: config.data.buscaLocalImagens === true, emitir: (p) => enviar('busca-local-progresso', p), signal: buscaLocalAbort.signal }).catch((err) => {
    enviar('busca-local-progresso', { fim: true, erro: err.message });
    return null;
  });
}
const estadoDaBusca = () => ({ pastas: pastasDaBusca(), imagens: config.data.buscaLocalImagens === true, ocr: tesseract().instalado(), ...(buscaLocal ? buscaLocal.estado() : { arquivos: 0 }) });
const dentroDaBusca = (arquivo) => {
  const p = path.resolve(String(arquivo || ''));
  const ext = path.extname(p).toLowerCase();
  return Boolean(buscaLocal?.carregar().arquivos[p]) && pastasDaBusca().some((pasta) => p.toLowerCase().startsWith(`${path.resolve(pasta).toLowerCase()}${path.sep}`)) && (DOCS_DA_BUSCA.has(ext) || IMGS_DA_BUSCA.has(ext)) && fs.existsSync(p) ? p : null;
};
ipcMain.handle('buscaLocal:estado', () => estadoDaBusca());
ipcMain.handle('buscaLocal:adicionarPasta', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Escolha uma pasta para o AuGPT procurar', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return estadoDaBusca();
  const nova = path.resolve(r.filePaths[0]);
  // a raiz do disco ou a pasta do Windows: lenta e cheia de arquivo de sistema
  if (/^[a-z]:\\?$/i.test(nova) || /\\windows(\\|$)|\\program files/i.test(nova)) return { ...estadoDaBusca(), erro: 'Escolha uma pasta sua (Documentos, Downloads…), não o disco inteiro nem a pasta do Windows.' };
  if (!pastasDaBusca().some((p) => path.resolve(p).toLowerCase() === nova.toLowerCase())) config.save({ buscaLocalPastas: [...pastasDaBusca(), nova] });
  atualizarBuscaLocal();
  return estadoDaBusca();
});
ipcMain.handle('buscaLocal:removerPasta', (_e, pasta) => {
  config.save({ buscaLocalPastas: pastasDaBusca().filter((p) => p !== pasta) });
  buscaLocalAbort?.abort();
  setTimeout(atualizarBuscaLocal, 500); // tira do índice o que era dela
  return estadoDaBusca();
});
ipcMain.handle('buscaLocal:imagens', (_e, ligado) => {
  config.save({ buscaLocalImagens: ligado === true });
  if (ligado === true) atualizarBuscaLocal();
  return estadoDaBusca();
});
ipcMain.handle('buscaLocal:atualizar', () => {
  atualizarBuscaLocal();
  return estadoDaBusca();
});
ipcMain.handle('buscaLocal:apagar', () => {
  buscaLocalAbort?.abort();
  buscaLocal?.apagar();
  config.save({ buscaLocalPastas: [] });
  return estadoDaBusca();
});
ipcMain.handle('buscaLocal:abrir', async (_e, arquivo) => {
  const p = dentroDaBusca(arquivo);
  if (!p) return { ok: false, error: 'o arquivo não está mais lá' };
  const erro = await shell.openPath(p);
  return erro ? { ok: false, error: erro } : { ok: true };
});
ipcMain.handle('buscaLocal:mostrar', (_e, arquivo) => {
  const p = dentroDaBusca(arquivo);
  if (!p) return { ok: false, error: 'o arquivo não está mais lá' };
  shell.showItemInFolder(p);
  return { ok: true };
});
ipcMain.handle('componentes:voltarFfmpeg', async () => {
  try {
    return { ok: true, estado: await ffmpeg().voltar() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// yt-dlp (Fase 3): instala/atualiza conferindo o SHA-256; a versão de antes fica guardada
ipcMain.handle('componentes:instalarYtdlp', async () => {
  try {
    return { ok: true, estado: await ytdlp().instalar({ emitir: (p) => enviar('ytdlp-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// reranker (22/11): programa (llama.cpp, versão fixa) + modelo, com SHA-256; liga sozinho ao instalar, "Remover" apaga e desliga
ipcMain.handle('componentes:instalarReranker', async () => {
  try {
    const estado = await reranker().instalar({ emitir: (p) => enviar('reranker-progresso', p) });
    config.save({ reranker: true });
    return { ok: true, estado };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// llama.cpp CUDA (08/12, Davi: "Sim, use CUDA"): o motor próprio pela CUDA nas placas NVIDIA — 30–38% mais rápido lendo o
// material da pesquisa que a Vulkan. Ao instalar ou remover, os modelos ligados desligam e religam pelo outro programa
function estadoDoCuda(nvidia) {
  const exe = llamaServerDoMotor();
  const dir = path.join(app.getPath('userData'), 'componentes', 'llamacpp-cuda');
  return { nvidia, instalado: fs.existsSync(path.join(dir, 'bin', 'llama-server.exe')), emUso: require('../src/llm/baixar-modelos').ehCuda(exe), externo: Boolean(config.data.llamaServer), tamanhoMB: Math.round(require('../src/llm/baixar-modelos').PROGRAMA_CUDA.reduce((s, p) => s + p.bytes, 0) / 1e6) };
}
function trocarServidorDoMotor() {
  require('../src/llm/llamacpp').pararTodos();
  aplicarMotor();
}
ipcMain.handle('componentes:instalarCuda', async () => {
  try {
    await require('../src/llm/baixar-modelos').instalarCuda(path.join(app.getPath('userData'), 'componentes', 'llamacpp-cuda'), { emitir: (p) => enviar('cuda-progresso', p) });
    trocarServidorDoMotor();
    return { ok: true, estado: estadoDoCuda(true) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('componentes:removerCuda', () => {
  try {
    require('../src/llm/llamacpp').pararTodos();
    fs.rmSync(path.join(app.getPath('userData'), 'componentes', 'llamacpp-cuda'), { recursive: true, force: true });
    trocarServidorDoMotor();
    return { ok: true, estado: estadoDoCuda(true) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// OpenSCAD (27/11): peças para impressão 3D — versão fixa, SHA-256
ipcMain.handle('componentes:instalarOpenscad', async () => {
  try {
    return { ok: true, estado: await openscad().instalar({ emitir: (p) => enviar('openscad-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('componentes:removerOpenscad', () => {
  try {
    return { ok: true, estado: openscad().remover() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
/*
 * Ver vídeo (11/12, Davi: "se alguém mandar algum vídeo e o modelo (Qwen3-VL) não estiver instalado devemos dar um
 * aviso… o modelo principal deverá ser descarregado para dar lugar ao Qwen3-VL e após o uso o modelo principal volta a
 * assumir"). O Qwen3-VL 8B (9,9 GB) fica na pasta dos modelos; a tela pede a análise ao anexar o vídeo.
 */
let verVideoInst = null;
function verVideo() {
  const { VerVideo } = require('../src/video/ver-video');
  const dir = path.join(pastaDosModelos(), 'qwen3-vl-8b');
  if (!verVideoInst || verVideoInst.dir !== dir) verVideoInst = new VerVideo(dir);
  return verVideoInst;
}
/** O whisper do ditado (o da placa, se houver) e o modelo instalado. */
function whisperDoApp() {
  const { Ditado, MODELOS } = require('../src/ditado');
  const d = (ditado ||= new Ditado(path.join(app.getPath('userData'), 'componentes')));
  const modelo = d.modeloInstalado();
  return { exe: d.exe(), gpu: d.exeGpu(), modelo: modelo ? path.join(d.dir, 'modelos', MODELOS[modelo].arquivo) : null };
}
/** A placa inteira para o Qwen3-VL: os modelos do chat saem (os da CPU ficam) e voltam no pedido seguinte. */
async function liberarPlacaParaOVideo() {
  const llamacpp = require('../src/llm/llamacpp');
  for (const m of llamacpp.ligados().filter((x) => x.size_vram > 0)) llamacpp.parar(m.name);
  if (config.data.host) for (const m of await ollama.psModels(config.data.host).catch(() => [])) if (m.sizeVram > 0) await ollama.unloadModel(config.data.host, m.name).catch(() => {});
}
const videosAnexados = new Map(); // id → caminho do vídeo (a tela só conhece o id)
let videoAbort = null;
ipcMain.handle('componentes:instalarVerVideo', async () => {
  try {
    return { ok: true, estado: await verVideo().instalar({ emitir: (p) => enviar('ver-video-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('componentes:removerVerVideo', () => {
  try {
    return { ok: true, estado: verVideo().remover() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('video:analisar', async (e, { id } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  const video = videosAnexados.get(id);
  if (!video) return { ok: false, error: 'o vídeo não está mais anexado' };
  const vv = verVideo();
  if (!vv.instalado()) return { ok: false, naoInstalado: true };
  const controle = (videoAbort = new AbortController());
  const inicio = Date.now();
  try {
    const r = await vv.analisar(video, {
      ffmpeg: ffmpeg().caminho,
      whisper: whisperDoApp(),
      llamaServer: llamaServerDoMotor(),
      idioma: config.data.idiomaEfetivo === 'en' ? 'en' : 'pt',
      signal: controle.signal,
      emitir: (p) => enviar('video-progresso', { id, ...p }),
      liberar: liberarPlacaParaOVideo,
    });
    const { textoParaOModelo } = require('../src/video/ver-video');
    return { ok: true, texto: textoParaOModelo(path.basename(video), r), segundos: r.segundos, quadros: r.quadros, falas: r.falas.length, ms: Date.now() - inicio };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (videoAbort === controle) videoAbort = null;
    aquecidoEm = 0; // o modelo principal volta já (a tela chama agent:aquecer)
  }
});
/*
 * Editor IA, fase 1 (11/12, Davi: "uma aba exclusiva de edição ou criação de conteúdo IA… o modelo principal pensar:
 * como eu deveria montar esse vídeo? Qual o tema dele?"): o projeto (vários vídeos e músicas), a análise de cada
 * arquivo e a proposta do modelo principal. src/video/editor-ia.js.
 */
let projetoDoEditor = null;
const editor = () => (projetoDoEditor ||= new (require('../src/video/editor-ia').ProjetoDoEditor)(path.join(app.getPath('userData'), 'editor-ia', 'projeto.json')));
// a voz separada (12/12) entra na análise quando o Demucs está instalado
const separadorPronto = () => { try { return estudioDeVoz().separadorInstalado(); } catch { return false; } };
const comRotulos = (dados) => ({ ...dados, arquivos: dados.arquivos.map((a) => ({ id: a.id, narracaoDe: a.narracaoDe || null, nome: a.nome, tipo: a.tipo, caminho: a.caminho, erro: a.erro, analisado: Boolean(a.analise) && !require('../src/video/editor-ia').faltaRecorte(a) && !(separadorPronto() && require('../src/video/editor-ia').faltaVoz(a)), dublagem: a.analise?.dublagem?.idioma || null, duracao: a.analise?.medidas?.duracao || a.basico?.duracao || 0, resolucao: a.analise?.medidas?.resolucao || a.basico?.resolucao || null, semAudio: Boolean(a.analise ? a.analise.medidas?.semAudio : a.basico?.semAudio), rotulo: require('../src/video/editor-ia').rotuloDaAnalise(a) })) });
let editorAbort = null;
ipcMain.handle('editor:estado', async () => (await medirOBasico(), estadoDoEditor()));
ipcMain.handle('editor:adicionar', async (e) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  const r = await dialog.showOpenDialog(win, { title: 'Adicionar vídeos e músicas ao projeto', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Vídeos e áudios', extensions: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'] }] });
  if (!r.canceled) await adicionarAoEditor(r.filePaths);
  return { ok: true, cancelado: r.canceled, projeto: estadoDoEditor() };
});
// arrastados do Windows para a tela (o caminho sai do File, no preload)
ipcMain.handle('editor:adicionarCaminhos', async (e, { caminhos } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  await adicionarAoEditor((Array.isArray(caminhos) ? caminhos : []).filter((c) => typeof c === 'string' && path.isAbsolute(c) && fs.existsSync(c)));
  return { ok: true, projeto: estadoDoEditor() };
});
async function adicionarAoEditor(caminhos) {
  editor().adicionar(caminhos);
  await medirOBasico();
}
/** Duração, resolução e se tem som (12/12): na hora em que o arquivo entra, para editar à mão sem esperar a análise. */
async function medirOBasico() {
  const p = editor();
  const faltam = p.dados.arquivos.filter((a) => !a.analise && !a.basico);
  if (!faltam.length) return;
  for (const a of faltam) a.basico = await require('../src/video/editor-ia').sondar(ffmpeg().caminho, a.caminho).catch(() => null);
  p.salvar();
}
/** Os arquivos para o plano: o que ainda não foi analisado entra com as medidas básicas, sem falas. */
const arquivosDoEditor = () => editor().dados.arquivos.map((a) => (a.analise || !a.basico?.duracao ? a : { ...a, analise: { medidas: { ...a.basico, cenas: [], silencios: [], curva: [], lufs: null, pico: null }, falas: [], visto: null } }));
/*
 * Desfazer e refazer (12/12): cada troca do plano — pela IA ou à mão — guarda o anterior, enquanto o app está aberto.
 */
let editorPassado = [];
let editorFuturo = [];
function trocarPlano(plano) {
  const p = editor();
  editorPassado.push(p.dados.plano ? JSON.stringify(p.dados.plano) : null);
  editorPassado = editorPassado.slice(-60);
  editorFuturo = [];
  // os ajustes de exportação e o título não mudam a imagem nem o som da prévia
  const visivel = (x) => JSON.stringify({ ...x, titulo: 0, qualidade: 0, fps: 0, compressao: 0, codec: 0, saida: 0, avisos: 0 });
  const igual = p.dados.plano && p.dados.previa && visivel(p.dados.plano) === visivel(plano);
  p.dados.plano = plano;
  p.salvar();
  if (!igual) montarPrevia();
}
ipcMain.handle('editor:desfazer', (_e, { refazer = false } = {}) => {
  if (editorAbort) return { ok: false, error: 'espere a tarefa atual terminar' };
  const [de, para] = refazer ? [editorFuturo, editorPassado] : [editorPassado, editorFuturo];
  if (!de.length) return { ok: true, projeto: estadoDoEditor() };
  const p = editor();
  para.push(p.dados.plano ? JSON.stringify(p.dados.plano) : null);
  p.dados.plano = JSON.parse(de.pop() || 'null');
  p.salvar();
  montarPrevia();
  return { ok: true, projeto: estadoDoEditor() };
});
const esquecerEditor = () => { editorPassado = []; editorFuturo = []; };
ipcMain.handle('editor:remover', (_e, { id } = {}) => (editorAbort ? { ok: false, error: 'espere a análise terminar' } : (editor().remover(id), esquecerEditor(), montarPrevia(), { ok: true, projeto: estadoDoEditor() })));
ipcMain.handle('editor:limpar', () => (editorAbort ? { ok: false, error: 'espere a análise terminar' } : (previaAbort?.abort(), esquecerEditor(), editor().limpar(), { ok: true, projeto: estadoDoEditor() })));
ipcMain.handle('editor:analisar', async (e) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (editorAbort) return { ok: false, error: 'a análise já está rodando' };
  const controle = (editorAbort = new AbortController());
  try {
    const vv = verVideo();
    const est = estudioDeVoz();
    const separar = est.separadorInstalado() ? (video, o) => est.separar(video, o) : null;
    await editor().analisar({ separar, ffmpeg: ffmpeg().caminho, whisper: whisperDoApp(), verVideo: vv.instalado() ? vv : null, llamaServer: llamaServerDoMotor(), liberar: liberarPlacaParaOVideo, signal: controle.signal, emitir: (p) => enviar('editor-progresso', p) });
    // 12/12 (Davi: "só deveria analisar"): a análise não corta nada. Sem edição ainda, os vídeos entram inteiros na
    // linha do tempo, na ordem da mídia, para dar para mexer à mão
    const inicial = editor().dados.plano?.video?.length ? null : require('../src/video/editor-acoes').montagemInicial(arquivosDoEditor());
    if (inicial?.video.length) trocarPlano(inicial);
    return { ok: true, interrompido: controle.signal.aborted, projeto: estadoDoEditor() };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    editorAbort = null;
    aquecidoEm = 0; // o modelo principal volta (a tela chama agent:aquecer)
  }
});
/*
 * Editor IA, fase 4 (11/12): dublar um vídeo do projeto com a dublagem do Studio (whisper → tradução pelo modelo
 * principal → OmniVoice, a voz original tirada pelo Demucs quando ele está instalado). O dublado entra no projeto
 * herdando a análise do original (sem rodar o Qwen3-VL de novo), com as falas da tradução.
 */
ipcMain.handle('editor:dublar', async (e, { id, para, voz } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (editorAbort || legendaAbort) return { ok: false, error: 'espere a tarefa atual terminar' };
  const a = editor().dados.arquivos.find((x) => x.id === id && x.tipo === 'video');
  if (!a) return { ok: false, error: 'escolha um vídeo do projeto' };
  const est = estudioDeVoz().estado();
  if (!Object.values(est.motores).some((m) => m.instalado)) return { ok: false, error: 'a dublagem usa o motor de voz: instale no Estúdio de voz' };
  const controle = (editorAbort = new AbortController());
  legendaAbort = controle; // a mesma trava da dublagem do Studio
  try {
    const deps = { ...depsDoStudio(controle), emitir: (p) => p?.texto && enviar('editor-progresso', { id, texto: p.texto }) };
    const r = await require('../src/dublagem').dublar({ entrada: a.caminho, para: String(para || 'en'), voz: voz && typeof voz === 'object' ? voz : {}, fundo: est.separador ? 'separado' : 0.15 }, deps);
    const { lerSrt } = require('../src/video/ver-video');
    const medidas = await require('../src/video/editor-ia').medir(ffmpeg().caminho, r.saida, { signal: controle.signal }).catch(() => null);
    editor().adicionarDublagem(a.id, r.saida, { falas: r.srt && fs.existsSync(r.srt) ? lerSrt(fs.readFileSync(r.srt, 'utf8')) : [], medidas, idioma: para });
    enviar('editor-progresso', { id, fim: true });
    return { ok: true, falas: r.falas, segundos: r.segundos, nota: r.nota, saida: r.saida, projeto: estadoDoEditor() };
  } catch (err) {
    enviar('editor-progresso', { id, fim: true });
    return { ok: false, interrompido: controle.signal.aborted, error: err.message };
  } finally {
    editorAbort = null;
    legendaAbort = null;
  }
});
/*
 * Narrar um vídeo sem som (12/12, src/video/narrar.js). editor:roteiro devolve o roteiro para a tela mostrar e o usuário
 * editar — as frases escritas na imagem ou, com `ia`, o texto do modelo principal pelo que o Qwen3-VL viu; editor:narrar
 * grava a voz e põe a narração na linha do tempo.
 */
async function comANarracao(e, id, fn) {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (editorAbort || legendaAbort) return { ok: false, error: 'espere a tarefa atual terminar' };
  const p = editor();
  const pedido = p.dados.arquivos.find((x) => x.id === id && x.tipo === 'video');
  // a versão que já esperou uma voz: a narração nova parte do vídeo original
  const a = p.dados.arquivos.find((x) => x.id === pedido?.narracaoDe && fs.existsSync(x.caminho)) || pedido;
  if (!a || !fs.existsSync(a.caminho)) return { ok: false, error: 'escolha um vídeo do projeto' };
  const medidas = a.analise?.medidas || a.basico;
  if (!medidas?.duracao) return { ok: false, error: 'o ffmpeg não leu esse vídeo' };
  const controle = (editorAbort = new AbortController());
  legendaAbort = controle; // a mesma trava da dublagem: a voz é uma só
  const emitir = (x) => x?.texto && enviar('editor-progresso', { narrar: x.texto });
  try {
    return { ok: true, ...(await fn({ p, a, medidas, controle, emitir })), projeto: estadoDoEditor() };
  } catch (err) {
    return { ok: false, interrompido: controle.signal.aborted, error: controle.signal.aborted ? 'parado' : err.message };
  } finally {
    editorAbort = null;
    legendaAbort = null;
  }
}
ipcMain.handle('editor:roteiro', (e, { id, ia = false, pedido = '' } = {}) => comANarracao(e, id, async ({ p, a, medidas, controle, emitir }) => {
  const N = require('../src/video/narrar');
  const { signal } = controle;
  if (!a.textoDaImagem && tesseract().instalado()) {
    a.textoDaImagem = await N.lerLegendaDaImagem(a.caminho, { ffmpeg: ffmpeg().caminho, tesseract: tesseract(), duracao: medidas.duracao, signal, emitir });
    p.salvar();
  }
  const naImagem = a.textoDaImagem || [];
  if (!ia) return { origem: 'imagem', semLeitor: !tesseract().instalado(), falas: N.ehLegenda(naImagem, medidas.duracao) ? naImagem.map(({ s, texto }) => ({ s, texto })) : [] };
  if (!a.analise?.visto && verVideo().instalado()) {
    await p.analisar({ so: a.id, separar: null, ffmpeg: ffmpeg().caminho, whisper: whisperDoApp(), verVideo: verVideo(), llamaServer: llamaServerDoMotor(), liberar: liberarPlacaParaOVideo, signal, emitir });
    aquecidoEm = 0; // o modelo principal volta no pedido logo abaixo
    if (signal.aborted) throw new Error('parado');
  }
  const visto = a.analise?.visto || '';
  if (!visto && !naImagem.length && !String(pedido).trim()) throw new Error('sem o Qwen3-VL a IA não vê o vídeo: diga do que ele trata, ou instale em Ajustes → Componentes → Ver vídeos');
  emitir({ texto: 'Escrevendo o roteiro…' });
  const base = { nome: a.nome, duracao: medidas.duracao, cenas: medidas.cenas, visto, legenda: naImagem, pedido: String(pedido).trim().slice(0, 1500), idioma: idiomaDoEditor() };
  const pedir = async (correcao = '') => N.conferirFalas((await perguntarAoEditor(N.mensagensDoRoteiro({ ...base, correcao }), N.ESQUEMA_ROTEIRO, signal, { temperature: 0.5, numPredict: 3000 })).falas, medidas.duracao);
  let falas = await pedir();
  if (N.passouDoTempo(falas, medidas.duracao)) falas = await pedir(`O roteiro que você escreveu ficou longo para o vídeo: ${JSON.stringify(falas.map((f) => f.texto))}. Escreva com a metade das palavras, mantendo a história.`);
  return { origem: 'ia', viu: Boolean(visto), falas };
}));
ipcMain.handle('editor:narrar', (e, { id, falas, voz, espera = true } = {}) => comANarracao(e, id, async ({ p, a, medidas, controle, emitir }) => {
  const est = estudioDeVoz().estado();
  if (!Object.values(est.motores).some((m) => m.instalado)) throw new Error('a narração usa o motor de voz: instale no Estúdio de voz');
  const N = require('../src/video/narrar');
  const P = require('../src/video/editor-plano');
  const E = require('../src/video/editor-ia');
  const lista = N.conferirFalas(falas, medidas.duracao);
  const para = require('../src/legendas').idiomaDoTexto(lista.map((f) => f.texto).join(' ')) || idiomaDoEditor();
  const r = await N.narrar({ entrada: a.caminho, falas: lista, voz: voz && typeof voz === 'object' ? voz : {}, para, espera: espera !== false, medidas }, { ...depsDoStudio(controle), emitir });
  const medidasDoSom = await E.medir(ffmpeg().caminho, r.narracao, { signal: controle.signal });
  if (r.video) r.duracao = (await E.sondar(ffmpeg().caminho, r.video)).duracao;
  // as versões deste vídeo e as narrações antigas dele saem da linha do tempo (continuam na mídia, para o desfazer)
  const daqui = p.dados.arquivos.filter((x) => x.narracaoDe === a.id);
  const novos = p.adicionarNarracao(a.id, r, { medidas: medidasDoSom });
  const arquivos = arquivosDoEditor();
  const atual = p.dados.plano || require('../src/video/editor-acoes').montagemInicial([]);
  const { plano, trocado } = N.porNaLinhaDoTempo(atual, {
    ids: [a.id, ...daqui.filter((x) => x.tipo === 'video').map((x) => x.id)], antigas: daqui.filter((x) => x.tipo === 'audio').map((x) => x.id), video: novos.video, duracao: r.duracao,
    narracao: novos.narracao, duracaoDaNarracao: medidasDoSom.duracao, duracaoDe: (x) => arquivos.find((y) => y.id === x)?.analise?.medidas?.duracao || 0, inicios: P.iniciosNoFinal(atual.video),
  });
  if (!atual.video.length) plano.titulo = a.nome.replace(/\.[^.]+$/, '');
  const conferido = P.conferirPlano(P.planoParaOModelo(plano, arquivos, { comEnquadrar: true }), arquivos, { manual: true });
  trocarPlano(conferido);
  return { falas: r.falas.length, segundos: r.segundos, nota: r.nota, separadas: r.separadas, esticou: r.video ? Math.round((r.duracao - medidas.duracao) * 10) / 10 : 0, velocidade: r.velocidade, trocado: trocado || !atual.video.length, em: conferido.audio.at(-1)?.em || 0 };
}));
/*
 * Editor IA, fase 2 (11/12): o plano em dados (src/video/editor-plano.js). Cada mensagem do chat do editor pede ao
 * modelo principal o plano inteiro no esquema; o código confere e encaixa os cortes nas falas; a tela mostra na linha
 * do tempo, deixa mexer à mão (editor:salvarPlano) e exporta (NVENC).
 */
const tokenDoEditor = (caminho) => tokenDoStudio(caminho);
function estadoDoEditor() {
  const d = editor().dados;
  const E = require('../src/video/editor-efeitos');
  return { ...comRotulos(d), biblioteca: E.biblioteca(), podeDesfazer: editorPassado.length > 0, podeRefazer: editorFuturo.length > 0, pastaDeSaida: pastaDaExportacao(), verVideo: verVideo().instalado(), ocupado: Boolean(editorAbort), plano: d.plano || null, conversa: d.conversa || [], exportado: d.exportado && fs.existsSync(d.exportado) ? { caminho: d.exportado, token: tokenDoEditor(d.exportado) } : null, previa: d.previa && fs.existsSync(d.previa) ? { caminho: d.previa, token: tokenDoEditor(d.previa) } : null };
}
/** A pasta dos vídeos exportados: a escolhida nos ajustes de exportação, ou Vídeos\AuGPT Editor IA. */
const pastaDaExportacao = () => editor().dados.pastaDeSaida || path.join(app.getPath('videos'), 'AuGPT Editor IA');
ipcMain.handle('editor:escolherPasta', async (e) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  const r = await dialog.showOpenDialog(win, { title: 'Onde salvar os vídeos exportados', defaultPath: pastaDaExportacao(), properties: ['openDirectory', 'createDirectory'] });
  if (!r.canceled && r.filePaths[0]) {
    editor().dados.pastaDeSaida = r.filePaths[0];
    editor().salvar();
  }
  return { ok: true, projeto: estadoDoEditor() };
});
async function perguntarAoEditor(mensagens, esquema, signal, { temperature = 0.2, numPredict = 1500 } = {}) {
  const r = await ollama.chat({ host: config.data.host, model: config.data.model, messages: mensagens, esquema, pensar: false, temperature, numCtx: 16384, numPredict, manterVivo: config.data.manterModeloVivo, signal });
  const c = String(r.content);
  try {
    return JSON.parse(c);
  } catch {
    return JSON.parse(c.slice(c.indexOf('{'), c.lastIndexOf('}') + 1));
  }
}
/** Uma tarefa com o modelo: uma por vez, com o Parar e os erros no mesmo formato. */
async function comOModeloDoEditor(e, fn) {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (editorAbort) return { ok: false, error: 'espere a tarefa atual terminar' };
  if (!editor().dados.arquivos.some((a) => a.analise)) return { ok: false, error: 'analise os arquivos antes' };
  const controle = (editorAbort = new AbortController());
  const inicio = Date.now();
  try {
    await fn(controle.signal);
    return { ok: true, ms: Date.now() - inicio, projeto: estadoDoEditor() };
  } catch (err) {
    return { ok: false, interrompido: controle.signal.aborted, error: controle.signal.aborted ? 'parado' : /JSON|Unexpected/.test(err.message) ? 'o modelo não devolveu uma edição válida — tente de novo' : err.message };
  } finally {
    editorAbort = null;
  }
}
const idiomaDoEditor = () => (config.data.idiomaEfetivo === 'en' ? 'en' : 'pt');
function anotarNaConversa(...mensagens) {
  const p = editor();
  p.dados.conversa = [...(p.dados.conversa || []), ...mensagens].slice(-40);
  p.salvar();
}
/** Depois da análise: o que há no material e 3 caminhos para escolher. Não mexe na linha do tempo. */
ipcMain.handle('editor:propor', (e) => comOModeloDoEditor(e, async (signal) => {
  const A = require('../src/video/editor-acoes');
  const r = await perguntarAoEditor(A.mensagensDaProposta({ arquivos: editor().dados.arquivos, idioma: idiomaDoEditor() }), A.ESQUEMA_PROPOSTA, signal, { temperature: 0.5, numPredict: 900 });
  anotarNaConversa({ papel: 'editor', texto: String(r.resumo || '').trim(), propostas: (r.propostas || []).slice(0, 3).map((x) => ({ titulo: String(x.titulo || '').slice(0, 60), pedido: String(x.pedido || '').slice(0, 500) })).filter((x) => x.titulo && x.pedido) });
}));
/*
 * O pedido do chat (12/12). Vazio = "A IA cria": o plano inteiro, do zero. Com texto: ações sobre a linha do tempo que
 * já está lá (src/video/editor-acoes.js) — só vira montagem nova se o pedido fala em remontar ou encurtar.
 */
ipcMain.handle('editor:planejar', (e, { pedido = '' } = {}) => comOModeloDoEditor(e, async (signal) => {
  const A = require('../src/video/editor-acoes');
  const p = editor();
  const texto = String(pedido).trim().slice(0, 2000);
  const arquivos = arquivosDoEditor();
  const usuario = { papel: 'usuario', texto: texto || 'A IA cria: decida tudo sozinha.' };
  if (texto) {
    const atual = p.dados.plano?.video?.length ? p.dados.plano : A.montagemInicial(arquivos);
    const base = { arquivos, plano: atual, conversa: p.dados.conversa || [], pedido: texto, idioma: idiomaDoEditor() };
    let bruto = await perguntarAoEditor(A.mensagensDasAcoes(base), A.ESQUEMA_ACOES, signal);
    let r = A.aplicarAcoes(atual, bruto.acoes, arquivos, { pedido: texto });
    // nada valeu: uma segunda chance, sabendo o que deu errado. De novo não, a resposta diz a verdade
    if (bruto.acoes?.length && !r.mudancas.length && !r.remontar) {
      bruto = await perguntarAoEditor(A.mensagensDasAcoes({ ...base, correcao: `As ações ${JSON.stringify(bruto.acoes)} não funcionaram: ${r.avisos.join('; ') || 'não mudaram nada'}. Faça de outro jeito, só o que foi pedido; se não der, devolva "acoes" vazia e explique.` }), A.ESQUEMA_ACOES, signal);
      r = A.aplicarAcoes(atual, bruto.acoes, arquivos, { pedido: texto });
      if (bruto.acoes?.length && !r.mudancas.length && !r.remontar) bruto.resposta = idiomaDoEditor() === 'en' ? 'I could not do that, so I left the edit as it was.' : 'Não consegui fazer isso, então deixei a edição como estava.';
    }
    if (!r.remontar) {
      anotarNaConversa(usuario, { papel: 'editor', texto: String(bruto.resposta || '').trim(), mudancas: r.mudancas, avisos: r.avisos });
      if (r.mudancas.length || !p.dados.plano) trocarPlano(r.plano);
      return;
    }
  }
  const { plano, resposta } = await montarDoZero(texto, arquivos, signal);
  anotarNaConversa(usuario, { papel: 'editor', texto: resposta, avisos: plano.avisos });
  trocarPlano(plano);
}));
async function montarDoZero(texto, arquivos, signal) {
  const P = require('../src/video/editor-plano');
  const p = editor();
  const base = { arquivos, plano: null, conversa: texto ? p.dados.conversa || [] : [], pedido: texto && require('../src/video/editor-acoes').comNumeros(texto, arquivos), idioma: idiomaDoEditor() };
  const pedirPlano = (correcao = '') => perguntarAoEditor(P.mensagensDoPlano({ ...base, correcao }), P.ESQUEMA, signal, { temperature: 0.5, numPredict: 4000 });
  const conferir = (bruto) => P.conferirPlano(bruto, arquivos, { ordemLivre: P.pedeOutraOrdem(texto) });
  let bruto = await pedirPlano();
  let plano = conferir(bruto);
  // a duração pedida (11/12): passou dela, o modelo refaz uma vez, com a conta; passou de novo, o aviso fica
  const alvo = P.duracaoPedida(texto);
  if (alvo && plano.duracao > alvo * 1.1) {
    const { mmss } = require('../src/video/ver-video');
    bruto = await pedirPlano(`ATENÇÃO: o plano que você devolveu tem ${mmss(plano.duracao)} de vídeo, mas o pedido é de até ${mmss(alvo)}. A duração é a soma dos trechos de "video". Tire ou encurte trechos de vídeo até a soma caber em ${mmss(alvo)}, e ajuste as trilhas de áudio a essa duração.`);
    plano = conferir(bruto);
    if (plano.duracao > alvo * 1.05) plano = require('../src/video/editor-acoes').caberEm(plano, alvo, arquivos);
  }
  // os ajustes de exportação são seus: uma montagem nova não mexe neles
  for (const campo of ['qualidade', 'fps', 'compressao', 'codec', 'saida']) if (p.dados.plano?.[campo]) plano[campo] = p.dados.plano[campo];
  return { plano, resposta: String(bruto.resposta || '').trim() };
}
// a edição à mão com os botões: as mesmas ações do chat, sem modelo
ipcMain.handle('editor:acao', (_e, { acoes } = {}) => {
  if (editorAbort) return { ok: false, error: 'espere a tarefa atual terminar' };
  const A = require('../src/video/editor-acoes');
  const arquivos = arquivosDoEditor();
  const atual = editor().dados.plano || A.montagemInicial([]);
  const r = A.aplicarAcoes(atual, acoes, arquivos);
  if (r.mudancas.length || !r.avisos.length) trocarPlano(r.plano);
  return { ok: true, mudancas: r.mudancas, avisos: r.avisos, projeto: estadoDoEditor() };
});
/*
 * Um quadro de um arquivo do projeto (12/12): a miniatura da mídia, a dos trechos e a amostra de cada efeito na
 * biblioteca. Pequeno, em JPEG, guardado enquanto o app está aberto.
 */
const quadrosDoEditor = new Map();
ipcMain.handle('editor:quadro', (_e, { id, t = 0, efeito = '' } = {}) => {
  const a = arquivosDoEditor().find((x) => x.id === id && x.tipo === 'video');
  if (!a?.analise || !fs.existsSync(a.caminho)) return null;
  const em = Math.max(0, Math.min((a.analise.medidas.duracao || 1) - 1, Math.round(Number(t) * 2) / 2 || 0));
  const chave = `${a.caminho}:${fs.statSync(a.caminho).mtimeMs}:${em}:${efeito}`;
  if (!quadrosDoEditor.has(chave)) {
    if (quadrosDoEditor.size > 400) quadrosDoEditor.clear();
    quadrosDoEditor.set(chave, require('../src/video/editor-ia').quadro(ffmpeg().caminho, a, em, String(efeito)).catch(() => null));
  }
  return quadrosDoEditor.get(chave);
});
// a edição à mão (tempo, dB, tirar um trecho): passa pela mesma conferência
/*
 * A prévia (12/12, Davi: "cada mudança que eu aplicasse junto da IA já pudesse ser visível no player de preview"): a
 * cada plano novo ou ajuste, monta o vídeo em 360p, no preset mais rápido, por trás; uma mudança no meio cancela a
 * anterior. A tela toca a prévia na linha do tempo; "Aprovar e exportar" continua fazendo o arquivo final.
 */
let previaAbort = null;
function montarPrevia() {
  previaAbort?.abort();
  const d = editor().dados;
  if (!d.plano?.video?.length) {
    enviar('editor-progresso', { previa: { texto: '' } });
    return;
  }
  const controle = (previaAbort = new AbortController());
  const pasta = path.join(app.getPath('userData'), 'editor-ia', 'previas');
  fs.mkdirSync(pasta, { recursive: true });
  const saida = path.join(pasta, `previa-${Date.now()}.mp4`);
  enviar('editor-progresso', { previa: { texto: 'Montando a prévia…' } });
  require('../src/video/editor-plano').exportar({ ...d.plano, saida: 'video' }, arquivosDoEditor(), { ffmpeg: ffmpeg().caminho, pasta, saida, previa: true, signal: controle.signal, emitir: (p) => enviar('editor-progresso', { previa: { texto: String(p.texto || '').replace('Exportando', 'Montando a prévia') } }) })
    .then(() => {
      if (controle.signal.aborted) return;
      d.previa = saida;
      editor().salvar();
      // as prévias antigas saem (a que o player ainda segura fica para a próxima vez)
      for (const n of fs.readdirSync(pasta)) if (path.join(pasta, n) !== saida) fs.rm(path.join(pasta, n), { force: true }, () => {});
      enviar('editor-progresso', { previa: { pronta: true, token: tokenDoEditor(saida), caminho: saida } });
    })
    .catch((err) => !controle.signal.aborted && enviar('editor-progresso', { previa: { texto: `A prévia falhou: ${err.message}` } }))
    .finally(() => previaAbort === controle && (previaAbort = null));
}
ipcMain.handle('editor:montarPrevia', () => (montarPrevia(), { ok: true }));
// a forma de onda de um arquivo do projeto (fase 5), guardada enquanto o app está aberto
const ondasDoEditor = new Map();
ipcMain.handle('editor:onda', async (_e, { id } = {}) => {
  const a = editor().dados.arquivos.find((x) => x.id === id);
  if (!a || !fs.existsSync(a.caminho)) return null;
  const chave = `${a.caminho}:${fs.statSync(a.caminho).mtimeMs}`;
  if (!ondasDoEditor.has(chave)) ondasDoEditor.set(chave, require('../src/video/editor-ia').ondaDoArquivo(ffmpeg().caminho, a.caminho).catch(() => null));
  return { porSegundo: 20, picos: await ondasDoEditor.get(chave) };
});
ipcMain.handle('editor:salvarPlano', (_e, { plano } = {}) => {
  if (editorAbort) return { ok: false, error: 'espere a tarefa atual terminar' };
  const p = editor();
  const P = require('../src/video/editor-plano');
  // fase 5: o ajuste à mão vale como está — sem puxar as bordas para as falas
  const conferido = P.conferirPlano(P.planoParaOModelo(plano, p.dados.arquivos, { comEnquadrar: true }), arquivosDoEditor(), { manual: true });
  trocarPlano(conferido);
  return { ok: true, avisos: conferido.avisos, projeto: estadoDoEditor() };
});
ipcMain.handle('editor:exportar', async (e) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (editorAbort) return { ok: false, error: 'espere a tarefa atual terminar' };
  const p = editor();
  const controle = (editorAbort = new AbortController());
  const inicio = Date.now();
  try {
    const saida = await require('../src/video/editor-plano').exportar(p.dados.plano, arquivosDoEditor(), { ffmpeg: ffmpeg().caminho, pasta: pastaDaExportacao(), signal: controle.signal, emitir: (x) => enviar('editor-progresso', { exportando: true, ...x }) });
    p.dados.exportado = saida;
    p.salvar();
    return { ok: true, ms: Date.now() - inicio, projeto: estadoDoEditor() };
  } catch (err) {
    return { ok: false, interrompido: controle.signal.aborted, error: controle.signal.aborted ? 'parado' : err.message };
  } finally {
    editorAbort = null;
  }
});
// a prévia de um arquivo do projeto (só os do projeto)
ipcMain.handle('editor:previa', (_e, { id } = {}) => {
  const a = editor().dados.arquivos.find((x) => x.id === id);
  return a && fs.existsSync(a.caminho) ? { ok: true, token: tokenDoEditor(a.caminho) } : { ok: false };
});
ipcMain.handle('editor:mostrar', (_e, { id } = {}) => {
  const d = id ? editor().dados.arquivos.find((a) => a.id === id)?.caminho : editor().dados.exportado;
  if (d && fs.existsSync(d)) shell.showItemInFolder(d);
  return { ok: true };
});
ipcMain.handle('editor:cancelar', () => {
  editorAbort?.abort();
  return { ok: true };
});
ipcMain.handle('video:cancelar', () => {
  videoAbort?.abort();
  return { ok: true };
});
ipcMain.handle('componentes:removerReranker', () => {
  try {
    config.save({ reranker: false });
    return { ok: true, estado: reranker().remover() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// Tesseract (Fase 4): winget (o Windows pode pedir permissão) + idiomas português e inglês
ipcMain.handle('componentes:instalarTesseract', async () => {
  try {
    return { ok: true, estado: await tesseract().instalar({ emitir: (p) => enviar('tesseract-progresso', p) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// Gerador de imagens (Fase 5): programa (CUDA ou Vulkan, pela placa) + modelos, tudo com SHA-256
ipcMain.handle('componentes:instalarImagem', async () => {
  try {
    const rec = recomendarGerador(await verificadorDeHardware.verificarComputador());
    if (!rec.pode) return { ok: false, error: rec.motivo };
    await gerador().instalar({ motor: rec.motor, emitir: (p) => enviar('imagem-progresso', p) });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('componentes:voltarImagem', () => {
  try {
    return { ok: true, info: gerador().voltar() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
/* ------------------------------ estúdio de voz (11/11, src/estudio-de-voz) ------------------------------ */
// Texto → arquivo de áudio com o Qwen3-TTS ou o OmniVoice. A pasta pode ficar em outro disco (são ~10–15 GB por motor).
const { EstudioDeVoz } = require('../src/estudio-de-voz');
let estudio = null;
const pastaDoEstudio = () => config.data.pastaDoEstudioDeVoz || path.join(app.getPath('userData'), 'componentes', 'estudio-de-voz');
function estudioDeVoz() {
  if (estudio && estudio.pasta === pastaDoEstudio()) return estudio;
  estudio?.fechar('qwen');
  estudio?.fechar('omni');
  estudio = new EstudioDeVoz(pastaDoEstudio(), {
    ffmpeg: ffmpeg().caminho,
    transcrever: (wav) => (ditado ||= new Ditado(path.join(app.getPath('userData'), 'componentes'))).transcrever(wav),
    whisper: whisperInstalado,
    voz: new Voz(path.join(app.getPath('userData'), 'componentes', 'voz')),
    // placa de até 12 GB: o modelo do chat sai antes (o Qwen3-TTS usa ~4,5 GB; numa de 8 GB não cabem os dois)
    liberarPlaca: async () => {
      const pc = await verificadorDeHardware.verificarComputador().catch(() => null);
      const vram = Math.max(0, ...(pc?.gpus || []).map((g) => g.vramGB || 0));
      if (vram >= 12 || !config.data.host) return;
      for (const m of await ollama.psModels(config.data.host).catch(() => [])) await ollama.unloadModel(config.data.host, m.name).catch(() => {});
    },
  });
  return estudio;
}
const naJanela = (e) => win && e.sender === win.webContents;
ipcMain.handle('estudio:estado', () => estudioDeVoz().estado());
ipcMain.handle('estudio:instalar', async (e, { motor } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  try {
    return { ok: true, estado: await estudioDeVoz().instalar(motor, { emitir: (p) => enviar('estudio-progresso', { ...p, motor }) }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// a voz fixa (13/12): ver, sortear outra pessoa, voltar à anterior. acao: 'estado' | 'sortear' | 'voltar'
ipcMain.handle('estudio:vozFixa', async (e, { acao = 'estado', opcoes = {} } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  try {
    const est = estudioDeVoz();
    const r = acao === 'sortear' ? await est.sortearVoz(opcoes, { emitir: (p) => enviar('estudio-progresso', p) }) : acao === 'voltar' ? est.voltarVoz(opcoes) : est.estadoDaVoz(opcoes);
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('estudio:gerar', async (e, opcoes = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  try {
    const { destino, daResposta, ...resto } = opcoes; // o destino é sempre a pasta do estúdio; "Salvar como…" copia depois
    if (daResposta) Object.assign(resto, { texto: require('../src/estudio-de-voz').textoDaResposta(resto.texto), doChat: true });
    if (!String(resto.texto || '').trim()) return { ok: false, error: 'a resposta não tem texto para ler' };
    // 18/11 (da dublagem): a grafia falada dos nomes estrangeiros, pelo modelo do chat — só se o áudio ainda não existe
    const est = estudioDeVoz();
    const ev = require('../src/estudio-de-voz');
    const jaTem = !resto.novo && est.biblioteca().some((a) => a.chave === est.chave(resto));
    if (!jaTem && resto.pronunciaDeNomes !== false) {
      enviar('estudio-progresso', { texto: 'Conferindo a pronúncia dos nomes estrangeiros…' });
      resto.pronuncias = await ev.pronunciasDoTexto(resto, { chatStream: ollama.chatStream, host: config.data.host, model: config.data.modelTraducao || config.data.model, numCtx: config.data.numCtx });
    }
    return { ok: true, ...(await est.gerar(resto, { emitir: (p) => enviar('estudio-progresso', p) })), pronuncias: resto.pronuncias || {} };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
/* ------------------------------ tradutor (12/11, src/tradutor) ------------------------------ */
// Texto → texto com o modelo do Ollama; a tradução chega à tela enquanto é escrita (canal 'tradutor-pedaco')
let traducaoAbort = null;
ipcMain.handle('tradutor:idiomas', () => require('../src/tradutor').IDIOMAS);
ipcMain.handle('tradutor:traduzir', async (e, { texto, de, para, tom, modelo } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  traducaoAbort?.abort(new Error('substituída'));
  const controle = (traducaoAbort = new AbortController());
  try {
    const r = await require('../src/tradutor').traduzir({ texto, de, para, tom }, {
      chatStream: ollama.chatStream,
      host: config.data.host,
      model: modelo || config.data.modelTraducao || config.data.model,
      numCtx: config.data.numCtx,
      signal: controle.signal,
      aoPedaco: (parcial) => win && !win.isDestroyed() && win.webContents.send('agent:event', { canal: 'tradutor-pedaco', dados: { texto: parcial } }),
    });
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, interrompido: controle.signal.aborted, error: err.message, amigavel: primeiroUso.mensagemAmigavel(err.message) };
  } finally {
    if (traducaoAbort === controle) traducaoAbort = null;
  }
});
ipcMain.handle('tradutor:parar', () => (traducaoAbort?.abort(new Error('interrompida')), { ok: true }));

// legendas de vídeo (14/11, src/legendas): link ou arquivo → .srt no idioma escolhido e, se pedido, o vídeo com ela
let legendaAbort = null;
const arquivosDaLegenda = new Set(); // só o que a legenda gerou pode ser mostrado na pasta
ipcMain.handle('legendas:escolher', async (e) => {
  if (!naJanela(e)) return null;
  const r = await dialog.showOpenDialog(win, { title: 'Escolha o vídeo', properties: ['openFile'], filters: [{ name: 'Vídeos', extensions: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'mp3', 'm4a', 'wav'] }] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('legendas:fazer', async (e, { entrada, para, gravar } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (legendaAbort) return { ok: false, error: 'já tem uma legenda sendo feita' };
  const controle = (legendaAbort = new AbortController());
  try {
    const { Ditado, MODELOS } = require('../src/ditado');
    const { Midia } = require('../src/midia');
    const d = (ditado ||= new Ditado(path.join(app.getPath('userData'), 'componentes')));
    const modelo = d.modeloInstalado();
    const r = await require('../src/legendas').legendar({ entrada, para, gravar: ['faixa', 'fixa', 'nao'].includes(gravar) ? gravar : 'faixa' }, {
      midia: new Midia({ ytdlp: ytdlp().caminho, ffmpegDir: ffmpeg().dir, pasta: pastaDeDownloads() }),
      ffmpeg: ffmpeg().caminho,
      whisper: { exe: d.exe(), gpu: d.exeGpu(), modelo: modelo ? path.join(d.dir, 'modelos', MODELOS[modelo].arquivo) : null },
      chatStream: ollama.chatStream,
      host: config.data.host,
      model: config.data.modelTraducao || config.data.model,
      numCtx: config.data.numCtx,
      signal: controle.signal,
      emitir: (p) => win && !win.isDestroyed() && win.webContents.send('agent:event', { canal: 'legendas-progresso', dados: p }),
    });
    [r.video, r.srt, r.srtOriginal, r.saida].filter(Boolean).forEach((a) => arquivosDaLegenda.add(path.resolve(a)));
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, interrompido: controle.signal.aborted, error: err.message };
  } finally {
    legendaAbort = null;
  }
});
// dublagem (16/11, fase 2): a legenda traduzida + uma fala por trecho no Estúdio de voz + o vídeo com a voz nova
ipcMain.handle('dublagem:fazer', async (e, { entrada, para, voz, fundo } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (legendaAbort) return { ok: false, error: 'já tem uma legenda ou dublagem sendo feita' };
  const controle = (legendaAbort = new AbortController());
  try {
    const { Ditado, MODELOS } = require('../src/ditado');
    const { Midia } = require('../src/midia');
    const d = (ditado ||= new Ditado(path.join(app.getPath('userData'), 'componentes')));
    const modelo = d.modeloInstalado();
    const r = await require('../src/dublagem').dublar({ entrada, para, voz: voz && typeof voz === 'object' ? voz : {}, fundo: Math.max(0, Math.min(1, Number(fundo ?? 0.15))) }, {
      midia: new Midia({ ytdlp: ytdlp().caminho, ffmpegDir: ffmpeg().dir, pasta: pastaDeDownloads() }),
      ffmpeg: ffmpeg().caminho,
      whisper: { exe: d.exe(), gpu: d.exeGpu(), modelo: modelo ? path.join(d.dir, 'modelos', MODELOS[modelo].arquivo) : null },
      chatStream: ollama.chatStream,
      host: config.data.host,
      model: config.data.modelTraducao || config.data.model,
      numCtx: config.data.numCtx,
      estudio: estudioDeVoz(),
      signal: controle.signal,
      emitir: (p) => win && !win.isDestroyed() && win.webContents.send('agent:event', { canal: 'legendas-progresso', dados: p }),
    });
    [r.video, r.srt, r.saida].filter(Boolean).forEach((a) => arquivosDaLegenda.add(path.resolve(a)));
    return { ok: true, ...r };
  } catch (err) {
    return { ok: false, interrompido: controle.signal.aborted, error: err.message };
  } finally {
    legendaAbort = null;
  }
});
ipcMain.handle('legendas:parar', () => (legendaAbort?.abort(new Error('interrompida')), { ok: true }));
ipcMain.handle('legendas:mostrar', (e, arquivo) => {
  if (!naJanela(e) || !arquivosDaLegenda.has(path.resolve(String(arquivo || '')))) return { ok: false };
  shell.showItemInFolder(arquivo);
  return { ok: true };
});
/* ------------------------------ Studio de vídeo (17/11) ------------------------------ */
// Davi: "uma aba Studio, como um editor de vídeo (Vegas, CapCut, Filmora), com a dublagem e a legenda dentro". O projeto
// é o vídeo e os arquivos ao lado dele (<nome>.original.srt, <nome>.pt.srt, <nome>.fundo.wav, <nome>.dublado.pt.mp4…).
// A tela só toca e só mexe no que o Studio abriu ou gerou (videosDoStudio, por token; arquivosDaLegenda para "mostrar").
const videosDoStudio = new Map(); // token → caminho absoluto
function tokenDoStudio(arquivo) {
  const abs = path.resolve(arquivo);
  for (const [t, a] of videosDoStudio) if (a === abs) return t;
  const t = require('crypto').randomBytes(12).toString('hex');
  videosDoStudio.set(t, abs);
  arquivosDaLegenda.add(abs);
  return t;
}
const doStudio = (arquivo) => [...videosDoStudio.values()].includes(path.resolve(String(arquivo || '')));
// um .srt/.wav que mora ao lado de um vídeo aberto no Studio e começa com o nome dele
const aoLadoDoStudio = (arquivo, ext) => {
  const abs = path.resolve(String(arquivo || ''));
  if (!ext.test(abs)) return false;
  return [...videosDoStudio.values()].some((v) => path.dirname(v) === path.dirname(abs) && path.basename(abs).startsWith(`${path.basename(v, path.extname(v))}.`));
};
function ditadoDoStudio() {
  const { Ditado } = require('../src/ditado');
  return (ditado ||= new Ditado(path.join(app.getPath('userData'), 'componentes')));
}
/** O whisper do ditado, com o modelo instalado (modelo null: ainda não baixado). */
function whisperInstalado() {
  const d = ditadoDoStudio();
  const modelo = d.modeloInstalado();
  return { exe: d.exe(), gpu: d.exeGpu(), modelo: modelo ? path.join(d.dir, 'modelos', require('../src/ditado').MODELOS[modelo].arquivo) : null };
}
function depsDoStudio(controle) {
  const { Midia } = require('../src/midia');
  return {
    midia: new Midia({ ytdlp: ytdlp().caminho, ffmpegDir: ffmpeg().dir, pasta: pastaDeDownloads() }),
    ffmpeg: ffmpeg().caminho,
    whisper: whisperInstalado(),
    chatStream: ollama.chatStream,
    host: config.data.host,
    model: config.data.modelTraducao || config.data.model,
    numCtx: config.data.numCtx,
    estudio: estudioDeVoz(),
    signal: controle.signal,
    emitir: (p) => enviar('studio-progresso', p),
  };
}
function duracaoDoVideo(video) {
  return new Promise((ok) => {
    require('child_process').execFile(ffmpeg().caminho, ['-hide_banner', '-i', video], { windowsHide: true }, (_e, _o, err) => {
      const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(err || ''));
      ok(m ? (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000 : 0);
    });
  });
}
/** O projeto: o vídeo e o que já foi feito para ele (legendas, traduções, fundo separado, dublagens, exportações). */
async function projetoDoStudio(video) {
  const dir = path.dirname(video);
  const base = path.basename(video, path.extname(video));
  const nomes = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith(`${base}.`)) : [];
  const resto = (n) => n.slice(base.length);
  const arq = (n) => path.join(dir, n);
  const original = nomes.find((n) => resto(n) === '.original.srt');
  for (const n of nomes) if (/\.(srt|wav|mp4|mkv)$/i.test(n)) arquivosDaLegenda.add(path.resolve(arq(n)));
  return {
    video, nome: base, token: tokenDoStudio(video), duracao: await duracaoDoVideo(video),
    srtOriginal: original ? arq(original) : null,
    traducoes: nomes.map((n) => /^\.([a-z]{2})\.srt$/.exec(resto(n))).filter(Boolean).map((m) => ({ idioma: m[1], arquivo: arq(`${base}${m[0]}`) })),
    dublados: nomes.map((n) => /^\.dublado\.([a-z]{2})\.mp4$/.exec(resto(n))).filter(Boolean).map((m) => ({ idioma: m[1], arquivo: arq(`${base}${m[0]}`), token: tokenDoStudio(arq(`${base}${m[0]}`)) })),
    legendados: nomes.filter((n) => /^\.legendado/.test(resto(n))).map((n) => ({ arquivo: arq(n), token: tokenDoStudio(arq(n)) })),
    fundo: nomes.includes(`${base}.fundo.wav`) ? arq(`${base}.fundo.wav`) : null,
    vozOriginal: nomes.includes(`${base}.voz.wav`) ? arq(`${base}.voz.wav`) : null,
  };
}
// uma tarefa do Studio por vez (a mesma trava e o mesmo "Parar" da legenda/dublagem do Tradutor)
async function tarefaDoStudio(e, fn) {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  if (legendaAbort) return { ok: false, error: 'já tem uma legenda, dublagem ou separação sendo feita' };
  const controle = (legendaAbort = new AbortController());
  try {
    return { ok: true, ...(await fn(controle)) };
  } catch (err) {
    return { ok: false, interrompido: controle.signal.aborted, error: err.message };
  } finally {
    legendaAbort = null;
  }
}
ipcMain.handle('studio:abrir', (e, { link } = {}) => tarefaDoStudio(e, async (controle) => {
  let video = null;
  if (link) {
    const deps = depsDoStudio(controle);
    deps.emitir({ etapa: 'baixando', texto: 'Baixando o vídeo…' });
    video = (await deps.midia.baixar(String(link), { tipo: 'video', signal: controle.signal, emitir: (p) => deps.emitir({ etapa: 'baixando', texto: `Baixando o vídeo… ${p.porcento != null ? `${Math.round(p.porcento)}%` : ''}`.trim() }) })).arquivo;
    deps.emitir({ etapa: 'pronto', texto: 'Vídeo baixado ✓' });
  } else {
    const r = await dialog.showOpenDialog(win, { title: 'Abrir vídeo no Studio', properties: ['openFile'], filters: [{ name: 'Vídeos', extensions: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v'] }] });
    if (r.canceled || !r.filePaths.length) return { cancelado: true };
    video = r.filePaths[0];
  }
  return { projeto: await projetoDoStudio(video) };
}));
ipcMain.handle('studio:projeto', async (e, { video } = {}) => (naJanela(e) && doStudio(video) ? { ok: true, projeto: await projetoDoStudio(video) } : { ok: false }));
ipcMain.handle('studio:legendar', (e, { video, para } = {}) => (doStudio(video) ? tarefaDoStudio(e, async (controle) => {
  const r = await require('../src/legendas').legendar({ entrada: video, para, gravar: 'nao' }, depsDoStudio(controle));
  return { faltaram: r.faltaram, idiomaFalado: r.idiomaFalado, segundos: r.segundos, projeto: await projetoDoStudio(video) };
}) : { ok: false, error: 'abra o vídeo no Studio' }));
ipcMain.handle('studio:lerSrt', (e, { arquivo } = {}) => {
  if (!naJanela(e) || !aoLadoDoStudio(arquivo, /\.srt$/i) || !fs.existsSync(arquivo)) return null;
  const { lerSrt, emMs } = require('../src/legendas');
  return lerSrt(fs.readFileSync(arquivo, 'utf8')).map((s) => ({ inicio: emMs(s.inicio), fim: emMs(s.fim), texto: s.texto }));
});
ipcMain.handle('studio:salvarSrt', (e, { arquivo, segmentos } = {}) => {
  if (!naJanela(e) || !aoLadoDoStudio(arquivo, /\.srt$/i) || !Array.isArray(segmentos)) return { ok: false };
  const { escreverSrt } = require('../src/legendas');
  const ms = (x) => new Date(Math.max(0, Math.round(x))).toISOString().slice(11, 23).replace('.', ',');
  fs.writeFileSync(arquivo, escreverSrt(segmentos.filter((s) => String(s.texto || '').trim()).map((s) => ({ inicio: ms(Number(s.inicio) || 0), fim: ms(Number(s.fim) || 0), texto: String(s.texto).trim() }))));
  return { ok: true };
});
ipcMain.handle('studio:separar', (e, { video } = {}) => (doStudio(video) ? tarefaDoStudio(e, async (controle) => {
  const base = video.replace(/\.[^.]+$/, '');
  const est = estudioDeVoz();
  await est.separar(video, { voz: `${base}.voz.wav`, fundo: `${base}.fundo.wav`, signal: controle.signal, emitir: (p) => enviar('studio-progresso', { etapa: 'separando', ...p }) });
  enviar('studio-progresso', { etapa: 'pronto', texto: 'Voz e fundo separados ✓' });
  return { projeto: await projetoDoStudio(video) };
}) : { ok: false, error: 'abra o vídeo no Studio' }));
ipcMain.handle('studio:dublar', (e, { video, srt, para, voz, fundo } = {}) => (doStudio(video) && aoLadoDoStudio(srt, /\.srt$/i) ? tarefaDoStudio(e, async (controle) => {
  const base = video.replace(/\.[^.]+$/, '');
  const fundoPronto = fs.existsSync(`${base}.fundo.wav`) ? `${base}.fundo.wav` : null;
  const valor = fundo === 'separado' ? 'separado' : Math.max(0, Math.min(1, Number(fundo ?? 0.15)));
  const vozOriginalPronta = fs.existsSync(`${base}.voz.wav`) ? `${base}.voz.wav` : null;
  const r = await require('../src/dublagem').dublar({ entrada: video, srt, para, voz: voz && typeof voz === 'object' ? voz : {}, fundo: valor, fundoPronto, vozOriginalPronta }, depsDoStudio(controle));
  return { falas: r.falas, aceleradas: r.aceleradas, encurtadas: r.encurtadas, refeitas: r.refeitas, nota: r.nota, segundos: r.segundos, saida: r.saida, projeto: await projetoDoStudio(video) };
}) : { ok: false, error: 'abra o vídeo e faça a legenda primeiro' }));
ipcMain.handle('studio:exportarLegenda', (e, { video, srt, para, modo } = {}) => (doStudio(video) && aoLadoDoStudio(srt, /\.srt$/i) ? tarefaDoStudio(e, async (controle) => {
  const deps = depsDoStudio(controle);
  const saida = await require('../src/legendas').gravarLegenda({ video, srt, para, gravar: modo === 'fixa' ? 'fixa' : 'faixa' }, deps);
  return { saida, projeto: await projetoDoStudio(video) };
}) : { ok: false, error: 'abra o vídeo e faça a legenda primeiro' }));
ipcMain.handle('studio:componentes', async () => {
  const d = ditadoDoStudio();
  const est = estudioDeVoz().estado();
  const comp = await verificadorDeHardware.verificarComputador().catch(() => null);
  const nvidia = (comp?.gpus || []).some((g) => /nvidia|geforce|rtx|gtx|quadro/i.test(g.nome));
  return {
    ffmpeg: fs.existsSync(ffmpeg().caminho),
    ditado: Boolean(d.exe() && d.modeloInstalado()),
    whisperGpu: Boolean(d.exeGpu()),
    nvidia,
    separador: est.separador,
    motorVoz: Object.values(est.motores).some((m) => m.instalado),
    omni: est.motores.omni?.instalado,
  };
});
ipcMain.handle('studio:instalar', (e, { qual } = {}) => tarefaDoStudio(e, async () => {
  const emitir = (p) => enviar('studio-progresso', { etapa: 'instalando', ...p });
  if (qual === 'whisperGpu') await ditadoDoStudio().instalarGpu({ emitir });
  else if (qual === 'separador') await estudioDeVoz().instalarSeparador({ emitir });
  else throw new Error('componente desconhecido');
  return {};
}));
ipcMain.handle('studio:parar', () => (legendaAbort?.abort(new Error('interrompida')), { ok: true }));
ipcMain.handle('studio:mostrar', (e, { arquivo } = {}) => {
  if (!naJanela(e) || !arquivosDaLegenda.has(path.resolve(String(arquivo || '')))) return { ok: false };
  shell.showItemInFolder(arquivo);
  return { ok: true };
});
ipcMain.handle('estudio:cancelar', () => (estudioDeVoz().cancelar(), { ok: true }));
// o arquivo gerado (só os da pasta do estúdio) vai em bytes para a tela tocar
const dentroDoEstudio = (arquivo) => {
  const rel = path.relative(path.resolve(pastaDoEstudio()), path.resolve(String(arquivo || '')));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};
ipcMain.handle('estudio:ler', (_e, { arquivo } = {}) => (dentroDoEstudio(arquivo) && fs.existsSync(arquivo) ? fs.readFileSync(arquivo) : null));
ipcMain.handle('estudio:salvarComo', async (e, { arquivo } = {}) => {
  if (!naJanela(e) || !dentroDoEstudio(arquivo) || !fs.existsSync(arquivo)) return { ok: false };
  const ext = path.extname(arquivo).slice(1);
  const r = await dialog.showSaveDialog(win, { title: 'Salvar a narração', defaultPath: path.join(app.getPath('downloads'), path.basename(arquivo)), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  fs.copyFileSync(arquivo, r.filePath);
  const srt = arquivo.replace(/\.[^.]+$/, '.srt');
  if (fs.existsSync(srt)) fs.copyFileSync(srt, r.filePath.replace(/\.[^.]+$/, '.srt'));
  return { ok: true, caminho: r.filePath };
});
ipcMain.handle('estudio:mostrar', (_e, { arquivo } = {}) => {
  if (arquivo && dentroDoEstudio(arquivo)) shell.showItemInFolder(arquivo);
  else shell.openPath(path.join(pastaDoEstudio(), 'narracoes'));
});
ipcMain.handle('estudio:escolherPasta', async (e) => {
  if (!naJanela(e)) return { ok: false };
  const r = await dialog.showOpenDialog(win, { title: 'Pasta do estúdio de voz (precisa de ~25 GB livres para os dois motores)', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  config.save({ pastaDoEstudioDeVoz: r.filePaths[0] });
  return { ok: true, estado: estudioDeVoz().estado() };
});
// voz para clonar: o áudio vem do seletor de arquivos (nunca de um caminho escrito na tela)
ipcMain.handle('estudio:escolherAudio', async (e) => {
  if (!naJanela(e)) return { ok: false };
  const r = await dialog.showOpenDialog(win, { title: 'Áudio da voz (10 a 20 segundos de fala limpa)', properties: ['openFile'], filters: [{ name: 'Áudio', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'opus', 'flac', 'webm', 'mp4'] }] });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  estudioAudioEscolhido = r.filePaths[0];
  return { ok: true, nome: path.basename(r.filePaths[0]) };
});
let estudioAudioEscolhido = null;
ipcMain.handle('estudio:salvarVoz', async (e, { nome, texto, autorizada } = {}) => {
  if (!naJanela(e)) return { ok: false, error: 'só pela janela do AuGPT' };
  try {
    const voz = await estudioDeVoz().salvarVoz({ nome, texto, autorizada: autorizada === true, origem: estudioAudioEscolhido });
    estudioAudioEscolhido = null;
    return { ok: true, voz, estado: estudioDeVoz().estado() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
// biblioteca (16/11): listar, renomear/favoritar e apagar (vai para a lixeira, com a legenda e o .json)
// sugestões de próxima pergunta (16/11): o mesmo modelo da conversa, já carregado; 15 s no máximo
ipcMain.handle('sugestoes:gerar', async (e, { pergunta, resposta } = {}) => {
  if (!naJanela(e) || config.data.sugestoesDeContinuacao === false || !config.data.model) return [];
  const { pedidoDeSugestoes, lerSugestoes } = require('../src/sugestoes');
  try {
    const r = await ollama.chat({ host: config.data.host, model: config.data.model, messages: [{ role: 'user', content: pedidoDeSugestoes(pergunta, resposta, idiomaEfetivo()) }], json: true, pensar: false, temperature: 0.5, numPredict: 160, numCtx: config.data.numCtx, manterVivo: config.data.manterModeloVivo, signal: AbortSignal.timeout(15000) });
    return lerSugestoes(r?.content ?? r?.message?.content, pergunta);
  } catch {
    return [];
  }
});
ipcMain.handle('estudio:biblioteca', () => estudioDeVoz().biblioteca());
ipcMain.handle('estudio:atualizarAudio', (e, { arquivo, titulo, favorito } = {}) => {
  if (!naJanela(e)) return { ok: false };
  try {
    return { ok: true, audio: estudioDeVoz().atualizarAudio(arquivo, { titulo, favorito }) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('estudio:apagarAudio', async (e, { arquivo } = {}) => {
  if (!naJanela(e)) return { ok: false };
  for (const a of estudioDeVoz().arquivosDoAudio(arquivo)) await shell.trashItem(a).catch(() => fs.rmSync(a, { force: true }));
  return { ok: true, biblioteca: estudioDeVoz().biblioteca() };
});
ipcMain.handle('estudio:renomearVoz', (e, { id, nome } = {}) => {
  if (!naJanela(e)) return { ok: false };
  try {
    return { ok: true, vozes: estudioDeVoz().renomearVoz(id, nome) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('estudio:apagarVoz', (e, { id } = {}) => (naJanela(e) ? { ok: true, vozes: estudioDeVoz().apagarVoz(id) } : { ok: false }));

// teste da placa (17/10): onde o modelo roda e a que velocidade
ipcMain.handle('componentes:testarPlaca', async () => {
  try {
    const { gpus } = await verificadorDeHardware.verificarComputador();
    return { ok: true, ...(await verificadorDeHardware.testarAceleracao({ host: config.data.host, modelo: config.data.model, gpus })) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('componentes:voltarYtdlp', async () => {
  try {
    return { ok: true, estado: await ytdlp().voltar() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('componentes:atualizarOllama', async () => {
  // o Ollama precisa estar fechado para o instalador trocar os arquivos
  const r = await instaladorOllama.instalarOllama({
    atualizar: true,
    emitir: (p) => enviar('ollama-instalacao-progresso', p),
    ligar: () => ollamaRuntime.localizarEIniciar(config.data.host),
  });
  return { ...r, versoes: await instaladorOllama.versoesDoOllama(config.data.host) };
});

ipcMain.handle('searxngRuntime:estado', () => searxngRuntime.estado());

ipcMain.handle('searxngRuntime:instalar', async () => {
  try {
    const estado = await searxngRuntime.instalar((fase) => enviar('runtime-searxng-progresso', { fase }));
    return { ok: true, estado };
  } catch (err) {
    return { ok: false, error: err.message, estado: searxngRuntime.estado() };
  }
});

ipcMain.handle('searxngRuntime:iniciar', async () => {
  try {
    const estado = await searxngRuntime.iniciar();
    if (agent) Object.assign(agent.config, configParaAgente());
    return { ok: true, estado };
  } catch (err) {
    return { ok: false, error: err.message, estado: searxngRuntime.estado() };
  }
});

ipcMain.handle('searxngRuntime:parar', async () => {
  await searxngRuntime.parar();
  if (agent) Object.assign(agent.config, configParaAgente());
  return searxngRuntime.estado();
});

ipcMain.handle('searxngRuntime:desinstalar', async () => {
  await searxngRuntime.desinstalar();
  if (config.data.usarSearxngEmbutido) config.save({ usarSearxngEmbutido: false });
  return searxngRuntime.estado();
});

ipcMain.handle('tools:list', () => ({
  ferramentas: tools.inventario(config.data.ferramentasDesativadas || []),
  pastaUsuario: pastasDeFerramentas.dirUsuario,
  problemas: tools.recarregar.ultimosProblemas || [],
}));

ipcMain.handle('tools:toggle', (_e, { name, ativa }) => {
  if (tools.ESSENCIAIS.has(name)) return config.all;
  const atuais = new Set(config.data.ferramentasDesativadas || []);
  if (ativa) atuais.delete(name);
  else atuais.add(name);
  const dados = config.save({ ferramentasDesativadas: [...atuais] });
  if (agent) Object.assign(agent.config, dados);
  return dados;
});

ipcMain.handle('tools:reload', () => {
  const r = tools.recarregar(pastasDeFerramentas);
  tools.recarregar.ultimosProblemas = r.problemas;
  r.indisponiveis = tools.revalidarDependencias();
  return r;
});

ipcMain.handle('tools:openFolder', () => shell.openPath(pastasDeFerramentas.dirUsuario));

ipcMain.handle('tools:openFile', (_e, name) => {
  const ferramenta = tools.get(name);
  if (!ferramenta?.arquivo) return false;
  shell.showItemInFolder(ferramenta.arquivo);
  return true;
});

// ----------------------------- anexos -----------------------------

// o que a tela (Chromium) decodifica: opus/ogg do WhatsApp, mp3, m4a/aac, wav, webm, flac
const EXTENSOES_AUDIO = new Set(['.opus', '.ogg', '.oga', '.mp3', '.m4a', '.aac', '.wav', '.webm', '.flac']);
const EXTENSOES_TEXTO = new Set([
  '.txt', '.md', '.csv', '.tsv', '.json', '.xml', '.yml', '.yaml', '.log', '.ini', '.env',
  '.js', '.jsx', '.ts', '.tsx', '.py', '.rb', '.go', '.rs', '.java', '.c', '.h', '.cpp',
  '.cs', '.php', '.sh', '.sql', '.html', '.htm', '.css', '.scss', '.svg', '.vue', '.toml',
]);

/**
 * Anexar tem dois destinos diferentes:
 * - agente: o arquivo é COPIADO para a pasta de trabalho, onde as ferramentas
 *   conseguem abrir, ler e editar. Serve para qualquer formato.
 * - conversa: não há ferramenta nenhuma, então só faz sentido para texto —
 *   o conteúdo vai direto na mensagem.
 */
ipcMain.handle('files:attach', async (_e, { modo } = {}) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Anexar arquivos',
    properties: ['openFile', 'multiSelections'],
  });
  if (r.canceled || !r.filePaths.length) return { ok: true, arquivos: [] };
  return { ok: true, arquivos: anexarCaminhos(r.filePaths, modo) };
});

// arrastar ou colar arquivos (5/11): os caminhos vêm do preload (webUtils.getPathForFile), de arquivos que a
// pessoa soltou ou colou — nunca de um texto da tela
ipcMain.handle('files:anexarCaminhos', async (e, { caminhos, modo } = {}) => {
  if (!win || e.sender !== win.webContents) return { ok: false, arquivos: [] };
  const lista = (Array.isArray(caminhos) ? caminhos : []).filter((c) => typeof c === 'string' && path.isAbsolute(c)).slice(0, 20);
  return { ok: true, arquivos: anexarCaminhos(lista, modo) };
});

// Ctrl+V com arquivos copiados no Explorador (5/11): a lista de arquivos da área de transferência do Windows
ipcMain.handle('files:colar', async (e, { modo } = {}) => {
  if (!win || e.sender !== win.webContents) return { ok: false, arquivos: [] };
  const caminhos = await arquivosDaAreaDeTransferencia();
  return { ok: true, arquivos: caminhos.length ? anexarCaminhos(caminhos, modo) : [] };
});

// print colado (5/11): a imagem da área de transferência vira um PNG na pasta de trabalho
ipcMain.handle('files:colarImagem', async (e, { bytes, tipo, modo } = {}) => {
  if (!win || e.sender !== win.webContents) return { ok: false, arquivos: [] };
  try {
    const buf = Buffer.from(bytes || []);
    if (!buf.length || buf.length > 25_000_000) return { ok: false, arquivos: [] };
    const ext = /jpe?g/.test(String(tipo)) ? '.jpg' : /webp/.test(String(tipo)) ? '.webp' : /gif/.test(String(tipo)) ? '.gif' : '.png';
    const agora = new Date();
    const carimbo = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}-${String(agora.getDate()).padStart(2, '0')}-${String(agora.getHours()).padStart(2, '0')}${String(agora.getMinutes()).padStart(2, '0')}${String(agora.getSeconds()).padStart(2, '0')}`;
    const temp = path.join(app.getPath('temp'), `imagem-colada-${carimbo}${ext}`);
    fs.writeFileSync(temp, buf);
    const arquivos = anexarCaminhos([temp], modo);
    fs.rmSync(temp, { force: true });
    return { ok: true, arquivos };
  } catch (err) {
    return { ok: false, arquivos: [], error: err.message };
  }
});

// miniatura de uma imagem da pasta de trabalho (5/11): o cartão do anexo na mensagem, também ao reabrir a conversa
ipcMain.handle('arquivos:miniatura', async (_e, relativo) => {
  try {
    return { ok: true, dataUrl: miniaturaDe(new Sandbox(config.data.workspace).resolve(String(relativo || ''))) };
  } catch {
    return { ok: false };
  }
});

const EXTENSOES_IMAGEM_ANEXO = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
/** Miniatura em JPEG (até 360 px de largura) como data URL, ou null. */
function miniaturaDe(caminho) {
  if (!EXTENSOES_IMAGEM_ANEXO.has(path.extname(caminho).toLowerCase())) return null;
  const { nativeImage } = require('electron');
  const img = nativeImage.createFromPath(caminho);
  if (img.isEmpty()) return null;
  const { width } = img.getSize();
  const menor = width > 360 ? img.resize({ width: 360, quality: 'good' }) : img;
  return `data:image/jpeg;base64,${menor.toJPEG(82).toString('base64')}`;
}

/** Os arquivos copiados no Explorador (Ctrl+C): a lista de arquivos da área de transferência do Windows. */
async function arquivosDaAreaDeTransferencia() {
  if (process.platform !== 'win32') return [];
  const { clipboard } = require('electron');
  if (!clipboard.availableFormats().some((f) => /FileName|HDROP|uri-list|FileGroupDescriptor/i.test(f))) {
    // sem formato de arquivo: nada a colar como arquivo (o texto segue o caminho normal)
    if (!clipboard.has('FileNameW')) return [];
  }
  // a lista inteira (vários arquivos) vem do próprio Windows; o FileNameW traz só o primeiro
  const lista = await new Promise((ok) => {
    const ps = require('child_process').spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }'], { windowsHide: true });
    let saida = '';
    ps.stdout.on('data', (d) => (saida += d));
    ps.on('error', () => ok([]));
    ps.on('close', () => ok(saida.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)));
    setTimeout(() => { ps.kill(); ok([]); }, 6000);
  });
  if (lista.length) return lista.filter((c) => fs.existsSync(c) && fs.statSync(c).isFile()).slice(0, 20);
  const um = clipboard.readBuffer('FileNameW').toString('utf16le').replace(/\0+$/, '').trim();
  return um && fs.existsSync(um) && fs.statSync(um).isFile() ? [um] : [];
}

/** Copia os arquivos para a pasta de trabalho (no Agente) e devolve o que a tela mostra de cada um. */
function anexarCaminhos(caminhos, modo) {
  const sandbox = new Sandbox(config.data.workspace);
  const arquivos = [];

  for (const origem of caminhos) {
    try {
      const nome = path.basename(origem);
      const stat = fs.statSync(origem);
      if (!stat.isFile()) throw new Error('é uma pasta, não um arquivo');
      const ext = path.extname(nome).toLowerCase();
      const ehTexto = EXTENSOES_TEXTO.has(ext);

      let texto = null;
      if (ehTexto && stat.size <= 600_000) {
        texto = fs.readFileSync(origem, 'utf8').slice(0, 120_000);
      }

      let relativo = null;
      if (modo === 'agente') {
        // nome sem espaço nem acento facilita a vida das ferramentas
        let destinoNome = nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '-');
        let destino = sandbox.resolve(destinoNome);
        let n = 1;
        while (fs.existsSync(destino)) {
          const base = path.basename(destinoNome, ext);
          destino = sandbox.resolve(`${base}-${n}${ext}`);
          n += 1;
        }
        fs.copyFileSync(origem, destino);
        relativo = sandbox.relative(destino);
      }

      // áudio (31/10, mensagem de voz do WhatsApp): os bytes vão para a tela, que decodifica e manda ao Whisper
      const audio = EXTENSOES_AUDIO.has(ext) && stat.size <= 40_000_000;
      // imagem (5/11): a miniatura vai junto, para o cartão do anexo mostrar a foto
      const miniatura = EXTENSOES_IMAGEM_ANEXO.has(ext) && stat.size <= 40_000_000 ? miniaturaDe(origem) : null;
      // vídeo (11/12): a tela pede a análise pelo id (o Qwen3-VL vê os quadros, o Whisper ouve as falas)
      let videoId = null;
      if (require('../src/video/ver-video').EXTENSOES_VIDEO.has(ext) && !audio) {
        videoId = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
        videosAnexados.set(videoId, origem);
      }
      arquivos.push({ nome, relativo, tamanho: stat.size, ehTexto, texto, truncado: Boolean(texto) && stat.size > 120_000, ...(miniatura ? { miniatura } : {}), ...(audio ? { audio: true, bytes: fs.readFileSync(origem) } : {}), ...(videoId ? { video: true, videoId } : {}) });
    } catch (err) {
      arquivos.push({ nome: path.basename(origem), erro: err.message });
    }
  }

  if (modo === 'agente' && arquivos.some((a) => a.relativo)) enviar('workspace-changed', {});
  return arquivos;
}

// ----------------------------- conversa -----------------------------

ipcMain.handle('chat:send', async (_e, { id, mensagens }) => {
  conversaAbort?.abort(new Error('substituída'));
  conversaAbort = new AbortController();

  const historico = [
    { role: 'system', content: config.data.chatSystem },
    ...mensagens.slice(-30),
  ];

  try {
    const r = await ollama.chatStream({
      host: config.data.host,
      model: config.data.model,
      messages: historico,
      temperature: Math.min(config.data.temperature + 0.3, 1),
      numCtx: config.data.numCtx,
      signal: conversaAbort.signal,
      onToken: (pedaco) => {
        if (win && !win.isDestroyed()) win.webContents.send('chat:token', { id, pedaco });
      },
    });
    return { ok: true, conteudo: r.content, tokens: r.promptTokens + r.completionTokens };
  } catch (err) {
    const interrompido = /abort|interromp|substitu/i.test(err.message);
    return { ok: false, interrompido, error: err.message, amigavel: interrompido ? null : primeiroUso.mensagemAmigavel(err.message) };
  } finally {
    conversaAbort = null;
  }
});

ipcMain.handle('chat:stop', () => {
  conversaAbort?.abort(new Error('interrompida'));
  return { ok: true };
});

// --------------------------- ciclo de vida ---------------------------

// Imagens das respostas (src/tools/imagens.js): a tela pede `augpt-img://arquivo`
// e quem entrega é este processo, lendo SÓ da pasta de imagens do app. Assim a
// janela continua sem carregar nada direto da internet (ver a CSP do index.html).
// Caixa isolada (18/10, item 4): o HTML/JS que o modelo escreve num bloco ```visual roda num
// iframe com sandbox servido por augpt-caixa://, com CSP própria (sem rede) — ver src/caixa.js
const caixa = require('../src/caixa');
// Mapa do chat (23/10): os pedaços do mapa vêm por augpt-mapa://, servidos por src/mapa-tiles.js
const mapaTiles = require('../src/mapa-tiles');
protocol.registerSchemesAsPrivileged([
  // supportFetchAPI (27/11): o visualizador 3D do chat lê o STL da peça por fetch
  { scheme: imagens.ESQUEMA, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: caixa.ESQUEMA, privileges: { standard: true, secure: true } },
  { scheme: mapaTiles.ESQUEMA, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  // Studio de vídeo (17/11): a prévia toca por augpt-video://v/<token> — só arquivos que o Studio abriu ou gerou
  { scheme: 'augpt-video', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } },
]);

app.whenReady().then(() => {
  protocol.handle(caixa.ESQUEMA, (pedido) => caixa.responderCaixa(pedido.url));
  protocol.handle('augpt-video', (pedido) => {
    const arquivo = videosDoStudio.get(new URL(pedido.url).pathname.replace(/^\//, ''));
    if (!arquivo || !fs.existsSync(arquivo)) return new Response('', { status: 404 });
    // pedidos de trecho (Range): sem eles o player não pula no vídeo — net.fetch de file:// não responde 206 (17/11,
    // medido: pedir os 200 s de um vídeo de 4,5 min ficava no 0)
    const total = fs.statSync(arquivo).size;
    const tipo = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.wav': 'audio/wav' }[path.extname(arquivo).toLowerCase()] || 'application/octet-stream';
    const m = /bytes=(\d*)-(\d*)/.exec(pedido.headers.get('range') || '');
    let inicio = 0;
    let fim = total - 1;
    if (m) {
      if (m[1] === '' && m[2]) inicio = Math.max(0, total - Number(m[2]));
      else {
        inicio = Number(m[1]) || 0;
        if (m[2]) fim = Math.min(total - 1, Number(m[2]));
      }
      if (inicio > fim || inicio >= total) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
    }
    const corpo = require('stream').Readable.toWeb(fs.createReadStream(arquivo, { start: inicio, end: fim }));
    return new Response(corpo, {
      status: m ? 206 : 200,
      headers: { 'Content-Type': tipo, 'Accept-Ranges': 'bytes', 'Content-Length': String(fim - inicio + 1), ...(m ? { 'Content-Range': `bytes ${inicio}-${fim}/${total}` } : {}) },
    });
  });
  protocol.handle(imagens.ESQUEMA, (pedido) => {
    const nome = new URL(pedido.url).hostname;
    if (!imagens.NOME_VALIDO.test(nome)) return new Response('', { status: 404 });
    // o STL da peça 3D (27/11): o visualizador lê por fetch, de outra origem (a página é file://) — precisa do CORS
    if (nome.endsWith('.stl')) {
      try {
        return new Response(fs.readFileSync(path.join(app.getPath('userData'), 'imagens', nome)), { headers: { 'Content-Type': 'model/stl', 'Access-Control-Allow-Origin': '*' } });
      } catch {
        return new Response('', { status: 404 });
      }
    }
    return net.fetch(pathToFileURL(path.join(app.getPath('userData'), 'imagens', nome)).toString());
  });
  protocol.handle(mapaTiles.ESQUEMA, (pedido) => mapaTiles.servir(pedido.url, { dir: path.join(app.getPath('userData'), 'mapa'), agente: `AuGPT/${app.getVersion()} (+https://github.com/D4v1K1ngg/augpt)` }));
  // Fase 1 de segurança (2026-09-23): a sessão padrão (janela principal e a
  // de Execuções) não precisa de câmera, microfone, notificação nem nada do
  // tipo — o Electron concede tudo por padrão se ninguém disser o contrário.
  // 24/10: a exceção é o microfone da janela principal (só áudio), para o ditado por voz
  negarPermissoes(session.defaultSession, { permitir: soMicrofoneDe(() => win?.webContents, () => ditado?.instalado()) });
  // Fase 3 (16/10): o player do youtube-nocookie.com (só no clique na miniatura) exige Referer —
  // sem ele, "Erro 153". Vale só para esse endereço.
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/*'] }, (detalhes, responder) => {
    responder({ requestHeaders: { ...detalhes.requestHeaders, Referer: detalhes.requestHeaders.Referer || 'https://augpt.app/' } });
  });
  config = new Config(app.getPath('userData'));
  conferirVersaoNova();
  aplicarCalibracoes(); // a placa calibrada (19/10): o num_gpu medido vale desde a primeira chamada
  require('../src/llm/llamacpp').definirModelos(config.data.modelosLlamaCpp); // modelos pelo llama.cpp (22/11)
  aplicarMotor(); // o motor próprio (03/12): com motor 'llamacpp', sem o Ollama
  // Fase 2: instalação nova (config.json ainda não existia) em computador com
  // pouca memória já começa com padrões mais leves — nunca mexe em quem já
  // usa o app (ver padroesPorHardware, src/primeiro-uso.js).
  if (config.novo) {
    const leves = primeiroUso.padroesPorHardware(hardware.detectarHardware().ramTotalGB);
    if (Object.keys(leves).length) config.save(leves);
  }
  garantirWorkspacePadrao();
  skills = new Skills({
    dirEmbutidas: path.join(__dirname, '..', 'skills'),
    dirUsuario: path.join(app.getPath('userData'), 'skills'),
  });
  pastasDeFerramentas = {
    dirEmbutidas: path.join(__dirname, '..', 'ferramentas'),
    dirUsuario: path.join(app.getPath('userData'), 'ferramentas'),
  };
  conversas = new Conversas(path.join(app.getPath('userData'), 'conversas'));
  agenda = new Agenda(app.getPath('userData'));
  // revisão de 25/10: a faxina dos caches (mapa e fotos sem uso), 2 min depois de abrir, em segundo plano
  setTimeout(() => {
    require('../src/faxina')
      .faxina({ userData: app.getPath('userData') })
      .then((r) => r.mapa + r.imagens && console.log(`faxina: ${r.mapa} pedaços de mapa e ${r.imagens} fotos sem uso, ${Math.round(r.bytes / 1e6)} MB`))
      .catch((err) => registrarErro('faxina', err));
  }, 2 * 60000);
  ditado = new Ditado(path.join(app.getPath('userData'), 'componentes'));
  criarBuscaLocal();
  setTimeout(atualizarBuscaLocal, 2 * 60_000);
  setInterval(atualizarBuscaLocal, 6 * 3600_000);
  voz = new Voz(path.join(app.getPath('userData'), 'componentes', 'voz'));
  // 1/11: a voz natural (Qwen3-TTS) saiu; 09/12: o Kokoro deu lugar ao Supertonic — a voz salva que não existe mais
  // vira a do mesmo jeito (a feminina pf_dora → F1) ou a padrão (M1)
  {
    const { VOZES, VOZ_PADRAO } = require('../src/fala/voz');
    if (!VOZES[config.data.vozNome]) config.save({ vozNome: config.data.vozNome === 'pf_dora' ? 'F1' : VOZ_PADRAO });
  }
  carregarRegistroDaEscuta();
  // 10/12 (Davi: "'Ei pipo' não dá certo… 'jarvis ou Ei jarvis' funciona perfeitamente… mudar o nome de pipo para
  // 'Jarvis'"): o Whisper ouvia "Pipo" como "PEOPLE"/"pessoas" — quem estava com ele passa a chamar o Jarvis, e o
  // treino da voz do nome antigo sai (era o som de outra palavra)
  const nomeAntigo = /\b(pipo|people|pessoas)\b/i.test(String(config.data.nomeDaChamada || ''));
  if (nomeAntigo) config.save({ nomeDaChamada: 'Jarvis' });
  aplicarNomeDaChamada({ zerar: nomeAntigo });
  // 25/10: sai do treino o que não soa como "GPT" ("somdebarulho" — o teclado — chamava o AuGPT)
  const variantesLimpas = require('../src/ditado').variantesValidas(config.data.escutaVariantes);
  if (variantesLimpas.length !== (config.data.escutaVariantes || []).length) config.save({ escutaVariantes: variantesLimpas });
  estadoDoAtalho = aplicarAtalhoDaTela();
  aplicarAcessoCelular().catch(() => {});
  // os avisos do Windows saem com o nome do AuGPT (sem isto, no Windows não aparecem fora do instalador)
  if (process.platform === 'win32') app.setAppUserModelId('com.davi.augpt');
  registros = new Registros(path.join(app.getPath('userData'), 'execucoes'));
  const carga = tools.recarregar(pastasDeFerramentas);
  if (carga.problemas.length) console.warn('Ferramentas com problema:', carga.problemas);

  busca.definirPersonalizados(config.data.dominiosPersonalizados || []);
  busca.definirSoSearxng(config.data.soSearxng);
  setTimeout(() => busca.testarDuckDuckGo().catch(() => {}), 2000); // fora do caminho da abertura
  mcp = new GerenciadorMCP();
  conectarMCP();
  searxngRuntime = new RuntimeSearXNG({ userDataPath: app.getPath('userData') });
  if (config.data.usarSearxngEmbutido && searxngRuntime.estaInstalado()) {
    searxngRuntime.iniciar().catch((err) => console.warn('SearXNG embutido:', err.message));
  }
  // a primeira abertura (09/12): o instalador antes da janela do app (renderer/instalador.html); --instalador força
  if (process.argv.includes('--instalador') || (config.data.instaladorConcluido !== true && config.data.boasVindasConcluida !== true)) abrirInstalador();
  else criarJanela();
  iniciarAgendador();
  procurarAtualizacaoAoAbrir();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) criarJanela();
  });
});

app.on('window-all-closed', () => {
  agent?.parar();
  searxngRuntime?.parar();
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => require('electron').globalShortcut.unregisterAll());

app.on('before-quit', () => {
  remoto?.desligar();
  fundo.pararTudo();
  agent?.parar();
  mcp?.desconectar();
  searxngRuntime?.parar();
  require('../src/reranker').pararTodos();
  require('../src/llm/llamacpp').pararTodos();
  navegador?.fechar();
  // 12/11: o "Sair" da bandeja e o desligar do Windows não passam pelo fechar da janela — o Python da voz sai aqui também
  estudio?.fechar('qwen');
  estudio?.fechar('omni');
  conversaAbort?.abort(new Error('encerrando'));
  if (verificadorDeAgendamentos) clearInterval(verificadorDeAgendamentos);
});
