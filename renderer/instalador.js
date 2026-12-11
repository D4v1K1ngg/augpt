'use strict';

/* O instalador da primeira abertura (09/12, Davi: "vamos manter a identidade visual… os modelos de embeddings, SearXNG
 * serão instalados de forma automática… o reranker deverá aparecer como uma escolha opcional… depois fica o Gemma 4 E2B
 * como 'PIPO'… selecionar ou não"). Cinco páginas: boas-vindas, onde guardar os modelos, o que vai ser baixado (o que
 * faz o AuGPT funcionar vem junto; o Pipo e o reordenador são escolha), instalando (um de cada vez, com o Pipo
 * acordando quando a parte dele chega) e pronto — que abre o app na boas-vindas, onde fica a escolha do modelo principal.
 * Os downloads são os mesmos do app (ollama:pull no motor próprio, searxngRuntime, componentes), com o progresso pelos
 * eventos de sempre (electron/main.js enviar também manda para esta janela). */

const api = window.augpt;
const $ = (id) => document.getElementById(id);
const t = (pt, vars) => (window.i18n ? window.i18n.tr(pt, vars) : pt);
const PIPO = 'gemma4:e2b-it-qat';
const NEXT = ['Começar', 'Continuar', 'Instalar', 'Instalando…', 'Abrir o AuGPT'];

const est = { pagina: 0, verif: null, inst: null, rodando: false, atual: null, fracao: 0, feitos: new Set(), jaTinha: new Set(), falhas: {}, ultimoLog: '' };

const mbDe = (x) => Number(String(x ?? '').replace(/[^\d.]/g, '')) || 0;
const tamanho = (mb) => (mb >= 1000 ? `${String(Math.round(mb / 100) / 10).replace('.', window.i18n?.idioma === 'en' ? '.' : ',')} GB` : `${Math.round(mb)} MB`);
const temModelo = (nome) => est.feitos.has(nome) || (est.verif?.modelos || []).some((m) => m === nome || m === `${nome}:latest`);

/** Tudo o que pode ser baixado aqui, na ordem: { chave, titulo, porque, mb, feito, baixar, opcional } */
function itens() {
  const v = est.verif;
  const i = est.inst;
  if (!v || !i) return [];
  const rec = v.recomendacao;
  const modelo = (m, porque) => ({ chave: m.nome, titulo: m.rotulo, porque, mb: m.downloadGB * 1000, feito: temModelo(m.nome), baixar: () => api.ollama.pull(m.nome) });
  const p = i.pipo;
  const lista = [
    ...(v.motor ? [{ chave: 'motor', titulo: v.motor.nvidia ? t('Motor de IA (llama.cpp para placas NVIDIA)') : t('Motor de IA (llama.cpp)'), porque: t('o programa que roda os modelos de IA dentro do AuGPT'), mb: v.motor.programaMB, feito: v.motor.programa, baixar: () => api.instalador.motor() }] : []),
    modelo(rec.embedding, t('encontra, dentro das páginas lidas, os trechos que respondem à pergunta')),
    ...(rec.memoria ? [modelo(rec.memoria, t('a memória das conversas e a procura nos seus arquivos'))] : []),
    { chave: 'busca', titulo: t('Busca na web (SearXNG)'), porque: t('pesquisa em vários buscadores ao mesmo tempo, sem conta e sem rastreio'), mb: 130, feito: Boolean(v.busca?.instalado), baixar: () => api.searxngRuntime.instalar() },
  ];
  if ($('oPipo').checked) {
    lista.push(
      { chave: PIPO, titulo: 'Gemma 4 E2B', pipo: true, mb: p.modeloMB, feito: temModelo(PIPO), baixar: () => api.ollama.pull(PIPO) },
      ...(p.voz ? [{ chave: 'voz', titulo: t('a voz do Jarvis'), pipo: true, mb: p.voz.tamanhoMB || 410, feito: p.voz.instalada === true, baixar: () => api.voz.instalar() }] : []),
      ...(p.ditado ? [
        { chave: 'ditado', titulo: t('o ouvido do Jarvis (Whisper)'), pipo: true, mb: mbDe(p.ditado.tamanho), feito: p.ditado.instalado === true, baixar: () => api.ditado.instalar() },
        { chave: 'escuta', titulo: t('a escuta da chamada'), pipo: true, mb: mbDe(p.ditado.tamanhoDaEscuta), feito: p.ditado.escutaModelos?.small === true, baixar: () => api.ditado.instalarEscuta('small') },
      ] : [])
    );
  }
  if ($('oRer').checked) lista.push({ chave: 'reranker', titulo: t('Reordenador de trechos'), mb: i.reranker.tamanhoMB, feito: i.reranker.instalado === true, baixar: () => api.componentes.instalarReranker() });
  return lista.map((x) => ({ ...x, feito: x.feito || est.feitos.has(x.chave) }));
}

