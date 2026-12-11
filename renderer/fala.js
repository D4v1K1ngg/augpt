'use strict';

/**
 * A voz do AuGPT, do lado da tela (27/10; o motor é src/fala/voz.js no processo principal):
 * - toca o áudio frase por frase, à medida que chega (a 1ª fica pronta em ~0,7 s);
 * - fala a resposta quando ela termina: só quando você chamou pela voz (padrão), sempre ou nunca;
 * - para com "Ei Jarvis, para", com um pedido novo, com Esc ou com o botão "■ Parar a voz";
 * - Ajustes → Geral → Voz do AuGPT: baixar, escolher a voz e a velocidade, testar.
 */
(function () {
  let contexto = null;
  let fontes = [];
  let proximo = 0;
  let atual = null; // id da fala em andamento (o processo principal numera)
  let fimRecebido = false;

  const botao = document.createElement('button');
  botao.type = 'button';
  botao.className = 'parar-voz';
  botao.hidden = true;
  botao.textContent = tr('■ Parar a voz');
  document.body.appendChild(botao);

  function mostrar(sim) {
    botao.hidden = !sim;
  }

  /*
   * Conversa estilo Jarvis (27/10): resposta curta enquanto pensa ("Um momento.") e, quando a resposta de um
   * pedido pela voz termina de ser falada, o aviso 'augpt-fala-terminou' — a escuta fica ouvindo a réplica.
   */
  let seguir = false; // esta fala respondeu a um pedido pela voz
  const ultimas = [];
  let fimDaConfirmacao = null;
  let soltarConfirmacao = () => {};

  function terminou() {
    atual = null;
    mostrar(false);
    soltarConfirmacao();
    if (seguir) {
      seguir = false;
      window.dispatchEvent(new Event('augpt-fala-terminou'));
    }
  }

  function tocar(pcm, taxa) {
    contexto ||= new AudioContext();
    const dados = pcm instanceof Float32Array ? pcm : new Float32Array(pcm);
    const buffer = contexto.createBuffer(1, dados.length, taxa);
    buffer.copyToChannel(dados, 0);
    const fonte = contexto.createBufferSource();
    fonte.buffer = buffer;
    fonte.connect(contexto.destination);
    // uma frase emendada na outra, sem buraco e sem sobrepor
    const inicio = Math.max(contexto.currentTime + 0.05, proximo);
    fonte.start(inicio);
    proximo = inicio + buffer.duration;
    fontes.push(fonte);
    fonte.onended = () => {
      fontes = fontes.filter((f) => f !== fonte);
      if (!fontes.length && fimRecebido) terminou();
    };
  }

  manipuladores['voz-audio'] = ({ id, pcm, taxa, fim, erro } = {}) => {
    if (id !== atual) return;
    if (pcm?.length) {
      tocar(pcm, taxa || 24000);
      mostrar(true);
    }
    if (fim) {
      fimRecebido = true;
      if (!fontes.length) terminou();
    }
    if (erro) console.warn('voz:', erro);
  };

  // a voz em paralelo começou a falar pela primeira frase (09/12, electron/main.js falaAosPoucos): esta fala vira a atual
  manipuladores['voz-paralela-falando'] = ({ id } = {}) => {
    pararAqui();
    atual = id;
    fimRecebido = false;
  };

  function parar() {
    if (atual !== null) api.voz.parar().catch(() => {});
    pararAqui();
  }
  // para o que toca aqui, sem avisar o processo principal (que já trocou de fala)
  function pararAqui() {
    atual = null;
    seguir = false; // parou no meio: não fica ouvindo
    soltarConfirmacao();
    for (const f of fontes) {
      try {
        f.stop();
      } catch {
        // já tinha acabado
      }
    }
    fontes = [];
    proximo = 0;
    mostrar(false);
  }

  async function falar(texto, opcoes = {}) {
    // a resposta não corta o "Um momento." no meio: espera ele acabar (no máximo 3 s)
    if (fimDaConfirmacao) await Promise.race([fimDaConfirmacao, new Promise((ok) => setTimeout(ok, 3000))]);
    parar();
    // as últimas frases ditas (para conferir o que a voz falou e quando)
    ultimas.push({ em: Date.now(), texto: String(texto).slice(0, 400), parcial: Boolean(opcoes.parcial) });
    if (ultimas.length > 20) ultimas.shift();
    const r = await api.voz.falar(texto, opcoes).catch((err) => ({ ok: false, error: err.message }));
    if (r?.ok) {
      atual = r.id;
      fimRecebido = false;
      proximo = 0;
    }
    return r;
  }

  botao.addEventListener('click', parar);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && atual !== null) parar();
  });

  // quando falar: só quando você chamou pela voz (padrão), sempre ou nunca; a conversão é do português
  let vozInstalada = false;
  api.voz.estado().then((e) => (vozInstalada = e.instalada === true)).catch(() => {});
  const deveFalar = () => {
    const quando = config.vozFalar || 'voz';
    return vozInstalada && quando !== 'nunca' && (quando === 'sempre' || window.falaPorVoz.pedidoPorVoz) && window.i18n?.idioma !== 'en';
  };

  /*
   * A fala começa durante a escrita (27/10): com a 1ª frase pronta na tela (80+ letras), já fala; no fim,
   * só o que falta do resumo. Fica para o fim (como antes) a pergunta de preço, de produto ou que muda
   * com o tempo — a conferência ainda pode mexer num número —, e uma resposta que foi reescrita.
   */
  const turnoDaFala = { podeAntes: false, falouAntes: false, texto: '', inicio: 0, objetivo: '', comeco: null };
  const comecoOriginal = manipuladores.inicio;
  manipuladores.inicio = (d) => {
    Object.assign(turnoDaFala, { podeAntes: true, falouAntes: false, texto: '', inicio: Date.now(), objetivo: String(d?.objetivo || '') });
    return comecoOriginal?.(d);
  };
  const entendimentoOriginal = manipuladores['nucleo-entendimento'];
  manipuladores['nucleo-entendimento'] = (d = {}) => {
    // produto espera o fim (o preço da loja ainda é conferido); "muda com o tempo" não serve de regra — o
    // modelo marcava até "quanto tempo vive uma calopsita" (27/10); preço e % no texto barram abaixo
    if (d.produto) turnoDaFala.podeAntes = false;
    return entendimentoOriginal?.(d);
  };
  const reiniciaOriginal = manipuladores['resposta-reinicia'];
  manipuladores['resposta-reinicia'] = (d) => {
    turnoDaFala.podeAntes = false;
    if (turnoDaFala.falouAntes) {
      turnoDaFala.falouAntes = false;
      parar();
    }
    return reiniciaOriginal?.(d);
  };
  const tokenOriginal = manipuladores['resposta-token'];
  manipuladores['resposta-token'] = (d = {}) => {
    const r = tokenOriginal?.(d);
    // com o modelo leve, a resposta é dita no fim, reescrita como fala (10/12): nada de ler a escrita aos pedaços
    if (turnoDaFala.podeAntes && !turnoDaFala.falouAntes && deveFalar() && !config.modeloDaVoz) {
      turnoDaFala.texto += d.pedaco || '';
      // só o texto corrido: para antes de tabela, bloco de código ou da lista de fontes
      const corrido = turnoDaFala.texto.split(/```|\n\s*\||\n-{3,}/)[0];
      const fins = [...corrido.matchAll(/[.!?…](?=\s)/g)];
      // preço ou porcentagem no começo: a conferência pode tirar ou marcar — espera a resposta inteira
      if (/R\$|US\$|€|%/.test(corrido)) turnoDaFala.podeAntes = false;
      else if (fins.length >= 1 && corrido.length >= 80) {
        turnoDaFala.falouAntes = true;
        turnoDaFala.comeco = falar(corrido.slice(0, fins[fins.length - 1].index + 1), { parcial: true });
      }
    }
    return r;
  };

  // a resposta terminou: fala (ou continua a fala que começou durante a escrita)
  const concluidoOriginal = manipuladores.concluido;
  manipuladores.concluido = async (d = {}) => {
    concluidoOriginal(d);
    const falar1 = deveFalar() && d.resumo;
    const porVoz = window.falaPorVoz.pedidoPorVoz && config.conversaContinua !== false;
    window.falaPorVoz.pedidoPorVoz = false;
    turnoDaFala.podeAntes = false;
    if (!falar1) return;
    if (turnoDaFala.falouAntes) {
      // 09/12 (Davi: "Ei Pipo… não está narrando mais"): o começo da fala espera o "Um momento." acabar (até 3 s); a
      // resposta curta terminava nessa espera, ainda sem fala atual, e o resto era tomado por "você parou" — só a 1ª
      // frase saía. Agora o fim espera o começo ser pedido.
      const comeco = await turnoDaFala.comeco;
      // você parou no meio (Esc, botão, "para"): não recomeça; senão, continua de onde parou
      if (atual !== null && atual === comeco?.id) {
        seguir = porVoz;
        api.voz.falar(d.resumo, { continuar: true }).catch(() => {});
      }
      return;
    }
    if (config.modeloDaVoz) {
      // 10/12 (Davi: "a escrita do chat não foi pensada para um modelo de voz ditar"): o Gemma 4 E2B reescreve a
      // resposta como fala e a voz começa pela primeira frase (electron/main.js voz:falarResposta); sem ele, como antes
      if (fimDaConfirmacao) await Promise.race([fimDaConfirmacao, new Promise((ok) => setTimeout(ok, 3000))]);
      parar();
      const r = await api.voz.falarResposta({ texto: d.resumo }).catch(() => null);
      if (r?.ok) {
        ultimas.push({ em: Date.now(), texto: r.texto, parcial: false, reescrita: true, primeiroMs: r.primeiroMs, ms: r.ms });
        if (atual === r.id) seguir = porVoz;
        return;
      }
    }
    falar(d.resumo).then((r) => {
      if (r?.ok && atual === r.id) seguir = porVoz;
    });
  };
  for (const fim of ['erro', 'interrompido', 'limite']) {
    const original = manipuladores[fim];
    manipuladores[fim] = (d) => {
      window.falaPorVoz.pedidoPorVoz = false;
      turnoDaFala.podeAntes = false;
      if (turnoDaFala.falouAntes) parar(); // a resposta não terminou: o começo dito não vale
      return original?.(d);
    };
  }

  /*
   * O jeito de falar (28/10, Davi: "estão muito secos, não possuem saudações, parece um robô"): cada fala sai
   * de um grupo de frases (nunca a mesma duas vezes seguidas), o nome de vez em quando — não em toda frase — e,
   * na primeira chamada depois de um tempo, a saudação da hora.
   */
  const usuario = () => String(config?.nomeDoUsuario || '').trim().split(/\s+/)[0] || '';
  const ultimaDoGrupo = new Map();
  function uma(grupo, chave) {
    const opcoes = grupo.filter((f, i) => grupo.length < 2 || i !== ultimaDoGrupo.get(chave));
    const escolhida = opcoes[Math.floor(Math.random() * opcoes.length)];
    ultimaDoGrupo.set(chave, grupo.indexOf(escolhida));
    // {n}: ", Davi" em umas 40% das vezes (sem nome guardado, some); {N}: "Davi, " no começo
    const comNome = usuario() && Math.random() < 0.4;
    return escolhida.replace('{n}', comNome ? `, ${usuario()}` : '').replace('{N}', comNome ? `${usuario()}, ` : '').replace(/^./, (c) => c.toUpperCase());
  }
  let ultimaChamadaEm = 0;
  function saudacao() {
    const agora = Date.now();
    const faz = agora - ultimaChamadaEm;
    ultimaChamadaEm = agora;
    if (faz < 3 * 3600 * 1000) return '';
    const h = new Date().getHours();
    const nome = usuario() ? `, ${usuario()}` : '';
    return `${h >= 5 && h < 12 ? 'Bom dia' : h >= 12 && h < 18 ? 'Boa tarde' : 'Boa noite'}${nome}! `;
  }
  // o pedido pela voz foi enviado e a resposta demora: uma frase curta, como o Jarvis (só em português)
  const CONFIRMACOES = ['Claro{n}, já vejo isso pra você.', 'Deixa comigo{n}.', 'Pode deixar, vou dar uma olhada.', 'Boa pergunta! Um instante.', 'Certo{n}, já estou nisso.', 'Só um momento, vou verificar.'];
  // frase curta (confirmação, narração): a próxima fala espera ela acabar em vez de cortar no meio
  async function falarCurta(texto) {
    const r = await falar(texto, { resumir: false });
    if (!r?.ok || atual !== r.id) return r;
    fimDaConfirmacao = new Promise((ok) => {
      soltarConfirmacao = () => {
        soltarConfirmacao = () => {};
        fimDaConfirmacao = null;
        ok();
      };
    });
    return r;
  }
  async function confirmar() {
    if (!deveFalar() || atual !== null || !agente.rodando) return;
    const oi = saudacao();
    await falarCurta(oi ? `${oi}${uma(['Já vejo isso pra você.', 'Deixa comigo.', 'Vou dar uma olhada.'], 'oi')}` : uma(CONFIRMACOES, 'confirmar'));
  }

  /*
   * Narrar a pesquisa (28/10, pedido do Davi: "ir falando: achei isso, achei esse outro, estou analisando ainda").
   * Num pedido que vai ser falado, a voz conta o que acontece: as buscas, cada página que trouxe algo (evento
   * 'achado' do núcleo; a frase vem do modelo leve ou do código), "ainda analisando" quando fica quieto, e
   * "montando a resposta" quando a escrita começa — aí ela se cala para a resposta.
   */
  const NARRAR_A_CADA_MS = 2500; // entre uma frase e outra
  const AINDA_ANALISANDO_MS = 14000; // quieto por isso: "ainda analisando" / "ainda escrevendo"
  const narra = { ativo: false, fase: 'pesquisa', achados: [], buscas: 0, sites: new Set(), lidas: 0, ultima: 0, gerando: false, pronta: '', disseBuscas: false, primeira: true, escritas: 0, timer: null };
  const embrulhar = (canal, antes) => {
    const original = manipuladores[canal];
    manipuladores[canal] = (d = {}) => {
      try {
        antes(d);
      } catch {
        // a narração nunca atrapalha a tela
      }
      return original?.(d);
    };
  };
  function pararNarracao() {
    narra.ativo = false;
    clearInterval(narra.timer);
    narra.timer = null;
  }
  function passoDaNarracao() {
    if (!narra.ativo || !agente.rodando || turnoDaFala.falouAntes) return pararNarracao(); // a resposta já fala
    // a próxima frase é montada enquanto a anterior ainda está sendo dita (28/10: só 2 de 11 páginas eram narradas)
    if (narra.fase === 'pesquisa' && !narra.pronta && !narra.gerando) {
      if (narra.achados.length) {
        narra.achados = narra.achados.slice(-2); // ficou para trás? as mais novas
        const achado = narra.achados.shift();
        const primeira = narra.primeira;
        narra.primeira = false;
        narra.gerando = true;
        api.voz.narrar({ pedido: turnoDaFala.objetivo, achado, primeira, anterior: narra.anterior || '' })
          .then((r) => {
            if (narra.ativo && narra.fase === 'pesquisa') narra.pronta = narra.anterior = r?.texto || '';
          })
          .catch(() => {})
          .finally(() => (narra.gerando = false));
      } else if (narra.buscas && !narra.disseBuscas) {
        narra.disseBuscas = true;
        const sites = [...narra.sites].slice(0, 3).map((s) => s.replace(/^www\./, '').replace(/\.[a-z.]+$/i, ''));
        const buscas = narra.buscas === 1 ? 'uma busca' : `${narra.buscas} buscas`;
        const lista = sites.length > 1 ? `${sites.slice(0, -1).join(', ')} e ${sites[sites.length - 1]}` : sites[0];
        narra.pronta = sites.length
          ? uma([`Já fiz ${buscas}. Apareceu coisa no ${lista}, vou dar uma olhada.`, `Certo, ${buscas} feitas. Vou abrir o que achei no ${lista}.`, `Olha, ${buscas} e já tem resultado do ${lista}. Deixa eu ler.`], 'buscas')
          : uma([`Já fiz ${buscas}, agora vou abrir as páginas.`, `${buscas} feitas{n}. Agora é ler o que apareceu.`], 'buscas');
      }
    }
    if (atual !== null || Date.now() - narra.ultima < NARRAR_A_CADA_MS) return;
    let frase = narra.pronta;
    narra.pronta = '';
    if (!frase && !narra.gerando && Date.now() - narra.ultima > AINDA_ANALISANDO_MS) {
      const lidas = narra.lidas === 1 ? 'uma página' : `${narra.lidas} páginas`;
      if (narra.fase === 'escrita') frase = narra.escritas++ < 2 ? uma(['Quase lá{n}, só caprichando na resposta.', 'Só mais um pouquinho, estou conferindo os detalhes.', 'Já estou terminando de escrever.'], 'escrita') : '';
      else frase = narra.lidas
        ? uma([`Ainda analisando{n}. Já li ${lidas} e tem coisa boa aparecendo.`, `Continuo aqui, já são ${lidas} lidas.`, `Tô comparando as fontes, ${lidas} até agora.`], 'analisando')
        : uma(['Ainda procurando{n}, só um instante.', 'Continuo garimpando, já volto com algo.', 'Hmm, ainda buscando as melhores fontes.'], 'procurando');
    }
    if (frase) {
      narra.ultima = Date.now();
      falarCurta(frase);
    }
  }
  embrulhar('inicio', () => {
    pararNarracao();
    Object.assign(narra, { fase: 'pesquisa', achados: [], buscas: 0, sites: new Set(), lidas: 0, ultima: Date.now(), gerando: false, pronta: '', anterior: '', disseBuscas: false, primeira: true, escritas: 0 });
    // só num pedido que vai ser falado (pela voz, ou "Quando falar: sempre"), e com a opção ligada
    if (deveFalar() && config.narrarPesquisa !== false) {
      narra.ativo = true;
      narra.timer = setInterval(passoDaNarracao, 1000);
    }
  });
  embrulhar('fonte', (d) => {
    if (d.tipo === 'busca') {
      narra.buscas += 1;
      for (const s of d.dominios || []) narra.sites.add(String(s));
    } else if (d.tipo === 'leitura') narra.lidas += 1;
  });
  embrulhar('achado', (d) => narra.ativo && narra.achados.push(d));
  // a escrita começou: o que ficou da pesquisa sai da fila; "montando a resposta" e, se demorar, "ainda escrevendo"
  embrulhar('redigindo', () => {
    if (!narra.ativo || narra.fase === 'escrita') return;
    Object.assign(narra, { fase: 'escrita', achados: [], ultima: 0 });
    const leu = narra.lidas;
    const paginas = leu === 1 ? 'uma página' : `${leu} páginas`;
    narra.pronta = leu ? uma([`Pronto{n}! Li ${paginas}, agora vou juntar tudo numa resposta.`, `Beleza, ${paginas} lidas. Já estou montando a resposta pra você.`, `Tenho o que preciso: ${paginas}. Só organizar e já te conto.`], 'montando') : '';
  });
  for (const fim of ['concluido', 'erro', 'interrompido', 'limite']) embrulhar(fim, pararNarracao);

  // aviso falado (lembrete, tarefa pronta, novidade): o processo principal já conferiu o silêncio e se o PC
  // está livre; aqui, só não fala por cima de outra fala nem de uma resposta em andamento
  manipuladores['aviso-falado'] = ({ texto } = {}) => {
    if (!texto || !vozInstalada || config.avisosFalados === false || atual !== null || agente.rodando) return;
    falar(texto);
  };

  /*
   * Etapa 2 do Jarvis (28/10): com o modelo principal ocupado, o pedido pela voz vai para o modelo leve na CPU
   * (src/fala/voz-paralela.js). Ele recebe o pedido em andamento e o que o painel de atividade mostra; o que ele
   * marca [FILA] (pesquisa, fato, ação) vai para o segundo plano, para o modelo principal fazer depois.
   */
  // a etapa atual (o último item do painel de atividade) e o resumo ("6 buscas · 3 páginas em 3 sites")
  function andamentoNaTela() {
    const paineis = document.querySelectorAll('#agenteMensagens .atividade');
    const p = paineis[paineis.length - 1];
    if (!p) return { etapa: '', resumo: '' };
    const etapas = p.querySelectorAll('.atividade-etapas li');
    return { etapa: etapas[etapas.length - 1]?.innerText.trim() || '', resumo: p.querySelector('.atividade-resumo')?.textContent.trim() || '' };
  }
  async function emParalelo(texto) {
    const vaiFalar = vozInstalada && window.i18n?.idioma !== 'en';
    const r = await api.voz.paralela({ texto, objetivo: turnoDaFala.objetivo, ...andamentoNaTela(), segundos: turnoDaFala.inicio ? (Date.now() - turnoDaFala.inicio) / 1000 : 0, falar: vaiFalar }).catch(() => null);
    if (!r?.ok || !r.resposta) return null;
    if (r.fila) await api.fundo.adicionar(texto).catch(() => null);
    if (r.id) {
      // já está falando desde a primeira frase
      ultimas.push({ em: Date.now(), texto: String(r.resposta).slice(0, 400), parcial: false });
      if (atual === r.id && config.conversaContinua !== false) seguir = true;
    } else if (vaiFalar) {
      const f = await falar(r.resposta, { resumir: false });
      // depois de falar, continua ouvindo (a réplica da etapa 1) — a conversa segue enquanto ele trabalha
      if (f?.ok && atual === f.id && config.conversaContinua !== false) seguir = true;
    }
    return { ...r, resposta: r.fila ? `${r.resposta} — ${tr('Coloquei na fila: {texto}', { texto: String(texto).slice(0, 60) })}` : r.resposta };
  }
  // o modelo leve carregado antes da primeira conversa (só com a escuta ligada: sem ela, não há conversa pela voz)
  if (typeof config !== 'undefined' && config?.modeloDaVoz && config?.ouvirChamada) setTimeout(() => api.voz.aquecer().catch(() => {}), 15000);

  window.falaPorVoz = { falar, parar, confirmar, emParalelo, falando: () => atual !== null, pedidoPorVoz: false, ultimas };

  /* ---------------- Ajustes → Geral → Voz do AuGPT ---------------- */
  const $id = (x) => document.getElementById(x);
  async function pintarVoz() {
    const status = $id('vozStatus');
    if (!status) return;
    const e = await api.voz.estado().catch(() => ({}));
    const pronta = e.instalada === true;
    vozInstalada = pronta;
    for (const linha of document.querySelectorAll('.voz-opcao')) linha.hidden = !pronta;
    $id('btnVozInstalar').hidden = pronta;
    $id('btnVozTestar').hidden = !pronta;
    if (!e.instalando) status.textContent = pronta ? tr('Instalada ✓') : e.antiga ? tr('A voz mudou: a nova, mais natural, baixa uma vez cerca de {mb} MB (a antiga sai).', { mb: e.tamanhoMB || 400 }) : tr('Não instalada — baixa uma vez cerca de {mb} MB.', { mb: e.tamanhoMB || 400 });
    $id('btnVozInstalar').disabled = Boolean(e.instalando);
    const sel = $id('cfgVozNome');
    if (sel && e.vozes && !sel.options.length) {
      for (const [chave, v] of Object.entries(e.vozes)) sel.append(new Option(tr(v.nome), chave));
    }
    if (sel) sel.value = config.vozNome || 'M1';
    $id('cfgVozFalar').value = config.vozFalar || 'voz';
    if ($id('cfgConversaContinua')) $id('cfgConversaContinua').checked = config.conversaContinua !== false;
    if ($id('cfgAvisosFalados')) $id('cfgAvisosFalados').checked = config.avisosFalados !== false;
    if ($id('cfgNarrarPesquisa')) $id('cfgNarrarPesquisa').checked = config.narrarPesquisa !== false;
    // os mesmos modelos do seletor do topo (já sem os de embedding e de decisão)
    const leve = $id('cfgModeloDaVoz');
    if (leve) {
      const nomes = [...(document.getElementById('modelo')?.options || [])].map((o) => o.value).filter(Boolean);
      if (config.modeloDaVoz && !nomes.includes(config.modeloDaVoz)) nomes.push(config.modeloDaVoz);
      leve.replaceChildren(new Option(tr('Nenhum (só o modelo principal)'), ''), ...nomes.map((n) => new Option(n, n)));
      leve.value = config.modeloDaVoz || '';
    }
    if ($id('cfgSilencioDe')) $id('cfgSilencioDe').value = config.silencioDe || '';
    if ($id('cfgSilencioAte')) $id('cfgSilencioAte').value = config.silencioAte || '';
    $id('cfgVozVelocidade').value = String(Number(config.vozVelocidade) || 1);
    $id('vozVelocidadeValor').textContent = `${(Number(config.vozVelocidade) || 1).toFixed(2).replace('.', ',')}×`;
  }
  window.vozNosAjustes = { pintar: pintarVoz };

  manipuladores['voz-progresso'] = ({ texto } = {}) => {
    if ($id('vozStatus')) $id('vozStatus').textContent = texto || '';
  };
  $id('btnVozInstalar')?.addEventListener('click', async () => {
    $id('btnVozInstalar').disabled = true;
    const r = await api.voz.instalar();
    if (!r.ok) $id('vozStatus').textContent = tr('A instalação falhou: {erro}', { erro: r.error });
    pintarVoz();
  });
  $id('btnVozTestar')?.addEventListener('click', () => {
    const nome = String(config.nomeDoUsuario || '').trim();
    // a frase do teste é em português de propósito: a voz fala português
    const assistente = window.escutaPorVoz?.nome?.().replace(/^Ei\s+/i, '') || 'AuGPT';
    falar(`Pois não${nome ? `, ${nome}` : ''}. Eu sou o ${assistente}, e agora também falo. A cotação do dólar hoje é R$ 5,44.`, { resumir: false });
  });
  const salvar = async (patch) => {
    config = await api.config.set(patch);
    pintarVoz();
  };
  $id('cfgVozNome')?.addEventListener('change', (e) => salvar({ vozNome: e.target.value }));
  $id('cfgVozFalar')?.addEventListener('change', (e) => salvar({ vozFalar: e.target.value }));
  $id('cfgConversaContinua')?.addEventListener('change', (e) => salvar({ conversaContinua: e.target.checked }));
  $id('cfgAvisosFalados')?.addEventListener('change', (e) => salvar({ avisosFalados: e.target.checked }));
  $id('cfgNarrarPesquisa')?.addEventListener('change', (e) => salvar({ narrarPesquisa: e.target.checked }));
  $id('cfgModeloDaVoz')?.addEventListener('change', async (e) => {
    await salvar({ modeloDaVoz: e.target.value });
    if (e.target.value) api.voz.aquecer().catch(() => {});
  });
  $id('cfgSilencioDe')?.addEventListener('change', (e) => salvar({ silencioDe: e.target.value }));
  $id('cfgSilencioAte')?.addEventListener('change', (e) => salvar({ silencioAte: e.target.value }));
  $id('cfgVozVelocidade')?.addEventListener('input', (e) => ($id('vozVelocidadeValor').textContent = `${Number(e.target.value).toFixed(2).replace('.', ',')}×`));
  $id('cfgVozVelocidade')?.addEventListener('change', (e) => salvar({ vozVelocidade: Number(e.target.value) }));
  document.querySelector('[data-painel="ajVoz"]')?.addEventListener('click', () => setTimeout(pintarVoz, 50));
  document.getElementById('navConfig')?.addEventListener('click', () => setTimeout(pintarVoz, 50));
})();
