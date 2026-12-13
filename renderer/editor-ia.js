'use strict';

/**
 * Editor IA: a tela. 11/12: mídia, análise, plano na linha do tempo, exportação. 12/12 (Davi, sobre um print com as
 * áreas numeradas): o player no lugar da conversa; a conversa num cartão "IA" que cresce e diminui; a mídia com
 * miniaturas e a biblioteca (efeitos, transições, textos); painéis de tamanho ajustável; ajustes de exportação; a barra
 * de edição à mão; "/" no chat cita um arquivo. Analisar só analisa e propõe: quem monta sozinha é "A IA cria".
 * Os botões e o chat passam pelas mesmas ações no processo principal (editor:acao, src/video/editor-acoes.js).
 */
(() => {
  const api = window.augpt;
  const $ = (id) => document.getElementById(id);
  const video = $('edVideo');
  const tela = $('edTela');
  const ed = {
    projeto: null, progresso: {}, ocupado: '', sel: null, aba: 'midia', zoom: 1,
    em: 0, // a agulha: o tempo no vídeo final
    vendoEdicao: false, fimDoTrecho: null, // o player mostra a edição, ou um arquivo da mídia
    tocarDe: null, // a próxima prévia toca a partir daqui
  };

  const mmss = (s) => {
    const t = Math.max(0, Number(s) || 0);
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(1).padStart(4, '0')}`;
  };
  const curto = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const segundos = (t) => {
    const p = String(t).trim().replace(',', '.').split(':').map(Number);
    if (p.some((n) => !Number.isFinite(n))) return NaN;
    return p.length === 1 ? p[0] : p.length === 2 ? p[0] * 60 + p[1] : p[0] * 3600 + p[1] * 60 + p[2];
  };
  const decimo = (n) => Math.round(n * 10) / 10;
  const limitar = (n, a, b) => Math.max(a, Math.min(b, n));
  const el = (tag, classe = '', texto = '') => {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texto) e.textContent = texto;
    return e;
  };
  const situacao = (t) => ($('edStatus').textContent = t || '');
  const arquivo = (id) => ed.projeto?.arquivos.find((a) => a.id === id);
  const plano = () => ed.projeto?.plano;
  const temEdicao = () => Boolean(plano()?.video?.length);
  const listaDe = (tipo) => plano()?.[{ video: 'video', audio: 'audio', texto: 'textos' }[tipo]] || [];
  const escolhido = () => ed.sel && listaDe(ed.sel.tipo)[ed.sel.i];
  const refDe = (sel) => `${{ video: 'V', audio: 'A', texto: 'T' }[sel.tipo]}${sel.i + 1}`;

  /* ------------------------------ o tempo no vídeo final ------------------------------ */
  const durF = (t) => (t.ate - t.de) / (t.velocidade || 1);
  const transF = (t) => ed.projeto?.biblioteca.transicoes.find((x) => x.id === t?.transicao)?.dur || 0;
  function iniciosDoVideo() {
    let pos = 0;
    return listaDe('video').map((t, i) => {
      if (i > 0) pos -= transF(t);
      const ini = pos;
      pos += durF(t);
      return ini;
    });
  }
  const inicioDe = (sel) => (sel.tipo === 'video' ? iniciosDoVideo()[sel.i] : sel.tipo === 'audio' ? listaDe('audio')[sel.i]?.em : listaDe('texto')[sel.i]?.de) || 0;
  /** O trecho de vídeo que está na agulha. */
  const naAgulha = () => {
    const ini = iniciosDoVideo();
    const i = ini.findLastIndex((x) => x <= ed.em + 0.01);
    return i < 0 ? null : { tipo: 'video', i };
  };

  /* ------------------------------ abas do painel da esquerda ------------------------------ */
  function abrirAba(qual) {
    ed.aba = qual;
    for (const b of tela.querySelectorAll('[data-ed-aba]')) b.setAttribute('aria-selected', String(b.dataset.edAba === qual));
    for (const p of tela.querySelectorAll('[data-ed-painel]')) p.hidden = p.dataset.edPainel !== qual;
    if (qual === 'efeitos') pintarAmostras();
  }
  for (const b of tela.querySelectorAll('[data-ed-aba]')) b.addEventListener('click', () => abrirAba(b.dataset.edAba));

  /* ------------------------------ mídia ------------------------------ */
  const quadros = {};
  /** A miniatura de um vídeo (guardada): no tempo t, com um efeito se pedido. */
  const quadro = (id, t = 1, efeito = '') => (quadros[`${id}:${t}:${efeito}`] ||= api.editor.quadro(id, t, efeito).catch(() => null));
  async function porQuadro(alvo, id, t, efeito) {
    const src = await quadro(id, t, efeito);
    if (!src || !alvo.isConnected) return;
    const img = alvo.querySelector('img') || alvo.insertBefore(el('img'), alvo.firstChild);
    img.alt = '';
    img.draggable = false;
    img.src = src;
  }

  function pintarMidia() {
    const p = ed.projeto;
    const lista = $('edLista');
    const filtro = $('edFiltro').value;
    lista.innerHTML = '';
    p.arquivos.forEach((a, n) => {
      if (filtro && a.tipo !== filtro) return;
      const li = el('li', `editor-arquivo${a.erro ? ' falha' : ''}`);
      li.title = `${a.nome}\n${tr('Clique para ver; arraste para a linha do tempo')}`;
      li.innerHTML = '<div class="ed-mini"><time></time><div class="ed-cantos"></div></div><div class="editor-texto"><b></b><small></small></div><div class="ed-acoes-arquivo"></div>';
      const mini = li.querySelector('.ed-mini');
      li.querySelector('time').textContent = a.duracao ? curto(a.duracao) : '';
      li.querySelector('b').textContent = a.nome;
      li.querySelector('small').textContent = ed.progresso[a.id] || (a.erro ? `${tr('erro')}: ${a.erro}` : a.analisado ? `${a.dublagem ? `${tr('dublado')} (${a.dublagem}) · ` : ''}${a.rotulo.replace(/^[\d:]+ · /, '')}` : tr('ainda não analisado'));
      li.addEventListener('click', () => verArquivo(a.id, a.nome));
      arrastarPara(li, { tipo: a.tipo, n: n + 1 });
      const acoes = li.querySelector('.ed-acoes-arquivo');
      const botao = (texto, dica, fn, { classe = '', desligado = false } = {}) => {
        const b = el('button', classe, texto);
        b.type = 'button';
        b.title = dica;
        b.setAttribute('aria-label', dica);
        b.disabled = Boolean(ed.ocupado) || desligado;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          fn();
        });
        (classe ? li.querySelector('.ed-cantos') : acoes).appendChild(b);
      };
      const naLinha = a.tipo === 'video' ? tr('Pôr na linha do tempo, no fim') : tr('Pôr na linha do tempo, onde está a agulha');
      botao(tr('＋ Usar'), naLinha, () => porNaLinha(a, n + 1), { desligado: !a.duracao || (a.tipo === 'audio' && !temEdicao()) });
      // fase 4: a versão dublada entra no projeto como arquivo novo
      if (a.tipo === 'video' && a.analisado && !a.dublagem) botao(tr('Dublar'), tr('Dublar este vídeo no idioma e na voz escolhidos abaixo (leva alguns minutos)'), () => dublar(a));
      if (a.tipo === 'video') botao(tr('Narrar'), tr('Pôr uma voz narrando este vídeo: a IA lê as frases da imagem ou escreve o roteiro'), () => abrirNarrar(a.id), { desligado: !a.duracao });
      botao('⌂', tr('Mostrar na pasta'), () => api.editor.mostrar(a.id), { classe: 'curto' });
      botao('✕', tr('Remover do projeto'), async () => {
        ed.sel = null;
        mostrar(await api.editor.remover(a.id));
      }, { classe: 'curto' });
      lista.appendChild(li);
      if (a.tipo === 'video') {
        porQuadro(mini, a.id, Math.min(a.duracao / 4, 20));
        tocarNoMouse(li, mini, a);
      } else if (a.duracao) {
        const c = mini.insertBefore(el('canvas'), mini.firstChild);
        onda(c, a.id, 0, a.duracao, 'rgba(224,179,94,.85)');
      }
    });
    if (!lista.children.length) lista.appendChild(el('li', 'dica', p.arquivos.length ? tr('Nenhum arquivo desse tipo.') : tr('Nenhum arquivo ainda: adicione vídeos e músicas, ou arraste da pasta para cá.')));
    $('edAvisoVisao').hidden = p.verVideo || !p.arquivos.some((a) => a.tipo === 'video');
  }
  $('edFiltro').addEventListener('change', pintarMidia);

  /** O mouse parado na miniatura: o vídeo toca ali, sem som. */
  function tocarNoMouse(li, mini, a) {
    let espera = null;
    li.addEventListener('pointerenter', () => {
      espera = setTimeout(async () => {
        const r = await api.editor.previa(a.id);
        if (!r?.ok || !li.matches(':hover')) return;
        const v = el('video');
        Object.assign(v, { muted: true, loop: true, autoplay: true, src: `augpt-video://v/${r.token}` });
        mini.insertBefore(v, mini.querySelector('time'));
      }, 350);
    });
    li.addEventListener('pointerleave', () => {
      clearTimeout(espera);
      mini.querySelector('video')?.remove();
    });
  }

  const porNaLinha = (a, n, em = ed.em) => agir([a.tipo === 'video' ? { acao: 'adicionar_video', arquivo: n } : { acao: 'adicionar_audio', arquivo: n, de: em }]);

  /* ------------------------------ arrastar para a linha do tempo ------------------------------ */
  let carga = null; // o que está sendo arrastado dentro da tela
  function arrastarPara(e, dados) {
    e.draggable = true;
    e.addEventListener('dragstart', (ev) => {
      carga = dados;
      ev.dataTransfer.setData('text/plain', '');
      ev.dataTransfer.effectAllowed = 'copy';
    });
    e.addEventListener('dragend', () => {
      carga = null;
      limparAlvo();
    });
  }
  const limparAlvo = () => tela.querySelectorAll('.alvo').forEach((c) => c.classList.remove('alvo'));
  const deFora = (e) => !carga && [...(e.dataTransfer?.types || [])].includes('Files');
  tela.addEventListener('dragover', (e) => {
    if (!carga && !deFora(e)) return;
    e.stopPropagation();
    if (carga && !e.target.closest('#edTrilhas')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    tela.classList.toggle('soltando', deFora(e));
    limparAlvo();
    if (carga && carga.efeito) e.target.closest('.ed-clipe')?.classList.add('alvo');
  });
  tela.addEventListener('dragleave', (e) => !tela.contains(e.relatedTarget) && tela.classList.remove('soltando'));
  tela.addEventListener('drop', async (e) => {
    if (!carga && !deFora(e)) return;
    e.preventDefault();
    e.stopPropagation();
    tela.classList.remove('soltando');
    limparAlvo();
    if (!carga) return mostrar(await api.editor.soltarArquivos(e.dataTransfer.files));
    const c = e.target.closest('.ed-clipe');
    const { tipo, n, efeito, transicao } = carga;
    if (n) return porNaLinha({ tipo }, n, tempoNoX(e.clientX));
    if (!c) return situacao(tr('Solte em cima de um trecho da linha do tempo.'));
    const trecho = refDe({ tipo: c.dataset.tipo, i: Number(c.dataset.i) });
    return efeito ? agir([{ acao: 'efeito', trecho, valor: efeito }], { tocar: true }) : agir([{ acao: 'transicao', trecho, valor: transicao }], { tocar: true });
  });

  /* ------------------------------ dublagem (fase 4) ------------------------------ */
  async function prepararDublagem() {
    const caixa = $('edDublagem');
    caixa.hidden = !ed.projeto.arquivos.some((a) => a.tipo === 'video' && a.analisado);
    if (caixa.hidden || $('edDubIdioma').options.length) return;
    const idiomas = await api.tradutor.idiomas().catch(() => [['en', 'Inglês'], ['es', 'Espanhol'], ['pt', 'Português']]);
    $('edDubIdioma').innerHTML = '';
    for (const [id, nome] of idiomas.filter(([i]) => i !== 'auto')) $('edDubIdioma').add(new Option(nome, id, false, id === 'en'));
    const vozes = (await window.estudioVozes?.lista().catch(() => [])) || [];
    const atual = window.estudioVozes?.atual();
    $('edDubVoz').innerHTML = '';
    for (const v of vozes) $('edDubVoz').add(new Option(v.nome, v.id, false, v.id === atual));
    if (!vozes.length) $('edDubVoz').add(new Option(tr('— instale o motor de voz —'), ''));
  }

  async function dublar(a) {
    const voz = window.estudioVozes?.opcoes($('edDubVoz').value);
    if (!voz) return situacao(tr('Escolha a voz da dublagem (o motor de voz fica no Estúdio de voz).'));
    const idioma = $('edDubIdioma').selectedOptions[0]?.textContent || '';
    const { r, s } = await tarefa('dublando', `${tr('Dublando')} "${a.nome}" ${tr('em')} ${idioma}… ${tr('(transcreve, traduz e gera uma fala por trecho: leva alguns minutos)')}`, () => api.editor.dublar({ id: a.id, para: $('edDubIdioma').value, voz }));
    if (r?.ok) situacao(`${tr('Dublagem pronta')} (${Math.max(1, Math.round(s / 60))} min, ${r.falas} ${tr('falas')}${r.nota != null ? `, ${r.nota}% ${tr('entendidas')}` : ''}) ✓ — ${tr('a versão dublada entrou na mídia; peça ao editor para usá-la.')}`);
    return null;
  }

  /* ------------------------------ narrar um vídeo (12/12) ------------------------------ */
  // o roteiro aparece na janela, editável, antes de gravar; a narração entra na linha do tempo como trilha própria
  const nar = { falas: [], ocupado: false, video: '' };
  const narDizer = (t, erro = false) => {
    $('narSituacao').textContent = t || '';
    $('narSituacao').classList.toggle('estudio-erro', erro);
  };
  function narBotoes() {
    const temVoz = Boolean($('narVoz').value);
    $('narGravar').disabled = nar.ocupado || !temVoz || !nar.video || !nar.falas.some((f) => f.texto.trim());
    for (const id of ['narIA', 'narMais', 'narVideo', 'narEscolher', 'narVoz', 'narEspera', 'narPedido']) $(id).disabled = nar.ocupado;
    $('narIA').disabled ||= !nar.video;
    $('narMais').disabled ||= !nar.video;
    $('narFechar').textContent = nar.ocupado ? tr('Parar') : tr('Fechar');
    for (const c of $('narFalas').querySelectorAll('input, textarea, button')) c.disabled = nar.ocupado;
  }
  function narPintar() {
    const lista = $('narFalas');
    lista.innerHTML = '';
    nar.falas.forEach((f, i) => {
      const li = el('li');
      const tempo = el('input');
      Object.assign(tempo, { type: 'text', value: mmss(f.s) });
      tempo.setAttribute('aria-label', `${tr('Começa em')} (${i + 1})`);
      tempo.addEventListener('change', () => {
        const s = segundos(tempo.value);
        if (Number.isFinite(s)) f.s = limitar(s, 0, Math.max(0, (arquivo(nar.video)?.duracao || 0) - 0.3));
        nar.falas.sort((a, b) => a.s - b.s);
        narPintar();
      });
      const texto = el('textarea');
      Object.assign(texto, { rows: f.texto.length > 62 ? 2 : 1, value: f.texto });
      texto.setAttribute('aria-label', `${tr('Frase')} ${i + 1}`);
      texto.addEventListener('input', () => {
        f.texto = texto.value;
        narBotoes();
      });
      // 13/12: um texto inteiro colado vira uma frase por parágrafo, repartindo o tempo que sobra do vídeo
      texto.addEventListener('paste', (e) => {
        const linhas = (e.clipboardData?.getData('text') || '').replace(/([^.!?…:;\n])\r?\n(?=\p{Ll})/gu, '$1 ').split(/\r?\n/).map((l) => l.trim()).filter((l) => /[\p{L}\p{N}]/u.test(l));
        if (linhas.length < 2) return;
        e.preventDefault();
        linhas[0] = texto.value.slice(0, texto.selectionStart) + linhas[0];
        linhas[linhas.length - 1] += texto.value.slice(texto.selectionEnd);
        const ate = nar.falas[i + 1]?.s ?? (arquivo(nar.video)?.duracao || 0);
        const letras = linhas.reduce((n, l) => n + l.length, 0);
        const passo = Math.min(1 / 14, Math.max(0, ate - f.s - 0.5) / letras); // ~14 letras por segundo, ou o que couber
        let s = f.s;
        nar.falas.splice(i, 1, ...linhas.map((l) => {
          const nova = { s: decimo(s), texto: l };
          s += l.length * passo;
          return nova;
        }));
        narPintar();
      });
      const tirar = el('button', 'curto', '✕');
      tirar.type = 'button';
      tirar.title = tr('Tirar esta frase');
      tirar.setAttribute('aria-label', tirar.title);
      tirar.addEventListener('click', () => {
        nar.falas.splice(i, 1);
        narPintar();
      });
      li.append(tempo, texto, tirar);
      lista.appendChild(li);
    });
    narBotoes();
  }
  /** Uma etapa da narração: trava a janela, mostra o andamento nela e devolve o resultado. */
  async function narTarefa(texto, fn) {
    nar.ocupado = true;
    narDizer(texto);
    narBotoes();
    const { r } = await tarefa('narrando', texto, fn);
    nar.ocupado = false;
    if (!r?.ok) narDizer(r?.interrompido ? tr('Parado.') : r?.error || tr('Não deu certo.'), !r?.interrompido);
    narBotoes();
    return r?.ok ? r : null;
  }
  async function narRoteiro(ia = false) {
    const r = await narTarefa(ia ? tr('Preparando o roteiro…') : tr('Procurando frases escritas na imagem…'), () => api.editor.roteiro({ id: nar.video, ia, pedido: $('narPedido').value }));
    if (ia) api.agent.aquecer().catch(() => {});
    if (!r) return;
    if (r.falas.length) nar.falas = r.falas;
    narPintar();
    if (ia) narDizer(r.falas.length ? `${tr('Roteiro escrito pela IA')}${r.viu ? '' : ` ${tr('sem ver o vídeo (falta o Qwen3-VL)')}`}. ${tr('Confira os fatos e edite o que quiser antes de gravar.')}` : tr('A IA não escreveu nenhuma frase. Conte do que é o vídeo e tente de novo.'), !r.falas.length);
    else if (r.falas.length) narDizer(`${tr('Frases lidas da imagem')}: ${r.falas.length}. ${tr('Confira e edite antes de gravar.')}`);
    else narDizer(r.semLeitor ? tr('Para ler as frases da imagem, instale o Tesseract em Ajustes → Componentes. Você também pode escrever o roteiro ou pedir à IA.') : tr('Não achei legenda na imagem. Escreva as frases, ou conte do que é o vídeo e peça o roteiro à IA.'));
  }
  function narEscolherVideo(id) {
    nar.video = id || '';
    nar.falas = [];
    $('narVideo').value = nar.video;
    narPintar();
    if (nar.video) return narRoteiro();
    narDizer(tr('Escolha o vídeo que você quer narrar.'));
    return null;
  }
  function narVideos() {
    $('narVideo').innerHTML = '';
    // as versões que já esperaram uma voz ficam de fora: a narração nova parte do original
    const videos = ed.projeto.arquivos.filter((a) => a.tipo === 'video' && a.duracao && !a.narracaoDe);
    if (!videos.length) $('narVideo').add(new Option(tr('Nenhum vídeo no projeto'), ''));
    for (const a of videos) $('narVideo').add(new Option(a.nome, a.id));
    return videos;
  }
  async function abrirNarrar(id = '', pedido = '') {
    if (ed.ocupado) return situacao(tr('Espere a tarefa atual terminar.'));
    ed.projeto ||= await api.editor.estado();
    const vozes = (await window.estudioVozes?.lista().catch(() => [])) || [];
    $('narVoz').innerHTML = '';
    for (const v of vozes) $('narVoz').add(new Option(v.nome, v.id, false, v.id === window.estudioVozes.atual()));
    if (!vozes.length) $('narVoz').add(new Option(tr('— instale o motor de voz —'), ''));
    $('narPedido').value = pedido;
    const videos = narVideos();
    $('dlgNarrar').showModal();
    const a = arquivo(arquivo(id)?.narracaoDe) || arquivo(id);
    return narEscolherVideo(a?.id || (videos.length === 1 ? videos[0].id : ''));
  }
  $('siNarrar').addEventListener('click', () => abrirNarrar());
  $('narVideo').addEventListener('change', () => narEscolherVideo($('narVideo').value));
  $('narEscolher').addEventListener('click', async () => {
    const tinha = new Set(ed.projeto.arquivos.map((a) => a.id));
    mostrar(await api.editor.adicionar());
    narVideos();
    const novo = ed.projeto.arquivos.find((a) => a.tipo === 'video' && a.duracao && !tinha.has(a.id));
    if (novo) narEscolherVideo(novo.id);
    else $('narVideo').value = nar.video;
  });
  $('narMais').addEventListener('click', () => {
    const fim = arquivo(nar.video)?.duracao || 0;
    const ultima = nar.falas.at(-1);
    nar.falas.push({ s: decimo(ultima ? Math.min(Math.max(0, fim - 0.5), ultima.s + Math.max(2, ultima.texto.length / 14)) : 0), texto: '' });
    narPintar();
    $('narFalas').lastElementChild.querySelector('textarea').focus();
  });
  $('narIA').addEventListener('click', () => narRoteiro(true));
  const narFechar = () => (nar.ocupado ? api.editor.cancelar() : $('dlgNarrar').close());
  $('narFechar').addEventListener('click', narFechar);
  // o Esc no meio da gravação para a gravação, sem esconder a janela
  $('dlgNarrar').addEventListener('cancel', (e) => {
    e.preventDefault();
    narFechar();
  });
  $('narGravar').addEventListener('click', async () => {
    const voz = window.estudioVozes?.opcoes($('narVoz').value);
    const falas = nar.falas.filter((f) => f.texto.trim());
    if (!voz || !falas.length) return;
    ed.tocarDe = 0;
    const r = await narTarefa(tr('Gravando a narração…'), () => api.editor.narrar({ id: nar.video, falas, voz, espera: Boolean($('narEspera').value) }));
    if (!r) {
      ed.tocarDe = null;
      return;
    }
    $('dlgNarrar').close();
    ed.tocarDe = Math.max(0, r.em - 0.5);
    const tempo = r.esticou > 0.1 ? ` ${tr('O vídeo ganhou')} ${r.esticou} s ${tr('para esperar a voz.')}` : r.velocidade > 1 ? ` ${tr('A voz ficou')} ${r.velocidade}× ${tr('mais rápida para caber.')}` : '';
    situacao(`${tr('Narração pronta')} (${r.falas} ${tr('frases')}, ${r.segundos} s) ✓.${tempo}${r.trocado ? '' : ` ${tr('O vídeo entrou no fim da linha do tempo.')}`}`);
  });

  /* ------------------------------ biblioteca: efeitos, transições e textos ------------------------------ */
  // como o quadro novo cobre o antigo na amostra de cada transição
  const FORMA = {
    corte: 'inset(0 0 0 50%)', deslizar_esquerda: 'inset(0 0 0 42%)', deslizar_direita: 'inset(0 42% 0 0)', deslizar_cima: 'inset(42% 0 0 0)', deslizar_baixo: 'inset(0 0 42% 0)',
    cortina: 'polygon(58% 0, 100% 0, 100% 100%, 42% 100%)', zoom: 'inset(22% 24%)', vento: 'polygon(30% 0, 100% 0, 100% 100%, 46% 100%, 60% 80%, 36% 60%, 64% 40%, 40% 20%)', circulo: 'circle(34%)',
    relogio: 'polygon(50% 50%, 50% 0, 100% 0, 100% 100%, 50% 100%)', diagonal: 'polygon(100% 0, 100% 100%, 0 100%)', fatias: 'polygon(0 0, 14% 0, 14% 100%, 25% 100%, 25% 0, 39% 0, 39% 100%, 50% 100%, 50% 0, 64% 0, 64% 100%, 75% 100%, 75% 0, 89% 0, 89% 100%, 0 100%)',
    abrir: 'inset(0 30%)', pixels: 'polygon(40% 0, 100% 0, 100% 100%, 60% 100%, 60% 75%, 40% 75%, 40% 50%, 60% 50%, 60% 25%, 40% 25%)',
  };
  const GLIFO_DO_SOM = { voz_clara: '🎙', limpar_ruido: '✧', eco: '≋', sala: '⌂', grave: '♫', radio: '☎', abafado: '◒', voz_grossa: '▼', voz_fina: '▲' };
  const CORES = [['natural', 'Natural'], ['cinema', 'Cinema'], ['vivo', 'Vivo'], ['quente', 'Quente'], ['frio', 'Frio'], ['preto e branco', 'Preto e branco'], ['retro', 'Retrô'], ['sepia', 'Sépia'], ['noite', 'Noite']];

  function cartao(nome, miolo, classe = '') {
    const b = el('button', 'ed-cartao');
    b.type = 'button';
    b.innerHTML = `<span class="ed-mini ${classe}">${miolo}</span><span></span>`;
    b.lastChild.textContent = tr(nome);
    return b;
  }
  /** A biblioteca é montada uma vez; depois, só o que está em uso no trecho escolhido muda. */
  function prepararBiblioteca() {
    if ($('edEfeitos').children.length) return;
    const { efeitos, transicoes, estilos } = ed.projeto.biblioteca;
    for (const grupo of [...new Set(efeitos.map((e) => e.grupo))]) {
      $('edEfeitos').appendChild(el('h4', '', tr(grupo)));
      const grade = $('edEfeitos').appendChild(el('div', 'ed-cartoes'));
      for (const e of efeitos.filter((x) => x.grupo === grupo)) {
        const b = cartao(e.nome, e.som ? `<i>${GLIFO_DO_SOM[e.id] || '♪'}</i>` : '');
        b.dataset.efeito = e.id;
        if (e.som) b.dataset.som = '1';
        b.addEventListener('click', () => {
          const sel = ed.sel && ed.sel.tipo !== 'texto' ? ed.sel : naAgulha();
          if (!sel) return situacao(tr('Ponha um vídeo na linha do tempo primeiro.'));
          const tem = listaDe(sel.tipo)[sel.i]?.efeitos?.includes(e.id);
          return agir([{ acao: tem ? 'tirar_efeito' : 'efeito', trecho: refDe(sel), valor: e.id }], { tocar: true, sel });
        });
        arrastarPara(b, { efeito: e.id });
        grade.appendChild(b);
      }
    }
    for (const t of transicoes) {
      const b = cartao(t.nome, '<span class="ed-troca"></span>');
      b.dataset.transicao = t.id;
      const troca = b.querySelector('.ed-troca');
      if (FORMA[t.id]) troca.style.setProperty('--forma', FORMA[t.id]);
      else {
        troca.style.setProperty('--forma', 'none');
        troca.style.setProperty('--opaco', '.5');
        if (t.id === 'escurecer') troca.style.filter = 'brightness(.35)';
        if (t.id === 'clarear') troca.style.filter = 'brightness(2.4) saturate(.4)';
        if (t.id === 'borrar') troca.style.filter = 'blur(4px)';
      }
      b.addEventListener('click', () => {
        const sel = ed.sel?.tipo === 'video' ? ed.sel : null;
        agir([{ acao: 'transicao', trecho: sel ? refDe(sel) : 'videos', valor: t.id }], { tocar: true, antes: 1 });
      });
      arrastarPara(b, { transicao: t.id });
      $('edTransicoes').appendChild(b);
    }
    for (const e of estilos) {
      const b = cartao(e.nome, '<b></b>', e.id);
      b.querySelector('.ed-mini b').textContent = tr('Texto');
      b.addEventListener('click', () => novoTexto(e.id));
      $('edTextos').appendChild(b);
    }
    for (const [v, nome] of CORES) $('edCor').add(new Option(tr(nome), v));
  }
  $('edCor').addEventListener('change', () => agir([{ acao: 'ajuste', valor: $('edCor').value }]));
  $('edLegendar').addEventListener('click', () => agir([{ acao: 'legendar' }]));

  async function novoTexto(estilo = 'titulo') {
    if (!temEdicao()) return situacao(tr('Ponha um vídeo na linha do tempo primeiro.'));
    const de = Math.min(ed.em, Math.max(0, plano().duracao - 1));
    const antes = listaDe('texto').length;
    await agir([{ acao: 'texto', texto: tr('Seu texto aqui'), de, ate: Math.min(plano().duracao, de + 4), estilo }]);
    if (listaDe('texto').length <= antes) return null;
    const i = listaDe('texto').findIndex((t) => Math.abs(t.de - de) < 0.02 && t.estilo === estilo);
    if (i >= 0) {
      selecionar({ tipo: 'texto', i }, { ir: false });
      abrirAba('trecho');
      $('edInTexto')?.select();
    }
    return null;
  }

  function pintarBiblioteca() {
    const t = ed.sel?.tipo === 'texto' ? null : escolhido() || listaDe('video')[naAgulha()?.i];
    const nome = t && arquivo(t.arquivo)?.nome;
    $('edEfeitoAlvo').textContent = t ? `${tr('Clique para ligar ou desligar em')} "${nome}" (${curto(t.de)}–${curto(t.ate)}), ${tr('ou arraste até um trecho.')}` : tr('Ponha um vídeo na linha do tempo e escolha um trecho para usar os efeitos.');
    for (const b of tela.querySelectorAll('[data-efeito]')) b.classList.toggle('usado', Boolean(t?.efeitos?.includes(b.dataset.efeito)));
    const entrada = ed.sel?.tipo === 'video' && ed.sel.i > 0 ? escolhido()?.transicao || 'corte' : null;
    for (const b of tela.querySelectorAll('[data-transicao]')) b.classList.toggle('usado', b.dataset.transicao === entrada);
    $('edCor').value = plano()?.cor || 'natural';
    $('edCor').disabled = !temEdicao() || Boolean(ed.ocupado);
    $('edLegendar').disabled = !temEdicao() || Boolean(ed.ocupado);
    if (ed.aba === 'efeitos') pintarAmostras();
  }
  /** Cada efeito aplicado num quadro do trecho escolhido, um por vez. */
  let amostrasDe = '';
  async function pintarAmostras() {
    const sel = ed.sel?.tipo === 'video' ? ed.sel : naAgulha();
    const t = sel && listaDe('video')[sel.i];
    const a = t || ed.projeto?.arquivos.filter((x) => x.tipo === 'video' && x.duracao).map((x) => ({ arquivo: x.id, de: Math.min(x.duracao / 4, 20), ate: x.duracao }))[0];
    if (!a) return;
    const em = Math.min(a.de + 1, a.ate);
    const chave = `${a.arquivo}:${em}`;
    if (amostrasDe === chave) return;
    amostrasDe = chave;
    for (const b of tela.querySelectorAll('[data-efeito]:not([data-som])')) {
      if (amostrasDe !== chave) return;
      await porQuadro(b.querySelector('.ed-mini'), a.arquivo, em, b.dataset.efeito);
    }
  }

  /* ------------------------------ botões, título e exportação ------------------------------ */
  function pintarBotoes() {
    const p = ed.projeto;
    const ocupado = Boolean(ed.ocupado);
    const faltam = p.arquivos.some((a) => !a.analisado && !a.erro);
    const analisados = p.arquivos.some((a) => a.analisado);
    $('edAnalisar').disabled = ocupado || !faltam;
    $('edAnalisar').textContent = ed.ocupado === 'analisando' ? tr('Analisando…') : tr('Analisar');
    $('edAdicionar').disabled = ocupado;
    $('edLimpar').disabled = ocupado;
    $('edParar').hidden = !ocupado;
    for (const id of ['edAuto', 'edEnviar']) {
      $(id).disabled = ocupado || !analisados || faltam;
      $(id).title = faltam || !analisados ? tr('Clique em Analisar antes: a IA precisa ver e ouvir os arquivos') : id === 'edAuto' ? tr('A IA decide tudo sozinha: corta, escolhe os trechos, a música e os volumes') : '';
    }
    $('edExportar').disabled = ocupado || !temEdicao();
    $('edExportar').textContent = ed.ocupado === 'exportando' ? tr('Exportando…') : tr('Aprovar e exportar');
    $('edMostrar').hidden = !p.exportado;
    $('edTitulo').textContent = temEdicao() ? `${plano().titulo} · ${curto(plano().duracao)}` : tr('Nenhuma edição ainda');
    $('edIa').classList.toggle('ocupada', ocupado);
    $('edIaResumo').textContent = { analisando: tr('Analisando os arquivos…'), planejando: tr('Editando…'), narrando: tr('Narrando…'), propondo: tr('Pensando em ideias…') }[ed.ocupado] || tr('Peça uma edição');
    for (const b of tela.querySelectorAll('.ed-propostas button')) b.disabled = ocupado;
    pintarExportacao();
    pintarFerramentas();
  }

  const EXPORTACAO = [
    ['formato', 'Formato', [['16:9', '16:9 · YouTube'], ['9:16', '9:16 · Shorts, Reels'], ['1:1', '1:1 · quadrado']]],
    ['enquadramento', 'Enquadramento', [['recortar', 'Recortar na pessoa'], ['inteiro', 'Inteiro, fundo desfocado']]],
    ['qualidade', 'Resolução', [['720p', '720p · HD'], ['1080p', '1080p · Full HD'], ['1440p', '1440p · 2K'], ['2160p', '2160p · 4K']]],
    ['fps', 'Quadros por segundo', [['24', '24 · cinema'], ['30', '30 · padrão'], ['60', '60 · fluido, para jogos']]],
    ['compressao', 'Qualidade', [['menor', 'Arquivo menor'], ['boa', 'Boa'], ['maxima', 'Máxima']]],
    ['codec', 'Codec', [['h264', 'H.264 · toca em tudo'], ['hevc', 'H.265 · arquivo menor']]],
    ['saida', 'Exportar', [['video', 'Vídeo (MP4)'], ['audio', 'Só o áudio (MP3)']]],
  ];
  const ladosDe = (pl) => {
    const b = parseInt(pl.qualidade, 10) || 1080;
    const l = Math.round((b * 16) / 9);
    return pl.formato === '9:16' ? `${b}×${l}` : pl.formato === '1:1' ? `${b}×${b}` : `${l}×${b}`;
  };
  function pintarExportacao() {
    const pl = plano();
    const painel = $('edExpPainel');
    $('edExpBotao').disabled = !temEdicao() || Boolean(ed.ocupado);
    $('edExpResumo').textContent = temEdicao() ? (pl.saida === 'audio' ? 'MP3' : `${pl.formato} · ${pl.qualidade} · ${pl.fps || 30} fps`) : tr('Exportação');
    if (!temEdicao()) return fecharExportacao();
    if (!painel.children.length) {
      const linha = (rotulo, campo) => {
        const l = el('label', 'ed-campo', tr(rotulo));
        l.appendChild(campo);
        painel.appendChild(l);
      };
      const nome = el('input');
      nome.dataset.campo = 'titulo';
      nome.maxLength = 80;
      linha('Nome', nome);
      for (const [campo, rotulo, opcoes] of EXPORTACAO) {
        const s = el('select');
        s.dataset.campo = campo;
        for (const [v, t] of opcoes) s.add(new Option(tr(t), v));
        linha(rotulo, s);
      }
      painel.addEventListener('change', (e) => {
        const campo = e.target.dataset.campo;
        if (!campo || !plano()) return;
        plano()[campo] = campo === 'fps' ? Number(e.target.value) : e.target.value.trim() || plano()[campo];
        salvar();
      });
      painel.appendChild(el('p', 'dica'));
      const pasta = el('button', 'btn-secundario', tr('Escolher a pasta…'));
      pasta.type = 'button';
      pasta.addEventListener('click', async () => mostrar(await api.editor.escolherPasta()));
      painel.appendChild(pasta);
    }
    for (const c of painel.querySelectorAll('[data-campo]')) {
      if (document.activeElement !== c || c.tagName === 'SELECT') c.value = String(pl[c.dataset.campo] ?? { fps: 30, compressao: 'boa', codec: 'h264', saida: 'video' }[c.dataset.campo] ?? '');
    }
    painel.querySelector('p').textContent = `${pl.saida === 'audio' ? 'MP3, 256 kbps' : `${ladosDe(pl)}, ${pl.fps || 30} fps`} · ${curto(pl.duracao)} · ${tr('salva em')} ${ed.projeto.pastaDeSaida}`;
    return null;
  }
  function fecharExportacao() {
    $('edExpPainel').hidden = true;
    $('edExpBotao').setAttribute('aria-expanded', 'false');
  }
  $('edExpBotao').addEventListener('click', () => {
    const abrir = $('edExpPainel').hidden;
    $('edExpPainel').hidden = !abrir;
    $('edExpBotao').setAttribute('aria-expanded', String(abrir));
  });
  document.addEventListener('pointerdown', (e) => !e.target.closest?.('.ed-exp') && fecharExportacao());

  /* ------------------------------ a conversa no cartão IA ------------------------------ */
  function abrirIA(abrir = true) {
    $('edIaPainel').hidden = !abrir;
    $('edIaAbrir').hidden = abrir;
    $('edIaAbrir').setAttribute('aria-expanded', String(abrir));
    if (abrir) {
      $('edConversa').scrollTop = $('edConversa').scrollHeight;
      $('edPedido').focus();
    } else $('edIaAbrir').focus({ preventScroll: true });
  }
  $('edIaAbrir').addEventListener('click', () => abrirIA(true));
  $('edIaFechar').addEventListener('click', () => abrirIA(false));

  function pintarConversa() {
    const caixa = $('edConversa');
    const mensagens = ed.projeto.conversa || [];
    caixa.innerHTML = '';
    mensagens.forEach((m, n) => {
      const d = el('div', `ed-msg ${m.papel === 'usuario' ? 'usuario' : 'ia'}`, m.texto || (m.papel === 'editor' ? tr('(pronto)') : ''));
      if (m.mudancas?.length) {
        const ul = d.appendChild(el('ul', 'ed-mudancas'));
        for (const x of m.mudancas) ul.appendChild(el('li', '', x));
      }
      if (m.avisos?.length) {
        const det = d.appendChild(el('details'));
        // poucos avisos num pedido pequeno: à vista (é onde aparece "você não pediu corte")
        det.open = Boolean(m.mudancas) && m.avisos.length <= 3;
        det.appendChild(el('summary', '', `${tr('O código conferiu e ajustou')} (${m.avisos.length})`));
        const ul = det.appendChild(el('ul'));
        for (const a of m.avisos) ul.appendChild(el('li', '', a));
      }
      if (m.propostas?.length && n === mensagens.length - 1) {
        const op = d.appendChild(el('div', 'ed-propostas'));
        for (const x of m.propostas) {
          const b = op.appendChild(el('button'));
          b.type = 'button';
          b.append(el('b', '', x.titulo), el('small', '', x.pedido));
          b.disabled = Boolean(ed.ocupado);
          b.addEventListener('click', () => pedir(x.pedido));
        }
      }
      caixa.appendChild(d);
    });
    if (!mensagens.length) caixa.appendChild(el('p', 'dica', tr('Diga o que mudar: "tira o som do vídeo", "corta de 0:10 a 0:20", "põe um título no começo", "glitch no lance de 0:40". Eu mudo só o que você pedir. Para eu montar tudo sozinha, clique em "A IA cria".')));
    caixa.scrollTop = caixa.scrollHeight;
  }

  /* "/" no chat: os arquivos do projeto para citar */
  let citando = null; // { ini, itens, n }
  function fecharCitar() {
    citando = null;
    $('edCitar').hidden = true;
  }
  function pintarCitar() {
    const campo = $('edPedido');
    const antes = campo.value.slice(0, campo.selectionStart);
    const m = /(^|\s)\/([^\s/]*)$/.exec(antes);
    if (!m) return fecharCitar();
    const busca = m[2].toLowerCase();
    const itens = (ed.projeto?.arquivos || []).filter((a) => a.nome.toLowerCase().includes(busca));
    const lista = $('edCitar');
    citando = { ini: antes.length - m[2].length - 1, fim: antes.length, itens, n: Math.min(citando?.n || 0, Math.max(0, itens.length - 1)) };
    lista.innerHTML = '';
    itens.forEach((a, i) => {
      const li = el('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === citando.n));
      const mini = li.appendChild(el('span', 'ed-mini', a.tipo === 'video' ? '' : '♪'));
      li.appendChild(el('span', '', a.nome));
      li.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        citar(a);
      });
      lista.appendChild(li);
      if (a.tipo === 'video') porQuadro(mini, a.id, Math.min(a.duracao / 4, 20));
    });
    if (!itens.length) lista.appendChild(el('li', 'dica', ed.projeto?.arquivos.length ? tr('Nenhum arquivo com esse nome.') : tr('Nenhum arquivo no projeto ainda.')));
    lista.hidden = false;
    lista.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    return null;
  }
  function citar(a) {
    const campo = $('edPedido');
    const texto = `"${a.nome}" `;
    campo.setRangeText(texto, citando.ini, citando.fim, 'end');
    fecharCitar();
    campo.focus();
  }
  $('edPedido').addEventListener('input', pintarCitar);
  $('edPedido').addEventListener('blur', fecharCitar);
  $('edPedido').addEventListener('keydown', (e) => {
    if (citando?.itens.length && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Enter' || e.key === 'Tab') return citar(citando.itens[citando.n]);
      citando.n = (citando.n + (e.key === 'ArrowDown' ? 1 : -1) + citando.itens.length) % citando.itens.length;
      return pintarCitar();
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      return citando ? fecharCitar() : abrirIA(false);
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!$('edEnviar').disabled) $('edEnviar').click();
    }
    return null;
  });

  /* ------------------------------ linha do tempo ------------------------------ */
  const TIPO_DE_AUDIO = { musica: 'música', narracao: 'narração', efeito: 'som' };
  /** Cada item na primeira trilha onde não encosta em outro. */
  function emTrilhas(itens) {
    const trilhas = [];
    for (const t of itens) {
      const livre = trilhas.find((l) => l.every((o) => o.fim <= t.ini + 0.01 || o.ini >= t.fim - 0.01));
      if (livre) livre.push(t);
      else trilhas.push([t]);
    }
    return trilhas;
  }

  function pintarLinha() {
    const caixa = $('edTrilhas');
    const pl = plano();
    const rolagem = caixa.scrollLeft;
    caixa.innerHTML = '';
    $('edDuracao').textContent = temEdicao() ? `${mmss(ed.em)} / ${mmss(pl.duracao)}` : '';
    if (!temEdicao()) {
      caixa.appendChild(el('p', 'dica', tr('Clique em "＋ Usar" num arquivo, ou arraste ele para cá, e edite à mão. Ou peça à IA, no cartão do canto.')));
      pintarInspetor();
      pintarFerramentas();
      return;
    }
    const total = Math.max(1, pl.duracao);
    const pct = (s) => `${(s / total) * 100}%`;
    const faixas = caixa.appendChild(el('div', 'ed-faixas'));
    faixas.style.width = `${ed.zoom * 100}%`;
    const regua = faixas.appendChild(el('div', 'ed-regua'));
    regua.id = 'edRegua';
    const passo = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((p) => total / p <= 12 * ed.zoom) || 600;
    for (let s = 0; s <= total; s += passo) {
      const m = regua.appendChild(el('span', '', passo < 1 ? mmss(s) : curto(s)));
      m.style.left = pct(s);
    }
    regua.addEventListener('pointerdown', (e) => {
      regua.setPointerCapture(e.pointerId);
      const ir = (ev) => irPara(tempoNoX(ev.clientX));
      ir(e);
      regua.addEventListener('pointermove', ir);
      regua.addEventListener('pointerup', () => regua.removeEventListener('pointermove', ir), { once: true });
    });

    const trilha = (nome, classe = '') => {
      const t = faixas.appendChild(el('div', `ed-trilha ${classe}`));
      t.appendChild(el('span', 'ed-trilha-nome', nome));
      return t;
    };
    const clipe = (alvo, tipo, i, inicio, t) => {
      const c = el('div', `ed-clipe ${tipo}${ed.sel?.tipo === tipo && ed.sel.i === i ? ' sel' : ''}${t.mudo ? ' mudo' : ''}`);
      Object.assign(c.dataset, { tipo, i });
      c.style.left = pct(inicio);
      c.style.width = `calc(${pct(durF(t))} - 2px)`;
      const nome = tipo === 'texto' ? t.texto : arquivo(t.arquivo)?.nome || '?';
      c.innerHTML = `${tipo === 'video' ? '<span class="ed-quadro"></span>' : ''}${tipo === 'texto' ? '' : '<canvas class="ed-onda"></canvas>'}<b></b>${tipo === 'texto' ? '' : '<small></small>'}<i class="ed-borda esq"></i><i class="ed-borda dir"></i>`;
      c.querySelector('b').textContent = nome;
      if (tipo !== 'texto') {
        const fx = (t.efeitos || []).map((id) => tr(ed.projeto.biblioteca.efeitos.find((x) => x.id === id)?.nome || id)).join(', ');
        const trans = i > 0 && t.transicao && t.transicao !== 'corte' ? tr(ed.projeto.biblioteca.transicoes.find((x) => x.id === t.transicao)?.nome) : '';
        const partes = [tipo === 'audio' && tr(TIPO_DE_AUDIO[t.tipo] || 'música'), t.velocidade && `${String(t.velocidade).replace('.', ',')}×`, t.mudo ? tr('sem som') : `${t.db > 0 ? '+' : ''}${t.db} dB`, trans && `⇄ ${trans}`, fx && `✦ ${fx}`].filter(Boolean);
        c.querySelector('small').textContent = partes.join(' · ');
        c.title = `${nome}\n${mmss(t.de)}–${mmss(t.ate)} · ${partes.join(' · ')}${t.nota ? `\n${t.nota}` : ''}`;
      } else c.title = `${t.texto}\n${mmss(t.de)}–${mmss(t.ate)}`;
      // os momentos de intensidade: faixas na trilha (mais clara = sobe, mais escura = desce)
      for (const m of t.intensidade || []) {
        const f = c.appendChild(el('span', `ed-momento${m.db < t.db ? ' desce' : ''}`));
        f.style.left = `${((m.de - inicio) / durF(t)) * 100}%`;
        f.style.width = `${((m.ate - m.de) / durF(t)) * 100}%`;
      }
      arrastavel(c, tipo, i, inicio, t, total);
      alvo.appendChild(c);
      if (tipo !== 'texto') onda(c.querySelector('canvas'), t.arquivo, t.de, t.ate, 'rgba(255,255,255,.3)');
      if (tipo === 'video') quadro(t.arquivo, Math.round(t.de * 2) / 2).then((src) => src && (c.querySelector('.ed-quadro').style.backgroundImage = `url(${src})`));
    };
    const textos = listaDe('texto').map((t, i) => ({ t, i, ini: t.de, fim: t.ate }));
    for (const l of emTrilhas(textos)) {
      const alvo = trilha(tr('Texto'), 'texto');
      for (const x of l) clipe(alvo, 'texto', x.i, x.ini, x.t);
    }
    const v = trilha(tr('Vídeo'), 'video');
    const inicios = iniciosDoVideo();
    pl.video.forEach((t, i) => clipe(v, 'video', i, inicios[i], t));
    const audios = emTrilhas(pl.audio.map((t, i) => ({ t, i, ini: t.em, fim: t.em + t.ate - t.de })));
    (audios.length ? audios : [[]]).forEach((l, n) => {
      const alvo = trilha(`${tr('Áudio')} ${n + 1}`, 'audio');
      for (const x of l) clipe(alvo, 'audio', x.i, x.ini, x.t);
    });
    faixas.appendChild(el('div', 'ed-agulha')).id = 'edAgulha';
    caixa.scrollLeft = rolagem;
    caixa.style.setProperty('--rolagem', `${caixa.scrollLeft}px`);
    pintarAgulha();
    pintarInspetor();
    pintarFerramentas();
  }
  $('edTrilhas').addEventListener('scroll', () => $('edTrilhas').style.setProperty('--rolagem', `${$('edTrilhas').scrollLeft}px`));

  function tempoNoX(x) {
    const r = $('edRegua')?.getBoundingClientRect();
    return r ? limitar((x - r.left) / r.width, 0, 1) * plano().duracao : 0;
  }
  function pintarAgulha() {
    const a = $('edAgulha');
    if (!a || !temEdicao()) return;
    ed.em = limitar(ed.em, 0, plano().duracao);
    a.style.left = `calc(92px + (100% - 92px) * ${ed.em / plano().duracao})`;
    $('edDuracao').textContent = `${mmss(ed.em)} / ${mmss(plano().duracao)}`;
  }

  function zoom(z, x = null) {
    const caixa = $('edTrilhas');
    const antes = ed.zoom;
    ed.zoom = limitar(z, 1, 16);
    $('edZoom').value = ed.zoom;
    // o ponto debaixo do mouse (ou a agulha) fica no lugar
    const larg = caixa.clientWidth;
    const alvo = x == null ? (temEdicao() ? (ed.em / plano().duracao) * larg * antes - caixa.scrollLeft : 0) : x;
    const rolar = (caixa.scrollLeft + alvo) * (ed.zoom / antes) - alvo;
    pintarLinha();
    caixa.scrollLeft = rolar;
  }
  $('edZoom').addEventListener('input', () => zoom(Number($('edZoom').value)));
  $('edTrilhas').addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoom(ed.zoom * (e.deltaY < 0 ? 1.25 : 0.8), e.clientX - $('edTrilhas').getBoundingClientRect().left);
  }, { passive: false });

  // a forma de onda: pedida uma vez por arquivo, desenhada de..ate
  const ondas = {};
  async function onda(canvas, id, de, ate, cor) {
    if (arquivo(id)?.semAudio) return;
    ondas[id] ||= api.editor.onda(id).catch(() => null);
    const o = await ondas[id];
    if (!o?.picos?.length || !canvas.isConnected) return;
    const w = (canvas.width = limitar(canvas.clientWidth, 1, 8000));
    const h = (canvas.height = Math.max(1, canvas.clientHeight));
    const g = canvas.getContext('2d');
    g.fillStyle = cor;
    const ini = de * o.porSegundo;
    const passo = ((ate - de) * o.porSegundo) / w;
    for (let x = 0; x < w; x += 1) {
      let m = 0;
      for (let k = Math.floor(ini + x * passo); k < Math.min(o.picos.length, Math.floor(ini + (x + 1) * passo) + 1); k += 1) m = Math.max(m, o.picos[k]);
      const a = Math.max(1, m * h);
      g.fillRect(x, (h - a) / 2, 1, a);
    }
  }

  /**
   * Arrastar o meio: o vídeo muda de lugar na ordem; áudio e texto mudam onde entram (grudam nas emendas, nas pontas e
   * na agulha). Arrastar a borda: apara o começo ou o fim. Sem arrastar, é um clique: seleciona e leva a agulha.
   */
  function arrastavel(c, tipo, i, inicio, t, total) {
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || ed.ocupado) return;
      const modo = e.target.classList.contains('esq') ? 'esq' : e.target.classList.contains('dir') ? 'dir' : 'mover';
      const larg = c.parentElement.getBoundingClientRect().width;
      const x0 = e.clientX;
      const v = t.velocidade || 1;
      const durArq = tipo === 'texto' ? total : arquivo(t.arquivo)?.duracao || Infinity;
      const imas = [0, total, ed.em, ...iniciosDoVideo()];
      const grudar = (s) => {
        const perto = imas.find((m) => Math.abs(m - s) * (larg / total) < 7);
        return perto ?? decimo(s);
      };
      const pct = (s) => `${(s / total) * 100}%`;
      let novo = null;
      c.setPointerCapture(e.pointerId);
      const mover = (ev) => {
        if (!novo && Math.abs(ev.clientX - x0) < 4) return;
        const ds = ((ev.clientX - x0) / larg) * total;
        c.classList.add('arrastando');
        if (modo === 'mover' && tipo === 'video') {
          c.style.transform = `translateX(${ev.clientX - x0}px)`;
          novo = { centro: inicio + durF(t) / 2 + ds };
        } else if (modo === 'mover') {
          const dur = durF(t);
          const fimGrudado = grudar(inicio + ds + dur);
          const em = Math.max(0, imas.includes(fimGrudado) && !imas.includes(grudar(inicio + ds)) ? fimGrudado - dur : grudar(inicio + ds));
          c.style.left = pct(em);
          // os momentos de intensidade andam junto com a trilha
          novo = tipo === 'texto' ? { ...t, de: em, ate: em + dur } : { ...t, em, intensidade: (t.intensidade || []).map((m) => ({ ...m, de: m.de + em - t.em, ate: m.ate + em - t.em })) };
        } else if (modo === 'esq') {
          const pos = tipo === 'video' ? inicio + ds : grudar(inicio + ds);
          const de = limitar(t.de + (pos - inicio) * v, tipo === 'audio' ? Math.max(0, t.de - t.em) : 0, t.ate - 0.5);
          novo = { ...t, de, ...(tipo === 'audio' ? { em: t.em + de - t.de } : {}) };
          c.style.left = pct(inicio + (de - t.de) / v);
          c.style.width = `calc(${pct(durF(novo))} - 2px)`;
        } else {
          const pos = tipo === 'video' ? inicio + durF(t) + ds : grudar(inicio + durF(t) + ds);
          novo = { ...t, ate: limitar(t.de + (pos - inicio) * v, t.de + 0.5, durArq) };
          c.style.width = `calc(${pct(durF(novo))} - 2px)`;
        }
        if (!novo.centro) situacao(`${mmss(novo.de)}–${mmss(novo.ate)} · ${durF(novo).toFixed(1)} s`);
      };
      const soltar = () => {
        c.removeEventListener('pointermove', mover);
        const sel = { tipo, i };
        if (!novo) return selecionar(sel, { em: tempoNoX(x0) });
        if (novo.centro != null) {
          // a nova posição: quantos dos outros trechos têm o meio antes do centro arrastado
          const ini = iniciosDoVideo();
          const j = listaDe('video').filter((x, k) => k !== i && ini[k] + durF(x) / 2 < novo.centro).length;
          if (j === i) return pintarLinha();
          return agir([{ acao: 'mover', trecho: refDe(sel), valor: String(j + 1) }], { sel: { tipo, i: j } });
        }
        if (tipo === 'video') return agir([{ acao: 'aparar', trecho: refDe(sel), de: novo.de, ate: novo.ate }], { sel });
        listaDe(tipo)[i] = novo;
        ed.sel = sel;
        return salvar();
      };
      c.addEventListener('pointermove', mover);
      c.addEventListener('pointerup', soltar, { once: true });
    });
  }

  /* ------------------------------ a barra de edição à mão ------------------------------ */
  const ICONE = {
    desfazer: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>', refazer: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
    dividir: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
    inicio: '<path d="M5 4v16M19 12H9M13 8l-4 4 4 4"/>', fim: '<path d="M19 4v16M5 12h10M11 8l4 4-4 4"/>',
    tirar: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>', duplicar: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    som: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="m17 9 5 6M22 9l-5 6"/>', separar: '<path d="M3 5h18v5H3zM3 18h2l2-4 3 7 3-5 2 3 2-1h4"/>', texto: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  };
  /** O intervalo, no vídeo final, do trecho em que a tesoura trabalha: o escolhido ou o que está na agulha. */
  function alvoDaTesoura() {
    const sel = ed.sel || naAgulha();
    const t = sel && listaDe(sel.tipo)[sel.i];
    if (!t) return null;
    const ini = inicioDe(sel);
    return { sel, t, ini, fim: ini + durF(t), dentro: ed.em > ini + 0.04 && ed.em < ini + durF(t) - 0.04 };
  }
  function aparar(lado) {
    const a = alvoDaTesoura();
    if (!a?.dentro) return null;
    const noArquivo = a.t.de + (ed.em - a.ini) * (a.t.velocidade || 1);
    if (a.sel.tipo === 'video') return agir([{ acao: 'aparar', trecho: refDe(a.sel), de: lado === 'inicio' ? noArquivo : a.t.de, ate: lado === 'inicio' ? a.t.ate : noArquivo }], { em: lado === 'inicio' ? a.ini : ed.em });
    if (lado === 'fim') a.t.ate = noArquivo;
    else Object.assign(a.t, { de: noArquivo }, a.sel.tipo === 'audio' ? { em: ed.em } : {});
    return salvar();
  }
  const FERRAMENTAS = [
    ['desfazer', 'Desfazer', 'Ctrl+Z', () => voltar(false), () => ed.projeto.podeDesfazer],
    ['refazer', 'Refazer', 'Ctrl+Y', () => voltar(true), () => ed.projeto.podeRefazer],
    null,
    ['dividir', 'Dividir', 'S', () => agir([{ acao: 'dividir', de: ed.em, trecho: ed.sel?.tipo === 'audio' ? refDe(ed.sel) : 'videos' }]), () => { const a = alvoDaTesoura(); return a && a.sel.tipo !== 'texto' && a.dentro; }],
    ['inicio', 'Aparar o começo', 'Q', () => aparar('inicio'), () => alvoDaTesoura()?.dentro],
    ['fim', 'Aparar o fim', 'W', () => aparar('fim'), () => alvoDaTesoura()?.dentro],
    ['tirar', 'Tirar', 'Del', () => tirarEscolhido(), () => escolhido()],
    ['duplicar', 'Duplicar', 'Ctrl+D', () => agir([{ acao: 'duplicar', trecho: refDe(ed.sel) }]), () => escolhido()],
    null,
    ['som', 'Tirar o som', 'M', () => { const sel = ed.sel?.tipo === 'video' ? ed.sel : naAgulha(); return agir([{ acao: listaDe('video')[sel.i].mudo ? 'devolver_som' : 'tirar_som', trecho: refDe(sel) }]); }, () => ed.sel?.tipo !== 'audio' && naAgulha()],
    ['separar', 'Separar o som', '', () => agir([{ acao: 'separar_som', trecho: refDe(ed.sel?.tipo === 'video' ? ed.sel : naAgulha()) }]), () => { const sel = ed.sel?.tipo === 'video' ? ed.sel : naAgulha(); const t = sel && listaDe('video')[sel.i]; return t && !t.mudo && !arquivo(t.arquivo)?.semAudio; }],
    null,
    ['texto', 'Texto', 'T', () => novoTexto(), () => true],
  ];
  function pintarFerramentas() {
    const barra = $('edFerramentas');
    if (!barra.children.length) {
      for (const f of FERRAMENTAS) {
        if (!f) { barra.appendChild(el('hr')); continue; }
        const [id, nome, tecla, fn] = f;
        const b = barra.appendChild(el('button'));
        b.type = 'button';
        b.dataset.ferramenta = id;
        b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONE[id]}</svg><span></span>`;
        b.lastChild.textContent = tr(nome);
        b.title = `${tr(nome)}${tecla ? ` (${tecla})` : ''}`;
        b.setAttribute('aria-label', tr(nome));
        b.addEventListener('click', fn);
      }
    }
    for (const f of FERRAMENTAS.filter(Boolean)) barra.querySelector(`[data-ferramenta="${f[0]}"]`).disabled = Boolean(ed.ocupado) || !(/fazer$/.test(f[0]) || temEdicao()) || !f[4]();
    const sel = ed.sel?.tipo === 'video' ? ed.sel : naAgulha();
    const nome = sel && listaDe('video')[sel.i]?.mudo ? tr('Devolver o som') : tr('Tirar o som');
    const som = barra.querySelector('[data-ferramenta="som"]');
    som.lastChild.textContent = nome;
    som.title = `${nome} (M)`;
    som.setAttribute('aria-label', nome);
  }
  const voltar = async (refazer) => {
    const r = await api.editor.desfazer(refazer);
    ed.sel = null;
    mostrar(r);
    if (r?.ok) situacao(refazer ? tr('Refeito ✓') : tr('Desfeito ✓'));
  };
  const tirarEscolhido = () => ed.sel && agir([{ acao: 'tirar', trecho: refDe(ed.sel) }], { sel: null, em: Math.min(ed.em, inicioDe(ed.sel)) });

  // os atalhos só valem com o editor na tela e fora de um campo de texto
  document.addEventListener('keydown', (e) => {
    if ($('viewEditorIA').hidden || !ed.projeto || e.target.closest?.('input:not([type="range"]), textarea, select, [contenteditable="true"]')) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (k === 'escape') return $('edExpPainel').hidden ? !$('edIaPainel').hidden && abrirIA(false) : fecharExportacao();
    // espaço num botão é o clique dele
    if (k === ' ' && !e.target.closest?.('button, video, [role="separator"]') && temEdicao()) {
      e.preventDefault();
      return tocarOuPausar();
    }
    if (!ctrl && (k === 'arrowleft' || k === 'arrowright') && temEdicao() && !e.target.closest?.('video, input, [role="separator"], [role="tablist"]')) {
      e.preventDefault();
      return irPara(ed.em + (k === 'arrowleft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30));
    }
    const id = ctrl ? (k === 'z' ? (e.shiftKey ? 'refazer' : 'desfazer') : { y: 'refazer', d: 'duplicar' }[k]) : e.altKey ? null : { s: 'dividir', q: 'inicio', w: 'fim', delete: 'tirar', backspace: 'tirar', m: 'som', t: 'texto' }[k];
    const b = id && !(ctrl && e.shiftKey && k !== 'z') && $('edFerramentas').querySelector(`[data-ferramenta="${id}"]`);
    if (!b) return null;
    e.preventDefault();
    if (!b.disabled) b.click();
    return null;
  });

  /* ------------------------------ o trecho escolhido ------------------------------ */
  function selecionar(sel, { em = null, ir = true } = {}) {
    ed.sel = sel;
    if (ed.aba === 'midia') abrirAba('trecho');
    pintarLinha();
    pintarBiblioteca();
    if (ir) irPara(em ?? inicioDe(sel));
  }

  function pintarInspetor() {
    const caixa = $('edInspetor');
    const t = escolhido();
    caixa.innerHTML = '';
    if (!t) {
      caixa.appendChild(el('p', 'dica', tr('Clique num trecho da linha do tempo para ajustar o tempo, o volume, a velocidade, a entrada e os efeitos.')));
      return;
    }
    const { tipo } = ed.sel;
    const ref = refDe(ed.sel);
    const sel = ed.sel;
    caixa.appendChild(el('b', '', tipo === 'texto' ? tr('Texto') : arquivo(t.arquivo)?.nome || ''));
    const linha = (rotulo, campo, dica = '') => {
      const l = caixa.appendChild(el('label', '', tr(rotulo)));
      if (dica) l.title = tr(dica);
      l.appendChild(campo);
      return campo;
    };
    const escolha = (opcoes, valor, fn) => {
      const s = el('select');
      for (const [v, n] of opcoes) s.add(new Option(tr(n), v, false, String(v) === String(valor)));
      s.addEventListener('change', () => fn(s.value));
      return s;
    };
    const tempo = (valor, fn) => {
      const c = el('input');
      c.value = mmss(valor);
      c.addEventListener('change', () => {
        const n = segundos(c.value);
        if (!Number.isFinite(n)) return situacao(tr('Tempo inválido: use mm:ss (ex.: 01:52.5).'));
        return fn(n);
      });
      return c;
    };
    const mudar = (campos) => {
      Object.assign(t, campos);
      salvar();
    };

    if (tipo === 'texto') {
      const { estilos } = ed.projeto.biblioteca;
      const campo = caixa.appendChild(el('textarea'));
      campo.id = 'edInTexto';
      campo.rows = 3;
      campo.value = t.texto;
      campo.setAttribute('aria-label', tr('Texto'));
      campo.addEventListener('change', () => campo.value.trim() && mudar({ texto: campo.value.trim() }));
      linha('Estilo', escolha(estilos.map((e) => [e.id, e.nome]), t.estilo, (v) => mudar({ estilo: v })));
      linha('Posição', escolha([['cima', 'Em cima'], ['centro', 'No centro'], ['baixo', 'Embaixo']], t.posicao, (v) => mudar({ posicao: v })));
      linha('De', tempo(t.de, (n) => mudar({ de: n })));
      linha('Até', tempo(t.ate, (n) => mudar({ ate: n })));
      return;
    }
    const ehVideo = tipo === 'video';
    linha('De', tempo(t.de, (n) => (ehVideo ? agir([{ acao: 'aparar', trecho: ref, de: n, ate: t.ate }]) : mudar({ de: n }))), 'No tempo do arquivo original');
    linha('Até', tempo(t.ate, (n) => (ehVideo ? agir([{ acao: 'aparar', trecho: ref, de: t.de, ate: n }]) : mudar({ ate: n }))), 'No tempo do arquivo original');
    if (!ehVideo) linha('Entra em', tempo(t.em, (n) => mudar({ em: n })), 'No tempo do vídeo final');

    const volume = el('span');
    volume.innerHTML = '<input type="range" min="-30" max="12" step="0.5" /><input type="number" min="-40" max="12" step="0.5" />';
    const [barra, numero] = volume.children;
    barra.value = numero.value = t.db;
    barra.setAttribute('aria-label', tr('Volume em dB'));
    barra.addEventListener('input', () => (numero.value = barra.value));
    for (const c of [barra, numero]) c.addEventListener('change', () => agir([{ acao: 'volume', trecho: ref, volume_db: Number(c.value) }], { tocar: true, sel }));
    linha('Volume em dB', volume, '0 dB = o nível padrão: todos os arquivos chegam no mesmo volume antes. Música de fundo fica bem entre -10 e -6.');

    if (ehVideo) {
      const mudo = el('input');
      mudo.type = 'checkbox';
      mudo.checked = Boolean(t.mudo);
      mudo.addEventListener('change', () => agir([{ acao: mudo.checked ? 'tirar_som' : 'devolver_som', trecho: ref }]));
      linha('Sem o som', mudo);
      linha('Velocidade', escolha([['0.25', '0,25× · câmera lenta'], ['0.5', '0,5× · câmera lenta'], ['1', '1×'], ['1.5', '1,5×'], ['2', '2×'], ['3', '3×']], t.velocidade || 1, (v) => agir([{ acao: 'velocidade', trecho: ref, valor: v }], { tocar: true, sel })));
      if (sel.i > 0) linha('Entrada', escolha(ed.projeto.biblioteca.transicoes.map((x) => [x.id, x.nome]), t.transicao || 'corte', (v) => agir([{ acao: 'transicao', trecho: ref, valor: v }], { tocar: true, sel, antes: 1 })));
      const enq = el('input');
      Object.assign(enq, { type: 'range', min: 0, max: 100, step: 1 });
      enq.value = t.enquadrar ?? 50;
      enq.addEventListener('change', () => mudar({ enquadrar: Number(enq.value), enquadrarManual: true }));
      const [w, h] = String(arquivo(t.arquivo)?.resolucao || '').split('x').map(Number);
      const [fw, fh] = plano().formato.split(':').map(Number);
      if (plano().enquadramento !== 'inteiro' && w / h > fw / fh + 0.01) linha('Enquadrar', enq, 'Onde fica o recorte: à esquerda ou à direita. O editor segue a pessoa sozinho; mexa só se ela ficar fora.');
    } else {
      linha('Tipo', escolha([['musica', 'Música'], ['narracao', 'Narração'], ['efeito', 'Som do vídeo ou efeito']], t.tipo, (v) => mudar({ tipo: v })), 'A música abaixa sozinha quando alguém fala; o vídeo abaixa sob a narração.');
      caixa.appendChild(el('span', 'nota', tr('Momentos de intensidade')));
      const fichas = caixa.appendChild(el('div', 'ed-fichas'));
      for (const m of t.intensidade || []) {
        const b = fichas.appendChild(el('button', '', `${curto(m.de)}–${curto(m.ate)} · ${m.db > 0 ? '+' : ''}${m.db} dB ✕`));
        b.title = tr('Tirar este momento');
        b.addEventListener('click', () => mudar({ intensidade: t.intensidade.filter((x) => x !== m) }));
      }
      const mais = fichas.appendChild(el('button', '', tr('＋ Subir aqui por 3 s')));
      mais.title = tr('Sobe o volume desta trilha em 6 dB por 3 segundos, a partir da agulha');
      mais.addEventListener('click', () => {
        const de = limitar(ed.em, t.em, Math.max(t.em, t.em + t.ate - t.de - 1));
        agir([{ acao: 'intensidade', trecho: ref, de, ate: de + 3, volume_db: Math.min(12, t.db + 6) }], { tocar: true, em: Math.max(0, de - 1) });
      });
    }
    if (t.efeitos?.length) {
      caixa.appendChild(el('span', 'nota', tr('Efeitos')));
      const fichas = caixa.appendChild(el('div', 'ed-fichas'));
      for (const id of t.efeitos) {
        const b = fichas.appendChild(el('button', '', `${tr(ed.projeto.biblioteca.efeitos.find((x) => x.id === id)?.nome || id)} ✕`));
        b.title = tr('Tirar este efeito');
        b.addEventListener('click', () => agir([{ acao: 'tirar_efeito', trecho: ref, valor: id }]));
      }
    }
    if (t.nota) caixa.appendChild(el('p', 'nota', t.nota));
    for (const c of caixa.querySelectorAll('input, select, button, textarea')) c.disabled = Boolean(ed.ocupado);
  }

  /* ------------------------------ mudar a edição ------------------------------ */
  /**
   * Uma ou mais ações sobre a linha do tempo. `tocar`: a prévia nova toca o trecho mudado (para ouvir e ver o
   * resultado); `sel`: o que fica escolhido; `em`: onde fica a agulha.
   */
  async function agir(acoes, { tocar = false, sel = ed.sel, em = null, antes = 0 } = {}) {
    const marcado = sel?.tipo === 'texto' && escolhido();
    const r = await api.editor.acao(acoes);
    if (r?.projeto) ed.projeto = r.projeto;
    ed.sel = marcado ? reencontrar(marcado) : sel;
    if (em != null) ed.em = em;
    ed.vendoEdicao = true;
    if (tocar && r?.mudancas?.length) ed.tocarDe = Math.max(0, (sel ? inicioDe(sel) : 0) - antes);
    mostrar(r);
    if (r?.ok) situacao([...r.mudancas.map((m) => m[0].toUpperCase() + m.slice(1)), ...r.avisos].join(' · ') || tr('Pronto ✓'));
  }
  /** Os textos ficam em ordem de entrada: depois de uma mudança, o escolhido pode estar em outro lugar da lista. */
  function reencontrar(t) {
    const i = listaDe('texto').findIndex((x) => x.texto === t.texto && x.estilo === t.estilo && Math.abs(x.de - t.de) < 0.6);
    return i < 0 ? null : { tipo: 'texto', i };
  }
  async function salvar() {
    ed.vendoEdicao = true;
    const marcado = ed.sel?.tipo === 'texto' && escolhido();
    const r = await api.editor.salvarPlano(plano());
    if (r?.projeto) ed.projeto = r.projeto;
    if (marcado) ed.sel = reencontrar(marcado);
    mostrar(r);
    if (r?.ok) situacao(r.avisos?.length ? `${tr('O código ajustou')}: ${r.avisos.join(' · ')}` : tr('Mudança feita ✓'));
  }

  /* ------------------------------ player ------------------------------ */
  function abrirNoPlayer(token, rotulo) {
    video.hidden = false;
    $('edPreviaVazia').hidden = true;
    $('edPreviaRotulo').textContent = rotulo || '';
    const src = `augpt-video://v/${token}`;
    if (video.getAttribute('src') !== src) video.src = src;
  }
  function posicionar(em, tocar) {
    const ir = () => {
      video.currentTime = em;
      if (tocar) video.play().catch(() => {});
      else video.pause();
    };
    if (video.readyState >= 1) ir();
    else video.addEventListener('loadedmetadata', ir, { once: true });
  }
  function fecharPlayer() {
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.hidden = true;
    $('edPreviaVazia').hidden = false;
    $('edPreviaRotulo').textContent = '';
    ed.vendoEdicao = false;
  }
  async function verArquivo(id, rotulo) {
    const r = await api.editor.previa(id);
    if (!r?.ok) return situacao(tr('Esse arquivo não está mais no computador.'));
    ed.vendoEdicao = false;
    abrirNoPlayer(r.token, rotulo);
    return posicionar(0, true);
  }
  /** A edição no player: a prévia da linha do tempo de agora (360p) ou o vídeo exportado. */
  function verEdicao(em = ed.em, tocar = false, qual = 'previa') {
    const ex = (qual === 'previa' && ed.projeto.previa) || ed.projeto.exportado || ed.projeto.previa;
    if (!ex) return;
    ed.vendoEdicao = true;
    ed.em = em;
    abrirNoPlayer(ex.token, ex === ed.projeto.previa ? tr('Prévia da edição (360p)') : `${tr('Vídeo exportado')} · ${ex.caminho.split(/[\\/]/).pop()}`);
    posicionar(Math.min(em, Math.max(0, plano().duracao - 0.05)), tocar);
    pintarAgulha();
  }
  function irPara(em) {
    if (!temEdicao()) return;
    ed.em = limitar(em, 0, plano().duracao);
    pintarAgulha();
    pintarFerramentas();
    if (ed.vendoEdicao && video.getAttribute('src')) video.currentTime = Math.min(ed.em, plano().duracao - 0.05);
    else verEdicao(ed.em, false);
  }
  function tocarOuPausar() {
    if (!ed.vendoEdicao || !video.getAttribute('src')) return verEdicao(ed.em >= plano().duracao - 0.1 ? 0 : ed.em, true);
    return video.paused ? video.play().catch(() => {}) : video.pause();
  }
  video.addEventListener('timeupdate', () => {
    if (!ed.vendoEdicao || video.seeking) return;
    ed.em = video.currentTime;
    pintarAgulha();
    // tocando com a linha do tempo aproximada: ela acompanha a agulha
    const caixa = $('edTrilhas');
    const a = $('edAgulha');
    if (a && !video.paused && ed.zoom > 1 && (a.offsetLeft > caixa.scrollLeft + caixa.clientWidth - 40 || a.offsetLeft < caixa.scrollLeft + 92)) caixa.scrollLeft = a.offsetLeft - 140;
  });
  for (const e of ['pause', 'seeked']) video.addEventListener(e, () => ed.projeto && pintarFerramentas());

  /* ------------------------------ tarefas ------------------------------ */
  function mostrar(r) {
    if (r?.projeto) ed.projeto = r.projeto;
    if (r && r.ok === false && !r.interrompido) situacao(`${tr('erro')}: ${r.error}`);
    if (ed.sel && !escolhido()) ed.sel = null;
    if (!temEdicao() && ed.vendoEdicao) fecharPlayer();
    prepararBiblioteca();
    pintarMidia();
    prepararDublagem();
    pintarBotoes();
    pintarConversa();
    pintarLinha();
    pintarBiblioteca();
  }

  async function tarefa(qual, status, fn) {
    ed.ocupado = qual;
    situacao(status);
    pintarBotoes();
    pintarMidia();
    pintarInspetor();
    const inicio = Date.now();
    const r = await fn();
    ed.ocupado = '';
    ed.progresso = {};
    if (r?.ok) situacao('');
    mostrar(r);
    if (r?.interrompido) situacao(tr('Parado.'));
    return { r, s: Math.round((Date.now() - inicio) / 1000) };
  }

  $('edAdicionar').addEventListener('click', async () => mostrar(await api.editor.adicionar()));

  // 12/12 (Davi: "só deveria analisar os meus arquivos e propor uma ação"): analisa, mostra o que viu e 3 caminhos
  $('edAnalisar').addEventListener('click', async () => {
    const { r, s } = await tarefa('analisando', tr('Analisando os arquivos, um por vez (o modelo principal sai da placa enquanto o Qwen3-VL vê os vídeos)…'), () => api.editor.analisar());
    api.agent.aquecer({ forcar: true }).catch(() => {}); // o modelo principal volta à placa
    if (!r?.ok || r.interrompido || !ed.projeto.arquivos.some((a) => a.analisado)) return;
    abrirIA(true);
    const { r: p } = await tarefa('propondo', tr('Análise pronta. Pensando em caminhos para o vídeo…'), () => api.editor.propor());
    if (p?.ok) situacao(`${tr('Análise pronta')} (${s} s) ✓ — ${tr('nada foi cortado; escolha um caminho no cartão IA ou edite à mão.')}`);
  });

  async function pedir(pedido) {
    // a mensagem aparece na hora; a resposta vem com as mudanças
    ed.projeto.conversa = [...(ed.projeto.conversa || []), { papel: 'usuario', texto: pedido || tr('A IA cria: decida tudo sozinha.') }];
    pintarConversa();
    ed.tocarDe = ed.em;
    const { r, s } = await tarefa('planejando', pedido ? tr('A IA está editando…') : tr('A IA está montando o vídeo…'), () => api.editor.planejar(pedido));
    if (r?.ok) {
      if ($('edPedido').value.trim() === pedido) $('edPedido').value = '';
      const ultima = ed.projeto.conversa.at(-1);
      situacao(ultima?.mudancas && !ultima.mudancas.length ? `${tr('Nada mudou na edição')} (${s} s).` : `${tr('Edição pronta')} (${s} s) ✓`);
      if (!pedido) ed.tocarDe = 0;
    } else {
      ed.tocarDe = null;
      ed.projeto.conversa.pop();
      pintarConversa();
    }
  }
  // a montagem nova troca a que está na linha do tempo (dá para desfazer)
  $('edAuto').addEventListener('click', () => pedir(''));
  $('edEnviar').addEventListener('click', () => {
    const texto = $('edPedido').value.trim();
    // "narra esse vídeo": abre o roteiro, com o vídeo citado, o escolhido ou o primeiro
    if (/^(por favor,? +)?(narr(a|e|ar)\b|(faz|faça|fazer|cria|crie|coloca|coloque|põe) (uma |a )?narração|narrate\b)/i.test(texto)) {
      const videos = ed.projeto.arquivos.filter((a) => a.tipo === 'video');
      const alvo = videos.find((a) => texto.includes(a.nome)) || (ed.sel?.tipo === 'video' && arquivo(escolhido()?.arquivo)) || videos[0];
      $('edPedido').value = '';
      abrirNarrar(alvo?.id, texto);
      return;
    }
    if (texto) pedir(texto);
  });

  $('edExportar').addEventListener('click', async () => {
    fecharExportacao();
    const { r, s } = await tarefa('exportando', tr('Exportando…'), () => api.editor.exportar());
    if (!r?.ok) return;
    situacao(`${plano().saida === 'audio' ? tr('Áudio exportado') : tr('Vídeo exportado')} (${s} s) ✓`);
    if (plano().saida !== 'audio') verEdicao(0, true, 'exportado');
  });
  $('edMostrar').addEventListener('click', () => api.editor.mostrar());
  $('edParar').addEventListener('click', () => api.editor.cancelar());

  $('edLimpar').addEventListener('click', async () => {
    if (ed.projeto?.arquivos.length && !confirm(tr('Começar outro projeto? A lista, a edição e a conversa saem daqui (os arquivos e os vídeos exportados continuam no computador).'))) return;
    ed.sel = null;
    ed.em = 0;
    fecharPlayer();
    mostrar(await api.editor.limpar());
    abrirAba('midia');
    situacao('');
  });

  /* ------------------------------ tamanhos ajustáveis ------------------------------ */
  const CHAVE = 'augpt:editor:tamanhos';
  let tamanhos = {};
  try { tamanhos = JSON.parse(localStorage.getItem(CHAVE)) || {}; } catch { /* primeira vez */ }
  function divisor(id, nome, padrao, medir, limites) {
    const d = $(id);
    const por = (v) => {
      if (v) tamanhos[nome] = Math.round(limitar(v, ...limites()));
      else delete tamanhos[nome];
      tela.style.setProperty(`--ed-${nome}`, `${tamanhos[nome] || padrao}px`);
    };
    const guardar = () => {
      try { localStorage.setItem(CHAVE, JSON.stringify(tamanhos)); } catch { /* sem espaço: vale só agora */ }
      if (ed.projeto) pintarLinha();
    };
    tela.style.setProperty(`--ed-${nome}`, `${tamanhos[nome] || padrao}px`);
    d.addEventListener('pointerdown', (e) => {
      d.setPointerCapture(e.pointerId);
      d.classList.add('arrastando');
      const mover = (ev) => por(medir(ev));
      d.addEventListener('pointermove', mover);
      d.addEventListener('pointerup', () => {
        d.removeEventListener('pointermove', mover);
        d.classList.remove('arrastando');
        guardar();
      }, { once: true });
    });
    d.addEventListener('dblclick', () => (por(0), guardar()));
    d.addEventListener('keydown', (e) => {
      const passo = { ArrowLeft: -20, ArrowRight: 20, ArrowUp: 20, ArrowDown: -20 }[e.key];
      if (!passo) return;
      e.preventDefault();
      por((tamanhos[nome] || padrao) + passo);
      guardar();
    });
  }
  divisor('edDivisorMidia', 'midia', 340, (e) => e.clientX - tela.getBoundingClientRect().left - 20, () => [230, tela.clientWidth * 0.6]);
  divisor('edDivisorLinha', 'linha', 300, (e) => tela.getBoundingClientRect().bottom - e.clientY - 16, () => [170, tela.clientHeight * 0.65]);

  /* ------------------------------ abrir a tela e os avisos do processo principal ------------------------------ */
  window.carregarEditor = async () => {
    ed.projeto = await api.editor.estado();
    mostrar(null);
    if (temEdicao() && ed.projeto.previa && !video.getAttribute('src')) verEdicao(0, false);
    // sem prévia do plano de agora (projeto de antes da prévia): monta uma
    if (temEdicao() && !ed.projeto.previa) {
      ed.vendoEdicao = true;
      api.editor.montarPrevia();
    }
  };

  window.editorEvento = (canal, dados) => {
    if (canal !== 'editor-progresso' || !ed.projeto) return;
    if (dados.previa) {
      $('edPreviaEstado').textContent = dados.previa.pronta ? '' : dados.previa.texto || '';
      if (!dados.previa.pronta) return;
      ed.projeto.previa = { token: dados.previa.token, caminho: dados.previa.caminho };
      // a prévia nova entra no player: depois de mudar volume, efeito ou um pedido à IA, toca; nos cortes à mão, fica
      // parada na agulha. Um arquivo da mídia tocando não é interrompido.
      const de = ed.tocarDe;
      ed.tocarDe = null;
      if (!temEdicao() || (de == null && !ed.vendoEdicao && !video.paused)) return;
      verEdicao(Math.min(de ?? ed.em, Math.max(0, plano().duracao - 0.5)), de != null || (ed.vendoEdicao && !video.paused));
      return;
    }
    if (dados.narrar) {
      narDizer(dados.narrar);
      situacao(dados.narrar);
      return;
    }
    if (dados.exportando) {
      if (dados.texto) situacao(dados.texto);
      return;
    }
    if (!dados.id) return;
    ed.progresso[dados.id] = dados.fim ? '' : dados.texto;
    if (dados.fim) api.editor.estado().then((p) => mostrar({ projeto: p }));
    else pintarMidia();
  };
  window.addEventListener('resize', () => !$('viewEditorIA').hidden && ed.projeto && pintarLinha());
})();