/* ---------------- páginas ---------------- */

function ir(n) {
  est.pagina = n;
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('on', Number(p.dataset.p) === n));
  $('dash').replaceChildren(...[0, 1, 2, 3, 4].map((i) => Object.assign(document.createElement('i'), { className: i === n ? 'on' : i < n ? 'done' : '' })));
  $('seguirTxt').textContent = t(NEXT[n]);
  $('bSeguir').disabled = n === 3 || (n > 0 && !est.verif);
  $('bVoltar').style.visibility = n > 0 && n < 3 ? 'visible' : 'hidden';
  $('terms').style.display = n === 0 ? '' : 'none';
  if (n === 1) pintarPasta();
  if (n === 2) pintarLista();
  if (n === 3) instalar();
  if (n === 4) terminar();
}

function pintarPasta() {
  const m = est.verif?.motor;
  $('pasta').textContent = m?.pasta || '—';
  $('bPasta').hidden = !m;
  const precisa = itens().filter((x) => !x.feito).reduce((s, x) => s + x.mb, 0) / 1000 + 6; // + um modelo principal médio
  const livre = m?.livreGB;
  $('livre').textContent = livre == null ? '' : livre < precisa ? t('Pouco espaço: {livre} livres; o AuGPT precisa de uns {gb} com o modelo principal.', { livre: tamanho(livre * 1000), gb: tamanho(precisa * 1000) }) : t('{livre} livres neste disco.', { livre: tamanho(livre * 1000) });
  $('livre').classList.toggle('aviso', livre != null && livre < precisa);
}

function pintarLista() {
  const lista = itens();
  const auto = lista.filter((x) => !x.pipo && x.chave !== 'reranker');
  const linha = (titulo, porque, direita) => {
    const l = document.createElement('div');
    l.className = 'row fixo';
    const span = document.createElement('span');
    const b = document.createElement('b');
    b.textContent = titulo;
    const s = document.createElement('small');
    s.textContent = porque;
    span.append(b, s);
    const r = document.createElement('span');
    r.className = `r${direita.ok ? ' ok' : ''}`;
    r.textContent = direita.texto;
    l.append(span, r);
    return l;
  };
  $('automaticos').replaceChildren(...auto.map((x) => linha(x.titulo, x.porque, x.feito ? { texto: t('já instalado ✓'), ok: true } : { texto: tamanho(x.mb) })));
  const i = est.inst;
  const pipoMB = [i.pipo.modeloMB, i.pipo.voz?.instalada ? 0 : i.pipo.voz?.tamanhoMB || 0, i.pipo.ditado?.instalado ? 0 : mbDe(i.pipo.ditado?.tamanho), i.pipo.ditado?.escutaModelos?.small ? 0 : mbDe(i.pipo.ditado?.tamanhoDaEscuta)].reduce((s, x) => s + x, temModelo(PIPO) ? -i.pipo.modeloMB : 0);
  $('tPipo').textContent = pipoMB > 0 ? tamanho(pipoMB) : t('já instalado ✓');
  $('tRer').textContent = i.reranker.instalado ? t('já instalado ✓') : tamanho(i.reranker.tamanhoMB);
  const total = lista.filter((x) => !x.feito).reduce((s, x) => s + x.mb, 0);
  $('total').textContent = total ? t('Total para baixar: {tamanho}. O modelo principal, o que faz as pesquisas, você escolhe depois, dentro do app.', { tamanho: tamanho(total) }) : t('Tudo já está instalado. O modelo principal você escolhe depois, dentro do app.');
}

/* ---------------- instalando ---------------- */

const TOTAL_ARCO = 515;
function progresso() {
  // só o que esta instalação baixa (o que já estava no PC não conta para o anel)
  const lista = itens().filter((x) => !est.jaTinha.has(x.chave));
  const total = lista.reduce((s, x) => s + x.mb, 0) || 1;
  const feito = lista.reduce((s, x) => s + (x.feito || est.falhas[x.chave] ? x.mb : x.chave === est.atual ? x.mb * est.fracao : 0), 0);
  const pc = Math.min(100, Math.round((feito / total) * 100));
  $('pct').textContent = `${pc}%`;
  $('arc').style.strokeDashoffset = TOTAL_ARCO * (1 - pc / 100);
}

