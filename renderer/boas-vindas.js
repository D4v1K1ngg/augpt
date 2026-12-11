'use strict';

/* Tela de boas-vindas (15/10; refeita em 22/10 em tela cheia; 09/12 em camadas, com a cara do instalador: 1. a abertura,
 * sem campos, com o idioma num ícone no canto; 2. o nome (opcional) e o Pipo; 3. o modelo principal, com o Pipo tirando
 * dúvidas; 4. tudo pronto). Abaixo, a descrição de antes (22/10):
 *  1. Boas-vindas: o idioma (detectado do Windows, trocável aqui) e o nome (opcional).
 *  2. Seu computador: a escolha do modelo principal (com a recomendação) e o conteúdo adicional, que
 *     baixa sozinho mostrando o que é e para quê (08/12). O modelo principal só baixa no clique.
 *  3. Tudo pronto: exemplos para começar.
 * Usa as globais de app*.js: api, $, config, carregarConfig, carregarModelos, FASES_SX_EMBUTIDO.
 * Aparece sozinha na primeira abertura; depois, pelo botão em Ajustes → Geral. */

const bv = {
  passo: 1,
  idioma: '', // '' = automático (o do Windows); 'pt' | 'en' quando o usuário escolhe aqui
  estado: null, // resposta de boasVindas:verificar
  escolhido: null, // nome do modelo principal escolhido
  modeloConfirmado: false, // clicou em "Baixar" no modelo principal
  atual: null, // chave do que está baixando agora ('motor' | 'busca' | nome do modelo)
  progresso: null,
  preparando: false,
  feitos: new Set(), // baixados nesta tela (o estado do processo principal só é relido no fim da fila)
  falhou: {}, // chave → mensagem
  ocupado: false,
};
const t = (pt, vars) => (window.i18n ? window.i18n.tr(pt, vars) : pt);
// frases prontas do processo principal (motivo da recomendação, avisos): ver PADROES em i18n.js
const tt = (s) => (window.i18n ? window.i18n.trTexto(s) : String(s ?? ''));

const h = (tag, props = {}, ...filhos) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k === 'onclick') el.addEventListener('click', v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const f of filhos.flat()) if (f !== null && f !== undefined && f !== false) el.append(f instanceof Node ? f : document.createTextNode(String(f)));
  return el;
};
const gb = (n) => {
  const x = Math.round(n * 10) / 10;
  return `${window.i18n?.idioma === 'en' ? x : String(x).replace('.', ',')} GB`;
};
const temModelo = (nome) => bv.feitos.has(nome) || (bv.estado?.modelos || []).some((m) => m === nome || m === `${nome}:latest` || m.split(':')[0] === nome && !nome.includes(':'));

function etapa({ titulo, situacao, texto, corpo = [], acoes = [], progresso = null }) {
  return h(
    'li',
    { class: `bv-etapa ${situacao}` },
    h('i', { class: 'bv-marca', 'aria-hidden': 'true' }),
    h(
      'div',
      { class: 'bv-conteudo' },
      h('b', {}, titulo),
      texto ? h('p', {}, texto) : null,
      ...corpo,
      progresso ? h('div', { class: 'bv-progresso' }, h('div', { class: 'bv-barra', style: `width:${progresso.porcento ?? 0}%` }), h('span', {}, progresso.texto || '')) : null,
      acoes.length ? h('div', { class: 'bv-acoes' }, ...acoes) : null
    )
  );
}

/* ============================ passo 1: idioma e nome ============================ */

function pintarIdioma() {
  const ativo = window.i18n?.idioma || 'pt';
  $('bvIdiomaSigla').textContent = ativo.toUpperCase();
  $('bvIdiomas').querySelectorAll('button').forEach((b) => {
    const sim = b.dataset.idioma === ativo;
    b.classList.toggle('ativo', sim);
    b.setAttribute('aria-checked', String(sim));
  });
  $('bvIdiomaDetectado').textContent = t('Detectado no Windows: {idioma}', { idioma: window.i18n?.nomeDoIdioma(window.i18n.detectado()) || 'Português' });
}

