'use strict';

/* Tela de boas-vindas (15/10; refeita em 22/10 em tela cheia e em 3 passos, pedido do Davi).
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
});

// trocar o idioma refaz o que é montado pelo código (o texto fixo o i18n troca sozinho)
window.addEventListener('idioma', () => {
  if ($('boasVindas').hidden) return;
  pintarIdioma();
  if (bv.passo === 2) pintar();
  if (bv.passo === 3) pintarPronto();
});

/* ============================ passo 2: o modelo principal e o conteúdo adicional ============================ */
/*
 * 08/12 (Davi: "deveria-mos apenas deixar a escolha 'com recomendação' para o modelo de IA principal, o restante que 'faz
 * o augpt funcionar' deveria instalar automaticamente… claro que deveriamos deixar claro o que estamos baixando e o
 * porque"): a única escolha é o modelo principal. O motor, os dois modelos de apoio e a busca baixam sozinhos ao chegar
 * neste passo, um de cada vez, cada um com o tamanho e o porquê. Voz, YouTube, texto de imagens e criar imagens ficam
 * em Ajustes → Componentes.
 */

const escolhidoDe = (rec) => [rec.principal, ...rec.alternativas].find((m) => m.nome === (bv.escolhido || rec.principal.nome)) || rec.principal;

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