function registrar(texto) {
  texto = String(texto || '').trim();
  // "baixando 41%" e "baixando 42%" são a mesma linha: troca a última em vez de empilhar
  const semNumero = texto.replace(/[\d.,]+\s*(%|MB|GB)/g, '');
  const log = $('log');
  if (!texto) return;
  if (semNumero === est.ultimoLog && log.lastChild) log.lastChild.textContent = texto;
  else {
    const d = document.createElement('div');
    d.textContent = texto;
    log.append(d);
    while (log.children.length > 4) log.firstChild.remove();
  }
  est.ultimoLog = semNumero;
}

function acordar() {
  const p = $('pipo');
  if (!p.classList.contains('sleep')) return;
  p.classList.remove('sleep');
  $('zz').style.display = 'none';
  p.animate([{ scale: 1 }, { scale: 1.12 }, { scale: 0.96 }, { scale: 1 }], { duration: 600 });
  $('iTitulo').textContent = t('Oi! Já acordei');
}

async function instalar() {
  if (est.rodando) return;
  est.rodando = true;
  est.jaTinha = new Set(itens().filter((x) => x.feito).map((x) => x.chave));
  $('iTitulo').textContent = t('Instalando');
  registrar(`> ${est.verif.motor?.pasta || ''}`);
  for (;;) {
    const x = itens().find((y) => !y.feito && !est.falhas[y.chave]);
    if (!x) break;
    est.atual = x.chave;
    est.fracao = 0;
    $('iSub').textContent = x.pipo ? t('Acordando o Jarvis: {o}', { o: x.titulo }) : t('Baixando {o}', { o: x.titulo });
    registrar(t('baixando {o}', { o: x.titulo }));
    progresso();
    const r = await x.baixar().catch((err) => ({ ok: false, error: err.message }));
    if (r?.ok) {
      est.feitos.add(x.chave);
      registrar(`${x.titulo} ✓`);
    } else {
      est.falhas[x.chave] = r?.error || t('o download falhou');
      registrar(`${x.titulo}: ${est.falhas[x.chave]}`);
    }
    est.atual = null;
    if (x.pipo && itens().filter((y) => y.pipo).every((y) => y.feito)) acordar();
    progresso();
  }
  est.rodando = false;
  // o que o app vê agora (o busca/o motor instalados, os modelos baixados), para a página final
  est.verif = await api.boasVindas.verificar().catch(() => est.verif);
  setTimeout(() => ir(4), 700);
}

api.onEvent(({ canal, dados = {} } = {}) => {
  if (!est.atual) return;
  let texto = '';
  if (canal === 'ollama-pull-progresso') {
    texto = dados.status;
    if (dados.total && dados.completed != null) est.fracao = Math.min(1, dados.completed / dados.total);
  } else if (['voz-progresso', 'ditado-progresso', 'reranker-progresso'].includes(canal)) {
    texto = dados.texto;
    if (dados.porcento != null) est.fracao = Math.min(1, dados.porcento / 100);
  } else if (canal === 'runtime-searxng-progresso') {
    texto = dados.texto || dados.fase;
    est.fracao = Math.max(est.fracao, 0.5);
  } else return;
  registrar(texto);
  progresso();
});

/* ---------------- pronto ---------------- */

function terminar() {
  const pipo = $('oPipo').checked && itens().filter((x) => x.pipo).every((x) => x.feito);
  if ($('oPipo').checked && !pipo) $('pipo2').classList.remove('happy');
  $('fimSub').textContent = pipo
    ? t('O Jarvis já está acordado. Falta só escolher o modelo principal, o que faz as pesquisas: é a primeira coisa que o app mostra.')
    : t('Falta só escolher o modelo principal, o que faz as pesquisas: é a primeira coisa que o app mostra.');
  const falhas = itens().filter((x) => est.falhas[x.chave]);
  $('falhas').replaceChildren(
    ...falhas.map((x) => {
      const l = document.createElement('div');
      l.className = 'row';
      const s = document.createElement('span');
      const b = document.createElement('b');
      b.textContent = t('{o} não baixou', { o: x.titulo });
      const sm = document.createElement('small');
      sm.textContent = est.falhas[x.chave];
      s.append(b, sm);
      l.append(s);
      return l;
    }),
    ...(falhas.length
      ? [Object.assign(document.createElement('button'), { className: 'mini', textContent: t('Tentar de novo'), onclick: () => {
          est.falhas = {};
          ir(3);
        } })]
      : [])
  );
  if (!falhas.length) faiscas();
}