$('bvIdiomas').addEventListener('click', (e) => {
  const b = e.target.closest('[data-idioma]');
  if (!b) return;
  // o que bate com o Windows fica "automático" (segue o sistema se ele mudar); o outro é escolha
  bv.idioma = b.dataset.idioma === window.i18n?.detectado() ? '' : b.dataset.idioma;
  window.i18n?.definir(bv.idioma);
  abrirMenuDoIdioma(false);
});
// o idioma vem do Windows: um ícone no canto abre a troca
function abrirMenuDoIdioma(sim) {
  $('bvIdiomas').hidden = !sim;
  $('bvIdiomaBotao').setAttribute('aria-expanded', String(sim));
}
$('bvIdiomaBotao').addEventListener('click', () => abrirMenuDoIdioma($('bvIdiomas').hidden));
document.addEventListener('click', (e) => {
  if (!$('bvIdiomas').hidden && !e.target.closest('.bv-idioma')) abrirMenuDoIdioma(false);
});

// trocar o idioma refaz o que é montado pelo código (o texto fixo o i18n troca sozinho)
window.addEventListener('idioma', () => {
  if ($('boasVindas').hidden) return;
  pintarIdioma();
  if (bv.passo === 2) pintarPipo();
  if (bv.passo === 3) pintar();
  if (bv.passo === 4) pintarPronto();
});

/* ============================ passo 2: o modelo principal e o conteúdo adicional ============================ */
/*
 * 08/12 (Davi: "deveria-mos apenas deixar a escolha 'com recomendação' para o modelo de IA principal, o restante que 'faz
 * o augpt funcionar' deveria instalar automaticamente… claro que deveriamos deixar claro o que estamos baixando e o
 * porque"): a única escolha é o modelo principal. O motor, os dois modelos de apoio e a busca baixam sozinhos ao chegar
 * neste passo, um de cada vez, cada um com o tamanho e o porquê. Voz, YouTube, texto de imagens e criar imagens ficam
 * em Ajustes → Componentes.
 */

const escolhidoDe = (rec) => [rec.principal, ...rec.alternativas, { nome: 'gemma4:e2b-it-qat', rotulo: 'Gemma 4 E2B', downloadGB: 3.4 }].find((m) => m.nome === (bv.escolhido || rec.principal.nome)) || rec.principal;

/** O que faz o AuGPT funcionar, na ordem em que baixa: { chave, titulo, tamanho, porque, feito, baixar } */
function essenciais(e) {
  const rec = e.recomendacao;
  const motor = e.motor;
  const ollamaOk = Boolean(motor) || e.ollama.online;
  const modelo = (m, porque) => ({ chave: m.nome, titulo: m.rotulo, tamanho: gb(m.downloadGB), porque, feito: temModelo(m.nome), baixar: ollamaOk ? () => api.ollama.pull(m.nome) : null });
  return [
    // o programa vem junto com o primeiro modelo baixado (ollama:pull no processo principal): pronto quando um modelo chega
    ...(motor
      ? [{ chave: 'motor', titulo: motor.nvidia ? t('Motor de IA (llama.cpp para placas NVIDIA)') : t('Motor de IA (llama.cpp)'), tamanho: `${motor.programaMB} MB`, porque: t('o programa que roda os modelos de IA dentro do AuGPT'), feito: motor.programa || bv.feitos.size > 0, baixar: null }]
      : []),
    modelo(rec.embedding, t('lê as páginas da pesquisa e separa os trechos que respondem à pergunta')),
    ...(rec.memoria ? [modelo(rec.memoria, t('guarda a memória entre as conversas e procura nos seus arquivos'))] : []),
    { chave: 'busca', titulo: t('Busca na web (SearXNG)'), tamanho: '~130 MB', porque: t('pesquisa em vários buscadores ao mesmo tempo, sem conta e sem rastreio'), feito: Boolean(e.busca?.instalado) || bv.feitos.has('busca'), baixar: () => api.searxngRuntime.instalar() },
  ];
}

