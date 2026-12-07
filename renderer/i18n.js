'use strict';

/* Idiomas (22/10, pedido do Davi): português e inglês. O texto da tela continua escrito em
 * português no HTML e no JS; aqui fica só o inglês, com a frase em português como chave.
 *  - tr('frase', {n}) traduz uma frase do código (com {variáveis});
 *  - em inglês, todo nó de texto e placeholder/title/aria-label cujo texto inteiro está no
 *    dicionário é trocado sozinho, inclusive o que aparece depois (MutationObserver). A resposta
 *    do agente (.msg-corpo) e o que o usuário escreve nunca são tocados.
 * O idioma: o escolhido (Ajustes → Geral ou boas-vindas) ou, sem escolha, o do Windows.
 * Roda no <head>, antes de pintar (como tema.js). Fase 1: tela principal e boas-vindas. */
(() => {
  const CHAVE = 'augpt:idioma'; // '' (automático) | 'pt' | 'en'
  const PULAR = '.msg-corpo, .md, [data-sem-traducao], script, style, textarea, code, pre, #listaConversas .titulo';
  const PULAR_ATRIBUTOS = '.msg-corpo, .md, [data-sem-traducao]';
  const ATRIBUTOS = ['placeholder', 'title', 'aria-label'];

  const EN = {
    /* ---------- barra do topo e painel de execução ---------- */
    'Agente': 'Agent', 'Conversa': 'Chat', 'Skills': 'Skills', 'Utilitários': 'Utilities', 'Execuções': 'Runs', 'Ajustes': 'Settings',
    'carregando…': 'loading…', 'verificando…': 'checking…', 'modelos': 'models', 'busca': 'search', 'modelo': 'model', 'pesquisa': 'research',
    'automático · produto pesquisa a fundo': 'automatic · products get deep research',
    'só conversar · direto com o modelo, sem pesquisa': 'just chat · straight to the model, no research', 'Conversar': 'Chat', 'só conversar': 'just chat',
    'Conversa direto com o modelo, sem pesquisar na web (diga "pesquise…" quando quiser uma pesquisa)': 'Chats straight with the model, without web research (say "research…" when you want one)',
    'Certo, vamos só conversar.': 'Okay, let us just chat.', 'Certo, volto a pesquisar.': 'Okay, back to researching.', 'Só conversar ✓': 'Just chat ✓', 'Pesquisa automática ✓': 'Automatic research ✓',
    'rápido · 1 ou 2 buscas, segundos': 'quick · 1 or 2 searches, seconds',
    'normal · várias buscas e leituras': 'normal · several searches and reads',
    'profundo · muitos ângulos e fontes, mais lento': 'deep · many angles and sources, slower',
    'investigação · você dá o tempo; relatório em PDF': 'investigation · you set the time; PDF report',
    'autonomia (tarefas)': 'autonomy (tasks)',
    'manual · confirma tudo': 'manual · confirms everything',
    'guiado · confirma o que é arriscado': 'guided · confirms what is risky',
    'automático · não pergunta': 'automatic · never asks',
    'raciocínio (tarefas)': 'reasoning (tasks)',
    'leve · rápido, esforço padrão': 'light · fast, standard effort',
    'médio · sempre planeja, busca mais fontes': 'medium · always plans, more sources',
    'alto · pesquisa a fundo, crítico revisa cada parte': 'high · deep research, critic reviews each part',
    'extremo · máximo esforço, bem mais lento': 'extreme · maximum effort, much slower',
    'resposta': 'answer', 'direta': 'direct', 'detalhada': 'detailed', 'técnica': 'technical',
    'pronto': 'ready', 'passos': 'steps', 'tokens': 'tokens', 'decorrido': 'elapsed', 'contexto': 'context',
    'Modelo, autonomia, raciocínio e estado do Ollama': 'Model, autonomy, reasoning and Ollama status',
    'Estado do servidor Ollama': 'Ollama server status',
    'Ver onde cada modelo está rodando (GPU ou CPU)': 'See where each model is running (GPU or CPU)',
    'Modelo de IA usado pelo agente e pela conversa': 'AI model used by the agent and the chat',
    'Modelo de IA': 'AI model',
    'Pesquisa: quanto o agente pesquisa antes de responder (o mesmo seletor da tela inicial)': 'Research: how much the agent searches before answering (same selector as the home screen)',
    'Profundidade da pesquisa': 'Research depth',
    'Autonomia: o que o agente pode fazer sem pedir sua confirmação, em tarefas com arquivo, pasta, site ou comando': 'Autonomy: what the agent may do without asking, in tasks with files, folders, sites or commands',
    'Autonomia do agente': 'Agent autonomy',
    'Raciocínio: quanto esforço o agente põe em cada pedido (mais esforço, mais lento)': 'Reasoning: how much effort the agent puts into each request (more effort, slower)',
    'Nível de raciocínio': 'Reasoning level',
    'Como a resposta deve ser escrita': 'How the answer should be written',
    'Modo da resposta': 'Answer mode',
    'Progresso, arquivos e parágrafos': 'Progress, files and paragraphs',
    'Mostrar ou ocultar a coluna da direita': 'Show or hide the right column',
    'Tema claro ou escuro': 'Light or dark theme',
    'Alternar tema claro e escuro': 'Toggle light and dark theme',
    'quanto da janela de contexto o último passo usou': 'how much of the context window the last step used',
    'Ocultar painel (Ctrl+B)': 'Hide panel (Ctrl+B)', 'Ocultar painel': 'Hide panel',

    /* ---------- faixas ---------- */
    'Detectei que o Ollama está desligado. Deseja que eu ative ele?': 'Ollama seems to be off. Do you want me to start it?',
    'sempre iniciar automaticamente, não perguntar de novo': 'always start it automatically, don\'t ask again',
    'Sim, ativar': 'Yes, start it', 'Não': 'No',
    'Atualizar agora': 'Update now', 'Novidades': 'What\'s new', 'Depois': 'Later', 'Pular esta versão': 'Skip this version',
    'AuGPT {versao} disponível (você está na {atual}).': 'AuGPT {versao} is available (you have {atual}).',
    // imagens das respostas (23/10)
    'Abrir imagem': 'Open image', 'Baixar imagem': 'Download image', 'Ver na fonte original': 'View original source',
    'Opções da imagem': 'Image options', 'Baixar ou ver na fonte': 'Download or view source', 'salva — mostrar na pasta': 'saved — show in folder',
    'não consegui salvar ({erro})': "couldn't save ({erro})",
    // janela Novidades (23/10)
    'Novidades do AuGPT': 'What\'s new in AuGPT', 'Novidades do AuGPT {versao}': 'What\'s new in AuGPT {versao}',
    'Ver novidades': "See what's new", 'Novidades da versão nova': 'What\'s new in the new version', 'Ver no GitHub': 'View on GitHub',
    'Esta versão não trouxe notas.': 'This version has no notes.', 'As notas desta versão estão na página dela no GitHub.': "This version's notes are on its GitHub page.", 'O AuGPT foi atualizado': 'AuGPT was updated',
    'Não consegui ler as novidades desta versão ({erro}).': 'I couldn\'t read this version\'s notes ({erro}).',
    'Você está na {atual}. Isto chega quando você atualizar.': 'You have {atual}. This arrives when you update.',
    'Você está na versão {atual}.': 'You have version {atual}.', 'Bem-vindo à versão {atual}. Veja o que mudou:': 'Welcome to version {atual}. Here\'s what changed:',

    /* ---------- lateral ---------- */
    'agente local': 'local agent', 'Nova conversa': 'New chat', 'Excluir': 'Delete', 'Cancelar': 'Cancel',
    'Selecionar várias': 'Select several', 'Selecionar várias conversas': 'Select several chats', 'Buscar conversa…': 'Search chats…',
    '{n} selecionadas': '{n} selected', '0 selecionadas': '0 selected',
    'Renomear': 'Rename', 'Exportar .md': 'Export .md', 'Compactar': 'Compact', 'Selecionar': 'Select', 'Excluir conversa': 'Delete chat',
    'agora': 'now', 'há {n} min': '{n} min ago', 'há {n} h': '{n} h ago', 'ontem': 'yesterday',

    /* ---------- tela inicial e caixa de mensagem ---------- */
    'O que você precisa?': 'What do you need?',
    'O que você precisa, {nome}?': 'What do you need, {nome}?',
    'Descreva a tarefa. O agente decide os passos e roda no seu computador.': 'Describe the task. The agent plans the steps and runs on your computer.',
    'Pesquisa': 'Research', 'Automático': 'Automatic', 'Rápido': 'Quick', 'Normal': 'Normal', 'Profundo': 'Deep', 'Investigação': 'Investigation', 'min': 'min',
    'Recursos do AuGPT': 'AuGPT features', 'Recurso anterior': 'Previous feature', 'Recursos': 'Features', 'Próximo recurso': 'Next feature',
    'Pausar a rotação': 'Pause rotation', 'Como o agente responde': 'How the agent answers',
    'O agente escolhe: produto pesquisa a fundo, o resto pesquisa normal': 'The agent decides: products get deep research, everything else normal',
    'Uma ou duas buscas e a resposta em segundos': 'One or two searches and the answer in seconds',
    'Várias buscas e leituras (pelo menos 2 buscas)': 'Several searches and reads (at least 2 searches)',
    'Pesquisa de vários ângulos: pelo menos 5 buscas e até 10 páginas lidas. Mais lento': 'Research from several angles: at least 5 searches and up to 10 pages read. Slower',
    'Você dá o tempo e o AuGPT pesquisa o tema por partes até ele acabar; entrega um resumo aqui e o relatório completo em PDF': 'You set the time and AuGPT researches the topic in parts until it runs out; a summary here and the full report as a PDF',
    'Quanto tempo o AuGPT pode pesquisar': 'How long AuGPT may research', 'Minutos de investigação': 'Investigation minutes',
    'Anexar arquivos': 'Attach files', 'Peça alguma coisa ao agente…': 'Ask the agent something…',
    'Raciocínio da próxima resposta': 'Reasoning for the next answer', 'Enviar (Enter)': 'Send (Enter)', 'Enviar': 'Send',
    'Anexar arquivos de texto': 'Attach text files', 'Pergunte alguma coisa…': 'Ask something…',
    'Antes de começar': 'Before you start', 'O AuGPT roda a inteligência artificial no seu próprio computador. Falta só um modelo:': 'AuGPT runs AI on your own computer. Only a model is missing:', 'Escolher um modelo': 'Choose a model', 'Abre Ajustes → Modelos, com o catálogo de modelos para baixar.': 'Opens Settings → Models, with the catalog of models to download.',
    'O AuGPT usa o Ollama pra rodar a inteligência artificial no seu próprio computador. Falta pouco:': 'AuGPT uses Ollama to run the AI on your own computer. Almost there:',
    'Instalar o Ollama': 'Install Ollama', 'Um programa gratuito que roda os modelos de IA no computador.': 'A free program that runs AI models on your computer.',
    'Deixar o Ollama aberto': 'Keep Ollama open', 'Ele precisa estar rodando enquanto você usa o AuGPT.': 'It must be running while you use AuGPT.',
    'Baixar um modelo de IA': 'Download an AI model', 'É o "cérebro" que o agente usa. Baixa uma vez só.': 'It is the "brain" the agent uses. Downloaded only once.',
    'Converse com o modelo': 'Chat with the model',
    'Sem agente, sem ferramentas — pergunta e resposta direto no modelo que está rodando na sua máquina. Para tarefas que exigem pesquisar, ler documentos ou criar arquivos, use a aba Agente.': 'No agent, no tools: questions and answers straight from the model running on your machine. For tasks that need research, reading documents or creating files, use the Agent tab.',

    /* carrossel */
    'Pesquisa que você regula': 'Research you control',
    'Do rápido à investigação com relatório em PDF. O agente cruza fontes, confere os números e prefere os sites confiáveis.': 'From quick to a full investigation with a PDF report. The agent cross-checks sources, verifies numbers and prefers reliable sites.',
    'Quais os melhores fones intra-auriculares para PUBG até R$ 300?': 'What are the best in-ear headphones for PUBG under $60?',
    'Investigação': 'Investigation',
    'Você vê o que o agente decidiu': 'You see what the agent decided',
    'Etapas, sites consultados e raciocínio ficam na conversa. Dá para conferir como a resposta foi montada.': 'Steps, sites consulted and reasoning stay in the chat, so you can check how the answer was built.',
    'Qual a previsão do tempo para Vitória-ES nesta semana?': 'What is the weather forecast for London this week?',
    'Entendeu o pedido': 'Understood the request', 'previsão, Vitória-ES, 7 dias': 'forecast, London, 7 days',
    'Buscou em 3 fontes': 'Searched 3 sources', 'inmet.gov.br, climatempo, open-meteo': 'metoffice.gov.uk, bbc weather, open-meteo',
    'Comparou as previsões': 'Compared the forecasts', 'chuva só na quinta, nas três': 'rain only on Thursday, in all three',
    'Escrevendo a resposta': 'Writing the answer', 'com as fontes no final': 'with the sources at the end',
    'Conhece o seu computador': 'Knows your computer',
    'Espaço, configuração, drivers, periféricos e o que mais você perguntar. Só lê: nada é mudado e nada sai do PC.': 'Disk space, specs, drivers, peripherals and whatever else you ask. Read-only: nothing is changed and nothing leaves your PC.',
    'meu driver do chipset está atualizado?': 'is my chipset driver up to date?',
    'Unidade C:': 'Drive C:', '94 GB livres de 476 GB': '94 GB free of 476 GB', 'Placa de vídeo': 'Graphics card',
    'driver de setembro, em dia': 'September driver, up to date', 'Chipset AMD': 'AMD chipset', '8.08.12.551, o mais novo': '8.08.12.551, the latest',
    'Mouse e teclado': 'Mouse and keyboard', 'pelo nome de fábrica': 'by their factory name',
    'Mede a sua internet de verdade': 'Measures your real internet speed',
    'Velocidade, ping e bufferbloat, a rota até o servidor do seu jogo e quem está usando a rede da casa.': 'Speed, ping and bufferbloat, the route to your game server and who is using your home network.',
    'teste minha internet': 'test my internet', 'Mbps de download': 'Mbps download', 'de ping': 'ping',
    'PUBG São Paulo · 18 ms': 'PUBG Europe · 18 ms', 'raio-X do roteador': 'router X-ray', '13 aparelhos na rede': '13 devices on the network',
    'Lê o que você anexa, entrega o que você precisa': 'Reads what you attach, delivers what you need',
    'Anexe PDF, planilha ou imagem. O agente analisa e devolve Word, Excel, PDF ou página HTML prontos.': 'Attach a PDF, spreadsheet or image. The agent analyzes it and returns ready Word, Excel, PDF or HTML files.',
    'Analise o boleto que anexei e diga o que muda se eu atrasar': 'Analyze the bill I attached and tell me what changes if I pay late',
    'boleto': 'bill', 'resumo': 'summary', 'planilha': 'spreadsheet', 'relatório': 'report',
    'Resposta que vira gráfico': 'Answers that become charts',
    'Números viram gráficos interativos na própria conversa, e ideias viram páginas interativas numa área isolada.': 'Numbers become interactive charts right in the chat, and ideas become interactive pages in an isolated area.',
    'monte um gráfico com o preço da RTX 5080 desde o lançamento': 'chart the RTX 5080 price since launch',
    'mai': 'May', 'jun': 'Jun', 'jul': 'Jul', 'ago': 'Aug', 'set': 'Sep', 'out': 'Oct',
    'Um agente com ferramentas de verdade': 'An agent with real tools',
    'Utilitários para a rede e o PC, skills e ferramentas embutidas, e servidores MCP para ligar o AuGPT aos seus programas.': 'Network and PC utilities, built-in skills and tools, and MCP servers to connect AuGPT to your apps.',
    'o que você pode fazer?': 'what can you do?', 'utilitários': 'utilities', 'skills': 'skills', 'servidores seus': 'your servers',
    'Buscar na web': 'Web search', 'Ler PDF': 'Read PDFs', 'Planilhas': 'Spreadsheets', 'Criar Word': 'Create Word', 'Gráficos': 'Charts', 'Ler o PC': 'Read the PC', 'Servidor MCP': 'MCP server',
    'Modelo local, sem enviar sua conversa': 'Local model, your chats stay with you',
    'O AuGPT usa o Ollama no seu PC, ou no de outro computador da sua casa. Só as buscas na web saem da máquina.': 'AuGPT uses Ollama on your PC, or on another computer at home. Only web searches leave the machine.',
    'qual a configuração do meu pc?': 'what are my PC specs?', 'Seu computador': 'Your computer', 'Nuvem de IA': 'AI cloud', 'não usada': 'not used',
    '{i} de {n}': '{i} of {n}',

    /* ---------- cada resposta ---------- */
    'você': 'you', 'agente': 'agent', 'preparando…': 'preparing…', 'parar': 'stop',
    'Copiar a resposta': 'Copy the answer', 'Refazer a resposta': 'Redo the answer',
    'Atividade do agente': 'Agent activity', 'Sites consultados': 'Sites consulted', 'raciocínio': 'reasoning',
    'raciocínio · {n} passo': 'reasoning · {n} step', 'raciocínio · {n} passos': 'reasoning · {n} steps',
    'Entendendo o pedido': 'Understanding the request', 'responde sem pesquisar': 'answers without searching',
    'Pesquisando na internet': 'Searching the web', 'Planejando a pesquisa': 'Planning the research', 'Executando ações': 'Taking actions',
    'Comparando as opções encontradas': 'Comparing the options found', 'Conferindo as evidências de cada opção': 'Checking the evidence for each option',
    'Conferindo a resposta com as fontes': 'Checking the answer against the sources',
    'Busca: {q}': 'Search: {q}', 'achou: {s}': 'found: {s}', 'Olhando a sua tela': 'Looking at your screen', 'Olhando a imagem': 'Looking at the image', 'o pedido é sobre o que está na sua tela': 'the request is about what is on your screen', 'olhei a sua tela: {nome}': 'looked at your screen: {nome}', 'Critérios: {c}': 'Criteria: {c}', 'Na frente: {c}': 'Leading: {c}', 'A partir de {n} fonte(s)': 'From {n} source(s)',
    '{p}% dos critérios com evidência': '{p}% of the criteria backed by evidence', 'pesquisa {modo}': '{modo} research',
    '{n} busca': '{n} search', '{n} buscas': '{n} searches', '{n} resultado vistos': '{n} result seen', '{n} resultados vistos': '{n} results seen',
    '{n} página em {s} site': '{n} page on {s} site', '{n} página em {s} sites': '{n} page on {s} sites', '{n} páginas em {s} site': '{n} pages on {s} site', '{n} páginas em {s} sites': '{n} pages on {s} sites',
    '{n} página ✓': '{n} page ✓', '{n} páginas ✓': '{n} pages ✓',
    'pensando · {modelo}': 'thinking · {modelo}', 'passo {n} de {de}': 'step {n} of {de}', 'raciocinando…': 'reasoning…', 'Pensando…': 'Thinking…', 'Pensou por {s} s': 'Thought for {s} s',
    'executando {nome}': 'running {nome}', 'aguardando sua confirmação': 'waiting for your confirmation', 'o agente fez uma pergunta': 'the agent asked a question', 'O AuGPT precisa saber': 'AuGPT needs to know', 'Responder': 'Answer',
    'redigindo a resposta a partir de {n} fonte(s)…': 'writing the answer from {n} source(s)…',
    '{n} passos · {f} fonte(s)': '{n} steps · {f} source(s)',
    'Parei em {n} passos sem concluir.': 'I stopped after {n} steps without finishing.',
    'Aumente o limite em Ajustes ou peça algo mais específico.': 'Raise the limit in Settings or ask for something more specific.',
    'Interrompido por você após {n} passos.': 'Stopped by you after {n} steps.',
    'mostrar tudo': 'show all',
    '{p} passos · {f} ferramentas · {fo} fontes · {s}s · {t} tokens': '{p} steps · {f} tools · {fo} sources · {s}s · {t} tokens', '{n} erros': '{n} errors',
    'sem modelo': 'no model', 'Ollama desligado · {resto}': 'Ollama off · {resto}', 'investigação {n} min': 'investigation {n} min', 'Você': 'You', 'Copiar': 'Copy', 'copiado ✓': 'copied ✓',

    /* ---------- lateral direita e janelas ---------- */
    'Progresso': 'Progress', 'Nenhum plano ativo no momento.': 'No active plan right now.', 'Arquivos': 'Files', 'Você enviou': 'You sent', 'AuGPT gerou': 'AuGPT created',
    'Nenhum arquivo gerado ou anexado ainda nesta conversa.': 'No files created or attached in this chat yet.', 'Parágrafos': 'Paragraphs',
    'Nenhuma pergunta ainda nesta conversa.': 'No questions in this chat yet.', 'Ocultar': 'Hide',
    'Ocultar card Progresso': 'Hide Progress card', 'Ocultar card Arquivos': 'Hide Files card', 'Ocultar card Parágrafos': 'Hide Paragraphs card',
    'Onde cada modelo está rodando agora': 'Where each model is running now', 'Atualizar': 'Refresh', 'Fechar': 'Close', 'Skill': 'Skill',
    'Mostrar arquivo': 'Show file', 'Arquivo': 'File', 'Abrir com o app padrão': 'Open with the default app', 'Salvar como…': 'Save as…', 'Abrir': 'Open',
    'Encerrando o AuGPT…': 'Closing AuGPT…',
    'Descarregando as IAs em memória antes de fechar, pra liberar os recursos do PC.': 'Unloading the AI models from memory before closing, to free up your PC.',

    /* ---------- boas-vindas ---------- */
    'Bem-vindo ao AuGPT': 'Welcome to AuGPT',
    'Seu agente de IA que roda no seu computador: pesquisa na web, lê o seu PC (só leitura) e responde com as fontes.': 'Your AI agent that runs on your computer: it searches the web, reads your PC (read-only) and answers with sources.',
    'Idioma': 'Language', 'Detectado no Windows: {idioma}': 'Detected from Windows: {idioma}', 'Português': 'Português', 'English': 'English',
    'Como você quer ser chamado?': 'What should we call you?', 'opcional': 'optional', 'Seu nome': 'Your name',
    'O AuGPT usa o nome para falar com você. Fica só neste computador.': 'AuGPT uses your name when talking to you. It stays on this computer.',
    'Continuar': 'Continue', 'Voltar': 'Back', 'Pular por enquanto': 'Skip for now', 'Verificar de novo': 'Check again', 'Começar a usar': 'Start using AuGPT',
    'Boas-vindas': 'Welcome', 'Seu computador': 'Your computer', 'Tudo pronto': 'All set',
    'Vamos preparar o seu computador': 'Let\'s get your computer ready',
    'O AuGPT confere o que já tem e mostra o que falta. Nada é instalado sem você clicar.': 'AuGPT checks what you already have and shows what is missing. Nothing is installed until you click.',
    'Essencial': 'Essential', 'Opcional': 'Optional',
    'Tudo pronto!': 'All set!', 'Tudo pronto, {nome}!': 'All set, {nome}!',
    'O AuGPT está pronto para pesquisar, conferir e responder. Para começar, experimente:': 'AuGPT is ready to research, verify and answer. To start, try:',
    'Privado': 'Private', 'O modelo roda no seu PC; só as buscas na web saem dele.': 'The model runs on your PC; only web searches leave it.',
    'Pesquisa de verdade': 'Real research', 'Lê várias fontes, cruza os números e mostra de onde veio cada informação.': 'Reads several sources, cross-checks the numbers and shows where each fact came from.',
    'Ferramentas': 'Tools', 'Testa a internet, lê o seu PC, cria gráficos, documentos e imagens.': 'Tests your internet, reads your PC, creates charts, documents and images.',
    'Verificando o computador…': 'Checking your computer…', 'Não consegui verificar o computador': 'I could not check your computer',
    'Processador': 'Processor', 'Memória RAM': 'RAM', 'Espaço livre': 'Free space', '{n} núcleos': '{n} cores', '{gb} (disco dos modelos)': '{gb} (models drive)',
    'nenhuma placa de vídeo com memória dedicada encontrada': 'no graphics card with dedicated memory found',
    'Ollama (o programa que roda a IA)': 'Ollama (the program that runs the AI)', 'Instalado e ligado.': 'Installed and running.', 'Instalado, mas desligado.': 'Installed, but not running.',
    'Não está instalado. O AuGPT instala pelo winget (pacote oficial) ou pelo instalador oficial do site ollama.com.': 'Not installed. AuGPT installs it with winget (official package) or the official installer from ollama.com.',
    'Não está instalado. No Mac e no Linux a instalação pede senha de administrador; clique para ver como instalar.': 'Not installed. On Mac and Linux the install asks for an administrator password; click to see how.',
    'Ligar o Ollama': 'Start Ollama', 'Modelos de IA': 'AI models', 'Recomendado para este PC: {rotulo} — {motivo}.': 'Recommended for this PC: {rotulo}. {motivo}.',
    'responde e pesquisa': 'answers and researches', 'escolhe os trechos das páginas': 'picks the relevant parts of pages', 'memória e busca nos seus arquivos': 'memory and search in your files', 'instalado ✓': 'installed ✓', 'baixando…': 'downloading…', 'Baixar': 'Download',
    'Modelo principal: ': 'Main model: ', 'Outro modelo principal': 'Another main model', ' · recomendado': ' · recommended', ' · pesado para este PC': ' · too heavy for this PC',
    'Baixar todos ({gb})': 'Download all ({gb})', 'Baixar o que falta ({gb})': 'Download what is missing ({gb})',
    'Busca na web (SearXNG embutido)': 'Web search (built-in SearXNG)', 'Instalada — o AuGPT pesquisa em vários buscadores ao mesmo tempo.': 'Installed: AuGPT searches several engines at once.',
    'Recomendada: um buscador próprio que consulta vários sites de busca de uma vez (baixa Python e o SearXNG, cerca de 130 MB). Sem ela, o AuGPT usa buscadores de reserva, com resultados piores.': 'Recommended: a private search engine that queries several engines at once (downloads Python and SearXNG, about 130 MB). Without it, AuGPT uses fallback engines with worse results.',
    'Instalar a busca': 'Install search',
    'Vídeos do YouTube (yt-dlp)': 'YouTube videos (yt-dlp)', 'Instalado — o agente lê a legenda e os comentários de vídeos, sem baixá-los.': 'Installed: the agent reads video captions and comments without downloading them.',
    'Opcional: deixa o agente "assistir" a reviews e tutoriais lendo a legenda e os comentários (o vídeo não é baixado). Baixa o yt-dlp oficial, 18 MB, com o SHA-256 conferido.': 'Optional: lets the agent "watch" reviews and tutorials by reading captions and comments (the video is not downloaded). Downloads the official yt-dlp, 18 MB, with its SHA-256 verified.',
    'Instalar o yt-dlp': 'Install yt-dlp',
    'Quem julga as fontes da pesquisa': 'Who judges the research sources',
    'Cada site que a pesquisa abre é classificado (teste de verdade, fórum, notícia, loja, lista de propaganda) e as respostas usam as fontes melhores primeiro. Medido em 164 páginas marcadas à mão: modelo principal (Qwen 3.5 9B) 85%, Tev1 4B 84%, Tev1 0.8B 66%, regras fixas 48%. O modelo principal não ocupa memória a mais na placa; o Tev1 4B precisa de uns 4,5 GB livres.': 'Each site the research opens is classified (real test, forum, news, store, advertising list) and answers use the better sources first. Measured on 164 hand-labeled pages: main model (Qwen 3.5 9B) 85%, Tev1 4B 84%, Tev1 0.8B 66%, fixed rules 48%. The main model uses no extra graphics memory; Tev1 4B needs about 4.5 GB free.',
    'O modelo principal (recomendado)': 'The main model (recommended)',
    'Tev1, o que couber na placa': 'Tev1, whichever fits the card',
    'Regras fixas (sem IA)': 'Fixed rules (no AI)',
    'Escolha das fontes da pesquisa': 'Choosing research sources',
    'Pronto — o modelo principal julga cada site que a pesquisa abre (teste de verdade, fórum, notícia, loja ou lista de propaganda) e as respostas usam as fontes melhores primeiro. O Tev1 está instalado: em Ajustes → Pesquisa → "Quem julga as fontes da pesquisa", dá para passar essa tarefa para ele.': 'Ready: the main model judges each site the research opens (real test, forum, news, store or advertising list) and answers use the better sources first. Tev1 is installed: in Settings → Research → "Who judges the research sources" you can hand this task to it.',
    'Pronto, sem instalar nada: o modelo principal julga cada site que a pesquisa abre — teste de verdade, fórum, notícia, loja ou lista de propaganda — para a resposta usar as fontes melhores (nos testes, acertou 85% dos sites; regras fixas, 48%). Opcional: o Tev1, um modelo pequeno feito só para decidir, pode fazer isso no lugar dele (Ajustes → Pesquisa), útil com um modelo principal mais fraco.': 'Ready, nothing to install: the main model judges each site the research opens (real test, forum, news, store or advertising list) so the answer uses the better sources (in tests, 85% of sites right; fixed rules, 48%). Optional: Tev1, a small model made only for decisions, can do this instead (Settings → Research), useful with a weaker main model.',
    'Baixar o Tev1 ({gb})': 'Download Tev1 ({gb})',
    'Texto de imagens (Tesseract)': 'Text in images (Tesseract)', 'Instalado — o texto das imagens anexadas é lido letra a letra, sem internet.': 'Installed: text in attached images is read letter by letter, offline.',
    'Opcional: lê o texto de prints, documentos e notas fiscais que você anexar, sem IA e sem internet (cerca de 50 MB, pelo winget; o Windows pode pedir permissão).': 'Optional: reads text from screenshots, documents and receipts you attach, without AI and offline (about 50 MB, via winget; Windows may ask for permission).',
    'Instalar o Tesseract': 'Install Tesseract',
    'Criar imagens (FLUX.2 Klein)': 'Create images (FLUX.2 Klein)', 'Instalado — peça "crie uma imagem de…" e ela é feita no seu computador.': 'Installed: ask "create an image of…" and it is made on your computer.',
    'Opcional: cria imagens no seu computador, sem internet. {motivo}. Cerca de {gb} de download.': 'Optional: creates images on your computer, offline. {motivo}. About {gb} to download.',
    'Não disponível neste computador: {motivo}.': 'Not available on this computer: {motivo}.', 'Instalar o gerador de imagens': 'Install the image generator',
    'Começando…': 'Starting…', 'Ligando o Ollama…': 'Starting Ollama…', 'O Ollama não respondeu.': 'Ollama did not respond.',
    '{nome}: preparando…': '{nome}: preparing…', '{nome}: pronto': '{nome}: done', 'Busca instalada.': 'Search installed.', 'A instalação falhou.': 'The installation failed.',
    'yt-dlp instalado.': 'yt-dlp installed.', 'Tesseract instalado.': 'Tesseract installed.', 'Gerador de imagens instalado.': 'Image generator installed.',
    'Falta o essencial: os dois modelos. Dá para pular e preparar depois em Ajustes.': 'Still missing the essentials: both models. You can skip and finish later in Settings.',
    'Onde guardar os modelos': 'Where to keep the models', 'Escolher outra pasta': 'Choose another folder', '{gb} livres': '{gb} free',
    'Os {n} modelos que o Ollama já baixou são usados direto daqui, sem baixar de novo e sem o Ollama ligado.': 'The {n} models Ollama already downloaded are used straight from here, without downloading again and without Ollama running.',
    'Os modelos rodam pelo llama.cpp, dentro do AuGPT — não precisa instalar mais nada.': 'The models run on llama.cpp, inside AuGPT — nothing else to install.',
    'Mais recursos': 'More features', 'opcional — dá para instalar depois em Ajustes': 'optional — you can install them later in Settings',
    'Falta o essencial: o Ollama ligado e os dois modelos. Dá para pular e preparar depois em Ajustes.': 'Still missing the essentials: Ollama running and both models. You can skip and finish later in Settings.',
    'Automático (do Windows)': 'Automatic (from Windows)', 'Idioma do AuGPT': 'AuGPT language',
    'O idioma das telas e das respostas. Automático segue o idioma do Windows.': 'The language of the screens and answers. Automatic follows the Windows language.',

    /* ================= fase 2 (23/10): Utilitários, Skills, Execuções, Ajustes ================= */
    /* ---------- Utilitários (tela e catálogo) ---------- */
    'Tudo o que o AuGPT faz além de conversar. Peça com as suas palavras no chat ou clique em': 'Everything AuGPT does besides chatting. Ask in your own words in the chat or click',
    'Usar': 'Use', '. Também dá para perguntar a ele:': '. You can also ask it:', '"o que você pode fazer?"': '"what can you do?"',
    'Rede e internet': 'Network and internet', 'Teste de velocidade': 'Speed test',
    'Download, upload, ping, jitter e bufferbloat da sua internet, com gráfico. Gasta até ~300 MB.': 'Download, upload, ping, jitter and bufferbloat of your internet, with a chart. Uses up to ~300 MB.',
    'Só o ping': 'Just the ping', 'Latência, jitter e perda, quase sem gastar dados.': 'Latency, jitter and packet loss, using almost no data.', 'mede meu ping': 'measure my ping',
    'Ping e rota para jogos': 'Ping and route for games',
    'Ping até os servidores de PUBG, Fortnite, CS2, Dota 2, LoL e Valorant, e o caminho (tracert) até o melhor.': 'Ping to the PUBG, Fortnite, CS2, Dota 2, LoL and Valorant servers, and the route (tracert) to the best one.',
    'qual meu ping nos servidores do PUBG?': 'what is my ping to the PUBG servers?',
    'Raio-X da rede': 'Network X-ray', 'Cabo ou Wi-Fi, sinal, ping até o roteador, modelo e firmware do roteador e a configuração (ipconfig).': 'Cable or Wi-Fi, signal, ping to the router, router model and firmware, and the configuration (ipconfig).',
    'faça um raio-x da minha rede': 'do an X-ray of my network',
    'Aparelhos na rede': 'Devices on the network', 'Quantos aparelhos estão conectados e de que fabricante (celular, TV, casa inteligente…).': 'How many devices are connected and from which maker (phone, TV, smart home…).',
    'quantos aparelhos estão conectados na minha rede?': 'how many devices are connected to my network?',
    'O que usa a internet': 'What is using the internet', 'Quanto a placa de rede está usando agora e quais programas estão conectados, e a quê.': 'How much the network adapter is using right now and which programs are connected, and to what.',
    'o que está consumindo minha internet?': 'what is using up my internet?',
    'Ajustes da placa de rede': 'Network adapter tuning', 'DNS, economia de energia da placa, cache de DNS e 5 GHz. Mostra o plano antes, você aprova e dá para desfazer.': 'DNS, adapter power saving, DNS cache and 5 GHz. It shows the plan first, you approve, and it can be undone.',
    'otimize minha placa de rede': 'optimize my network adapter',
    'Este computador': 'This computer', 'Espaço e discos': 'Space and drives', 'Espaço livre de cada unidade e os discos físicos (SSD, HD, NVMe) com a saúde de cada um.': 'Free space on each drive and the physical disks (SSD, HDD, NVMe) with the health of each one.',
    'quanto espaço livre meu pc tem?': 'how much free space does my PC have?',
    'Configuração do PC': 'PC specs', 'Processador, memória RAM (pentes e velocidade), placa-mãe, BIOS e placa de vídeo.': 'Processor, RAM (sticks and speed), motherboard, BIOS and graphics card.',
    'Windows atualizado?': 'Is Windows up to date?', 'Versão do Windows, últimas atualizações e as que estão esperando no Windows Update.': 'Windows version, latest updates and the ones waiting in Windows Update.',
    'meu windows está atualizado?': 'is my Windows up to date?',
    'Driver da placa de vídeo': 'Graphics card driver', 'Versão e data do driver; se for antigo, oferece pesquisar o mais novo.': 'Driver version and date; if it is old, it offers to look up the newest one.',
    'meu driver da placa de vídeo está atualizado?': 'is my graphics card driver up to date?',
    'Periféricos e USB': 'Peripherals and USB', 'Marca e modelo do mouse, teclado e monitor, câmera e aparelhos Bluetooth.': 'Brand and model of the mouse, keyboard and monitor, camera and Bluetooth devices.',
    'qual a marca do meu mouse e do teclado?': 'what brand are my mouse and keyboard?',
    'Placa de som e áudio': 'Sound card and audio', 'Se tem placa de som dedicada e quais saídas de áudio existem.': 'Whether there is a dedicated sound card and which audio outputs exist.',
    'eu tenho placa de som?': 'do I have a sound card?',
    'Fotos, vídeos e músicas': 'Photos, videos and music', 'Quantos arquivos de cada tipo, quanto espaço ocupam e em que pastas estão — contados sem abrir nenhum.': 'How many files of each type, how much space they take and which folders they are in, counted without opening any.',
    'quantas fotos e vídeos eu tenho e onde estão?': 'how many photos and videos do I have and where are they?',
    'Programas instalados': 'Installed programs', 'O que está instalado e em que versão.': 'What is installed and in which version.', 'tenho o Discord instalado?': 'do I have Discord installed?',
    'O que abre com o Windows': 'What starts with Windows', 'Os programas que iniciam sozinhos com o Windows.': 'The programs that start on their own with Windows.',
    'quais programas abrem junto com o windows no meu pc?': 'which programs start with Windows on my PC?',
    'Ler outros dados do PC': 'Read other PC data',
    'Chipset e outros drivers, registro, políticas de grupo, serviços, ajustes da placa de rede… Pesquisa como ler e só lê: nada é mudado, e conteúdo de arquivos, senhas e área de transferência ficam de fora.': 'Chipset and other drivers, registry, group policies, services, network adapter settings… It researches how to read them and only reads: nothing is changed, and file contents, passwords and the clipboard stay out.',
    'Pesquisa com fontes': 'Research with sources', 'Pesquisa na internet e responde citando as fontes, com a data de cada uma e conferindo os números.': 'Searches the web and answers citing the sources, with the date of each one and checking the numbers.',
    'qual a melhor placa de vídeo até R$ 3.000?': 'what is the best graphics card under $600?',
    'Produtos e onde comprar': 'Products and where to buy', 'Recomenda produtos em cartões, com o que a comunidade diz e o preço de hoje nas lojas.': 'Recommends products in cards, with what the community says and today\'s price in stores.',
    'quais os melhores fones intra-auriculares para PUBG?': 'what are the best in-ear headphones for PUBG?',
    'Investigação com relatório': 'Investigation with a report', 'Pesquisa longa pelo tempo que você escolher, com um relatório completo em PDF.': 'Long research for the time you choose, with a full PDF report.',
    'Escolha "Investigação" no seletor de raciocínio, ao lado do campo de mensagem, e faça a pergunta.': 'Choose "Investigation" in the reasoning selector next to the message box and ask your question.',
    'Vídeos do YouTube': 'YouTube videos', 'Assiste vídeos pela legenda e lê os comentários mais curtidos.': 'Watches videos through their captions and reads the most liked comments.',
    'veja vídeos de review do mouse Logitech G Pro X Superlight 2': 'watch review videos of the Logitech G Pro X Superlight 2 mouse',
    'instale o YouTube em Ajustes → Componentes': 'install YouTube in Settings → Components',
    'Criar': 'Create', 'Gráficos interativos': 'Interactive charts', 'Colunas, linhas, área, pizza e projeção com estimativas, montados com os dados da pesquisa.': 'Column, line, area, pie and projection charts with estimates, built from the research data.',
    'Páginas interativas': 'Interactive pages', 'Calculadoras, simulações, animações e quizzes que rodam dentro da resposta.': 'Calculators, simulations, animations and quizzes that run inside the answer.',
    'crie uma calculadora de IMC interativa': 'create an interactive BMI calculator',
    'Buscar imagens': 'Image search', 'Fotos de qualquer coisa — um carro, um lugar, um setup — numa galeria, com o site de onde cada uma veio.': 'Photos of anything (a car, a place, a setup) in a gallery, with the site each one came from.',
    'busque imagens de carros esportivos': 'search for images of sports cars',
    'Criar imagens': 'Create images', 'Cria e edita imagens no seu computador, com o FLUX.2 Klein.': 'Creates and edits images on your computer, with FLUX.2 Klein.',
    'crie uma imagem de um gato astronauta': 'create an image of an astronaut cat', 'instale o Criar imagens em Ajustes → Componentes': 'install Create images in Settings → Components',
    'Ler fotos e prints': 'Read photos and screenshots', 'Olha a foto ou o print que você anexar e lê o texto dele.': 'Looks at the photo or screenshot you attach and reads its text.',
    'Anexe a imagem pelo + da caixa de mensagem e faça a pergunta.': 'Attach the image with the + in the message box and ask your question.',
    // ditado por voz (24/10)
    "não instalado ({tamanho} para baixar)": "not installed ({tamanho} to download)",
    "Instalado ✓ — use o microfone da caixa de mensagem.": "Installed ✓ — use the microphone in the message box.",
    "erro: {erro}": "error: {erro}",
    "O ditado por voz ainda não está instalado. Abrir Ajustes → Componentes para instalar (cerca de {tamanho}, roda no seu computador)?": "Voice dictation is not installed yet. Open Settings → Components to install it (about {tamanho}, runs on your computer)?",
    "Não consegui abrir o microfone ({erro}). Confira se há um microfone ligado e se o Windows permite o acesso (Configurações → Privacidade → Microfone).": "I couldn't open the microphone ({erro}). Check that a microphone is connected and that Windows allows access (Settings → Privacy → Microphone).",
    "Ouvindo… {tempo} — pare de falar ou clique para terminar": "Listening… {tempo} — stop talking or click to finish",
    "Não ouvi nada — tente de novo mais perto do microfone.": "I didn't hear anything — try again closer to the microphone.",
    "Transcrevendo…": "Transcribing…",
    "Não entendi — tente de novo.": "I didn't catch that — try again.",
    "O ditado falhou: {erro}": "Dictation failed: {erro}",
    "Falar em vez de digitar (Ctrl+Shift+Espaço)": "Speak instead of typing (Ctrl+Shift+Space)",
    "Ditado por voz": "Voice dictation",
    "Ditado por voz (Whisper)": "Voice dictation (Whisper)",
    "Você fala, o AuGPT escreve: o botão de microfone na caixa de mensagem (ou Ctrl+Shift+Espaço). Roda no seu processador, sem internet — a voz não sai do computador. Usa o whisper.cpp com o modelo Whisper large-v3-turbo (o small em processador com menos de 6 núcleos); tudo baixado tem o SHA-256 conferido.": "You speak, AuGPT types: the microphone button in the message box (or Ctrl+Shift+Space). It runs on your processor, offline — your voice never leaves the computer. Uses whisper.cpp with the Whisper large-v3-turbo model (small on processors with fewer than 6 cores); every download has its SHA-256 checked.",
    "Ditado por voz: enviar sozinho": "Voice dictation: send automatically",
    // "Ei GPT" e a correção do texto falado (25/10)
    'Chamar com "Ei GPT"': 'Wake with "Hey GPT"',
    'O AuGPT fica ouvindo o microfone e, quando você diz "Ei GPT", grava o pedido e já envia ao agente — por exemplo, "Ei GPT, vai chover amanhã?". "Ei GPT, nova conversa" e "Ei GPT, para" também valem. Tudo no seu computador; enquanto estiver ligado, o Windows mostra o microfone em uso. Na primeira vez baixa o modelo da escuta (o small, 190 MB — dá para trocar pelo base, de 60 MB, logo abaixo).': 'AuGPT keeps listening to the microphone and, when you say "Hey GPT", records your request and sends it to the agent right away — for example, "Hey GPT, will it rain tomorrow?". "Hey GPT, new chat" and "Hey GPT, stop" work too. Everything stays on your computer; while it is on, Windows shows the microphone in use. The first time, it downloads the listening model (small, 190 MB — you can switch to base, 60 MB, just below).',
    'Corrigir o texto falado': 'Correct the spoken text',
    'Antes de usar o que você falou, o modelo do topo corrige a ortografia e as palavras que o reconhecimento de voz ouviu errado (nomes de produtos, acentos). Leva 1 a 3 segundos; na dúvida, fica o texto original.': 'Before using what you said, the model at the top fixes the spelling and the words speech recognition misheard (product names, accents). Takes 1 to 3 seconds; when in doubt, the original text stays.',
    'Ouvindo — diga "Ei GPT" e o seu pedido.': 'Listening — say "Hey GPT" and your request.',
    'Instale antes o ditado por voz em Ajustes → Componentes.': 'Install voice dictation first in Settings → Components.',
    'baixando o modelo da escuta ({tamanho})…': 'downloading the listening model ({tamanho})…',
    'Não consegui abrir o microfone — confira o microfone do ditado aqui embaixo.': "I couldn't open the microphone — check the dictation microphone below.",
    'Ouvindo "Ei GPT" — ou clique para ditar (Ctrl+Shift+Espaço)': 'Listening for "Hey GPT" — or click to dictate (Ctrl+Shift+Space)',
    'O "Ei GPT" não conseguiu abrir o microfone ({erro}).': '"Hey GPT" couldn\'t open the microphone ({erro}).',
    'Pode falar…': 'Go ahead…',
    'Ouvi o "Ei GPT", mas não o pedido. Tente: "Ei GPT, vai chover amanhã?"': 'I heard "Hey GPT", but not the request. Try: "Hey GPT, will it rain tomorrow?"',
    'Nova conversa ✓': 'New chat ✓',
    'Parei ✓': 'Stopped ✓',
    'Nada para parar.': 'Nothing to stop.',
    'O agente ainda está respondendo. Espere terminar ou diga "Ei GPT, para".': 'The agent is still answering. Wait for it to finish or say "Hey GPT, stop".',
    'Corrigindo o texto…': 'Correcting the text…',
    'O "Ei GPT" falhou: {erro}': '"Hey GPT" failed: {erro}',
    // modelo da escuta, treino da voz e o que a escuta ouviu (25/10)
    'Modelo da escuta': 'Listening model',
    'O small (190 MB) entende melhor o português e leva ~0,6 s por frase; o base (60 MB) é mais leve (~0,2 s), mas erra mais.': 'Small (190 MB) understands speech better and takes ~0.6 s per phrase; base (60 MB) is lighter (~0.2 s) but makes more mistakes.',
    'Whisper small (recomendado)': 'Whisper small (recommended)',
    'Whisper base (mais leve)': 'Whisper base (lighter)',
    'Treinar minha voz': 'Train my voice',
    'Você diz o nome do assistente 6 vezes. O AuGPT aprende como o reconhecimento escreve a sua pronúncia e ajusta a sensibilidade ao volume da sua voz. Cada treino soma ao anterior, e ele também aprende quando você o chama e faz um pedido — quanto mais usar, melhor.': 'You say the assistant\'s name 6 times. AuGPT learns how speech recognition writes your pronunciation and tunes the sensitivity to your voice volume. Each training adds to the previous one, and it also learns when you call it and make a request — the more you use it, the better.',
    'Aprendi {n} jeito(s) novo(s) da sua pronúncia — agora são {total}, de {treinos} "Ei GPT" treinados. Cada treino soma.': 'I learned {n} new way(s) you pronounce it — now there are {total}, from {treinos} trained "Hey GPT". Each training adds up.',
    'Nenhum jeito novo desta vez — os que já sei ({total}) continuam valendo.': 'Nothing new this time — the ones I already know ({total}) still apply.',
    'Treinado: {n} jeito(s) da sua pronúncia{sens}. Aprende também com o uso.': 'Trained: {n} way(s) you pronounce it{sens}. It also learns as you use it.',
    'Era eu chamando': 'That was me calling',
    // acesso pelo celular (26/10)
    'Acesso pelo celular': 'Phone access',
    // tarefas em segundo plano (27/10)
    'Em segundo plano': 'In the background', 'na fila': 'queued', 'rodando': 'running', 'rodando · passo {n}': 'running · step {n}',
    'precisa da sua aprovação': 'needs your approval', 'pronta · clique para abrir': 'done · click to open', 'não terminou: {erro}': 'did not finish: {erro}',
    'Cancelar a tarefa': 'Cancel the task', 'Tirar da lista': 'Remove from list', 'Executar': 'Run', 'Recusar': 'Decline',
    'mandei para o segundo plano — aviso quando terminar': 'sent to the background — I will let you know when it is done',
    'escreva o pedido e clique no relógio para rodar em segundo plano': 'type the request and click the clock to run it in the background',
    'Rodar em segundo plano: você continua usando o AuGPT e recebe um aviso quando terminar': 'Run in the background: keep using AuGPT and get a notice when it is done',
    'Rodar em segundo plano': 'Run in the background',
    'Use o AuGPT pelo navegador do celular, na rede da sua casa: as mesmas conversas, a pesquisa e os cartões — o computador continua fazendo o trabalho. Só aparelhos da sua rede, e só com o código do QR. Na primeira vez, o Windows pergunta se libera o AuGPT na rede privada: clique em Permitir.': "Use AuGPT from your phone's browser, on your home network: the same chats, research and cards — the computer still does the work. Only devices on your network, and only with the QR code. The first time, Windows asks whether to allow AuGPT on private networks: click Allow.",
    'Aponte a câmera do celular para o QR code. Depois, no navegador, use "Adicionar à tela inicial" para ele ficar com cara de app.': 'Point your phone camera at the QR code. Then, in the browser, use "Add to Home screen" so it looks like an app.',
    'Ou digite no celular:': 'Or type on your phone:',
    'Celular e computador precisam estar no mesmo Wi-Fi. Perdeu o celular ou compartilhou o QR sem querer? Gere um código novo — os aparelhos conectados saem.': 'Phone and computer must be on the same Wi-Fi. Lost your phone or shared the QR by mistake? Generate a new code — connected devices are signed out.',
    'Gerar novo código': 'Generate new code',
    'Não deu para ligar: {erro}': "Couldn't turn it on: {erro}",
    'Ligado, mas este computador não está numa rede da casa (Wi-Fi ou cabo).': "On, but this computer isn't on a home network (Wi-Fi or cable).",
    'Ligado — escaneie o QR code com o celular.': 'On — scan the QR code with your phone.',
    'autorizado pelo celular': 'approved on the phone',
    'recusado pelo celular': 'declined on the phone',
    'respondido pelo celular': 'answered on the phone',
    'Não ouvi o nome — fale de novo, um pouco mais perto do microfone.': "I didn't hear the name — say it again, a little closer to the microphone.",
    // o nome do assistente e a voz do usuário (25/10)
    'Chamar pela voz': 'Wake by voice',
    'O AuGPT fica ouvindo o microfone e, quando você diz o nome do assistente (logo abaixo), grava o pedido e já envia ao agente — por exemplo, "Jarvis, vai chover amanhã?". "…, nova conversa" e "…, para" também valem. Tudo no seu computador; enquanto estiver ligado, o Windows mostra o microfone em uso. Na primeira vez baixa o modelo da escuta (o small, 190 MB — dá para trocar pelo base, de 60 MB, logo abaixo).': 'AuGPT keeps listening to the microphone and, when you say the assistant\'s name (just below), records your request and sends it to the agent right away — for example, "Jarvis, will it rain tomorrow?". "…, new chat" and "…, stop" work too. Everything stays on your computer; while it is on, Windows shows the microphone in use. The first time, it downloads the listening model (small, 190 MB — you can switch to base, 60 MB, just below).',
    'Nome do assistente': "Assistant's name",
    'O nome que você fala para chamar. Nomes com duas ou mais sílabas e pouco usados na conversa são reconhecidos bem melhor que "Ei GPT" (uma sigla). Trocar o nome apaga o treino de voz, que era de outra palavra.': 'The name you say to call it. Names with two or more syllables that are rarely used in conversation are recognized much better than "Hey GPT" (an acronym). Changing the name deletes the voice training, which was for another word.',
    'Trocar o nome apaga o treino de voz (as gravações eram de outra palavra). Trocar para "{nome}"?': 'Changing the name deletes the voice training (the recordings were of another word). Change to "{nome}"?',
    'Ouvindo "{nome}" — ou clique para ditar (Ctrl+Shift+Espaço)': 'Listening for "{nome}" — or click to dictate (Ctrl+Shift+Space)',
    'O "{nome}" não conseguiu abrir o microfone ({erro}).': '"{nome}" couldn\'t open the microphone ({erro}).',
    'Ouvi o "{nome}", mas não o pedido. Tente: "{nome}, vai chover amanhã?"': 'I heard "{nome}", but not the request. Try: "{nome}, will it rain tomorrow?"',
    'O agente ainda está respondendo. Espere terminar ou diga "{nome}, para".': 'The agent is still answering. Wait for it to finish or say "{nome}, stop".',
    'O "{nome}" falhou: {erro}': '"{nome}" failed: {erro}',
    '{n} de {total} — diga "{nome}" {jeito}': '{n} of {total} — say "{nome}" {jeito}',
    'Guardei a impressão do som de {n} gravações: agora a escuta reconhece também pela sua voz, não só pelo texto.': 'I saved the sound print of {n} recordings: listening now also recognizes you by your voice, not only by the text.',
    'Guardei a impressão do som de {n} gravação(ões) — com 4 ou mais, a escuta passa a reconhecer também pela sua voz.': 'I saved the sound print of {n} recording(s) — with 4 or more, listening also recognizes you by your voice.',
    'para chamar pela voz': 'to call it by voice',
    'Você chama o AuGPT falando esse nome — "Jarvis, vai chover amanhã?". Nomes com duas ou mais sílabas e pouco usados na conversa são os mais fáceis de reconhecer. Dá para trocar em Ajustes.': 'You call AuGPT by saying this name — "Jarvis, will it rain tomorrow?". Names with two or more syllables that are rarely used in conversation are the easiest to recognize. You can change it in Settings.',
    // "o que tem na minha tela?" (25/10)
    'Perguntar sobre a tela (Ctrl+Alt+A)': 'Ask about the screen (Ctrl+Alt+A)',
    'Perguntar sobre a tela': 'Ask about the screen',
    'Não consegui capturar a tela: {erro}': "I couldn't capture the screen: {erro}",
    'Pergunte sobre a captura — ex.: "que erro é esse?", "traduz isso"': 'Ask about the capture — e.g. "what is this error?", "translate this"',
    'Atalho Ctrl+Alt+A: perguntar sobre a tela': 'Ctrl+Alt+A shortcut: ask about the screen',
    'De qualquer programa, Ctrl+Alt+A congela a tela e você escolhe a área (Enter = a tela inteira, Esc cancela). A imagem vira anexo do Agente, pronta para a pergunta. Também pelo botão ao lado do + ou falando "Ei GPT, o que é isso na tela?".': 'From any program, Ctrl+Alt+A freezes the screen and you pick the area (Enter = whole screen, Esc cancels). The image becomes an Agent attachment, ready for your question. Also from the button next to + or by saying "Hey GPT, what is this on the screen?".',
    'Outro programa já usa o Ctrl+Alt+A — o botão ao lado do + continua funcionando.': 'Another program already uses Ctrl+Alt+A — the button next to + still works.',
    'aprendido ✓ ("{junto}")': 'learned ✓ ("{junto}")',
    'já sabia esse': 'already knew this one',
    'não deu: {erro}': "couldn't: {erro}",
    'Treinar': 'Train',
    'Apagar treino': 'Delete training',
    'Parar': 'Stop',
    'O que a escuta ouviu': 'What listening heard',
    'As últimas frases que o "Ei GPT" ouviu (e as do treino) e como o Whisper escreveu cada uma — para ver por que ele não reagiu. Fica salvo só neste computador: o texto, nunca o áudio.': 'The last phrases "Hey GPT" heard (and the training ones) and how Whisper wrote each one — to see why it didn\'t react. Saved only on this computer: the text, never the audio.',
    'Nada ainda — fale perto do microfone e clique em "Atualizar".': 'Nothing yet — speak near the microphone and click "Refresh".',
    '(treino)': '(training)',
    'Jeitos aprendidos ({n} amostras de treino):': 'Learned ways ({n} training samples):',
    'Esquecer este jeito': 'Forget this one',
    'Esquecer "{v}"': 'Forget "{v}"',
    'Mostrar': 'Show',
    'O {modelo} ainda não foi baixado — a escuta está usando o {outro}. ': '{modelo} is not downloaded yet — listening is using {outro}. ',
    'O {modelo} ainda não foi baixado. ': '{modelo} is not downloaded yet. ',
    'Baixar ({tamanho})': 'Download ({tamanho})',
    '{modelo} pronto ✓ — a escuta já usa ele.': '{modelo} ready ✓ — listening already uses it.',
    'Treinado: {n} jeito(s) da sua pronúncia{sens}.': 'Trained: {n} way(s) you pronounce it{sens}.',
    ' · sensibilidade ajustada ao seu microfone': ' · sensitivity tuned to your microphone',
    'do seu jeito normal': 'the way you normally would',
    'um pouco mais baixo': 'a little quieter',
    'mais rápido': 'faster',
    'mais devagar': 'slower',
    'um pouco mais longe do microfone': 'a little farther from the microphone',
    'como se estivesse do outro lado da mesa': 'as if you were across the table',
    '{n} de {total} — diga "Ei GPT" {jeito}': '{n} of {total} — say "Hey GPT" {jeito}',
    'Não ouvi nada — fale um pouco mais alto.': "I didn't hear anything — speak a little louder.",
    'Conferindo…': 'Checking…',
    '✓ reconheceu: "{texto}"': '✓ recognized: "{texto}"',
    '✗ escreveu: "{texto}"': '✗ wrote: "{texto}"',
    'O modelo reconheceu {n} de {total} sozinho.': 'The model recognized {n} of {total} on its own.',
    'Aprendi {n} jeito(s) novo(s) da sua pronúncia: agora eles também chamam o AuGPT.': 'I learned {n} new way(s) you pronounce it: now they also wake AuGPT.',
    'Estas não viraram chamada, porque parecem começo de frase comum ou frase longa: {lista}.': 'These did not become wake phrases, because they look like a common sentence start or a long phrase: {lista}.',
    'Sensibilidade do microfone ajustada à sua voz.': 'Microphone sensitivity tuned to your voice.',
    'Dica: o Whisper small entende melhor o português — troque em "Modelo da escuta" e treine de novo.': 'Tip: Whisper small understands speech better — switch it in "Listening model" and train again.',
    'O treino falhou: {erro}': 'Training failed: {erro}',
    'Nada ainda — fale perto do microfone e clique em "Mostrar" de novo.': 'Nothing yet — speak near the microphone and click "Show" again.',
    'Nada ainda — ligue "Chamar com "Ei GPT"" acima.': 'Nothing yet — turn on "Wake with "Hey GPT"" above.',
    "Desligado, o texto falado fica na caixa para você revisar antes de enviar.": "When off, the spoken text stays in the box for you to review before sending.",
    "Ouvindo pelo {microfone}… {tempo}": "Listening through {microfone}… {tempo}",
    "microfone padrão": "default microphone",
    "Não ouvi nada pelo {microfone}. Escolha outro microfone em Ajustes → Voz e ditado (dá para testar lá).": "I didn't hear anything through {microfone}. Pick another microphone in Settings → Voice and dictation (you can test it there).",
    "Microfone": "Microphone",
    "Microfone do ditado": "Dictation microphone",
    "Automático usa o padrão do Windows e pula as entradas virtuais (Steam, \"What U Hear\", mixagem estéreo).": "Automatic uses the Windows default and skips virtual inputs (Steam, \"What U Hear\", stereo mix).",
    "Automático (agora: {nome})": "Automatic (now: {nome})",
    "(virtual)": "(virtual)",
    "Fale alguma coisa…": "Say something…",
    "Fale alguma coisa… ({nome})": "Say something… ({nome})",
    "Captando som ✓ — {nome}": "Picking up sound ✓ — {nome}",
    "Nenhum som em {nome}. Escolha outro microfone na lista e teste de novo.": "No sound on {nome}. Pick another microphone from the list and test again.",
    "Não consegui abrir o microfone ({erro}).": "I couldn't open the microphone ({erro}).",
    "Ver oferta": "See offer",
    "Preços nas lojas": "Store prices",
    "O preço de hoje de um produto em várias lojas, do menor para o maior, com foto e link — e aviso de preço suspeito.": "Today's price of a product in several stores, from lowest to highest, with photo and link — and a warning for suspicious prices.",
    "quanto está a rtx 5080?": "how much is the rtx 5080?",
    // Agenda (23/10)
    "Agenda": "Agenda",
    "Lembretes com aviso na hora, ideias e planos, e assuntos que o AuGPT acompanha para você. Também dá para pedir no chat:": "Reminders that notify you on time, ideas and plans, and topics AuGPT keeps an eye on for you. You can also ask in the chat:",
    "\"me lembra sexta às 15h de ligar pro banco\"": "\"remind me Friday at 3pm to call the bank\"",
    "\"me avise quando a RTX 60 for lançada\"": "\"let me know when the RTX 60 is released\"",
    "Lembrete": "Reminder",
    "Ideia ou plano": "Idea or plan",
    "Acompanhar assunto": "Keep an eye on a topic",
    "O que anotar?": "What should I note?",
    "O que lembrar?": "What should I remind you of?",
    "Qual ideia ou plano?": "What idea or plan?",
    "Qual assunto? (ex.: lançamento da RTX 60)": "Which topic? (e.g. RTX 60 release)",
    "Na hora": "On time",
    "10 min antes": "10 min before",
    "30 min antes": "30 min before",
    "1 hora antes": "1 hour before",
    "1 dia antes": "1 day before",
    "Dia": "Day",
    "Hora": "Time",
    "Aviso": "Notice",
    "Próximos": "Upcoming",
    "ver todos": "see all",
    "Acompanhando": "Keeping an eye on",
    "Ideias e planos": "Ideas and plans",
    "Feitos e passados": "Done and past",
    "Hoje": "Today",
    "Amanhã": "Tomorrow",
    "dia inteiro (aviso às 9h)": "all day (notice at 9 AM)",
    "aviso {n} antes": "notice {n} before",
    "1 dia": "1 day",
    "1 hora": "1 hour",
    "avisado": "notified",
    "Desmarcar": "Uncheck",
    "Marcar como feito": "Mark as done",
    "Remover \"{titulo}\" da agenda?": "Remove \"{titulo}\" from your agenda?",
    "Nada neste dia.": "Nothing on this day.",
    "Nenhum lembrete pela frente. Escreva acima ou peça no chat.": "No reminders coming up. Type above or ask in the chat.",
    "Aconteceu": "It happened",
    "não deu para conferir: {erro}": "could not check: {erro}",
    "conferido em {quando}": "checked on {quando}",
    "ainda não conferido (a primeira checagem sai em alguns minutos, com o agente parado)": "not checked yet (the first check runs in a few minutes, while the agent is idle)",
    "data confirmada: {data}": "confirmed date: {data}",
    "conferindo…": "checking…",
    "Conferir agora": "Check now",
    "Conferindo {titulo} em segundo plano…": "Checking {titulo} in the background…",
    "Retomar": "Resume",
    "Pausar": "Pause",
    "Nenhum assunto. Ex.: \"me avise quando a RTX 60 for lançada\".": "No topics. E.g. \"let me know when the RTX 60 is released\".",
    "Nenhuma ideia anotada.": "No ideas noted.",
    "Nada ainda.": "Nothing yet.",
    "{n} para hoje": "{n} for today",
    "Escolha o dia do lembrete (a hora é opcional).": "Pick the day of the reminder (the time is optional).",
    "Agenda e lembretes": "Agenda and reminders",
    "Lembretes com aviso na hora, ideias e planos, e assuntos que o AuGPT acompanha para você (lançamentos, estreias).": "Reminders that notify you on time, ideas and plans, and topics AuGPT keeps an eye on for you (releases, premieres).",
    "me lembra amanhã às 9h de pagar a conta": "remind me tomorrow at 9am to pay the bill",
    // cartões do "Dia a dia" (23/10)
    'Dia a dia': 'Everyday', 'Calendário e feriados': 'Calendar and holidays', 'Clima e previsão': 'Weather and forecast', 'Mapa e rotas': 'Map and routes',
    'A data de hoje, os feriados nacionais, quantos dias faltam e em que dia da semana cai, num calendário para navegar.': "Today's date, national holidays, how many days are left and what day of the week a date falls on, in a calendar you can browse.",
    'O tempo agora, as próximas horas e os 7 dias de qualquer cidade (Open-Meteo).': 'The weather now, the next hours and 7 days for any city (Open-Meteo).',
    'Mostra o lugar num globo e calcula a rota, a distância e o tempo de carro, a pé e de bicicleta (OpenStreetMap).': 'Shows the place on a globe and works out the route, distance and time by car, on foot and by bike (OpenStreetMap).',
    'quais feriados temos este mês?': 'which holidays are there this month?', 'vai chover amanhã em Campinas?': 'will it rain tomorrow in Campinas?', 'quanto tempo de Campinas até São Paulo?': 'how long from Campinas to São Paulo?',
    'Sites e arquivos': 'Sites and files', 'Navegar em sites': 'Browse sites', 'Abre sites no navegador do AuGPT, faz login, clica, preenche formulários e baixa arquivos.': 'Opens sites in the AuGPT browser, logs in, clicks, fills forms and downloads files.',
    'acesse https://www.kabum.com.br e procure monitores de 144 Hz': 'go to https://www.bestbuy.com and look for 144 Hz monitors',
    'Ler e criar arquivos': 'Read and create files', 'Lê e cria planilhas, documentos, PDFs e código na sua pasta de trabalho.': 'Reads and creates spreadsheets, documents, PDFs and code in your work folder.',
    'crie uma planilha para eu anotar meus gastos do mês': 'create a spreadsheet for my monthly expenses',
    // busca nos seus arquivos (31/10)
    // a tela inicial nova (1/11)
    'Efeitos de escrita': 'Writing effects', 'Como a resposta aparece no chat enquanto o modelo escreve. O texto nunca espera o efeito: ele anima o que acabou de chegar. Código, links, citações, tabelas, fotos, gráficos e cartões aparecem como sempre.': 'How the answer appears in the chat while the model writes. The text never waits for the effect: it animates what just arrived. Code, links, citations, tables, photos, charts and cards appear as always.', 'Efeito': 'Effect', 'Velocidade do efeito': 'Effect speed', 'Animar mesmo com os efeitos de animação do Windows desligados': 'Animate even with Windows animation effects off', 'Com eles desligados, o chat fica sem efeito, a não ser que você marque aqui.': 'With them off, the chat has no effect unless you check this.', 'Os efeitos de animação do Windows estão desligados: no chat, a resposta aparece sem efeito. A prévia também.': 'Windows animation effects are off: in the chat, the answer appears without an effect. So does the preview.', 'Ver de novo': 'Play again', 'Nenhum (o texto aparece como chega)': 'None (text appears as it arrives)',
    'Tema': 'Theme', 'Tema do AuGPT': 'AuGPT theme', '"Vidro líquido": fundo quente em degradê e painéis de vidro. O botão de sol e lua na barra troca entre Dia e Noite nos dois temas.': '"Liquid glass": a warm gradient background and glass panels. The sun and moon button in the bar switches between Day and Night in both themes.', 'Padrão (café)': 'Default (coffee)', 'Vidro líquido': 'Liquid glass', 'Animação do fundo de vidro': 'Glass background animation', 'As luzes que flutuam, a lente que segue o cursor e a ondulação ao clicar no fundo. Usa um pouco da placa de vídeo: para sozinha com a janela fora de foco e com o modelo trabalhando. "Seguir o Windows" deixa parada quando os efeitos de animação do Windows estão desligados; "Parado" desliga só a animação.': 'The floating lights, the lens that follows the cursor and the ripple when you click the background. Uses a little of the graphics card: it stops by itself when the window is out of focus and while the model is working. "Follow Windows" keeps it still when Windows animation effects are off; "Still" turns off only the animation.',
    'Fundo da tela inicial': 'Start screen background', 'As ondas douradas atrás da tela inicial. "Seguir o Windows" deixa paradas quando os efeitos de animação do Windows estão desligados. Elas nunca se mexem enquanto o modelo trabalha.': 'The golden waves behind the start screen. "Follow Windows" keeps them still when Windows animation effects are off. They never move while the model is working.', 'Seguir o Windows': 'Follow Windows', 'Animado': 'Animated', 'Parado': 'Still',
    'Mais': 'More', 'Menos': 'Less', 'Navegador do AuGPT': 'AuGPT browser', 'Ampliar': 'Enlarge', 'Minimizar': 'Minimize', 'Fechar o navegador': 'Close the browser', 'Pesquisar': 'Research', 'Com fontes e os números conferidos': 'With sources and checked numbers', 'Comprar e comparar': 'Shop and compare', 'O preço de hoje nas lojas': "Today's price in stores",
    'Seus arquivos': 'Your files', 'Contrato, boleto, áudio do WhatsApp': 'Contract, bill, WhatsApp audio', 'Resumo do dia, agenda, timers e clima': 'Daily summary, agenda, timers and weather',
    'quanto está a rtx 5080?': 'how much is the rtx 5080?', 'acha o contrato do aluguel': 'find the rental contract',
    'Contar no chat o que está fazendo': 'Tell me in the chat what it is doing', 'Enquanto pesquisa, o AuGPT escreve no chat o que vai fazer e o que achou em cada página ("Vou buscar reviews…", "O Clube do Hardware diz que…"), com os passos recolhidos logo ao lado. Com o modelo leve escolhido em Voz do AuGPT, as frases ficam mais naturais; sem ele, saem prontas.': 'While it researches, AuGPT writes in the chat what it is going to do and what it found on each page ("I\'ll look for reviews…", "Clube do Hardware says…"), with the steps collapsed right next to it. With the light model chosen in AuGPT voice, the sentences sound more natural; without it, they are ready-made.',
    'Busca nos seus arquivos': 'Search your files', 'Escolha as pastas e pergunte no chat: "acha o contrato do aluguel", "onde está o meu currículo?", "qual o valor da minha conta de luz de setembro?". O AuGPT lê os PDFs, Word, Excel, PowerPoint e textos dessas pastas aqui no PC — nada sai dele — e atualiza sozinho a cada 6 horas, pausando durante jogos.': 'Choose the folders and ask in the chat: "find the rental contract", "where is my resume?", "how much was my September power bill?". AuGPT reads the PDFs, Word, Excel, PowerPoint and text files in those folders here on your PC — nothing leaves it — and updates by itself every 6 hours, pausing during games.',
    'Ler o texto de fotos e prints': 'Read the text in photos and screenshots', 'Pelo leitor de texto em imagens (Tesseract). Mais lento.': 'With the image text reader (Tesseract). Slower.', 'Adicionar pasta': 'Add folder', 'Atualizar agora': 'Update now', 'Apagar o índice': 'Delete the index',
    'ainda não leu': 'not read yet', 'atualizado agora': 'updated just now', 'atualizado há {n} min': 'updated {n} min ago', 'atualizado há {n} h': 'updated {n} h ago', 'Nenhuma pasta ainda — a busca está desligada.': 'No folders yet — search is off.', 'Tirar esta pasta da busca': 'Remove this folder from search',
    'Instale o Tesseract em Componentes para ligar.': 'Install Tesseract in Components to turn this on.', '{n} arquivos lidos': '{n} files read', 'Apagar o índice e tirar todas as pastas da busca? Os seus arquivos não são apagados.': 'Delete the index and remove all folders from search? Your files are not deleted.',
    'não deu certo': 'it did not work', 'pausado — um jogo ou o agente está usando o PC ({f} de {t})': 'paused — a game or the agent is using the PC ({f} of {t})', 'lendo {f} de {t}…': 'reading {f} of {t}…',
    'Escolha uma pasta sua (Documentos, Downloads…), não o disco inteiro nem a pasta do Windows.': 'Choose one of your folders (Documents, Downloads…), not the whole drive or the Windows folder.',
    'Onde está aquilo?': 'Where is that file?', 'Acha documentos nas pastas que você escolher — contrato, conta, currículo, passagem — e responde o que está neles ("qual o valor da minha conta de luz?"). Tudo no seu PC.': 'Finds documents in the folders you choose — contract, bill, resume, ticket — and answers what is in them ("how much was my power bill?"). All on your PC.', 'Escolha as pastas em Ajustes → Memória → Busca nos seus arquivos e pergunte no chat.': 'Choose the folders in Settings → Memory → Search your files and ask in the chat.',
    'Controlar o PC pela voz': 'Control the PC by voice', 'Volume, mudo, abrir programas do menu Iniciar, desligar ou reiniciar com hora marcada ("cancela o desligamento" desfaz) e bloquear a tela.': 'Volume, mute, open Start menu programs, shut down or restart at a set time ("cancel the shutdown" undoes it) and lock the screen.', 'desliga o PC daqui a 1 hora': 'shut down the PC in 1 hour',
    'Contas e boletos': 'Bills and boletos', 'Lê o PDF do boleto (valor, vencimento, quem cobra e a linha digitável conferida) e lembra na véspera. "Quais contas eu tenho?" soma as que faltam pagar — tudo no seu PC.': 'Reads the boleto PDF (amount, due date, who charges and the checked typeable line) and reminds you the day before. "Which bills do I have?" adds up what is left to pay — all on your PC.',
    'Anexe o PDF do boleto pelo + e pergunte "o que é isso?" ou "anota esse boleto".': 'Attach the boleto PDF with the + and ask "what is this?" or "save this bill".',
    'Timers e alarmes': 'Timers and alarms', 'Pela voz ou pelo chat: a contagem regressiva num cartão, o bipe e o aviso do Windows no fim. "Cancela o timer" para.': 'By voice or chat: a countdown card, a beep and a Windows notification at the end. "Cancel the timer" stops it.', 'timer de 10 minutos pro miojo': 'timer for 10 minutes for the noodles',
    'Transcrever áudio': 'Transcribe audio', 'Mensagem de voz do WhatsApp, gravação ou podcast: o texto do áudio e um resumo, pelo Whisper no seu PC — o áudio não sai daqui.': 'A WhatsApp voice message, a recording or a podcast: the text of the audio and a summary, by Whisper on your PC — the audio never leaves it.',
    'Anexe o áudio pelo + da caixa de mensagem (opus, mp3, m4a, wav) e envie; se quiser, escreva uma pergunta sobre ele.': 'Attach the audio with the + in the message box (opus, mp3, m4a, wav) and send; you can also type a question about it.',
    'transcrevendo…': 'transcribing…', 'para transcrever áudio, instale o Ditado por voz em Ajustes → Componentes': 'to transcribe audio, install Voice dictation in Settings → Components', 'não consegui transcrever o áudio': "couldn't transcribe the audio",
    'O que diz este áudio?': 'What does this audio say?', 'Resuma este áudio.': 'Summarize this audio.',
    'Resumo do dia': 'Daily summary', 'Diga "bom dia" ao abrir uma conversa: a data e o próximo feriado, o tempo da sua cidade, a agenda de hoje e as manchetes.': 'Say "good morning" when you start a chat: the date and next holiday, your city\'s weather, today\'s agenda and the headlines.', 'bom dia, Jarvis': 'good morning, Jarvis',
    'Baixar vídeos e músicas': 'Download videos and music', 'Vídeo até 1080p ou só o áudio em MP3, com link ou pelo nome, na pasta Downloads\\AuGPT.': 'Video up to 1080p or just the audio as MP3, from a link or by name, into the Downloads\\AuGPT folder.', 'baixa a música Bohemian Rhapsody em MP3': 'download the song Bohemian Rhapsody as MP3',
    'Tocar música': 'Play music', 'Acha a música no seu PC e toca no reprodutor do Windows; "pausa a música" e "próxima música" controlam.': 'Finds the song on your PC and plays it in the Windows player; "pause the music" and "next song" control it.', 'toca uma música do Queen': 'play a song by Queen',
    'Memória sobre você': 'Memory about you', 'Guarda o que você pedir (nome, cidade, como prefere as respostas) e usa em todas as conversas. "Esqueça que…" apaga.': 'Keeps what you ask (name, city, how you like your answers) and uses it in every chat. "Forget that…" deletes it.',
    'lembre que eu prefiro respostas curtas e diretas': 'remember that I prefer short, direct answers',

    /* ---------- Skills e ferramentas ---------- */
    'Sugestões': 'Suggestions', 'Instruções de método que entram no prompt quando o pedido combina com os gatilhos. Cada skill é uma pasta com um': 'Method instructions that go into the prompt when a request matches the triggers. Each skill is a folder with a',
    'dentro.': 'inside.', 'As skills valem só nas': 'Skills only apply to', 'tarefas': 'tasks',
    '(arquivo, pasta, site, comando). As perguntas pesquisadas na web passam pelo núcleo de pesquisa, que não usa skills.': '(file, folder, site, command). Questions researched on the web go through the research core, which does not use skills.',
    'Nova skill': 'New skill', 'Abrir pasta': 'Open folder', 'Recarregar': 'Reload', 'Testar quais skills seriam ativadas': 'Test which skills would be activated',
    'Quando o mesmo tipo de pedido se repete sem nenhuma skill cobrindo, o agente rascunha uma skill nova e testa nela mesmo, sozinho, numa execução isolada — antes de qualquer coisa chegar até você. Nada aqui entra em uso enquanto você não aprovar, mesmo o que já passou no autoteste.': 'When the same kind of request keeps coming with no skill covering it, the agent drafts a new skill and tests it on its own, in an isolated run, before anything reaches you. Nothing here is used until you approve it, even what already passed the self-test.',
    'O que o agente sabe executar. Um arquivo': 'What the agent can run. A', 'na pasta de ferramentas vira uma ferramenta nova, sem mexer no código do app.': 'file in the tools folder becomes a new tool, without touching the app code.',
    'Servidores MCP': 'MCP servers',
    'Um servidor MCP entrega várias ferramentas prontas — sistema de arquivos, Git, banco de dados, APIs. As ferramentas dele entram no catálogo como qualquer outra, sempre com': 'An MCP server provides several ready tools: file system, Git, databases, APIs. Its tools join the catalog like any other, always with',
    'risco alto': 'high risk', ': é um processo externo rodando com os seus privilégios.': ': it is an external process running with your privileges.',
    'Testar': 'Test', 'Adicionar': 'Add', 'Reconectar todos': 'Reconnect all',
    'nome (ex.: arquivos)': 'name (e.g. files)', 'comando (ex.: npx)': 'command (e.g. npx)', 'argumentos separados por espaço': 'arguments separated by spaces',
    'lê apenas': 'read-only', 'executa ou apaga': 'runs or deletes', 'essencial': 'essential', 'não pode ser desativada': 'cannot be disabled', 'mostrar arquivo': 'show file',
    'Nenhum servidor configurado.': 'No server configured.', 'informe ao menos nome e comando': 'enter at least a name and a command',
    'sempre ativa': 'always on', 'com rotina': 'with routine', 'formato padrão': 'standard format', 'sem gatilhos': 'no triggers', 'sem descrição': 'no description',
    'passou no autoteste': 'passed the self-test', 'não passou no autoteste': 'failed the self-test',
    'Nenhuma sugestão no momento. Quando o mesmo tipo de pedido se repetir sem nenhuma skill cobrindo, uma proposta testada aparece aqui.': 'No suggestions right now. When the same kind of request repeats with no skill covering it, a tested proposal shows up here.',
    'Nenhuma skill encontrada. Clique em "Nova skill" para criar a primeira.': 'No skills found. Click "New skill" to create the first one.',
    'decisão': 'decision', 'redação': 'writing', 'Nome da nova skill:': 'Name of the new skill:', 'sem pré-visualização pra este formato': 'no preview for this format',

    /* ---------- lateral: conversas ---------- */
    'Nada encontrado.': 'Nothing found.', 'Nenhuma conversa ainda.': 'No chats yet.', 'Conversa compactada.': 'Chat compacted.',
    'Nada novo pra compactar — já está tudo dentro da janela recente.': 'Nothing new to compact: everything is already in the recent window.', 'Novo título:': 'New title:',
    'Mostrar painel (Ctrl+B)': 'Show panel (Ctrl+B)', 'assistente': 'assistant',
    'Ainda não há um modelo de IA pronto pra usar. Siga os passos de "Antes de começar" na tela inicial do Agente (botão Nova conversa) — o AuGPT mostra o que falta e baixa o modelo pra você.': 'There is no AI model ready to use yet. Follow the "Before you start" steps on the Agent home screen (New chat button): AuGPT shows what is missing and downloads the model for you.',
    'Ainda não há um modelo de IA pronto. Abra a aba Agente: a tela inicial mostra o que falta e baixa o modelo pra você.': 'There is no AI model ready yet. Open the Agent tab: the home screen shows what is missing and downloads the model for you.',

    /* ---------- Execuções (aba) ---------- */
    'Cada pergunta ou tarefa vira um registro: quanto pesquisou, quais sites leu e quanto demorou. Exporte as filtradas para mandar como retorno.': 'Every question or task becomes a record: how much it searched, which sites it read and how long it took. Export the filtered ones to send as feedback.',
    'Visualizar execuções ↗': 'View runs ↗', 'Exportar as filtradas': 'Export filtered', 'Limpar': 'Clear', 'Últimos 7 dias ·': 'Last 7 days ·',
    'últimos 7 dias': 'last 7 days', 'últimos 30 dias': 'last 30 days', 'todo o período': 'all time', 'todos os tipos': 'all types', 'perguntas': 'questions', 'produtos': 'products',
    'qualquer resultado': 'any result', 'concluído': 'done', 'bateu o limite': 'hit the limit', 'interrompido': 'stopped', 'erro': 'error', 'todos os modelos': 'all models',
    'tudo': 'all', 'uso real': 'real use', 'bancada': 'test bench', 'Comparativo por modelo': 'Comparison by model', 'Período': 'Period', 'Tipo': 'Type', 'Resultado': 'Result', 'Modelo': 'Model',
    'Nenhuma execução com este modelo nos últimos 7 dias.': 'No runs with this model in the last 7 days.', 'execuções': 'runs', 'concluídas': 'completed',
    'tempo típico (mediana)': 'typical time (median)', 'buscas por execução': 'searches per run', 'páginas lidas por execução': 'pages read per run', 'nota média': 'average rating',
    'Nenhuma execução registrada ainda.': 'No runs recorded yet.', 'conclusão': 'completion', 'nota': 'rating', 'incidentes': 'incidents', 'tempo': 'time',
    'Nenhuma execução ainda. Peça algo ao agente e ela aparece aqui.': 'No runs yet. Ask the agent something and it shows up here.',
    'pergunta': 'question', 'produto': 'product', 'tarefa': 'task', 'buscas': 'searches', 'páginas lidas': 'pages read', 'ferramentas': 'tools', 'erros': 'errors',
    'avalie a qualidade': 'rate the quality', '(sem pedido)': '(no request)', 'ver relatório': 'view report',
    'relatório': 'report',

    /* ---------- janela "Visualizar execuções" ---------- */
    'Buscar por pedido, modelo ou caso…': 'Search by request, model or case…', 'Tendência': 'Trend', 'tokens': 'tokens',
    'Escolha uma execução': 'Pick a run',
    'À esquerda, cada pergunta ou tarefa. Aqui aparece o que o agente fez: onde o tempo foi, o que buscou, o que leu e o que respondeu.': 'On the left, each question or task. Here you see what the agent did: where the time went, what it searched, what it read and what it answered.',
    'tempo total': 'total time', 'chamadas ao modelo': 'model calls', 'Onde o tempo foi': 'Where the time went', 'por etapa do raciocínio': 'by reasoning step',
    'Sem chamadas ao modelo registradas.': 'No model calls recorded.', 'O que buscou e leu': 'What it searched and read', 'Resposta': 'Answer',
    'Ver a resposta inteira': 'See the whole answer', 'Recolher': 'Collapse', 'Raciocínio': 'Reasoning', 'IAs auxiliares': 'Helper AIs', 'Onde cada modelo estava no fim': 'Where each model was at the end',
    'não carregado': 'not loaded', 'Não foi possível abrir esta execução.': 'Could not open this run.', 'Nenhuma execução encontrada.': 'No runs found.',
    'mediana': 'median', 'média': 'average', 'máximo': 'maximum', 'as mais demoradas': 'the slowest', 'as que mais gastaram': 'the most expensive',
    'Nenhuma execução na lista atual.': 'No runs in the current list.', 'Sem dados suficientes ainda.': 'Not enough data yet.', 'Erro': 'Error',
    'entender o pedido': 'understand the request', 'escrever a resposta': 'write the answer', 'destilação': 'distillation', 'crítica do copiloto': 'copilot critique',
    'planejamento': 'planning', 'verificação de ambiguidade': 'ambiguity check', 'interpretação do pedido': 'request interpretation', 'reflexão sobre domínio': 'domain reflection',
    'proposta de skill': 'skill proposal', 'autoteste de skill': 'skill self-test', 'rotina': 'routine',

    /* ---------- Ajustes: abas e Geral ---------- */
    'Geral': 'General', 'Modelos': 'Models', 'Pesquisa na web': 'Web research', 'Memória': 'Memory', 'Tarefas': 'Tasks', 'arquivo, site, comando': 'file, site, command',
    'Componentes': 'Components', 'Avançado': 'Advanced', 'Salvo ✓': 'Saved ✓',
    'O que muda o jeito do AuGPT responder no dia a dia. Tudo é gravado no seu computador assim que você muda.': 'What changes how AuGPT answers day to day. Everything is saved on your computer as soon as you change it.',
    'Respostas': 'Answers', 'Os mesmos seletores do topo da tela — mudar aqui ou lá dá no mesmo.': 'The same selectors as the top of the screen: changing here or there is the same.',
    'Modelo principal': 'Main model', 'Tipo de resposta': 'Answer type', 'Mostrar imagens nas respostas': 'Show images in answers',
    'Foto de cada produto nos cartões de uma recomendação e uma imagem de referência de pessoas, lugares e objetos. As imagens são baixadas pelo app e guardadas na pasta de dados dele.': 'A photo of each product in recommendation cards and a reference image of people, places and objects. Images are downloaded by the app and kept in its data folder.',
    'Revisar as imagens criadas': 'Review created images',
    'Depois de criar uma imagem, o modelo olha o resultado e, se faltar algo do pedido, corrige o prompt e gera de novo — no máximo 2 vezes. Cada revisão soma uns 15 segundos.': 'After creating an image, the model looks at the result and, if something from the request is missing, fixes the prompt and generates again, at most twice. Each review adds about 15 seconds.',
    'Abertura': 'Startup', 'A caixa pequena que cresce até virar a janela do app. Dura uns 6 segundos; um clique ou Esc pula. Vale na próxima vez que o AuGPT abrir.': 'The small box that grows into the app window. It lasts about 6 seconds; a click or Esc skips it. Applies the next time AuGPT opens.',
    'Animação ao abrir o AuGPT': 'Animation when AuGPT opens', 'Som da abertura': 'Startup sound',
    'Voz e ditado': 'Voice and dictation', 'Aparência': 'Appearance', 'Celular e atalhos': 'Phone and shortcuts', 'Ditado': 'Dictation', 'Chamar pela voz': 'Call by voice', 'Abertura e tela inicial': 'Startup and home screen', 'Chat': 'Chat', 'Atalhos': 'Shortcuts',
    'Falar com o AuGPT pelo microfone e ouvir as respostas. Tudo roda no seu computador.': 'Talk to AuGPT through the microphone and hear the answers. Everything runs on your computer.',
    'Como o AuGPT abre e o que aparece na tela enquanto ele trabalha.': 'How AuGPT opens and what shows on screen while it works.',
    'Usar o AuGPT pelo celular da sua casa e o atalho para perguntar sobre a tela.': 'Use AuGPT from your phone at home, and the shortcut to ask about the screen.',
    'Pasta de trabalho': 'Work folder', 'O agente só lê e escreve aqui dentro. Arquivos anexados são copiados para cá.': 'The agent only reads and writes inside here. Attached files are copied here.',
    'Trocar pasta': 'Change folder', 'Abrir no explorador': 'Open in Explorer', 'Nenhum arquivo ainda.': 'No files yet.',
    'Situação': 'Status', 'Ollama': 'Ollama', 'Busca embutida': 'Built-in search', 'YouTube (yt-dlp)': 'YouTube (yt-dlp)', 'Texto de imagens (OCR)': 'Text in images (OCR)',
    'Tela': 'Screen', 'Mostrar detalhes técnicos da execução': 'Show technical run details',
    'Cartões como "JSON inválido", "fora do protocolo" e "contexto compactado" mostram como o agente se recuperou de um tropeço. Úteis pra depurar; pra uso normal, ficam escondidos.': 'Cards like "invalid JSON", "off protocol" and "context compacted" show how the agent recovered from a stumble. Useful for debugging; hidden in normal use.',
    'Verificar o computador (boas-vindas)': 'Check the computer (welcome)',
    'não instalada (usa as reservas)': 'not installed (uses fallbacks)', 'instalada, parada': 'installed, stopped', 'ligada': 'running', 'desligado': 'off', 'não instalado': 'not installed',
    'instalado': 'installed', 'a placa não comporta': 'the card can\'t handle it', 'em dia ✓': 'up to date ✓', 'atualização disponível': 'update available', '—': '—',

    /* ---------- Ajustes: Modelos ---------- */
    'Os modelos de IA instalados no Ollama e os recomendados para este computador.': 'The AI models installed in Ollama and the ones recommended for this computer.',
    'Instalados': 'Installed', 'Baixar modelo': 'Download a model', 'Recomendados para este computador': 'Recommended for this computer',
    'Os nomes são os do catálogo do Ollama (ollama.com/library). Baixar de novo um modelo já instalado traz a versão mais nova dele.': 'Names are the ones in the Ollama catalog (ollama.com/library). Downloading an installed model again brings its newest version.',
    'ex.: qwen3.5:9b': 'e.g. qwen3.5:9b', 'principal': 'main', 'embedding': 'embedding', 'Instalar': 'Install',
    'O Ollama está desligado — ligue-o para ver os modelos.': 'Ollama is off: start it to see the models.', 'Nenhum modelo instalado.': 'No models installed.',
    'nenhum modelo baixado': 'no models downloaded', 'consultando o Ollama…': 'asking Ollama…',

    /* ---------- Ajustes: Pesquisa na web ---------- */
    'De onde vêm as buscas, quais fóruns contam como opinião de quem usa e em quais sites confiar.': 'Where searches come from, which forums count as user opinion and which sites to trust.',
    'Buscadores': 'Search engines',
    'A busca tenta vários provedores em cadeia até um responder (busca embutida ou SearXNG → Ollama → Jina → DuckDuckGo → Marginalia → Wikipédia). Um buscador que acabou de falhar fica de fora por alguns minutos. A busca embutida se instala na aba Componentes. O Ollama e a Jina exigem chave própria; sem ela, ficam de fora. A chave pública da Marginalia costuma esgotar — pegue a sua de graça em marginalia-search.com/api.': 'Search tries several providers in a chain until one answers (built-in search or SearXNG → Ollama → Jina → DuckDuckGo → Marginalia → Wikipedia). A provider that just failed is skipped for a few minutes. The built-in search is installed in the Components tab. Ollama and Jina need your own key; without it they are skipped. the public Marginalia key often runs out — get your own for free at marginalia-search.com/api.',
    'SearXNG próprio (opcional)': 'Your own SearXNG (optional)', 'Chave da Marginalia (opcional)': 'Marginalia key (optional)', 'Chave da Jina AI (opcional)': 'Jina AI key (optional)', 'Chave do Ollama — busca na web (opcional)': 'Ollama key — web search (optional)', 'crie em ollama.com → Settings → Keys': 'create it at ollama.com → Settings → Keys',
    'Fontes da comunidade': 'Community sources',
    'Fóruns e comunidades onde o agente procura opinião de quem usa, um endereço por linha. Vazio usa a lista padrão (Reddit, Clube do Hardware, Fórum Adrenaline e Head-Fi).': 'Forums and communities where the agent looks for user opinions, one address per line. Empty uses the default list (Reddit, Clube do Hardware, Fórum Adrenaline and Head-Fi).',
    'Mostrar onde comprar': 'Show where to buy',
    'Só o SearXNG': 'SearXNG only',
    'Busca apenas no SearXNG (o embutido ou o seu) e deixa de fora os de reserva: Ollama, Jina, DuckDuckGo, Marginalia e Wikipédia. Mais rápido quando o SearXNG está no ar; se ele cair, a pesquisa fica sem resultados até ele voltar.': 'Searches only SearXNG (the built-in one or yours) and leaves out the fallbacks: Ollama, Jina, DuckDuckGo, Marginalia and Wikipedia. Faster while SearXNG is up; if it goes down, research gets no results until it comes back.',
    'Nos pedidos de produto, cada cartão ganha o preço de hoje no KaBuM e nos comparadores Zoom e Buscapé (que cobrem várias lojas), com link. O preço vem da página da loja, não do modelo. Lojas que bloqueiam leitura automática ou não publicam os preços em dados (Magalu, Terabyte, Pichau, eBay) aparecem só pelos comparadores.': 'For product requests, each card gets today\'s price at KaBuM and the Zoom and Buscapé price comparators (which cover several stores), with a link. The price comes from the store page, not from the model. Stores that block automated reading or don\'t publish prices as data (Magalu, Terabyte, Pichau, eBay) only appear through the comparators.',
    'Resumir as páginas das tarefas com o modelo': 'Summarize task pages with the model',
    // a voz do AuGPT (27/10)
    '■ Parar a voz': '■ Stop the voice', 'Instalada ✓': 'Installed ✓', 'Não instalada — baixa uma vez cerca de {mb} MB.': 'Not installed — downloads about {mb} MB once.',
    'A instalação falhou: {erro}': 'The installation failed: {erro}', 'Voz do AuGPT': 'AuGPT voice', 'Baixar a voz': 'Download the voice', 'Testar': 'Test',
    'Falar os avisos': 'Speak the notifications', 'Horário de silêncio': 'Quiet hours', 'até': 'to',
    'Lembretes, tarefas em segundo plano prontas e novidades dos assuntos acompanhados também são ditos em voz alta. Ele não fala em tela cheia (jogo, filme, apresentação), no "não incomodar" do Windows nem quando outro programa está com o microfone aberto (uma chamada).': 'Reminders, finished background tasks and news on the subjects you follow are also spoken aloud. It stays quiet in full screen (game, movie, presentation), in Windows "do not disturb" and when another program has the microphone open (a call).',
    'Nesse horário os avisos ficam só escritos. Deixe vazio para não ter.': 'During these hours notifications are only written. Leave empty for none.',
    'Conversar enquanto ele trabalha': 'Chat while it works', 'Nenhum (só o modelo principal)': 'None (main model only)', 'Pensando…': 'Thinking…', 'Coloquei na fila: {texto}': 'Queued: {texto}',
    'Um modelo leve, só no processador, conversa com você pela voz enquanto o modelo principal pesquisa: conta como está indo, bate papo e põe na fila o que precisar de pesquisa. Recomendado: qwen3.5:4b (ocupa uns 3 GB de memória).': 'A light model, on the processor only, talks with you by voice while the main model researches: it tells you how it is going, chats and queues what needs research. Recommended: qwen3.5:4b (uses about 3 GB of memory).',
    'Narrar a pesquisa': 'Narrate the research',
    'Num pedido que vai ser falado, ele conta o que está fazendo enquanto pesquisa: as buscas, o que achou em cada página ("Achei…", "Esse outro…") e "ainda analisando". Com o modelo leve escolhido abaixo, as frases ficam mais naturais.': 'On a request that will be spoken, it tells you what it is doing while it researches: the searches, what it found on each page and "still analyzing". With the light model chosen below, the sentences sound more natural.',
    'Mostrar as fontes no meio do texto': 'Show the sources inside the text',
    'Uma etiqueta com o nome do site depois de cada frase que veio de uma fonte. Desligado, o texto corre sem interrupção e as fontes ficam todas no fim da resposta, em "Fontes".': 'A tag with the site name after each sentence that came from a source. Off, the text flows without interruption and all sources stay at the end of the answer, under "Sources".',
    'Mostrar todos os ajustes': 'Show all settings',
    'Desligado, o AuGPT mostra só o essencial: estes ajustes, os modos Automático e Conversar e o menu enxuto. Ligado, aparecem as opções avançadas (pesquisa, memória, tarefas, componentes) e todos os modos de pesquisa.': 'Off, AuGPT shows only the essentials: these settings, the Automatic and Chat modes and a lean menu. On, the advanced options (research, memory, tasks, components) and every research mode appear.',
    'Falar com o AuGPT': 'Talk to AuGPT', 'Instalar a voz': 'Install the voice', 'Voz instalada e escuta ligada.': 'Voice installed and listening on.',
    'reconhecimento de fala…': 'speech recognition…', 'a escuta do nome…': 'name listening…', 'a voz do AuGPT…': 'AuGPT voice…',
    'Pronto — diga "{nome}, vai chover amanhã?" e ele responde em voz alta. Para ele reconhecer melhor a sua voz, faça o treino em Ajustes → "Treinar minha voz".': 'Ready — say "{nome}, will it rain tomorrow?" and it answers out loud. For it to recognize your voice better, do the training in Settings → "Train my voice".',
    'Opcional: converse falando, como com um assistente de filme — "{nome}, vai chover amanhã?" — e ouça a resposta numa voz natural. Tudo roda no seu computador. Baixa o reconhecimento de fala e a voz ({tamanho}).': 'Optional: talk out loud, like with a movie assistant — "{nome}, will it rain tomorrow?" — and hear the answer in a natural voice. Everything runs on your computer. Downloads speech recognition and the voice ({tamanho}).',
    'Entendi. Vou pesquisar isso na internet…': 'Got it. Searching the web for this…', 'Pesquisando: {q}': 'Searching: {q}', 'Falta escolher a IA — veja em Ajustes': 'Pick an AI first — see Settings', 'IA no seu computador': 'AI on your computer', 'só conversa': 'chat only', 'pesquisa quando precisa': 'researches when needed', 'A IA está desligada — clique para ver': 'The AI is off — click to see', 'Pesquisando na internet…': 'Searching the web…', 'Vendo o que a comunidade diz…': 'Checking what the community says…', 'Lendo uma página…': 'Reading a page…', 'Pesquisando e lendo…': 'Searching and reading…', 'Abrindo a página…': 'Opening the page…', 'Abrindo o site…': 'Opening the site…', 'Clicando na página…': 'Clicking on the page…', 'Preenchendo na página…': 'Filling in the page…', 'Procurando vídeos…': 'Looking for videos…', 'Vendo o vídeo…': 'Watching the video…', 'Olhando a sua tela…': 'Looking at your screen…', 'Juntando o que achei…': 'Putting together what I found…', 'Trabalhando nisso…': 'Working on it…', 'Escrevendo a resposta com o que achei em {n} fontes…': 'Writing the answer from what I found in {n} sources…', 'Escrevendo a resposta…': 'Writing the answer…', 'Lendo {site}: {titulo}': 'Reading {site}: {titulo}', 'Lendo {site}…': 'Reading {site}…',
    // ffmpeg em Ajustes → Componentes (30/10)
    'Vídeo e áudio (ffmpeg)': 'Video and audio (ffmpeg)',
    'Usado para baixar vídeos e músicas: junta o vídeo e o áudio em alta qualidade (1080p) e converte para MP3. Vem do próprio projeto do yt-dlp; cada atualização tem o SHA-256 conferido, e a versão de antes fica guardada.': 'Used to download videos and music: it joins video and audio in high quality (1080p) and converts to MP3. It comes from the yt-dlp project itself; every update has its SHA-256 verified, and the previous version is kept.',
    'Instalar o ffmpeg (87 MB)': 'Install ffmpeg (87 MB)', 'Atualizar o ffmpeg': 'Update ffmpeg', 'não disponível neste sistema': 'not available on this system',
    'pronto ✓ — os downloads saem em 1080p e em MP3': 'done ✓ — downloads now come out in 1080p and MP3', 'Voltar o ffmpeg para a versão anterior?': 'Roll ffmpeg back to the previous version?',
    'Continuar a conversa': 'Keep the conversation going', 'Pode responder…': 'Go ahead…',
    'Depois de falar a resposta de um pedido pela voz, ele fica uns segundos ouvindo a sua réplica, sem precisar chamar o nome de novo ("e amanhã?", "sim"). Se você não falar nada, volta a esperar o nome.': 'After speaking the answer to a voice request, it listens for your reply for a few seconds, without you saying the name again ("and tomorrow?", "yes"). If you say nothing, it goes back to waiting for the name.',
    'Quando falar': 'When to speak', 'Quando eu chamar pela voz': 'When I call by voice', 'Sempre': 'Always', 'Nunca': 'Never', 'Voz': 'Voice', 'Velocidade': 'Speed',
    'Ele lê a resposta em voz alta, estilo Jarvis — o Kokoro, no processador (não usa a placa de vídeo). Fala um resumo: as primeiras frases, sem tabelas nem links. Para parar: "Ei Jarvis, para", Esc ou o botão que aparece.': 'It reads the answer aloud, Jarvis style — Kokoro, on the processor (it does not use the graphics card). It speaks a summary: the first sentences, without tables or links. To stop: "Hey Jarvis, stop", Esc or the button that shows up. (Portuguese only for now.)',
    'Alex — masculina, brasileira': 'Alex — male, Brazilian', 'Dora — feminina, brasileira': 'Dora — female, Brazilian', 'Santa — masculina, brasileira (mais grave)': 'Santa — male, Brazilian (deeper)', 'George — sotaque britânico ("Jarvis")': 'George — British accent ("Jarvis")',
    'Conferir as afirmações com as fontes': 'Check the claims against the sources',
    'Depois de escrever uma resposta de pesquisa, o modelo procura afirmações que as fontes contradizem ou que nenhuma delas sustenta (uma característica, uma versão, um número, uma data) e corrige só aquele trecho. Ligado por padrão; custa uns 5 a 10 s a mais.': 'After writing a research answer, the model looks for claims the sources contradict or that none of them supports (a feature, a version, a number, a date) and fixes just that passage. On by default; costs about 5 to 10 s more.',
    'Desligado: nas tarefas, cada página lida vira os trechos mais ligados ao pedido, sem o modelo (bem mais rápido). Ligado: o modelo resume cada página (~7 s por página). A pesquisa de produtos sempre usa o modelo.': 'Off: in tasks, each page read becomes the passages most related to the request, without the model (much faster). On: the model summarizes each page (~7 s per page). Product research always uses the model.',
    'Leitura das páginas': 'Reading pages','Renderizar páginas com JavaScript': 'Render pages with JavaScript', 'Usar leitor externo (r.jina.ai)': 'Use the external reader (r.jina.ai)',
    'Quando uma página não abre direto, o endereço dela é enviado ao serviço r.jina.ai pra leitura. Desligado por padrão.': 'When a page doesn\'t open directly, its address is sent to the r.jina.ai service to be read. Off by default.',
    'Permitir endereços da rede local': 'Allow local network addresses',
    'Por segurança, o agente não abre endereços do seu computador nem da sua rede (localhost, 192.168.x.x, o roteador). Ligue só se quiser que ele leia, por exemplo, um servidor de desenvolvimento local.': 'For safety, the agent doesn\'t open addresses on your computer or your network (localhost, 192.168.x.x, the router). Turn it on only if you want it to read, for example, a local development server.',
    'Domínios e credibilidade': 'Domains and credibility',
    'Bases públicas usadas para ordenar as fontes: portais com histórico de conteúdo fabricado descem na fila, órgãos oficiais sobem. Nada é bloqueado em silêncio — fonte marcada continua legível, com o aviso junto.': 'Public lists used to rank sources: sites with a history of fabricated content go down, official bodies go up. Nothing is silently blocked: a flagged source stays readable, with the warning attached.',
    'Consultar um domínio': 'Look up a domain', 'ex.: g1.globo.com': 'e.g. bbc.co.uk', 'Suas marcações': 'Your flags',
    'O seu julgamento vence a base pública: você conhece os sites do seu assunto melhor que uma lista genérica.': 'Your judgment beats the public list: you know the sites in your field better than a generic list.',
    'domínio (ex.: portalx.com.br)': 'domain (e.g. example.com)', 'confiável — sobe na fila': 'reliable: moves up', 'apuração fraca — desce um pouco': 'weak fact-checking: moves down a little',
    'não confiável — desce muito': 'unreliable: moves down a lot', 'sátira — não é notícia real': 'satire: not real news', 'motivo (aparece no material)': 'reason (shown with the source)',
    'confiável': 'reliable', 'apuração fraca': 'weak fact-checking', 'não confiável': 'unreliable', 'sátira': 'satire', 'Remover': 'Remove', 'imagem': 'image', 'documento': 'document', 'apresentação': 'presentation', 'áudio': 'audio', 'vídeo': 'video', 'compactado': 'archive', 'código': 'code', 'texto': 'text', 'arquivo': 'file', 'na pasta de trabalho': 'in the work folder',
    'peso maior é lido primeiro; negativo desce para o fim da fila': 'higher weight is read first; negative goes to the end of the queue', 'bloqueio judicial no Brasil': 'court block in Brazil',

    /* ---------- Ajustes: Memória ---------- */
    'O que o agente guarda entre as conversas — e o botão para esquecer.': 'What the agent keeps between chats, and the button to forget it.',
    'Só nas tarefas': 'Tasks only', '(pedidos com arquivo, pasta, site ou comando). Fatos e resultados guardados entre os passos e entre execuções, aprendidos em paralelo enquanto o agente trabalha.': '(requests with files, folders, sites or commands). Facts and results kept between steps and between runs, learned in parallel while the agent works.',
    'Esquecer tudo': 'Forget everything', 'Memória central': 'Core memory', 'O que o agente sabe sobre': 'What the agent knows about',
    '— nome, preferências gerais — e que vale em qualquer pasta de trabalho. Para guardar, diga no chat, por exemplo, "lembre que eu prefiro respostas curtas" ou "meu nome é Ana"; para tirar, "esqueça que…". Vale em toda resposta.': '(name, general preferences) and that applies in any work folder. To save something, say in the chat, for example, "remember that I prefer short answers" or "my name is Ana"; to remove it, "forget that…". Applies to every answer.',
    'Instrução por assunto': 'Instruction per subject', 'Adicionar': 'Add', 'Assunto (ex.: compras)': 'Subject (e.g. shopping)',
    'Instrução (ex.: sempre mostre o preço à vista e o link)': 'Instruction (e.g. always show the cash price and the link)',
    'Vale só quando o pedido for sobre o assunto. Também dá para dizer no chat: "quando eu falar de compras, sempre mostre o preço à vista".': 'Applies only when the request is about the subject. You can also say it in the chat: "when I talk about shopping, always show the cash price".',
    'instrução · {a}': 'instruction · {a}',
    'Esquecer tudo sobre mim': 'Forget everything about me','Memória operacional': 'Operational memory', 'Só nas tarefas.': 'Tasks only.', 'O que o agente aprendeu sobre': 'What the agent learned about',
    'como': 'how', 'as coisas funcionam: site que exige JavaScript, provedor de busca instável, ferramenta certa para cada formato. Uma observação só não vira lição — é preciso repetir.': 'things work: a site that needs JavaScript, an unstable search provider, the right tool for each format. A single observation doesn\'t become a lesson: it has to repeat.',
    'Esquecer aprendizado': 'Forget what it learned',
    'Nada guardado ainda. Diga no chat, por exemplo, "lembre que eu prefiro respostas curtas".': 'Nothing saved yet. Say in the chat, for example, "remember that I prefer short answers".',
    'Nada aprendido ainda. As lições aparecem com o uso.': 'Nothing learned yet. Lessons show up with use.',
    'Esquecer tudo que o agente sabe sobre você?': 'Forget everything the agent knows about you?', 'Esquecer tudo que o agente aprendeu sobre como as coisas funcionam?': 'Forget everything the agent learned about how things work?',
    'Esquecer tudo que foi aprendido nesta pasta de trabalho?': 'Forget everything learned in this work folder?',

    /* ---------- Ajustes: Tarefas ---------- */
    'Valem quando o pedido mexe em arquivo, pasta, site ou comando — não nas perguntas pesquisadas na web. Autonomia e raciocínio ficam no topo da tela, na aba Agente.': 'They apply when a request touches files, folders, sites or commands, not to questions researched on the web. Autonomy and reasoning are at the top of the screen, in the Agent tab.',
    'Execução': 'Running', 'Máximo de passos': 'Maximum steps', 'Verificar ambiguidade antes de agir': 'Check for ambiguity before acting',
    'Antes do primeiro passo, uma checagem rápida decide se o pedido já tem informação suficiente ou se falta algo que só você sabe. Só nesse segundo caso a primeira ação é uma pergunta.': 'Before the first step, a quick check decides whether the request already has enough information or is missing something only you know. Only in the second case is the first action a question.',
    'Sempre permitidas': 'Always allowed', 'nenhuma': 'none', 'Limite do terminal e do código (s)': 'Terminal and code time limit (s)', 'Propor skills automaticamente': 'Propose skills automatically',
    'Quando o mesmo tipo de pedido se repete sem nenhuma skill cobrindo, o agente testa um rascunho sozinho antes de sugerir — veja em Skills → Sugestões. Nunca ativa nada sem sua aprovação.': 'When the same kind of request repeats with no skill covering it, the agent tests a draft on its own before suggesting it (see Skills → Suggestions). It never activates anything without your approval.',
    'Navegador': 'Browser', 'Navegação interativa (login e formulários)': 'Interactive browsing (logins and forms)', 'Mostrar a janela do navegador': 'Show the browser window',
    'Com a janela visível você faz login uma vez e o agente continua dali — a sessão fica salva. Toda ação no navegador pede confirmação.': 'With the window visible you log in once and the agent continues from there; the session is saved. Every action in the browser asks for confirmation.',
    'Arquivos baixados pelo navegador': 'Files downloaded by the browser', 'Perguntar onde salvar (janela "Salvar como")': 'Ask where to save ("Save as" window)', 'Salvar sozinho na pasta de trabalho': 'Save automatically to the work folder',
    'Rotina automática': 'Automatic routine', 'Pedidos que disparam sozinhos, na hora certa. Só funciona com o AuGPT aberto.': 'Requests that run on their own, at the right time. Only works with AuGPT open.',
    'Pedido a enviar': 'Request to send', 'Quando disparar': 'When to run', 'a cada X minutos': 'every X minutes', 'todo dia num horário fixo': 'every day at a set time',
    'Intervalo (minutos)': 'Interval (minutes)', 'Horário (HH:MM)': 'Time (HH:MM)', 'ex.: qual a previsão do tempo para hoje?': 'e.g. what is the weather forecast for today?',
    'Ex.: qual a previsão do tempo para amanhã?': 'E.g. what is the weather forecast for tomorrow?', 'Nenhuma rotina automática configurada ainda.': 'No automatic routine set up yet.',

    /* ---------- Ajustes: Componentes ---------- */
    'Os programas que o AuGPT usa por fora. As versões são conferidas quando você abre esta aba; nada é atualizado sem você clicar.': 'The external programs AuGPT uses. Versions are checked when you open this tab; nothing is updated until you click.',
    'As versões novas saem no GitHub (github.com/D4v1K1ngg/augpt). O instalador baixado tem o SHA-512 conferido antes de abrir, e as suas conversas, ajustes e modelos continuam onde estão.': 'New versions are released on GitHub (github.com/D4v1K1ngg/augpt). The downloaded installer has its SHA-512 checked before it opens, and your chats, settings and models stay where they are.',
    'Instalado': 'Installed', 'Mais recente': 'Latest', 'Atualizar o AuGPT': 'Update AuGPT', 'Procurar atualizações ao abrir o AuGPT': 'Check for updates when AuGPT opens',
    'Roda os modelos de IA no seu computador.': 'Runs the AI models on your computer.', 'Atualizar o Ollama': 'Update Ollama', 'Testar a placa de vídeo': 'Test the graphics card',
    'O teste carrega o modelo em uso e mostra se ele roda na placa de vídeo, dividido ou só no processador, e a quantos tokens por segundo. Em placa AMD antiga, sem ROCm (como a RX 580), o Ollama usa o Vulkan dela.': 'The test loads the current model and shows whether it runs on the graphics card, split, or on the processor only, and at how many tokens per second. On older AMD cards without ROCm (like the RX 580), Ollama uses their Vulkan backend.',
    'Busca embutida (SearXNG)': 'Built-in search (SearXNG)',
    'O AuGPT baixa e roda o próprio SearXNG local, que consulta vários buscadores ao mesmo tempo. Só na instalação ele baixa arquivos da internet (Python do python.org e o SearXNG do GitHub). Reinstalar traz a versão mais nova.': 'AuGPT downloads and runs its own local SearXNG, which queries several search engines at once. Only the installation downloads files from the internet (Python from python.org and SearXNG from GitHub). Reinstalling brings the newest version.',
    'Desinstalar': 'Uninstall', 'Usar a busca embutida': 'Use the built-in search',
    'Deixa o agente "assistir" a vídeos: lê a legenda e os comentários mais curtidos, sem baixar o vídeo. O YouTube muda com frequência — quando um vídeo não abrir, confira aqui se há versão nova. Cada atualização tem o SHA-256 conferido, e a versão de antes fica guardada.': 'Lets the agent "watch" videos: it reads the captions and the most liked comments without downloading the video. YouTube changes often: when a video won\'t open, check here for a new version. Every update has its SHA-256 checked, and the previous version is kept.',
    'Voltar à versão anterior': 'Roll back to the previous version',
    'Lê o texto de prints, fotos de documento e notas fiscais letra a letra, sem IA e sem internet. Ajuda o modelo a não errar números e nomes quando você anexa uma imagem. Instala o pacote oficial pelo winget (o Windows pode pedir permissão de administrador) e os idiomas português e inglês.': 'Reads text from screenshots, document photos and receipts letter by letter, without AI and offline. It helps the model get numbers and names right when you attach an image. Installs the official package via winget (Windows may ask for administrator permission) and the Portuguese and English languages.',
    'Gera imagens no seu computador, sem internet: "crie uma imagem de…", "desenhe um logo…", ou anexe uma foto e peça para transformá-la. Usa o FLUX.2 Klein 4B pelo stable-diffusion.cpp; o modelo de texto sai da placa de vídeo enquanto a imagem é feita e volta depois. Tudo baixado é conferido pelo SHA-256 publicado.': 'Creates images on your computer, offline: "create an image of…", "draw a logo…", or attach a photo and ask to transform it. Uses FLUX.2 Klein 4B through stable-diffusion.cpp; the text model leaves the graphics card while the image is made and comes back afterwards. Everything downloaded is checked against the published SHA-256.',
    'Neste computador': 'On this computer', 'Modelos por função': 'Models by role', 'Inteligência': 'Intelligence', 'Sistema': 'System', 'Buscar nos ajustes': 'Search settings', 'O AuGPT e o Ollama': 'AuGPT and Ollama', 'Voz, vídeo e áudio': 'Voice, video and audio', 'Criar e ler': 'Create and read', 'Modelos fora do Ollama': 'Models outside Ollama', 'Nenhum ajuste com "{q}".': 'No setting matches "{q}".', '"Atualizar" baixa de novo o modelo no Ollama — só o que mudou é transferido.': '"Update" downloads the model again in Ollama; only what changed is transferred.',
    'Verificar de novo': 'Check again', 'Responder e pesquisar': 'Answer and research', 'Escolher os trechos das páginas': 'Pick the relevant parts of pages',
    'Atualizar o yt-dlp': 'Update yt-dlp', 'Instalar o yt-dlp (18 MB)': 'Install yt-dlp (18 MB)', 'Como instalar': 'How to install', 'Baixar os idiomas': 'Download the languages',
    'Atualizar o Tesseract': 'Update Tesseract', 'Instalar o Tesseract (cerca de 50 MB)': 'Install Tesseract (about 50 MB)', 'Atualizar o programa': 'Update the program',
    'programa instalado, faltam os modelos': 'program installed, models missing', 'instalado, desligado': 'installed, off', 'não consegui consultar': 'couldn\'t check',
    'baixando Python…': 'downloading Python…', 'baixando SearXNG…': 'downloading SearXNG…', 'instalando dependências…': 'installing dependencies…', 'instalado, parado': 'installed, stopped',
    'começando…': 'starting…', 'abrindo o instalador…': 'opening the installer…', 'verificando': 'checking',
    'pronto ✓ — o agente já pode ver vídeos do YouTube': 'done ✓: the agent can now watch YouTube videos', 'pronto ✓ — o texto das imagens anexadas passa a ser lido': 'done ✓: text in attached images will now be read',
    'pronto ✓ — peça, por exemplo, "crie uma imagem de um farol numa tempestade"': 'done ✓: ask, for example, "create an image of a lighthouse in a storm"',
    'Voltar o gerador de imagens para a versão anterior do programa?': 'Roll the image generator back to the previous version of the program?', 'Voltar o yt-dlp para a versão anterior?': 'Roll yt-dlp back to the previous version?',
    'Servidor respondendo': 'Server responding', 'fora do lugar': 'out of place', 'fora da configuração': 'not in the settings', 'onde deveria': 'where it should be',
    'Remover o SearXNG embutido? Isso apaga o Python e o SearXNG baixados — dá pra instalar de novo depois.': 'Remove the built-in SearXNG? This deletes the downloaded Python and SearXNG; you can install them again later.',
    'Voltar todos os ajustes ao padrão? A pasta de trabalho, o modelo escolhido, suas rotinas, servidores MCP e domínios marcados continuam como estão.': 'Reset all settings to default? The work folder, the chosen model, your routines, MCP servers and flagged domains stay as they are.',

    /* ---------- Ajustes: Avançado ---------- */
    'Ajustes técnicos. Os valores padrão funcionam pra maioria dos computadores — mude só se souber o que está fazendo.': 'Technical settings. The defaults work for most computers; change them only if you know what you are doing.',
    'Conexão': 'Connection', 'Servidor Ollama': 'Ollama server', 'Procurar na rede': 'Search the network', 'Testar este endereço': 'Test this address', 'Usar o deste PC': 'Use this PC\'s',
    'Para usar o Ollama de outro computador da casa: naquele PC, crie a variável de ambiente': 'To use Ollama on another computer at home: on that PC, create the environment variable',
    'com o valor': 'with the value', ', reinicie o Ollama e permita o Ollama no firewall do Windows (rede privada). Depois clique em': ', restart Ollama and allow Ollama in the Windows firewall (private network). Then click',
    'aqui. O modelo roda lá; o que você pergunta passa pela rede da casa, sem sair dela.': 'here. The model runs there; what you ask goes over your home network without leaving it.',
    'Modelo de embedding': 'Embedding model', 'O embedding escolhe os trechos das páginas mais ligados à pergunta e alimenta a memória.': 'The embedding picks the parts of pages most related to the question and feeds the memory.',
    'Lembranças por consulta': 'Memories per query', 'Modelos e contexto das tarefas': 'Task models and context',
    'Valem nas tarefas (arquivo, site, comando). As perguntas pesquisadas na web usam o modelo principal.': 'They apply to tasks (file, site, command). Questions researched on the web use the main model.',
    'Modelo das decisões': 'Decision model', 'automático': 'automatic', 'Peças para impressão 3D': '3D printing parts', '(sem escolha: o Qwen3.8 27B ou o Gemma 4, se instalados — acertaram 14 e 11 de 15 peças nos testes)': '(no choice: Qwen3.8 27B or Gemma 4, if installed — they got 14 and 11 of 15 parts right in the tests)', 'o mesmo do topo': 'same as the top', 'Modelo da redação': 'Writing model', 'Janela de contexto — decisão': 'Context window: decision',
    'Janela de contexto — redação': 'Context window: writing', 'igual à decisão': 'same as decision', 'Temperatura': 'Temperature', 'Restaurar': 'Reset',
    'Volta todos os ajustes para o padrão. Conversas, memória e modelos instalados não são apagados.': 'Resets all settings to default. Chats, memory and installed models are not deleted.',
    'Restaurar padrões': 'Reset to defaults', 'Procurando na rede da casa… (alguns segundos)': 'Searching your home network… (a few seconds)',
    'O AuGPT voltou a usar o Ollama deste computador.': 'AuGPT is using this computer\'s Ollama again.',
    'embutida': 'built-in', 'sua': 'yours', 'gatilhos e ferramentas': 'triggers and tools', 'ver instruções': 'view instructions', 'mcp': 'mcp',
    'Ping até o roteador (ms)': 'Ping to the router (ms)', 'Latência durante o teste (ms)': 'Latency during the test (ms)', 'Latência média: parado x linha cheia (ms)': 'Average latency: idle vs. loaded line (ms)',
    'Tráfego da placa de rede (Mbps)': 'Network adapter traffic (Mbps)', 'Conexões ativas por programa': 'Active connections by program', 'recebendo': 'receiving', 'enviando': 'sending', 'conexões': 'connections', 'parado': 'idle', 'baixando': 'downloading',
    'domínios classificados': 'domains rated', 'com conteúdo fabricado': 'with fabricated content', 'com bloqueio judicial no Brasil': 'court-blocked in Brazil',
  };

  const PADROES = [
    [/^sua placa AMD tem ([\d.,]+) GB, mas é de uma geração antiga \(sem ROCm\): .*$/, 'your AMD card has $1 GB, but it is an older generation (no ROCm): Ollama uses its slower Vulkan backend, so the 4B balances quality and speed'],
    [/^sua placa AMD tem ([\d.,]+) GB e é de uma geração antiga: .*$/, 'your AMD card has $1 GB and is an older generation: the 2B (2.6 GB) fits and runs on Vulkan'],
    [/^sua placa tem ([\d.,]+) GB: cabe o modelo grande, o de melhor qualidade$/, 'your card has $1 GB: the large, best-quality model fits'],
    [/^sua placa tem ([\d.,]+) GB: o 9B cabe inteiro nela — é o que o AuGPT foi ajustado e medido$/, 'your card has $1 GB: the 9B fits entirely, and it is the model AuGPT was tuned and measured with'],
    [/^sua placa tem ([\d.,]+) GB: o 4B cabe inteiro; o 9B ficaria lento$/, 'your card has $1 GB: the 4B fits entirely; the 9B would be slow'],
    [/^sua placa tem ([\d.,]+) GB: o 2B \(2,6 GB\) cabe inteiro nela e é rápido$/, 'your card has $1 GB: the 2B (2.6 GB) fits entirely and is fast'],
    [/^sem placa de vídeo com memória suficiente: roda no processador, usando a RAM \(([\d.,]+) GB\); .*$/, 'no graphics card with enough memory: it runs on the processor using RAM ($1 GB); the 2B fits best, with the same score as the 4B in tests in half the time'],
    [/^memória muito limitada \(([\d.,]+) GB\): .*$/, 'very limited memory ($1 GB): only the smallest model runs, with low quality'],
    [/^pouco espaço no disco dos modelos: ([\d.,]+) GB livres, precisa de uns (\d+) GB$/, 'low space on the models drive: $1 GB free, about $2 GB needed'],
    [/^não achei placa de vídeo com memória dedicada: .*$/, 'no graphics card with dedicated memory found: the model runs on the processor and each answer takes much longer'],
    [/^placa AMD antiga: depois de instalar, .*$/, 'older AMD card: after installing, use "Test the graphics card" in Settings → Components to check that Ollama is using it'],
    [/^por enquanto o AuGPT instala o gerador de imagens só no Windows$/, 'for now AuGPT installs the image generator only on Windows'],
    [/^sua (.+) \(([\d.,]+) GB\) gera uma imagem em cerca de 7 a 15 segundos$/, 'your $1 ($2 GB) creates an image in about 7 to 15 seconds'],
    [/^sua (.+) \(([\d.,]+) GB\) roda pela versão Vulkan, que funciona mas é lenta: numa placa dessa geração, alguns minutos por imagem$/, 'your $1 ($2 GB) runs the Vulkan version, which works but is slow: on a card this old, a few minutes per image'],
    [/^sua (.+) \(([\d.,]+) GB\) roda pela versão Vulkan, que funciona mas é lenta: cerca de 1 minuto por imagem$/, 'your $1 ($2 GB) runs the Vulkan version, which works but is slow: about 1 minute per image'],

    /* fase 2 (23/10): textos da tela montados com números (o i18n aplica também nos nós de texto) */
    [/^(.+) — atualização disponível$/, '$1: update available'],
    [/^(.+) · em dia ✓$/, '$1 · up to date ✓'],
    [/^atualização (.+) disponível$/, 'update $1 available'],
    [/^1 atualização$/, '1 update'], [/^(\d+) atualizações$/, '$1 updates'],
    [/^1 atualização disponível$/, '1 update available'], [/^(\d+) atualizações disponíveis$/, '$1 updates available'],
    [/^não consegui consultar \((.+)\)$/, 'couldn\'t check ($1)'],
    [/^Atualizar para a (.+)$/, 'Update to $1'],
    [/^rodando · porta (\d+)$/, 'running · port $1'],
    [/^ligado · (.*)$/, 'running · $1'],
    [/^(.+) — faltam os idiomas$/, '$1: languages missing'],
    [/^comporta — (.+)$/, (m, motivo) => `supported: ${trTexto(motivo)}`],
    [/^não comporta — (.+)$/, (m, motivo) => `not supported: ${trTexto(motivo)}`],
    [/^Instalar \(cerca de ([\d.,]+) GB, em (.+)\)$/, (m, gb, pasta) => `Install (about ${gb} GB, on ${pasta === 'pasta dos modelos' ? 'the models folder' : pasta})`],
    [/^testando (.+)… \(carregar o modelo pode levar alguns segundos\)$/, 'testing $1… (loading the model may take a few seconds)'],
    [/^(.+): iniciando…$/, '$1: starting…'],
    [/^"(.+)" instalado\.$/, '"$1" installed.'],
    [/^voltou para (.+)$/, (m, v) => `rolled back to ${v === 'a anterior' ? 'the previous one' : v}`],
    [/^Recomendado para este computador: (.+?) — (.+)$/, (m, rotulo, motivo) => `Recommended for this computer: ${rotulo}. ${trTexto(motivo)}`],
    [/^(recomendado|cabe|pesado para este PC) · (.+)$/, (m, nota, gb) => `${{ recomendado: 'recommended', cabe: 'fits', 'pesado para este PC': 'too heavy for this PC' }[nota]} · ${gb}`],
    [/^Sem resposta em (.+)$/, 'No response at $1'],
    [/^modelos · (\d+) carregados?$/, 'models · $1 loaded'],
    [/^Atenção: (.+)\. Clique para ver\.$/, 'Attention: $1. Click to see.'],
    [/^busca · (\d+) de (\d+) buscadores$/, 'search · $1 of $2 engines'],
    [/^nenhum buscador respondeu na última pesquisa$/, 'no search engine answered in the last search'],
    [/^todo dia às (.+)$/, 'every day at $1'], [/^a cada (\d+) min$/, 'every $1 min'],
    [/^(\d+) execução$/, '$1 run'], [/^(\d+) execuções$/, '$1 runs'],
    [/^(\d+) de (\d+)$/, '$1 of $2'],
    [/^há (\d+) ?min$/, '$1 min ago'], [/^há (\d+) ?h$/, '$1 h ago'],
    [/^(\d+) selecionadas?$/, '$1 selected'],
    [/^Mostrar mais \((\d+) restantes\)$/, 'Show more ($1 left)'],
    [/^sua nota: (\d)$/, 'your rating: $1'],
    [/^nota média \((\d+)\)$/, 'average rating ($1)'],
    [/^bancada: (.+)$/, 'test bench: $1'],
    [/^cobertura (.+)$/, 'coverage $1'],
    [/^conectado · (\d+) ferramenta\(s\) · (.*)$/, 'connected · $1 tool(s) · $2'],
    [/^falhou — (.+)$/, 'failed: $1'],
    [/^(\d+) arquivo\(s\) com problema$/, '$1 file(s) with problems'],
    [/^(\d+) buscas?$/, (m, n) => `${n} search${n === '1' ? '' : 'es'}`],
    [/^(\d+) páginas? lidas?$/, (m, n) => `${n} page${n === '1' ? '' : 's'} read`],
    [/^(\d+) passos?$/, (m, n) => `${n} step${n === '1' ? '' : 's'}`],
    [/^(ambas|decisao|redacao|decisão|redação) · prioridade (\d+) · (\d+) caracteres$/, (m, etapa, p, n) => `${{ ambas: 'both', decisao: 'decision', decisão: 'decision', redacao: 'writing', redação: 'writing' }[etapa]} · priority ${p} · ${n} characters`],
    [/^Ping até os servidores do (.+) \(ms\)$/, 'Ping to the $1 servers (ms)'], [/^Latência a cada salto até (.+) \(ms\)$/, 'Latency at each hop to $1 (ms)'],
    [/^· ([\d.,]+) tokens · (\d+) chamadas?$/, (m, t, n) => `· ${t} tokens · ${n} call${n === '1' ? '' : 's'}`],
    [/^pesquisa (rapido|rápido|normal|profundo|automatico|automático|investigacao|investigação)$/, (m, modo) => `${{ rapido: 'quick', rápido: 'quick', normal: 'normal', profundo: 'deep', automatico: 'automatic', automático: 'automatic', investigacao: 'investigation', investigação: 'investigation' }[modo]} research`],
    [/^(.+) · pensa antes de responder \(lento\)$/, '$1 · thinks before answering (slow)'],
    [/^Não consegui ativar o Ollama: (.+)$/, 'I couldn\'t start Ollama: $1'],
    [/^Não consegui consultar o Ollama \((.*)\); mostrando só a configuração\.$/, 'I couldn\'t reach Ollama ($1); showing only the settings.'],
    [/^Não consegui procurar: (.+)$/, 'I couldn\'t search: $1'],
    [/^(.+) não respondeu \((.+)\)\.$/, '$1 did not respond ($2).'],
    /* janelas de confirmação */
    [/^Excluir "(.+)"\? Isso não pode ser desfeito\.$/, 'Delete "$1"? This cannot be undone.'],
    [/^Excluir (\d+) conversa\(s\)\? Isso não pode ser desfeito\.$/, 'Delete $1 chat(s)? This cannot be undone.'],
    [/^Não foi possível compactar: (.+)$/, 'Could not compact: $1'],
    [/^Remover o servidor "(.+)"\?$/, 'Remove the server "$1"?'],
    [/^Descartar a sugestão "(.+)"\?$/, 'Discard the suggestion "$1"?'],
    [/^Baixar e instalar o AuGPT (.*)\? O AuGPT fecha, o instalador troca os arquivos e abre a versão nova\. Suas conversas e ajustes continuam\.$/, 'Download and install AuGPT $1? AuGPT closes, the installer replaces the files and opens the new version. Your chats and settings stay.'],
    [/^Atualizar o Ollama para (.+)\? Ele fecha durante a atualização — não use o agente até terminar\.$/, 'Update Ollama to $1? It closes during the update; don\'t use the agent until it finishes.'],
    [/^(.+)\? O download continua mesmo se você usar o agente, mas não feche o AuGPT até terminar\.$/, (m, acao) => `${trTexto(acao)}? The download continues even if you use the agent, but don't close AuGPT until it finishes.`],
  ];
  /** A tradução pelos padrões com números (null se nenhum serve). */
  function porPadrao(texto) {
    for (const [re, en] of PADROES) if (re.test(texto)) return texto.replace(re, en);
    return null;
  }

  /** Frase que vem pronta do processo principal: o dicionário, e então os padrões com números. */
  function trTexto(s) {
    const texto = String(s ?? '');
    if (idioma !== 'en') return texto;
    if (EN[texto] != null) return EN[texto];
    for (const [re, en] of PADROES) if (re.test(texto)) return texto.replace(re, en);
    return texto;
  }

  const detectado = () => ((navigator.languages?.[0] || navigator.language || '').toLowerCase().startsWith('pt') ? 'pt' : 'en');
  let escolha = '';
  try {
    escolha = localStorage.getItem(CHAVE) || '';
  } catch {}
  let idioma = escolha === 'pt' || escolha === 'en' ? escolha : detectado();

  const preencher = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : String(s));
  function tr(pt, vars) {
    return preencher(idioma === 'en' && EN[pt] != null ? EN[pt] : pt, vars);
  }

  /* troca de texto na tela: guarda o original em português em cada nó */
  const pular = (el) => !el || el.closest?.(PULAR);
  function noDeTexto(n) {
    if (pular(n.parentElement)) return;
    const atual = n.nodeValue;
    // o app trocou o texto depois da última tradução: o novo vira o original
    if (n.__pt !== undefined && atual !== n.__mostrado) n.__pt = undefined;
    const original = n.__pt !== undefined ? n.__pt : atual;
    const chave = original.trim();
    if (!chave) return;
    const en = EN[chave] != null ? EN[chave] : porPadrao(chave);
    if (en == null) return;
    n.__pt = original;
    const novo = idioma === 'en' ? original.replace(chave, en) : original;
    n.__mostrado = novo;
    if (atual !== novo) n.nodeValue = novo;
  }
  function atributos(el) {
    if (!el || el.closest?.(PULAR_ATRIBUTOS)) return;
    for (const a of ATRIBUTOS) {
      if (!el.hasAttribute(a)) continue;
      el.__ptAttr = el.__ptAttr || {};
      const atual = el.getAttribute(a);
      if (el.__ptAttr[a] !== undefined && atual !== el.__mostradoAttr?.[a]) el.__ptAttr[a] = undefined;
      const original = el.__ptAttr[a] !== undefined ? el.__ptAttr[a] : atual;
      if (EN[original.trim()] == null) continue;
      el.__ptAttr[a] = original;
      const novo = idioma === 'en' ? EN[original.trim()] : original;
      (el.__mostradoAttr = el.__mostradoAttr || {})[a] = novo;
      if (atual !== novo) el.setAttribute(a, novo);
    }
  }
  function aplicar(raiz = document.body) {
    if (!raiz) return;
    if (raiz.nodeType === 3) return noDeTexto(raiz);
    if (raiz.nodeType !== 1) return;
    atributos(raiz);
    const passeio = document.createTreeWalker(raiz, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = passeio.nextNode(); n; n = passeio.nextNode()) {
      if (n.nodeType === 3) noDeTexto(n);
      else atributos(n);
    }
  }

  // só em inglês: o português é o texto de origem, nada a fazer
  const observador = new MutationObserver((lista) => {
    for (const m of lista) {
      if (m.type === 'characterData') noDeTexto(m.target);
      else if (m.type === 'attributes') atributos(m.target);
      else m.addedNodes.forEach((n) => aplicar(n));
    }
  });
  const observar = () => {
    observador.disconnect();
    if (idioma === 'en' && document.body) observador.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATRIBUTOS });
  };

  function definir(nova) {
    escolha = nova === 'pt' || nova === 'en' ? nova : '';
    try {
      localStorage.setItem(CHAVE, escolha);
    } catch {}
    const antes = idioma;
    idioma = escolha || detectado();
    document.documentElement.lang = idioma === 'en' ? 'en' : 'pt-BR';
    if (antes !== idioma) {
      aplicar();
      observar();
      window.dispatchEvent(new CustomEvent('idioma', { detail: idioma }));
    }
    return idioma;
  }

  document.documentElement.lang = idioma === 'en' ? 'en' : 'pt-BR';
  window.addEventListener('DOMContentLoaded', () => {
    if (idioma === 'en') aplicar();
    observar();
  });

  window.i18n = {
    tr,
    trTexto,
    definir,
    aplicar,
    get idioma() { return idioma; },
    get escolha() { return escolha; },
    detectado,
    locale: () => (idioma === 'en' ? 'en-US' : 'pt-BR'),
    nomeDoIdioma: (i) => (i === 'en' ? 'English' : 'Português'),
  };
  window.tr = tr;
  for (const nome of ['confirm', 'alert', 'prompt']) {
    const original = window[nome]?.bind(window);
    if (original) window[nome] = (mensagem, ...resto) => original(trTexto(mensagem), ...resto);
  }
})();