function faiscas() {
  const w = document.querySelector('.win');
  const h = $('pipo2').getBoundingClientRect();
  const r = w.getBoundingClientRect();
  for (let i = 0; i < 30; i++) {
    const s = document.createElement('span');
    s.className = 'spark';
    s.style.left = `${h.left - r.left + h.width / 2}px`;
    s.style.top = `${h.top - r.top + h.height / 2}px`;
    const a = Math.random() * 6.28;
    const d = 80 + Math.random() * 120;
    s.style.setProperty('--dx', `${Math.cos(a) * d}px`);
    s.style.setProperty('--dy', `${Math.sin(a) * d}px`);
    w.append(s);
    s.addEventListener('animationend', () => s.remove());
  }
}

/* ---------------- controles ---------------- */

$('bSeguir').addEventListener('click', async () => {
  if (est.pagina === 1) api.instalador.opcoes({ atalho: $('oAtalho').checked, comWindows: $('oWindows').checked }).catch(() => {});
  if (est.pagina < 4) return ir(est.pagina + 1);
  $('bSeguir').disabled = true;
  const pipo = $('oPipo').checked && itens().filter((x) => x.pipo).every((x) => x.feito);
  await api.instalador.concluir({ pipo });
});
$('bVoltar').addEventListener('click', () => ir(est.pagina - 1));
$('bMin').addEventListener('click', () => api.instalador.janela('minimizar'));
$('bClose').addEventListener('click', () => api.instalador.janela('fechar'));
$('bPasta').addEventListener('click', async () => {
  const r = await api.boasVindas.escolherPastaModelos().catch(() => null);
  if (r?.ok) est.verif = await api.boasVindas.verificar().catch(() => est.verif);
  pintarPasta();
});
for (const id of ['oPipo', 'oRer']) $(id).addEventListener('change', pintarLista);
addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !$('bSeguir').disabled && !e.target.matches('button, input[type=checkbox]')) {
    e.preventDefault();
    $('bSeguir').click();
  }
});

// o Pipo pisca e acompanha o mouse com o rosto
(function piscar() {
  if (!$('pipo').classList.contains('sleep')) {
    $('eyes').classList.add('blink');
    setTimeout(() => $('eyes').classList.remove('blink'), 130);
  }
  setTimeout(piscar, 2400 + Math.random() * 3000);
})();
addEventListener('pointermove', (e) => {
  document.querySelectorAll('.page.on .face').forEach((f) => {
    const r = f.getBoundingClientRect();
    const dx = Math.max(-1, Math.min(1, (e.clientX - r.left - r.width / 2) / 500));
    const dy = Math.max(-1, Math.min(1, (e.clientY - r.top - r.height / 2) / 500));
    f.style.transform = `translate(${dx * 9}px,${dy * 6}px)`;
  });
});

/*
 * Atualizar (09/12): a mesma janela, direto no anel, com o download da versão nova (electron/main.js,
 * atualizacao:instalar). No fim o instalador do Windows troca os arquivos e abre o AuGPT de novo.
 */
function atualizar(q) {
  est.pagina = 3;
  document.querySelectorAll('.page').forEach((p) => p.classList.toggle('on', p.dataset.p === '3'));
  for (const id of ['dash', 'terms', 'bVoltar', 'bSeguir']) $(id).style.visibility = 'hidden';
  acordar();
  $('iTitulo').textContent = t('Atualizando o AuGPT');
  $('iSub').textContent = t('Da versão {de} para a {versao}. Suas conversas e ajustes continuam.', { de: q.get('de') || '', versao: q.get('versao') || '' });
  api.onEvent(({ canal, dados = {} } = {}) => {
    if (canal !== 'atualizacao-progresso') return;
    const pc = Math.max(0, Math.min(100, Number(dados.porcento) || 0));
    $('pct').textContent = `${pc}%`;
    $('arc').style.strokeDashoffset = TOTAL_ARCO * (1 - pc / 100);
    registrar(dados.texto);
  });
}

(async () => {
  const q = new URLSearchParams(location.search);
  if (q.get('modo') === 'atualizar') return atualizar(q);
  ir(0);
  const [inst, verif] = await Promise.all([api.instalador.estado(), api.boasVindas.verificar()]);
  est.inst = inst;
  est.verif = verif;
  $('versao').textContent = `${t('VERSÃO')} ${inst.versao}`;
  $('oAtalho').checked = inst.atalho || true;
  $('oWindows').checked = inst.comWindows;
  ir(est.pagina);
})();