/** Baixa o que falta, um de cada vez: o conteúdo adicional sozinho; o modelo principal depois do clique em "Baixar". */
async function prepararSozinho() {
  if (bv.preparando || !bv.estado) return;
  bv.preparando = true;
  let fez = false;
  try {
    for (;;) {
      const e = bv.estado;
      const escolhido = escolhidoDe(e.recomendacao);
      const fila = [...essenciais(e), ...(bv.modeloConfirmado && (e.motor || e.ollama.online) ? [{ chave: escolhido.nome, feito: temModelo(escolhido.nome), baixar: () => api.ollama.pull(escolhido.nome) }] : [])];
      const proximo = fila.find((x) => x.baixar && !x.feito && !bv.falhou[x.chave]);
      if (!proximo) break;
      fez = true;
      bv.atual = proximo.chave;
      bv.progresso = { texto: t('Começando…'), porcento: 0 };
      pintar();
      const r = await proximo.baixar().catch((err) => ({ ok: false, error: err.message }));
      if (r?.ok) bv.feitos.add(proximo.chave);
      else bv.falhou[proximo.chave] = r?.error || t('A instalação falhou.');
    }
  } finally {
    bv.atual = null;
    bv.progresso = null;
    bv.preparando = false;
  }
  if (fez) await verificar();
  else pintar();
}

const tentarDeNovo = (chave) => {
  delete bv.falhou[chave];
  prepararSozinho();
};

/*
 * O passo 2 redesenhado (09/12, com a cara do instalador): a placa e a memória numa linha, os modelos principais em
 * linhas para escolher (o recomendado marcado, com o porquê), "Decidir depois" e o botão que baixa e segue sozinho.
 * O conteúdo adicional já vem do instalador; se faltar algo (quem pulou o instalador), baixa sozinho e aparece numa linha.
 */