function pintar() {
  const e = bv.estado;
  const lista = $('bvEtapas');
  lista.replaceChildren();
  if (!e) {
    lista.append(h('li', { class: 'bv-carregando' }, t('Verificando o computador…')));
    $('bvIr3').disabled = true;
    return;
  }
  const c = e.computador;
  const rec = e.recomendacao;
  const gpu = c.gpus?.length ? c.gpus.map((g) => `${g.nome} · ${gb(g.vramGB)}`).join(', ') : t('nenhuma placa de vídeo com memória dedicada encontrada');

  // 1. computador
  lista.append(
    etapa({
      titulo: t('Seu computador'),
      situacao: rec.avisos.length ? 'aviso' : 'ok',
      corpo: [
        h('ul', { class: 'bv-ficha' },
          h('li', {}, h('span', {}, t('Processador')), c.cpu || '—', ` (${t('{n} núcleos', { n: c.nucleos })})`),
          h('li', {}, h('span', {}, t('Memória RAM')), gb(c.ramTotalGB)),
          h('li', {}, h('span', {}, t('Placa de vídeo')), gpu),
          h('li', {}, h('span', {}, t('Espaço livre')), c.discoLivreGB != null ? t('{gb} (disco dos modelos)', { gb: gb(c.discoLivreGB) }) : '—')
        ),
        ...rec.avisos.map((a) => h('p', { class: 'bv-aviso' }, `⚠ ${tt(a)}`)),
      ],
    })
  );

  // 2. só sem o motor próprio (quem trocou para o Ollama em Ajustes): o Ollama precisa estar ligado
  const motor = e.motor;
  const ollamaOk = Boolean(motor) || e.ollama.online;
  if (!motor)
    lista.append(
      etapa({
        titulo: t('Ollama (o programa que roda a IA)'),
        situacao: ollamaOk ? 'ok' : 'falta',
        texto: ollamaOk
          ? t('Instalado e ligado.')
          : e.ollama.instalado
            ? t('Instalado, mas desligado.')
            : e.plataforma === 'win32'
              ? t('Não está instalado. O AuGPT instala pelo winget (pacote oficial) ou pelo instalador oficial do site ollama.com.')
              : t('Não está instalado. No Mac e no Linux a instalação pede senha de administrador; clique para ver como instalar.'),
        progresso: bv.progressoOllama,
        acoes: ollamaOk
          ? []
          : e.ollama.instalado
            ? [h('button', { class: 'btn-primario', disabled: bv.ocupado, onclick: ligarOllama }, t('Ligar o Ollama'))]
            : [h('button', { class: 'btn-primario', disabled: bv.ocupado, onclick: instalarOllama }, t('Instalar o Ollama'))],
      })
    );

  // 3. o modelo principal: a única escolha, já com a recomendação marcada
  const escolhido = escolhidoDe(rec);
  const temPrincipal = temModelo(escolhido.nome);
  const baixandoPrincipal = bv.atual === escolhido.nome;
  const seletor = h('select', { class: 'bv-seletor', 'aria-label': t('Outro modelo principal'), disabled: baixandoPrincipal },
    ...[rec.principal, ...rec.alternativas].map((m) => {
      const op = h('option', { value: m.nome }, `${m.rotulo} · ${gb(m.downloadGB)}${m.nome === rec.principal.nome ? t(' · recomendado') : m.cabe === false ? t(' · pesado para este PC') : ''}${temModelo(m.nome) ? ' ✓' : ''}`);
      if (m.nome === escolhido.nome) op.selected = true;
      return op;
    })
  );
  seletor.addEventListener('change', () => {
    bv.escolhido = seletor.value;
    bv.modeloConfirmado = false;
    pintar();
  });
  const erroPrincipal = bv.falhou[escolhido.nome];
  lista.append(
    etapa({
      titulo: t('Modelo de IA principal'),
      situacao: temPrincipal ? 'ok' : 'falta',
      texto: t('Recomendado para este PC: {rotulo} — {motivo}.', { rotulo: rec.principal.rotulo, motivo: tt(rec.principal.motivo) }),
      corpo: [
        h('label', { class: 'bv-outro' }, t('Modelo principal: '), seletor),
        motor ? h('p', { class: 'bv-pasta' }, t('Fica em '), h('code', {}, motor.pasta), motor.livreGB != null ? h('small', {}, ` · ${t('{gb} livres', { gb: gb(motor.livreGB) })} · `) : ' · ', h('button', { class: 'btn-linha', type: 'button', disabled: bv.ocupado || baixandoPrincipal, onclick: escolherPasta }, t('Escolher outra pasta'))) : null,
        erroPrincipal ? h('p', { class: 'bv-aviso' }, `⚠ ${erroPrincipal}`) : null,
      ],
      progresso: baixandoPrincipal ? bv.progresso : null,
      acoes: temPrincipal || baixandoPrincipal
        ? []
        : erroPrincipal
          ? [h('button', { class: 'btn-primario', onclick: () => tentarDeNovo(escolhido.nome) }, t('Tentar de novo'))]
          : bv.modeloConfirmado
            ? [h('span', { class: 'bv-modelo-papel' }, t('na fila — baixa depois do conteúdo adicional'))]
            : [h('button', { class: 'btn-primario', disabled: !ollamaOk, onclick: () => { bv.modeloConfirmado = true; prepararSozinho(); pintar(); } }, t('Baixar o {rotulo} ({gb})', { rotulo: escolhido.rotulo, gb: gb(escolhido.downloadGB) }))],
    })
  );

  // 4. o conteúdo adicional: baixa sozinho, cada um com o tamanho e o porquê
  const itens = essenciais(e);
  const situacaoDe = (x) => {
    if (x.feito) return h('span', { class: 'bv-instalado' }, t('pronto ✓'));
    if (bv.falhou[x.chave]) return h('button', { class: 'btn-secundario', title: bv.falhou[x.chave], onclick: () => tentarDeNovo(x.chave) }, t('falhou — tentar de novo'));
    if (bv.atual === x.chave || (x.chave === 'motor' && bv.atual && bv.atual !== 'busca')) return h('span', { class: 'bv-modelo-papel' }, t('baixando…'));
    if (!x.baixar && x.chave !== 'motor') return h('span', { class: 'bv-modelo-papel' }, t('precisa do Ollama ligado'));
    return h('span', { class: 'bv-modelo-papel' }, t('na fila'));
  };
  const erros = itens.filter((x) => bv.falhou[x.chave]);
  lista.append(
    etapa({
      titulo: t('Conteúdo adicional'),
      situacao: itens.every((x) => x.feito) ? 'ok' : erros.length ? 'aviso' : 'falta',
      texto: t('Baixa sozinho, um de cada vez: é o que faz o AuGPT funcionar. Tudo vem dos sites oficiais e fica neste computador.'),
      corpo: [
        h('ul', { class: 'bv-modelos' },
          ...itens.map((x) => h('li', { class: 'bv-modelo' }, h('span', { class: 'bv-modelo-nome' }, x.titulo, h('small', {}, ` · ${x.tamanho}`), h('br'), h('small', {}, x.porque)), situacaoDe(x)))
        ),
        ...erros.map((x) => h('p', { class: 'bv-aviso' }, `⚠ ${x.titulo}: ${bv.falhou[x.chave]}`)),
      ],
      progresso: itens.some((x) => x.chave === bv.atual) ? bv.progresso : null,
    })
  );
  lista.append(h('li', { class: 'bv-nota' }, t('Voz, vídeos do YouTube, texto de imagens e criar imagens são opcionais: ficam em Ajustes → Componentes, quando quiser.')));

  const pronto = ollamaOk && temPrincipal && temModelo(rec.embedding.nome);
  $('bvIr3').disabled = !pronto;
  $('bvFalta').textContent = pronto ? '' : bv.preparando ? t('Baixando — dá para continuar quando o modelo principal terminar.') : motor ? t('Falta o modelo principal. Dá para pular e preparar depois em Ajustes.') : t('Falta o essencial: o Ollama ligado e os dois modelos. Dá para pular e preparar depois em Ajustes.');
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
  if (bv.passo === 2) prepararSozinho();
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

/* ============================ navegação ============================ */

function irPara(passo) {
  bv.passo = passo;
  for (const n of [1, 2, 3]) $(`bvTela${n}`).hidden = n !== passo;
  $('bvPassos').querySelectorAll('li').forEach((li) => {
    const n = Number(li.dataset.passo);
    li.classList.toggle('feito', n < passo);
    li.classList.toggle('atual', n === passo);
  });
  $('boasVindas').scrollTop = 0;
  if (passo === 2) {
    if (bv.estado) {
      pintar(); // refeito no idioma de agora
      prepararSozinho();
    } else verificar();
  }
  if (passo === 3) pintarPronto();
}

async function abrirBoasVindas() {
  try {
    const cfg = await api.config.get();
    bv.idioma = cfg.idioma || '';
    $('bvNome').value = cfg.nomeDoUsuario || '';
    $('bvNomeAssistente').value = cfg.nomeDaChamada && !/^gpt$/i.test(cfg.nomeDaChamada) ? cfg.nomeDaChamada : '';
  } catch {
    /* começa em branco */
  }
  pintarNomesSugeridos();
  $('boasVindas').hidden = false;
  document.body.classList.add('com-boas-vindas');
  pintarIdioma();
  irPara(1);
  verificar(); // já confere o computador enquanto a pessoa lê o passo 1
}

/** As sugestões de nome do assistente (renderer/voz.js): um clique preenche o campo. */
function pintarNomesSugeridos() {
  const lista = $('bvNomesSugeridos');
  lista.textContent = '';
  for (const nome of window.vozDoUsuario?.nomesSugeridos || ['Jarvis', 'Nexus', 'Sexta-feira', 'Aurora']) {
    const b = h('button', { type: 'button', class: 'chip-nome' }, nome);
    b.addEventListener('click', () => {
      $('bvNomeAssistente').value = nome;
      lista.querySelectorAll('.chip-nome').forEach((x) => x.classList.toggle('ativo', x === b));
    });
    lista.append(b);
  }
}

function fecharBoasVindas() {
  $('boasVindas').hidden = true;
  document.body.classList.remove('com-boas-vindas');
}

/** Fecha a boas-vindas gravando o nome e o idioma; com `pedido`, já o põe na caixa de mensagem. */
async function concluir(pedido) {
  const modelo = bv.escolhido || bv.estado?.recomendacao?.principal?.nome;
  const pronto = bv.passo === 3;
  const nome = $('bvNome').value.trim();
  const nomeAssistente = $('bvNomeAssistente').value.trim().slice(0, 30);
  try {
    if (pronto) await api.boasVindas.concluir({ modelo, nome, idioma: bv.idioma });
    else await api.config.set({ boasVindasConcluida: true, nomeDoUsuario: nome, idioma: bv.idioma });
    // o nome que chama pela voz: vazio deixa como está
    if (nomeAssistente) await api.config.set({ nomeDaChamada: /^(ei )?gpt$/i.test(nomeAssistente) ? 'GPT' : nomeAssistente });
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
$('bvVoltar1').addEventListener('click', () => irPara(1));
$('bvVoltar2').addEventListener('click', () => irPara(2));
$('bvVerificar').addEventListener('click', () => {
  bv.falhou = {};
  verificar();
});
$('bvNome').addEventListener('keydown', (e) => e.key === 'Enter' && irPara(2));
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
