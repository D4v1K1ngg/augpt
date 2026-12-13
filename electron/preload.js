'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * Superfície mínima exposta ao renderer. Nada de `require`, `fs` ou `child_process`
 * do lado da interface — tudo passa por estes canais nomeados.
 */
contextBridge.exposeInMainWorld('augpt', {
  // a barra do topo é a barra da janela no Windows (31/10): os botões do Windows ficam sobre ela, na cor do tema
  barraDaJanela: {
    windows: process.platform === 'win32',
    cores: (dados) => ipcRenderer.invoke('janela:coresDaBarra', dados),
    // mini AuGPT (5/11): a janela vira um cartão de chat pequeno, sempre por cima → true se ficou no mini
    mini: (ligar) => ipcRenderer.invoke('janela:mini', { ligar }),
  },
  config: {
    get: () => ipcRenderer.invoke('config:get'),
    set: (patch) => ipcRenderer.invoke('config:set', patch),
    restaurar: () => ipcRenderer.invoke('config:restaurar'),
  },
  ollama: {
    health: () => ipcRenderer.invoke('ollama:health'),
    // Fase 2: estado completo pra tela de primeira execução (ver src/primeiro-uso.js)
    diagnostico: () => ipcRenderer.invoke('ollama:diagnostico'),
    models: () => ipcRenderer.invoke('ollama:models'),
    iniciar: (lembrar) => ipcRenderer.invoke('ollama:iniciar', { lembrar }),
    pull: (nome) => ipcRenderer.invoke('ollama:pull', { nome }),
    modelosCarregados: () => ipcRenderer.invoke('ollama:modelosCarregados'),
    saudeDaBusca: () => ipcRenderer.invoke('busca:saude'),
    procurarNaRede: () => ipcRenderer.invoke('ollama:procurarNaRede'),
    testarServidor: (host) => ipcRenderer.invoke('ollama:testarServidor', { host }),
    exposicao: () => ipcRenderer.invoke('ollama:exposicao'),
  },
  // tela de boas-vindas (15/10)
  utilitarios: { listar: () => ipcRenderer.invoke('utilitarios:listar') },
  atualizacao: { verificar: () => ipcRenderer.invoke('atualizacao:verificar'), instalar: () => ipcRenderer.invoke('atualizacao:instalar') },
  imagem: {
    origem: (nome) => ipcRenderer.invoke('imagem:origem', { nome }),
    salvar: (nome, sugestao) => ipcRenderer.invoke('imagem:salvar', { nome, sugestao }),
    mostrarNaPasta: (caminho) => ipcRenderer.invoke('imagem:mostrarNaPasta', { caminho }),
  },
  // a voz do AuGPT (27/10)
  // busca nos seus arquivos (31/10, src/busca-local.js)
  buscaLocal: {
    estado: () => ipcRenderer.invoke('buscaLocal:estado'),
    adicionarPasta: () => ipcRenderer.invoke('buscaLocal:adicionarPasta'),
    removerPasta: (pasta) => ipcRenderer.invoke('buscaLocal:removerPasta', pasta),
    imagens: (ligado) => ipcRenderer.invoke('buscaLocal:imagens', ligado),
    atualizar: () => ipcRenderer.invoke('buscaLocal:atualizar'),
    apagar: () => ipcRenderer.invoke('buscaLocal:apagar'),
    abrir: (arquivo) => ipcRenderer.invoke('buscaLocal:abrir', arquivo),
    mostrar: (arquivo) => ipcRenderer.invoke('buscaLocal:mostrar', arquivo),
  },
  // o aviso do Windows no fim do timer (31/10)
  timer: { avisar: (dados) => ipcRenderer.invoke('timer:avisar', dados) },
  // baixar vídeos e músicas (30/10, src/midia.js)
  midia: {
    estado: () => ipcRenderer.invoke('midia:estado'),
    baixar: (dados) => ipcRenderer.invoke('midia:baixar', dados),
    cancelar: (id) => ipcRenderer.invoke('midia:cancelar', id),
    mostrar: (id) => ipcRenderer.invoke('midia:mostrar', id),
    abrir: (id) => ipcRenderer.invoke('midia:abrir', id),
  },
  // a abertura da pesquisa narrada no chat (31/10)
  narrador: { abertura: (dados) => ipcRenderer.invoke('narrador:abertura', dados) },
  voz: {
    estado: () => ipcRenderer.invoke('voz:estado'),
    instalar: () => ipcRenderer.invoke('voz:instalar'),
    falar: (texto, opcoes = {}) => ipcRenderer.invoke('voz:falar', { texto, ...opcoes }),
    parar: () => ipcRenderer.invoke('voz:parar'),
    paralela: (dados) => ipcRenderer.invoke('voz:paralela', dados),
    falarResposta: (dados) => ipcRenderer.invoke('voz:falarResposta', dados),
    pipo: (dados) => ipcRenderer.invoke('pipo:perguntar', dados),
    aquecer: () => ipcRenderer.invoke('voz:aquecer'),
    narrar: (dados) => ipcRenderer.invoke('voz:narrar', dados),
  },
  ditado: {
    estado: () => ipcRenderer.invoke('ditado:estado'),
    instalar: () => ipcRenderer.invoke('ditado:instalar'),
    transcrever: (bytes) => ipcRenderer.invoke('ditado:transcrever', bytes),
    instalarEscuta: (modelo) => ipcRenderer.invoke('ditado:instalarEscuta', { modelo }),
    registroDaEscuta: () => ipcRenderer.invoke('ditado:registroDaEscuta'),
    limparRegistroDaEscuta: () => ipcRenderer.invoke('ditado:limparRegistroDaEscuta'),
    treinarFrase: (bytes) => ipcRenderer.invoke('ditado:treinarFrase', bytes),
    salvarTreino: (dados) => ipcRenderer.invoke('ditado:salvarTreino', dados),
    apagarTreino: () => ipcRenderer.invoke('ditado:apagarTreino'),
    aprenderChamada: (texto) => ipcRenderer.invoke('ditado:aprenderChamada', texto),
    esquecerVariante: (variante) => ipcRenderer.invoke('ditado:esquecerVariante', variante),
    vozDoUsuario: () => ipcRenderer.invoke('ditado:vozDoUsuario'),
    chamada: (bytes, pelaVoz) => ipcRenderer.invoke('ditado:chamada', bytes, pelaVoz),
    pedidoDeVoz: (bytes) => ipcRenderer.invoke('ditado:pedidoDeVoz', bytes),
    // contexto (30/10): a última resposta do AuGPT — a fala pode ser a resposta à pergunta dele
    corrigir: (texto, contexto = '') => ipcRenderer.invoke('ditado:corrigir', texto, contexto),
    trazerJanela: () => ipcRenderer.invoke('janela:trazer'),
  },
  fundo: {
    listar: () => ipcRenderer.invoke('fundo:listar'),
    detectar: (texto) => ipcRenderer.invoke('fundo:detectar', texto),
    adicionar: (objetivo) => ipcRenderer.invoke('fundo:adicionar', objetivo),
    responder: (id, valor) => ipcRenderer.invoke('fundo:responder', { id, valor }),
    remover: (id) => ipcRenderer.invoke('fundo:remover', id),
  },
  remoto: {
    estado: () => ipcRenderer.invoke('remoto:estado'),
    novoCodigo: () => ipcRenderer.invoke('remoto:novoCodigo'),
  },
  tela: {
    capturar: (opcoes) => ipcRenderer.invoke('tela:capturar', opcoes),
    atalho: () => ipcRenderer.invoke('tela:atalho'),
  },
  agenda: {
    listar: () => ipcRenderer.invoke('agenda:listar'),
    adicionar: (dados) => ipcRenderer.invoke('agenda:adicionar', dados),
    atualizar: (id, mudancas) => ipcRenderer.invoke('agenda:atualizar', { id, mudancas }),
    remover: (id) => ipcRenderer.invoke('agenda:remover', id),
    conferirAgora: (id) => ipcRenderer.invoke('agenda:conferirAgora', id),
  },
  novidades: { pendentes: () => ipcRenderer.invoke('novidades:pendentes'), ler: (versao) => ipcRenderer.invoke('novidades:ler', { versao }) },
  // estúdio de voz (11/11): texto → arquivo de áudio (src/estudio-de-voz)
  estudio: {
    estado: () => ipcRenderer.invoke('estudio:estado'),
    instalar: (motor) => ipcRenderer.invoke('estudio:instalar', { motor }),
    gerar: (opcoes) => ipcRenderer.invoke('estudio:gerar', opcoes),
    vozFixa: (acao, opcoes) => ipcRenderer.invoke('estudio:vozFixa', { acao, opcoes }),
    cancelar: () => ipcRenderer.invoke('estudio:cancelar'),
    ler: (arquivo) => ipcRenderer.invoke('estudio:ler', { arquivo }),
    salvarComo: (arquivo) => ipcRenderer.invoke('estudio:salvarComo', { arquivo }),
    mostrar: (arquivo) => ipcRenderer.invoke('estudio:mostrar', { arquivo }),
    escolherPasta: () => ipcRenderer.invoke('estudio:escolherPasta'),
    escolherAudio: () => ipcRenderer.invoke('estudio:escolherAudio'),
    salvarVoz: (dados) => ipcRenderer.invoke('estudio:salvarVoz', dados),
    apagarVoz: (id) => ipcRenderer.invoke('estudio:apagarVoz', { id }),
    renomearVoz: (id, nome) => ipcRenderer.invoke('estudio:renomearVoz', { id, nome }),
    biblioteca: () => ipcRenderer.invoke('estudio:biblioteca'),
    atualizarAudio: (arquivo, mudancas) => ipcRenderer.invoke('estudio:atualizarAudio', { arquivo, ...mudancas }),
    apagarAudio: (arquivo) => ipcRenderer.invoke('estudio:apagarAudio', { arquivo }),
  },
  // tradutor (12/11): texto → texto com o modelo do Ollama (src/tradutor)
  // Studio de vídeo (17/11): o vídeo aberto, a legenda editável, a separação de voz, a dublagem e a exportação
  studio: {
    abrir: (link) => ipcRenderer.invoke('studio:abrir', { link }),
    projeto: (video) => ipcRenderer.invoke('studio:projeto', { video }),
    legendar: (video, para) => ipcRenderer.invoke('studio:legendar', { video, para }),
    lerSrt: (arquivo) => ipcRenderer.invoke('studio:lerSrt', { arquivo }),
    salvarSrt: (arquivo, segmentos) => ipcRenderer.invoke('studio:salvarSrt', { arquivo, segmentos }),
    separar: (video) => ipcRenderer.invoke('studio:separar', { video }),
    dublar: (pedido) => ipcRenderer.invoke('studio:dublar', pedido),
    exportarLegenda: (pedido) => ipcRenderer.invoke('studio:exportarLegenda', pedido),
    componentes: () => ipcRenderer.invoke('studio:componentes'),
    instalar: (qual) => ipcRenderer.invoke('studio:instalar', { qual }),
    parar: () => ipcRenderer.invoke('studio:parar'),
    mostrar: (arquivo) => ipcRenderer.invoke('studio:mostrar', { arquivo }),
  },
  tradutor: {
    idiomas: () => ipcRenderer.invoke('tradutor:idiomas'),
    traduzir: (pedido) => ipcRenderer.invoke('tradutor:traduzir', pedido),
    parar: () => ipcRenderer.invoke('tradutor:parar'),
    // 14/11: legendas de vídeo
    escolherVideo: () => ipcRenderer.invoke('legendas:escolher'),
    legendar: (pedido) => ipcRenderer.invoke('legendas:fazer', pedido),
    pararLegenda: () => ipcRenderer.invoke('legendas:parar'),
    // 16/11: dublagem (a mesma tela e o mesmo "Parar" da legenda)
    dublar: (pedido) => ipcRenderer.invoke('dublagem:fazer', pedido),
    mostrarArquivo: (arquivo) => ipcRenderer.invoke('legendas:mostrar', arquivo),
  },
  componentes: {
    estado: () => ipcRenderer.invoke('componentes:estado'),
    atualizarOllama: () => ipcRenderer.invoke('componentes:atualizarOllama'),
    instalarYtdlp: () => ipcRenderer.invoke('componentes:instalarYtdlp'),
    voltarYtdlp: () => ipcRenderer.invoke('componentes:voltarYtdlp'),
    instalarFfmpeg: () => ipcRenderer.invoke('componentes:instalarFfmpeg'),
    voltarFfmpeg: () => ipcRenderer.invoke('componentes:voltarFfmpeg'),
    instalarTesseract: () => ipcRenderer.invoke('componentes:instalarTesseract'),
    instalarReranker: () => ipcRenderer.invoke('componentes:instalarReranker'),
    instalarCuda: () => ipcRenderer.invoke('componentes:instalarCuda'),
    removerCuda: () => ipcRenderer.invoke('componentes:removerCuda'),
    removerReranker: () => ipcRenderer.invoke('componentes:removerReranker'),
    instalarOpenscad: () => ipcRenderer.invoke('componentes:instalarOpenscad'),
    removerOpenscad: () => ipcRenderer.invoke('componentes:removerOpenscad'),
    instalarVerVideo: () => ipcRenderer.invoke('componentes:instalarVerVideo'),
    removerVerVideo: () => ipcRenderer.invoke('componentes:removerVerVideo'),
    instalarImagem: () => ipcRenderer.invoke('componentes:instalarImagem'),
    voltarImagem: () => ipcRenderer.invoke('componentes:voltarImagem'),
    testarPlaca: () => ipcRenderer.invoke('componentes:testarPlaca'),
  },
  // modelos pelo llama.cpp (22/11): a lista só muda por aqui, e o processo principal confirma cada programa novo
  llamacpp: {
    estado: () => ipcRenderer.invoke('llamacpp:estado'),
    aceleracoes: () => ipcRenderer.invoke('motor:aceleracoes'),
    escolherArquivo: (tipo) => ipcRenderer.invoke('llamacpp:escolherArquivo', tipo),
    salvar: (lista) => ipcRenderer.invoke('llamacpp:salvar', lista),
  },
  // o instalador da primeira abertura (09/12, renderer/instalador.js)
  instalador: {
    estado: () => ipcRenderer.invoke('instalador:estado'),
    opcoes: (dados) => ipcRenderer.invoke('instalador:opcoes', dados),
    janela: (acao) => ipcRenderer.invoke('instalador:janela', acao),
    motor: () => ipcRenderer.invoke('instalador:motor'),
    concluir: (dados) => ipcRenderer.invoke('instalador:concluir', dados),
  },
  boasVindas: {
    verificar: () => ipcRenderer.invoke('boasVindas:verificar'),
    instalarOllama: () => ipcRenderer.invoke('boasVindas:instalarOllama'),
    ligarOllama: () => ipcRenderer.invoke('boasVindas:ligarOllama'),
    escolherPastaModelos: () => ipcRenderer.invoke('boasVindas:escolherPastaModelos'),
    concluir: (dados) => ipcRenderer.invoke('boasVindas:concluir', dados),
  },
  hardware: {
  },
  workspace: {
    choose: () => ipcRenderer.invoke('workspace:choose'),
    tree: () => ipcRenderer.invoke('workspace:tree'),
    read: (caminho) => ipcRenderer.invoke('workspace:read', caminho),
    open: () => ipcRenderer.invoke('workspace:open'),
    reveal: (caminho) => ipcRenderer.invoke('workspace:reveal', caminho),
  },
  memory: {
    stats: () => ipcRenderer.invoke('memory:stats'),
    clear: () => ipcRenderer.invoke('memory:clear'),
    operacional: () => ipcRenderer.invoke('memory:operacional'),
    esquecer: (chave, tipo) => ipcRenderer.invoke('memory:operacionalEsquecer', { chave, tipo }),
    central: () => ipcRenderer.invoke('memory:central'),
    centralEsquecer: (chave) => ipcRenderer.invoke('memory:centralEsquecer', chave),
    centralLimpar: () => ipcRenderer.invoke('memory:centralLimpar'),
    centralInstrucao: (assunto, instrucao) => ipcRenderer.invoke('memory:centralInstrucao', { assunto, instrucao }),
  },
  sugestoes: (pergunta, resposta) => ipcRenderer.invoke('sugestoes:gerar', { pergunta, resposta }),
  agent: {
    // idConversa (Peça 3, "memória curta", 2026-09-19): opcional — null
    // quando a conversa ainda não foi salva (primeiro turno). Repassado até
    // Agent.run() pra escopar o que for lido nesta execução à conversa.
    start: (objetivo, conversa, idConversa, opcoes = {}) => ipcRenderer.invoke('agent:start', { objetivo, conversa, idConversa, porVoz: opcoes.porVoz === true }),
    // 29/10: o modelo principal carregado antes da pergunta (abrir o app, "Ei Jarvis", começar a digitar)
    aquecer: (opcoes) => ipcRenderer.invoke('agent:aquecer', opcoes),
    stop: () => ipcRenderer.invoke('agent:stop'),
    respond: (id, valor) => ipcRenderer.invoke('agent:respond', { id, valor }),
  },
  runs: {
    // Pedido de Davi 2026-09-23: abre a janela dedicada "Visualizar Execuções".
    abrirJanela: () => ipcRenderer.invoke('execucoes:abrirJanela'),
    // Fase 2: avisa a janela de Execuções quando uma execução nova é gravada.
    onAtualizadas: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('execucoes:atualizadas', listener);
      return () => ipcRenderer.removeListener('execucoes:atualizadas', listener);
    },
    list: (filtro) => ipcRenderer.invoke('runs:list', filtro),
    read: (id) => ipcRenderer.invoke('runs:read', id),
    stats: (filtro) => ipcRenderer.invoke('runs:stats', filtro),
    rate: (id, nota) => ipcRenderer.invoke('runs:rate', { id, nota }),
    remove: (id) => ipcRenderer.invoke('runs:delete', id),
    clear: (origem) => ipcRenderer.invoke('runs:clear', origem),
    export: (ids) => ipcRenderer.invoke('runs:export', ids),
  },
  chats: {
    list: () => ipcRenderer.invoke('chats:list'),
    read: (id) => ipcRenderer.invoke('chats:read', id),
    save: (conversa) => ipcRenderer.invoke('chats:save', conversa),
    rename: (id, titulo) => ipcRenderer.invoke('chats:rename', { id, titulo }),
    pin: (id, sim) => ipcRenderer.invoke('chats:pin', { id, sim }),
    remove: (ids) => ipcRenderer.invoke('chats:delete', ids),
    export: (id) => ipcRenderer.invoke('chats:export', id),
    // Item 2 da análise comparativa (2026-09-21, "comando manual de
    // compactação"): compacta a conversa `idConversa` agora, fora de
    // qualquer execução — ver electron/main.js, IPC 'chats:compact'.
    compact: (idConversa) => ipcRenderer.invoke('chats:compact', { idConversa }),
  },
  browser: {
    close: () => ipcRenderer.invoke('browser:close'),
    state: () => ipcRenderer.invoke('browser:state'),
    // 19/11: onde fica o painel do navegador no chat (null = escondido)
    area: (retangulo) => ipcRenderer.send('browser:area', retangulo || null),
  },
  domains: {
    stats: () => ipcRenderer.invoke('domains:stats'),
    save: (lista) => ipcRenderer.invoke('domains:save', lista),
    lookup: (dominio) => ipcRenderer.invoke('domains:lookup', dominio),
  },
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list'),
    save: (servidores) => ipcRenderer.invoke('mcp:save', servidores),
    test: (servidor) => ipcRenderer.invoke('mcp:test', servidor),
    reconnect: () => ipcRenderer.invoke('mcp:reconnect'),
  },
  tools: {
    list: () => ipcRenderer.invoke('tools:list'),
    toggle: (name, ativa) => ipcRenderer.invoke('tools:toggle', { name, ativa }),
    reload: () => ipcRenderer.invoke('tools:reload'),
    openFolder: () => ipcRenderer.invoke('tools:openFolder'),
    openFile: (name) => ipcRenderer.invoke('tools:openFile', name),
  },
  // Editor IA (11/12): o projeto com vários vídeos e músicas, a análise e a proposta do modelo principal
  editor: {
    estado: () => ipcRenderer.invoke('editor:estado'),
    adicionar: () => ipcRenderer.invoke('editor:adicionar'),
    remover: (id) => ipcRenderer.invoke('editor:remover', { id }),
    limpar: () => ipcRenderer.invoke('editor:limpar'),
    analisar: () => ipcRenderer.invoke('editor:analisar'),
    dublar: (opcoes) => ipcRenderer.invoke('editor:dublar', opcoes),
    roteiro: (opcoes) => ipcRenderer.invoke('editor:roteiro', opcoes),
    narrar: (opcoes) => ipcRenderer.invoke('editor:narrar', opcoes),
    onda: (id) => ipcRenderer.invoke('editor:onda', { id }),
    montarPrevia: () => ipcRenderer.invoke('editor:montarPrevia'),
    planejar: (pedido) => ipcRenderer.invoke('editor:planejar', { pedido }),
    salvarPlano: (plano) => ipcRenderer.invoke('editor:salvarPlano', { plano }),
    exportar: () => ipcRenderer.invoke('editor:exportar'),
    previa: (id) => ipcRenderer.invoke('editor:previa', { id }),
    mostrar: (id) => ipcRenderer.invoke('editor:mostrar', { id }),
    soltarArquivos: (arquivos) => ipcRenderer.invoke('editor:adicionarCaminhos', { caminhos: [...(arquivos || [])].map((f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } }).filter(Boolean) }),
    propor: () => ipcRenderer.invoke('editor:propor'),
    acao: (acoes) => ipcRenderer.invoke('editor:acao', { acoes }),
    desfazer: (refazer) => ipcRenderer.invoke('editor:desfazer', { refazer }),
    quadro: (id, t, efeito) => ipcRenderer.invoke('editor:quadro', { id, t, efeito }),
    escolherPasta: () => ipcRenderer.invoke('editor:escolherPasta'),
    cancelar: () => ipcRenderer.invoke('editor:cancelar'),
  },
  // ver vídeo (11/12): o Qwen3-VL vê o vídeo anexado
  video: {
    analisar: (dados) => ipcRenderer.invoke('video:analisar', dados),
    cancelar: () => ipcRenderer.invoke('video:cancelar'),
  },
  files: {
    attach: (modo) => ipcRenderer.invoke('files:attach', { modo }),
    // 5/11: arquivos arrastados ou colados — o caminho sai do próprio File (webUtils), não de um texto da tela;
    // sem caminho (um print colado, imagem copiada do navegador), os bytes viram uma imagem na pasta de trabalho
    anexarArquivos: async (arquivos, modo) => {
      const lista = [...(arquivos || [])];
      const caminhos = lista.map((f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } });
      const comCaminho = caminhos.filter(Boolean);
      const r = comCaminho.length ? await ipcRenderer.invoke('files:anexarCaminhos', { caminhos: comCaminho, modo }) : { arquivos: [] };
      const soltos = lista.filter((f, i) => !caminhos[i] && /^image\//.test(f.type));
      const imagens = await Promise.all(soltos.map(async (f) => (await ipcRenderer.invoke('files:colarImagem', { bytes: new Uint8Array(await f.arrayBuffer()), tipo: f.type, modo })).arquivos || []));
      return { ok: true, arquivos: [...(r.arquivos || []), ...imagens.flat()] };
    },
    colar: (modo) => ipcRenderer.invoke('files:colar', { modo }),
  },
  arquivos: {
    previa: (caminho) => ipcRenderer.invoke('arquivos:previa', caminho),
    miniatura: (caminho) => ipcRenderer.invoke('arquivos:miniatura', caminho),
    salvarComo: (caminho) => ipcRenderer.invoke('arquivos:salvarComo', caminho),
    abrirExterno: (caminho) => ipcRenderer.invoke('arquivos:abrirExterno', caminho),
  },
  skills: {
    list: () => ipcRenderer.invoke('skills:list'),
    read: (id) => ipcRenderer.invoke('skills:read', id),
    toggle: (id, ativa) => ipcRenderer.invoke('skills:toggle', { id, ativa }),
    reload: () => ipcRenderer.invoke('skills:reload'),
    create: (nome) => ipcRenderer.invoke('skills:create', nome),
    openFolder: () => ipcRenderer.invoke('skills:openFolder'),
    openFile: (id) => ipcRenderer.invoke('skills:openFile', id),
    preview: (texto) => ipcRenderer.invoke('skills:preview', texto),
    sugeridas: () => ipcRenderer.invoke('skills:sugeridas'),
    aprovarSugestao: (id) => ipcRenderer.invoke('skills:aprovarSugestao', id),
    descartarSugestao: (id) => ipcRenderer.invoke('skills:descartarSugestao', id),
  },
  searxngRuntime: {
    estado: () => ipcRenderer.invoke('searxngRuntime:estado'),
    instalar: () => ipcRenderer.invoke('searxngRuntime:instalar'),
    iniciar: () => ipcRenderer.invoke('searxngRuntime:iniciar'),
    parar: () => ipcRenderer.invoke('searxngRuntime:parar'),
    desinstalar: () => ipcRenderer.invoke('searxngRuntime:desinstalar'),
  },
  agendamentos: {
    list: () => ipcRenderer.invoke('agendamentos:list'),
    add: (dados) => ipcRenderer.invoke('agendamentos:add', dados),
    toggle: (id, ativo) => ipcRenderer.invoke('agendamentos:toggle', { id, ativo }),
    remove: (id) => ipcRenderer.invoke('agendamentos:remove', id),
  },
  chat: {
    send: (id, mensagens) => ipcRenderer.invoke('chat:send', { id, mensagens }),
    stop: () => ipcRenderer.invoke('chat:stop'),
    onToken: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('chat:token', listener);
      return () => ipcRenderer.removeListener('chat:token', listener);
    },
  },
  onEvent: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('agent:event', listener);
    return () => ipcRenderer.removeListener('agent:event', listener);
  },
  sistema: {
    // Pedido de Davi 2026-09-14: checklist visível de IAs sendo descarregadas
    // antes da janela fechar de verdade — ver encerrarModelosEFechar,
    // electron/main.js. Canal próprio ('app:encerrando'), fora da lista fixa
    // de eventos do agente ('agent:event'), porque isto é ciclo de vida da
    // janela, não do agente.
    onEncerrando: (handler) => {
      const listener = (_e, payload) => handler(payload);
      ipcRenderer.on('app:encerrando', listener);
      return () => ipcRenderer.removeListener('app:encerrando', listener);
    },
  },
});