const DEPOIS = '__depois';
const PIPO = 'gemma4:e2b-it-qat';
function pintar() {
  const e = bv.estado;
  const lista = $('bvEtapas');
  lista.replaceChildren();
  if (!e) {
    lista.append(h('li', { class: 'bv-carregando' }, t('Verificando o computador…')));
    $('bvIr4').disabled = true;
    return;
  }
  const c = e.computador;
  const rec = e.recomendacao;
  const motor = e.motor;
  const ollamaOk = Boolean(motor) || e.ollama.online;
  const placa = c.gpus?.length ? c.gpus.map((g) => `${g.nome} · ${gb(g.vramGB)}`).join(', ') : t('sem placa de vídeo dedicada');
  lista.append(h('li', { class: 'bv-chip' }, placa, ' · ', t('{gb} de RAM', { gb: gb(c.ramTotalGB) })));
  for (const a of rec.avisos) lista.append(h('li', { class: 'bv-aviso' }, `⚠ ${tt(a)}`));

  // só sem o motor próprio (quem trocou para o Ollama em Ajustes): o Ollama precisa estar ligado
  if (!motor && !ollamaOk)
    lista.append(
      etapa({
        titulo: t('Ollama (o programa que roda a IA)'),
        situacao: 'falta',
        texto: e.ollama.instalado ? t('Instalado, mas desligado.') : e.plataforma === 'win32' ? t('Não está instalado. O AuGPT instala pelo winget (pacote oficial) ou pelo instalador oficial do site ollama.com.') : t('Não está instalado. No Mac e no Linux a instalação pede senha de administrador; clique para ver como instalar.'),
        progresso: bv.progressoOllama,
        acoes: [e.ollama.instalado ? h('button', { class: 'btn-primario', disabled: bv.ocupado, onclick: ligarOllama }, t('Ligar o Ollama')) : h('button', { class: 'btn-primario', disabled: bv.ocupado, onclick: instalarOllama }, t('Instalar o Ollama'))],
      })
    );

  const escolhido = bv.escolhido === DEPOIS ? null : escolhidoDe(rec);
  const baixando = escolhido && bv.atual === escolhido.nome;
  const linha = ({ valor, titulo, detalhe, direita, pesado = false }) => {
    const radio = h('input', { type: 'radio', name: 'bvModelo', value: valor, disabled: Boolean(bv.atual && bv.atual !== 'busca' && !essenciais(e).some((x) => x.chave === bv.atual)) });
    radio.checked = valor === (escolhido?.nome ?? DEPOIS);
    radio.addEventListener('change', () => {
      bv.escolhido = valor;
      bv.modeloConfirmado = false;
      pintar();
    });
    return h('li', {}, h('label', { class: `bv-linha${pesado ? ' pesado' : ''}` }, radio, h('span', {}, h('b', {}, titulo), detalhe ? h('small', {}, detalhe) : null), h('span', { class: 'r' }, direita)));
  };
  const tamanhoOu = (m) => (temModelo(m.nome) ? h('span', { class: 'bv-ok' }, t('instalado ✓')) : gb(m.downloadGB));
  lista.append(
    h('li', {}, h('ul', { class: 'bv-linhas' },
      linha({ valor: rec.principal.nome, titulo: rec.principal.rotulo, detalhe: `${tt(rec.principal.motivo)}.`, direita: temModelo(rec.principal.nome) ? tamanhoOu(rec.principal) : h('span', {}, h('span', { class: 'bv-tag' }, t('Recomendado')), ` ${gb(rec.principal.downloadGB)}`) }),
      ...rec.alternativas.map((m) => linha({ valor: m.nome, titulo: m.rotulo, detalhe: m.cabe === false ? t('pesado para este PC: ficaria lento') : '', direita: tamanhoOu(m), pesado: m.cabe === false })),
      // o modelo do Pipo, baixado pelo instalador, também pesquisa (09/12: 9,0 contra 8,9 do Qwen 9B nas 8 perguntas
      // da régua de qualidade; mais fraco em comparação e método)
      ...(temModelo(PIPO) && !rec.alternativas.some((m) => m.nome === PIPO) ? [linha({ valor: PIPO, titulo: t('Gemma 4 E2B (o modelo do Jarvis)'), detalhe: t('Já está baixado. Bom nas perguntas do dia a dia; mais fraco em comparações e análises.'), direita: tamanhoOu({ nome: PIPO }) })] : []),
      linha({ valor: DEPOIS, titulo: t('Decidir depois'), detalhe: t('O AuGPT abre sem modelo principal; dá para baixar em Ajustes → Modelos quando quiser.'), direita: '' })
    ))
  );
  if (motor) lista.append(h('li', { class: 'bv-pasta' }, t('Fica em '), h('code', {}, motor.pasta), motor.livreGB != null ? ` · ${t('{gb} livres', { gb: gb(motor.livreGB) })} · ` : ' · ', h('button', { class: 'btn-linha', type: 'button', disabled: bv.ocupado || baixando, onclick: escolherPasta }, t('Escolher outra pasta'))));
  if (baixando && bv.progresso) lista.append(h('li', { class: 'bv-progresso' }, h('div', { class: 'bv-barra', style: `width:${bv.progresso.porcento ?? 0}%` }), h('span', {}, bv.progresso.texto || '')));
  if (escolhido && bv.falhou[escolhido.nome]) lista.append(h('li', { class: 'bv-aviso' }, `⚠ ${bv.falhou[escolhido.nome]}`));

  // o conteúdo adicional (o instalador já baixou; aqui só o que faltar)
  const faltam = essenciais(e).filter((x) => !x.feito);
  if (faltam.length) {
    const agora = faltam.find((x) => x.chave === bv.atual || (x.chave === 'motor' && bv.atual));
    const erros = faltam.filter((x) => bv.falhou[x.chave]);
    lista.append(h('li', { class: 'bv-adicional' },
      erros.length ? `⚠ ${t('Não baixou: {itens}.', { itens: erros.map((x) => x.titulo).join(', ') })}` : t('Baixando o conteúdo adicional: {itens}.', { itens: faltam.map((x) => `${x.titulo} (${x.tamanho})`).join(', ') }),
      agora && bv.progresso && !baixando ? ` ${bv.progresso.texto || ''}` : '',
      erros.length ? h('button', { class: 'btn-linha', type: 'button', onclick: () => { for (const x of erros) delete bv.falhou[x.chave]; prepararSozinho(); } }, t('Tentar de novo')) : null
    ));
  }

  // o botão: baixa o escolhido e segue sozinho quando termina
  const temPrincipal = escolhido && temModelo(escolhido.nome);
  if (bv.modeloConfirmado && temPrincipal && bv.passo === 3) {
    bv.modeloConfirmado = false;
    setTimeout(() => irPara(4), 400);
  }
  const ir = $('bvIr4');
  ir.disabled = Boolean(baixando || (escolhido && !ollamaOk) || (bv.modeloConfirmado && !bv.falhou[escolhido?.nome]));
  ir.textContent = !escolhido || temPrincipal ? t('Continuar') : baixando || bv.modeloConfirmado ? t('Baixando…') : t('Baixar o {rotulo} ({gb})', { rotulo: escolhido.rotulo, gb: gb(escolhido.downloadGB) });
  $('bvFalta').textContent = '';
}

/** Continuar: com o modelo escolhido instalado (ou "decidir depois"), segue; senão, baixa e segue quando terminar. */
function continuarDoPasso2() {
  const e = bv.estado;
  if (!e) return;
  const escolhido = bv.escolhido === DEPOIS ? null : escolhidoDe(e.recomendacao);
  if (!escolhido || temModelo(escolhido.nome)) return irPara(4);
  delete bv.falhou[escolhido.nome];
  bv.modeloConfirmado = true;
  prepararSozinho();
  pintar();
}

async function verificar() {
  // durante os downloads a fila lê o estado: confere de novo sem apagar o que está na tela
  if (!bv.preparando) {
    bv.estado = null;
    pintar();
  }
  try {
    bv.estado = await api.boasVindas.verificar();
  } catch (err) {
    if (!bv.estado) $('bvEtapas').replaceChildren(h('li', { class: 'bv-etapa falta' }, h('i', { class: 'bv-marca' }), h('div', { class: 'bv-conteudo' }, h('b', {}, t('Não consegui verificar o computador')), h('p', {}, String(err.message || err)))));
    return;
  }
  pintar();
  if (bv.passo === 3) prepararSozinho();
}

async function ocupar(tarefa) {
  bv.ocupado = true;
  pintar();
  try {
    await tarefa();
  } finally {
    bv.ocupado = false;
    await verificar();
  }
}

const instalarOllama = () =>
  ocupar(async () => {
    bv.progressoOllama = { texto: t('Começando…'), porcento: 5 };
    pintar();
    const r = await api.boasVindas.instalarOllama();
    bv.progressoOllama = { texto: r.texto, porcento: r.ok ? 100 : 0 };
  });

const ligarOllama = () =>
  ocupar(async () => {
    bv.progressoOllama = { texto: t('Ligando o Ollama…'), porcento: 50 };
    pintar();
    const r = await api.boasVindas.ligarOllama();
    bv.progressoOllama = r.ok ? null : { texto: r.error || t('O Ollama não respondeu.'), porcento: 0 };
  });

// a pasta vale para os próximos downloads (o modelo principal, o maior); confere sem parar a fila
const escolherPasta = async () => {
  const r = await api.boasVindas.escolherPastaModelos();
  if (r?.ok) bv.estado = await api.boasVindas.verificar().catch(() => bv.estado);
  pintar();
};

// progresso que chega do processo principal (canal genérico, ver app-eventos.js api.onEvent)
window.boasVindasEvento = (canal, dados = {}) => {
  if ($('boasVindas').hidden) return;
  if (canal === 'ollama-instalacao-progresso') bv.progressoOllama = { texto: dados.texto, porcento: dados.porcento ?? bv.progressoOllama?.porcento ?? 30 };
  else if (canal === 'ollama-pull-progresso' && bv.atual) {
    const pct = dados.total && dados.completed != null ? Math.min(100, Math.round((dados.completed / dados.total) * 100)) : null;
    bv.progresso = { texto: dados.status || (pct != null ? `${pct}%` : '…'), porcento: pct ?? bv.progresso?.porcento ?? 0 };
  } else if (canal === 'runtime-searxng-progresso' && bv.atual === 'busca') bv.progresso = { texto: (typeof FASES_SX_EMBUTIDO !== 'undefined' && FASES_SX_EMBUTIDO[dados.fase]) || dados.fase, porcento: 50 };
  else return;
  pintar();
};

/* ============================ passo 3: tudo pronto ============================ */

const EXEMPLOS = ['teste minha internet', 'qual a configuração do meu pc?', 'Quais os melhores fones intra-auriculares para PUBG até R$ 300?'];

function pintarPronto() {
  const nome = $('bvNome').value.trim();
  $('bvProntoTitulo').textContent = nome ? t('Tudo pronto, {nome}!', { nome }) : t('Tudo pronto!');
  $('bvExemplos').replaceChildren(
    ...EXEMPLOS.map((ex) =>
      h('button', { type: 'button', class: 'bv-exemplo', onclick: () => concluir(t(ex)) }, h('span', { class: 'bv-exemplo-seta', 'aria-hidden': 'true' }, '↑'), t(ex))
    )
  );
}

/* ============================ o Pipo na escolha do modelo (09/12) ============================ */
/*
 * Davi: "para as pessoas que escolheram no instalador baixar o Gemma 4 E2B, o PIPO já deveria começar a funcionar na tela
 * de seleção dos modelos principais, dessa forma ele já poderia começar a tirar as dúvidas nessa tela". Uma conversa
 * curta ao lado da lista: escrita ou pela voz (renderer/escuta.js manda para cá); a resposta é falada desde a primeira
 * frase (pipo:perguntar no processo principal). Os dados que ele usa são os da tela.
 */
const pipo = { historico: [], cumprimentou: false, pensando: false };

function contextoDaEscolha() {
  const e = bv.estado;
  if (!e) return '';
  const c = e.computador;
  const rec = e.recomendacao;
  const placa = c.gpus?.length ? c.gpus.map((g) => `${g.nome} com ${g.vramGB} GB`).join(', ') : 'sem placa de vídeo dedicada';
  const escolhido = bv.escolhido === DEPOIS ? null : escolhidoDe(rec);
  const linhas = [rec.principal, ...rec.alternativas, ...(temModelo(PIPO) ? [{ nome: PIPO, rotulo: 'Gemma 4 E2B (o próprio Jarvis; bom no dia a dia, mais fraco em comparações e análises)', downloadGB: 3.4 }] : [])].map(
    (m) => `- ${m.rotulo}: ${temModelo(m.nome) ? 'já instalado' : `${m.downloadGB} GB para baixar`}${m.nome === rec.principal.nome ? `; RECOMENDADO porque ${rec.principal.motivo}` : ''}${m.cabe === false ? '; pesado para este computador (ficaria lento)' : ''}`
  );
  return [`Computador: ${placa}; ${c.ramTotalGB} GB de RAM.`, `Marcado agora: ${escolhido ? escolhido.rotulo : 'decidir depois'}.`, 'Modelos:', ...linhas].join('\n');
}

function balao(quem, texto) {
  const b = h('div', { class: `bv-balao ${quem}` }, texto);
  $('bvPipoConversa').append(b);
  $('bvPipoConversa').scrollTop = $('bvPipoConversa').scrollHeight;
  return b;
}

const vaiFalar = async () => window.i18n?.idioma !== 'en' && (await api.voz.estado().catch(() => ({}))).instalada === true;

window.pipoNaBoasVindas = {
  // a conversa existe com o modelo leve escolhido (o Pipo baixado no instalador ou em Ajustes)
  ativo: () => !$('boasVindas').hidden && bv.passo === 3 && Boolean(bv.cfg?.modeloDaVoz),
  async mostrar() {
    $('bvPipoAjuda').hidden = !bv.cfg?.modeloDaVoz;
    if ($('bvPipoAjuda').hidden || pipo.cumprimentou) return;
    pipo.cumprimentou = true;
    const nome = $('bvNome').value.trim();
    const oi = t('Oi{nome}! Ficou em dúvida sobre qual escolher? Pode me perguntar aqui ou falar comigo.', { nome: nome ? `, ${nome}` : '' });
    balao('pipo', oi);
    if (await vaiFalar()) window.falaPorVoz?.falar(oi, { resumir: false });
  },
  async perguntar(texto) {
    texto = String(texto || '').trim();
    if (!texto || pipo.pensando) return;
    pipo.pensando = true;
    $('bvPipoOrb').classList.add('pensando');
    balao('voce', texto);
    const resposta = balao('pipo', '…');
    const r = await api.voz.pipo({ pergunta: texto, contexto: contextoDaEscolha(), historico: pipo.historico, falar: await vaiFalar() }).catch((err) => ({ ok: false, error: err.message }));
    resposta.textContent = r?.ok && r.resposta ? r.resposta : t('Não consegui responder agora. Tente de novo em instantes.');
    if (r?.ok && r.resposta) pipo.historico.push({ role: 'user', content: texto }, { role: 'assistant', content: r.resposta });
    $('bvPipoOrb').classList.remove('pensando');
    pipo.pensando = false;
  },
};
$('bvPipoForm').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const texto = $('bvPipoPergunta').value;
  $('bvPipoPergunta').value = '';
  window.pipoNaBoasVindas.perguntar(texto);
});

/* ============================ navegação ============================ */

function irPara(passo) {
  bv.passo = passo;
  for (const n of [1, 2, 3, 4]) $(`bvTela${n}`).hidden = n !== passo;
  abrirMenuDoIdioma(false);
  $('bvPassos').querySelectorAll('li').forEach((li) => {
    const n = Number(li.dataset.passo);
    li.classList.toggle('feito', n < passo);
    li.classList.toggle('atual', n === passo);
  });
  $('boasVindas').scrollTop = 0;
  if (passo === 2) {
    pintarPipo();
    setTimeout(() => $('bvNome').focus(), 50);
  }
  if (passo === 3) {
    if (bv.estado) {
      pintar(); // refeito no idioma de agora
      prepararSozinho();
    } else verificar();
    window.pipoNaBoasVindas?.mostrar();
  }
  if (passo === 4) pintarPronto();
}

async function abrirBoasVindas() {
  try {
    const cfg = await api.config.get();
    bv.idioma = cfg.idioma || '';
    $('bvNome').value = cfg.nomeDoUsuario || '';
    bv.cfg = cfg;
  } catch {
    /* começa em branco */
  }
  $('boasVindas').hidden = false;
  document.body.classList.add('com-boas-vindas');
  pintarIdioma();
  irPara(1);
  verificar(); // já confere o computador enquanto a pessoa lê o passo 1
}

/*
 * O Pipo (09/12, Davi: "como acabamos de implementar o PIPO faz sentido que ele seja chamado de PIPO… depois se o usuário
 * quiser alterar o nome ele pode ir nas configurações"): sem campo de nome do assistente — a tela apresenta o Pipo e diz
 * como chamar. Sem o modelo leve (não baixado no instalador), diz onde ligar.
 */
function pintarPipo() {
  const cfg = bv.cfg || {};
  const ativo = Boolean(cfg.modeloDaVoz);
  const nome = !cfg.nomeDaChamada || /^(gpt|augpt)$/i.test(cfg.nomeDaChamada) ? 'Jarvis' : cfg.nomeDaChamada;
  $('bvPipoCartao').classList.toggle('dormindo', !ativo);
  $('bvPipoTexto').textContent = ativo
    ? t('Ele conversa com você pela voz enquanto o AuGPT pesquisa. É só chamar: "{nome}, vai chover amanhã?". No próximo passo ele já tira suas dúvidas. Dá para trocar o nome em Ajustes.', { nome })
    : t('Ele não foi baixado no instalador. Quando quiser conversar pela voz, ele fica em Ajustes → Voz.');
}

function fecharBoasVindas() {
  $('boasVindas').hidden = true;
  document.body.classList.remove('com-boas-vindas');
}

/** Fecha a boas-vindas gravando o nome e o idioma; com `pedido`, já o põe na caixa de mensagem. */
async function concluir(pedido) {
  const modelo = bv.escolhido === DEPOIS ? '' : bv.escolhido || bv.estado?.recomendacao?.principal?.nome;
  const pronto = bv.passo === 4;
  const nome = $('bvNome').value.trim();
  // o Pipo (09/12): na primeira vez, quem ainda chama pelo nome de fábrica ("GPT") passa a chamar o Pipo
  const nomeAssistente = bv.cfg && bv.cfg.boasVindasConcluida !== true && (!bv.cfg.nomeDaChamada || /^gpt$/i.test(bv.cfg.nomeDaChamada)) ? 'Jarvis' : '';
  try {
    if (pronto) await api.boasVindas.concluir({ modelo, nome, idioma: bv.idioma });
    else await api.config.set({ boasVindasConcluida: true, nomeDoUsuario: nome, idioma: bv.idioma });
    // o nome que chama pela voz: vazio deixa como está
    if (nomeAssistente) await api.config.set({ nomeDaChamada: nomeAssistente });
  } catch {
    /* abre de novo na próxima vez */
  }
  fecharBoasVindas();
  if (typeof carregarConfig === 'function') await carregarConfig();
  if (typeof carregarModelos === 'function') await carregarModelos();
  if (pedido && typeof el !== 'undefined' && el.aEntrada) {
    el.aEntrada.value = pedido;
    el.aEntrada.dispatchEvent(new Event('input'));
    el.aEntrada.focus();
  }
}

$('bvIr2').addEventListener('click', () => irPara(2));
$('bvIr3').addEventListener('click', () => irPara(3));
$('bvIr4').addEventListener('click', continuarDoPasso2);
$('bvVoltar1').addEventListener('click', () => irPara(1));
$('bvVoltar2').addEventListener('click', () => irPara(2));
$('bvVoltar3').addEventListener('click', () => irPara(3));
$('bvVerificar').addEventListener('click', () => {
  bv.falhou = {};
  verificar();
});
$('bvNome').addEventListener('keydown', (e) => e.key === 'Enter' && irPara(3));
// pular também conta como visto: não abre de novo sozinha (continua em Ajustes); guarda o nome e o idioma
$('bvPular').addEventListener('click', () => concluir());
$('bvConcluir').addEventListener('click', () => concluir());
$('btnAbrirBoasVindas')?.addEventListener('click', abrirBoasVindas);

// primeira abertura: abre enquanto a boas-vindas não foi concluída nem pulada.
// 15/10: antes dependia de "sem modelo", mas o app escolhe um modelo sozinho ao
// abrir — num PC que já tinha o Ollama, a tela nunca aparecia
(async () => {
  try {
    const cfg = await api.config.get();
    if (cfg.boasVindasConcluida !== true) abrirBoasVindas();
  } catch {
    /* sem config legível: a tela inicial de sempre */
  }
})();
