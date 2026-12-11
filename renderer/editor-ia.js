'use strict';

/**
 * Editor IA (11/12). Fase 1: os arquivos do projeto e a análise de cada um. Fase 2 (Davi: "o chat dentro do editor
 * poderia ficar dentro da tela em si da edição"): a tela de edição — mídia | prévia | conversa com o editor — e a linha
 * do tempo com as trilhas. Cada mensagem pede o plano ao modelo principal ("A IA cria" = ele decide tudo); o plano
 * aparece nas trilhas; clicar num trecho abre o inspetor (tempo, dB, ordem, tirar); "Aprovar e exportar" monta o vídeo.
 * O processo principal guarda o projeto e confere o plano (editor:*, src/video/editor-ia.js e editor-plano.js).
 */
(() => {
  const api = window.augpt;
  const $ = (id) => document.getElementById(id);
  const ed = { projeto: null, progresso: {}, ocupado: '', sel: null, fimDoTrecho: null };
  const video = $('edVideo');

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
  const arquivo = (id) => ed.projeto?.arquivos.find((a) => a.id === id);
  const plano = () => ed.projeto?.plano;

  /* ------------------------------ mídia ------------------------------ */
  function pintarMidia() {
    const p = ed.projeto;
    const lista = $('edLista');
    lista.innerHTML = '';
    for (const a of p.arquivos) {
      const li = document.createElement('li');
      li.className = `editor-arquivo${a.erro ? ' falha' : ''}`;
      li.title = `${a.caminho}\n${tr('Clique para ver na prévia')}`;
      li.innerHTML = '<span class="editor-icone"></span><span class="editor-texto"><b></b><small></small></span><button type="button" class="anexo-remover">✕</button>';
      li.querySelector('.editor-icone').textContent = a.tipo === 'video' ? '▶' : '♪';
      li.querySelector('b').textContent = a.nome;
      li.querySelector('small').textContent = ed.progresso[a.id] || (a.erro ? `${tr('erro')}: ${a.erro}` : a.analisado ? `${a.dublagem ? `${tr('dublado')} (${a.dublagem}) · ` : ''}${a.rotulo}` : tr('ainda não analisado'));
      li.addEventListener('click', () => verArquivo(a.id, 0, null, a.nome));
      // fase 4: dublar o vídeo (a versão dublada entra no projeto como arquivo novo)
      if (a.tipo === 'video' && a.analisado && !a.dublagem) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn-secundario ed-dublar';
        b.textContent = tr('Dublar');
        b.title = tr('Dublar este vídeo no idioma e na voz escolhidos abaixo (leva alguns minutos)');
        b.disabled = Boolean(ed.ocupado);
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          dublar(a);
        });
        li.querySelector('.editor-texto').appendChild(b);
      }
      const x = li.querySelector('button');
      x.setAttribute('aria-label', tr('Remover'));
      x.disabled = Boolean(ed.ocupado);
      x.addEventListener('click', async (e) => {
        e.stopPropagation();
        mostrar(await api.editor.remover(a.id));
      });
      lista.appendChild(li);
    }
    if (!p.arquivos.length) lista.innerHTML = `<li class="dica">${tr('Nenhum arquivo ainda: adicione vídeos e músicas.')}</li>`;
    $('edAvisoVisao').hidden = p.verVideo || !p.arquivos.some((a) => a.tipo === 'video');
  }

  /* ------------------------------ dublagem (fase 4) ------------------------------ */
  async function prepararDublagem() {
    const caixa = $('edDublagem');
    caixa.hidden = !ed.projeto.arquivos.some((a) => a.tipo === 'video' && a.analisado);
    if (caixa.hidden || $('edDubIdioma').options.length) return;
    const idiomas = await api.tradutor.idiomas().catch(() => [['en', 'Inglês'], ['es', 'Espanhol'], ['pt', 'Português']]);
    $('edDubIdioma').innerHTML = '';
    for (const [id, nome] of idiomas.filter(([id]) => id !== 'auto')) $('edDubIdioma').add(new Option(nome, id, false, id === 'en'));
    const vozes = (await window.estudioVozes?.lista().catch(() => [])) || [];
    const atual = window.estudioVozes?.atual();
    $('edDubVoz').innerHTML = '';
    for (const v of vozes) $('edDubVoz').add(new Option(v.nome, v.id, false, v.id === atual));
    if (!vozes.length) $('edDubVoz').add(new Option(tr('— instale o motor de voz —'), ''));
  }

  async function dublar(a) {
    const voz = window.estudioVozes?.opcoes($('edDubVoz').value);
    if (!voz) return ($('edStatus').textContent = tr('Escolha a voz da dublagem (o motor de voz fica no Estúdio de voz).'));
    const idioma = $('edDubIdioma').selectedOptions[0]?.textContent || '';
    const { r, s } = await tarefa('dublando', `${tr('Dublando')} "${a.nome}" ${tr('em')} ${idioma}… ${tr('(transcreve, traduz e gera uma fala por trecho: leva alguns minutos)')}`, () => api.editor.dublar({ id: a.id, para: $('edDubIdioma').value, voz }));
    if (r?.ok) $('edStatus').textContent = `${tr('Dublagem pronta')} (${Math.max(1, Math.round(s / 60))} min, ${r.falas} ${tr('falas')}${r.nota != null ? `, ${r.nota}% ${tr('entendidas')}` : ''}) ✓ — ${tr('a versão dublada entrou na mídia; peça ao editor para usá-la.')}`;
  }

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
    $('edAuto').disabled = ocupado || !analisados || faltam;
    $('edEnviar').disabled = ocupado || !analisados || faltam;
    $('edExportar').disabled = ocupado || !plano()?.video?.length;
    $('edExportar').textContent = ed.ocupado === 'exportando' ? tr('Exportando…') : tr('Aprovar e exportar');
    $('edMostrar').hidden = !p.exportado;
    $('edTitulo').textContent = plano() ? `${plano().titulo} · ${curto(plano().duracao)}` : tr('Nenhum plano ainda');
    pintarAcabamento(ocupado);
  }

  // fase 3: o acabamento do vídeo inteiro — o editor escolhe, você troca aqui
  const ACABAMENTO = [
    ['formato', 'Formato', [['16:9', '16:9 · YouTube'], ['9:16', '9:16 · Shorts, Reels'], ['1:1', '1:1']]],
    ['qualidade', 'Qualidade', [['1080p', '1080p'], ['720p', '720p']]],
    ['cor', 'Cor', [['natural', 'Natural'], ['cinema', 'Cinema'], ['vivo', 'Vivo'], ['quente', 'Quente'], ['frio', 'Frio'], ['preto e branco', 'Preto e branco']]],
  ];
  function pintarAcabamento(ocupado) {
    const caixa = $('edAcabamento');
    const pl = plano();
    caixa.hidden = !pl?.video?.length;
    if (caixa.hidden) return;
    if (!caixa.childElementCount) {
      for (const [campo, rotulo, opcoes] of ACABAMENTO) {
        const s = document.createElement('select');
        s.dataset.campo = campo;
        s.title = tr(rotulo);
        for (const [v, t] of opcoes) s.add(new Option(tr(t), v));
        s.addEventListener('change', () => {
          plano()[campo] = s.value;
          salvar();
        });
        caixa.appendChild(s);
      }
    }
    for (const s of caixa.querySelectorAll('select')) {
      s.value = pl[s.dataset.campo];
      s.disabled = ocupado;
    }
  }

  /* ------------------------------ conversa ------------------------------ */
  function pintarConversa() {
    const caixa = $('edConversa');
    caixa.innerHTML = '';
    for (const m of ed.projeto.conversa || []) {
      const d = document.createElement('div');
      d.className = `ed-msg ${m.papel === 'usuario' ? 'usuario' : 'ia'}`;
      d.textContent = m.texto || (m.papel === 'editor' ? tr('(plano pronto)') : '');
      if (m.avisos?.length) {
        const det = document.createElement('details');
        det.innerHTML = `<summary></summary><ul></ul>`;
        det.querySelector('summary').textContent = `${tr('O código conferiu e ajustou')} (${m.avisos.length})`;
        for (const a of m.avisos) {
          const li = document.createElement('li');
          li.textContent = a;
          det.querySelector('ul').appendChild(li);
        }
        d.appendChild(det);
      }
      caixa.appendChild(d);
    }
    if (!caixa.children.length) caixa.innerHTML = `<p class="dica">${tr('Analise os arquivos e clique em "A IA cria" para ela montar sozinha, ou diga o que você quer. Depois, peça mudanças por aqui: "tira o segundo trecho", "música mais baixa", "deixa com 1 minuto".')}</p>`;
    caixa.scrollTop = caixa.scrollHeight;
  }

  /* ------------------------------ linha do tempo ------------------------------ */
  function trilhasDoAudio(lista) {
    // cada trecho na primeira trilha onde não encosta em outro
    const trilhas = [];
    lista.forEach((t, i) => {
      const fim = t.em + (t.ate - t.de);
      let n = trilhas.findIndex((tr) => tr.every((o) => o.fim <= t.em || o.em >= fim));
      if (n < 0) n = trilhas.push([]) - 1;
      trilhas[n].push({ ...t, i, fim });
    });
    return trilhas;
  }

  function pintarLinha() {
    const caixa = $('edTrilhas');
    const pl = plano();
    caixa.innerHTML = '';
    $('edDuracao').textContent = pl ? `${curto(pl.duracao)} · ${pl.video.length} ${tr('trechos de vídeo')} · ${pl.audio.length} ${tr('de áudio')}` : '';
    if (!pl?.video?.length) {
      caixa.innerHTML = `<p class="dica">${tr('O plano do editor aparece aqui: o vídeo em ordem e as trilhas de áudio por cima.')}</p>`;
      $('edInspetor').hidden = true;
      return;
    }
    const total = Math.max(1, pl.duracao);
    const pct = (s) => `${(s / total) * 100}%`;
    const regua = document.createElement('div');
    regua.className = 'ed-regua';
    const passo = [5, 10, 15, 30, 60, 120, 300].find((p) => total / p <= 12) || 600;
    for (let s = 0; s <= total; s += passo) {
      const m = document.createElement('span');
      m.style.left = pct(s);
      m.textContent = curto(s);
      regua.appendChild(m);
    }
    regua.addEventListener('click', (e) => {
      const r = regua.getBoundingClientRect();
      if (ed.projeto.previa || ed.projeto.exportado) tocarExportado(((e.clientX - r.left) / r.width) * total);
    });
    caixa.appendChild(regua);

    const trilha = (nome) => {
      const t = document.createElement('div');
      t.className = 'ed-trilha';
      t.innerHTML = '<span class="ed-trilha-nome"></span>';
      t.firstChild.textContent = nome;
      caixa.appendChild(t);
      return t;
    };
    const clipe = (alvo, tipo, i, inicio, t) => {
      const c = document.createElement('div');
      c.className = `ed-clipe ${tipo}${ed.sel?.tipo === tipo && ed.sel.i === i ? ' sel' : ''}`;
      c.style.left = pct(inicio);
      c.style.width = `calc(${pct(t.ate - t.de)} - 2px)`;
      const nome = arquivo(t.arquivo)?.nome || '?';
      c.title = `${nome}\n${mmss(t.de)}–${mmss(t.ate)} · ${t.db} dB${t.nota ? `\n${t.nota}` : ''}`;
      c.innerHTML = '<canvas class="ed-onda"></canvas><b></b><small></small><i class="ed-borda esq"></i><i class="ed-borda dir"></i>';
      c.querySelector('b').textContent = nome;
      const marca = tipo === 'video' ? (t.transicao && t.transicao !== 'corte' ? `${tr(t.transicao === 'dissolver' ? 'dissolve' : 'escurece')} · ` : '') : `${tr(TIPO_DE_AUDIO[t.tipo] || 'música')} · `;
      c.querySelector('small').textContent = `${marca}${curto(t.de)}–${curto(t.ate)} · ${t.db} dB`;
      // os momentos de intensidade: faixas na trilha (mais clara = sobe, mais escura = desce)
      for (const m of t.intensidade || []) {
        const f = document.createElement('span');
        f.className = `ed-momento${m.db < t.db ? ' desce' : ''}`;
        f.style.left = `${((m.de - inicio) / (t.ate - t.de)) * 100}%`;
        f.style.width = `${((m.ate - m.de) / (t.ate - t.de)) * 100}%`;
        f.title = `${curto(m.de)}–${curto(m.ate)} · ${m.db} dB`;
        c.appendChild(f);
      }
      arrastavel(c, tipo, i, inicio, t, total);
      alvo.appendChild(c);
      desenharOnda(c.querySelector('canvas'), t);
    };
    const v = trilha(tr('Vídeo + som'));
    let pos = 0;
    pl.video.forEach((t, i) => {
      if (i > 0 && t.transicao && t.transicao !== 'corte') pos -= 0.5; // a transição sobrepõe 0,5 s
      clipe(v, 'video', i, pos, t);
      pos += t.ate - t.de;
    });
    const audios = trilhasDoAudio(pl.audio);
    (audios.length ? audios : [[]]).forEach((lista, n) => {
      const a = trilha(`${tr('Áudio')} ${n + 1}`);
      for (const t of lista) clipe(a, 'audio', t.i, t.em, t);
    });
    const cabeca = document.createElement('div');
    cabeca.className = 'ed-cabeca';
    cabeca.id = 'edCabeca';
    cabeca.hidden = true;
    caixa.appendChild(cabeca);
    pintarInspetor();
  }

  /** Onde um trecho (sel) começa no vídeo final — as transições sobrepõem 0,5 s. */
  function inicioNaEdicao(sel) {
    const pl = plano();
    if (!sel || !pl?.[sel.tipo]?.[sel.i]) return 0;
    if (sel.tipo === 'audio') return pl.audio[sel.i].em;
    let pos = 0;
    for (let k = 0; k < sel.i; k += 1) pos += pl.video[k].ate - pl.video[k].de - (pl.video[k + 1]?.transicao && pl.video[k + 1].transicao !== 'corte' ? 0.5 : 0);
    return Math.max(0, pos);
  }

  /* ------------------------------ à mão (fase 5) ------------------------------ */
  // a forma de onda: pedida uma vez por arquivo, desenhada no trecho (de..ate)
  const ondas = {};
  async function desenharOnda(canvas, t) {
    if (arquivo(t.arquivo)?.tipo === 'video' && !arquivo(t.arquivo)?.analisado) return;
    ondas[t.arquivo] ||= api.editor.onda(t.arquivo).catch(() => null);
    const o = await ondas[t.arquivo];
    if (!o?.picos?.length || !canvas.isConnected) return;
    const w = (canvas.width = Math.max(1, canvas.clientWidth));
    const h = (canvas.height = Math.max(1, canvas.clientHeight));
    const g = canvas.getContext('2d');
    g.fillStyle = 'rgba(255,255,255,.22)';
    const ini = t.de * o.porSegundo;
    const passo = ((t.ate - t.de) * o.porSegundo) / w;
    for (let x = 0; x < w; x += 1) {
      let m = 0;
      for (let k = Math.floor(ini + x * passo); k < Math.min(o.picos.length, Math.floor(ini + (x + 1) * passo) + 1); k += 1) m = Math.max(m, o.picos[k]);
      const a = Math.max(1, m * h);
      g.fillRect(x, (h - a) / 2, 1, a);
    }
  }

  /**
   * Arrastar o meio: o vídeo muda de lugar na ordem; o áudio muda onde entra. Arrastar a borda: apara o começo ou o
   * fim (no áudio, aparar o começo mantém o resto no mesmo lugar). Sem arrastar, é um clique: seleciona.
   */
  function arrastavel(c, tipo, i, inicio, t, total) {
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || ed.ocupado) return;
      const modo = e.target.classList.contains('esq') ? 'esq' : e.target.classList.contains('dir') ? 'dir' : 'mover';
      const larg = c.parentElement.getBoundingClientRect().width;
      const x0 = e.clientX;
      const durArq = arquivo(t.arquivo)?.duracao || Infinity;
      let novo = null;
      c.setPointerCapture(e.pointerId);
      const pct = (s) => `${(s / total) * 100}%`;
      const mover = (ev) => {
        const ds = ((ev.clientX - x0) / larg) * total;
        if (Math.abs(ev.clientX - x0) < 3) return;
        c.classList.add('arrastando');
        if (modo === 'mover') {
          c.style.transform = `translateX(${ev.clientX - x0}px)`;
          if (tipo === 'audio') {
            const em = Math.max(0, Math.round((t.em + ds) * 10) / 10);
            // os momentos de intensidade andam junto com a trilha
            novo = { ...t, em, intensidade: (t.intensidade || []).map((m) => ({ ...m, de: m.de + em - t.em, ate: m.ate + em - t.em })) };
          } else novo = { ...t, _centro: inicio + (t.ate - t.de) / 2 + ds };
        } else if (modo === 'esq') {
          const de = Math.min(t.ate - 0.5, Math.max(0, t.de + ds, tipo === 'audio' ? t.de - t.em : 0));
          novo = { ...t, de: Math.round(de * 10) / 10, ...(tipo === 'audio' ? { em: Math.round((t.em + de - t.de) * 10) / 10 } : {}) };
          if (tipo === 'audio') c.style.left = pct(novo.em);
          c.style.width = `calc(${pct(novo.ate - novo.de)} - 2px)`;
        } else {
          novo = { ...t, ate: Math.round(Math.max(t.de + 0.5, Math.min(durArq, t.ate + ds)) * 10) / 10 };
          c.style.width = `calc(${pct(novo.ate - novo.de)} - 2px)`;
        }
        if (novo) c.querySelector('small').textContent = `${curto(novo.de)}–${curto(novo.ate)}${tipo === 'audio' ? ` · ${tr('entra em')} ${curto(novo.em)}` : ''}`;
      };
      const soltar = () => {
        c.removeEventListener('pointermove', mover);
        if (!novo) return selecionar(tipo, i);
        const lista = plano()[tipo];
        if ('_centro' in novo) {
          // a nova posição na ordem: quantos dos outros trechos começam antes do centro arrastado
          const { _centro, ...limpo } = novo;
          let pos = 0;
          const meios = lista.map((v) => { const m = pos + (v.ate - v.de) / 2; pos += v.ate - v.de; return m; });
          const j = meios.filter((m, k) => k !== i && m < _centro).length;
          lista.splice(i, 1);
          lista.splice(j, 0, limpo);
          ed.sel = { tipo, i: j };
        } else {
          lista[i] = novo;
          ed.sel = { tipo, i };
        }
        salvar();
      };
      c.addEventListener('pointermove', mover);
      c.addEventListener('pointerup', soltar, { once: true });
    });
  }

  /* ------------------------------ inspetor ------------------------------ */
  function selecionar(tipo, i) {
    ed.sel = { tipo, i };
    pintarLinha();
    const t = plano()[tipo][i];
    verArquivo(t.arquivo, t.de, t.ate, `${arquivo(t.arquivo)?.nome} · ${curto(t.de)}–${curto(t.ate)}`);
  }

  const TIPO_DE_AUDIO = { musica: 'música', narracao: 'narração', efeito: 'efeito' };
  function pintarInspetor() {
    const caixa = $('edInspetor');
    const t = ed.sel && plano()?.[ed.sel.tipo]?.[ed.sel.i];
    caixa.hidden = !t;
    if (!t) return;
    const ehVideo = ed.sel.tipo === 'video';
    caixa.innerHTML = `<b></b>
      <label>${tr('De')} <input id="edInDe" /></label>
      <label>${tr('Até')} <input id="edInAte" /></label>
      ${ehVideo ? '' : `<label>${tr('Entra em')} <input id="edInEm" /></label>`}
      <label class="ed-volume" title="${tr('0 dB = o nível padrão: todos os arquivos chegam no mesmo volume antes. Música de fundo fica bem entre -10 e -6.')}">${tr('Volume em dB')} <span><input id="edInDbBarra" type="range" min="-30" max="12" step="0.5" /><input id="edInDb" type="number" step="0.5" min="-40" max="12" /></span></label>
      ${ehVideo ? '' : `<div class="ed-momentos" id="edInMomentos"></div>`}
      ${ehVideo ? `<label>${tr('Entrada')} <select id="edInTransicao"><option value="corte">${tr('Corte')}</option><option value="dissolver">${tr('Dissolver')}</option><option value="escurecer">${tr('Escurecer')}</option></select></label>` : `<label>${tr('Tipo')} <select id="edInTipo"><option value="musica">${tr('Música')}</option><option value="narracao">${tr('Narração')}</option><option value="efeito">${tr('Efeito')}</option></select></label>`}
      ${ehVideo && plano().formato !== '16:9' ? `<label title="${tr('Onde fica o recorte: 0 = esquerda, 100 = direita. O editor segue a pessoa sozinho; mexa só se ela ficar fora.')}">${tr('Enquadrar')} <input id="edInEnq" type="range" min="0" max="100" step="1" /></label>` : ''}
      <p class="nota"></p>
      <div class="linha-botoes">
        ${ehVideo ? `<button class="btn-secundario" id="edInAntes" title="${tr('Mover para antes')}">◀</button><button class="btn-secundario" id="edInDepois" title="${tr('Mover para depois')}">▶</button>` : ''}
        <button class="btn-secundario" id="edInTirar">${tr('Tirar')}</button>
        <button class="btn-primario" id="edInAplicar">${tr('Aplicar')}</button>
      </div>`;
    caixa.querySelector('b').textContent = arquivo(t.arquivo)?.nome || '';
    caixa.querySelector('.nota').textContent = t.nota || '';
    $('edInDe').value = mmss(t.de);
    $('edInAte').value = mmss(t.ate);
    if (!ehVideo) $('edInEm').value = mmss(t.em);
    $('edInDb').value = t.db;
    $('edInDbBarra').value = t.db;
    $('edInDbBarra').addEventListener('input', () => ($('edInDb').value = $('edInDbBarra').value));
    $('edInDbBarra').addEventListener('change', () => $('edInAplicar').click()); // soltou a barra: aplica (e a prévia se refaz)
    $('edInDb').addEventListener('input', () => ($('edInDbBarra').value = $('edInDb').value));
    // os momentos de intensidade da trilha: ver e tirar (criar ou mudar, pelo chat)
    if (!ehVideo) {
      const caixaM = $('edInMomentos');
      const momentos = t.intensidade || [];
      caixaM.innerHTML = momentos.length ? `<b>${tr('Momentos de intensidade')}</b>` : `<small>${tr('Sem momentos de intensidade — peça ao editor (ex.: "sobe a música no lance de 0:40").')}</small>`;
      momentos.forEach((m, k) => {
        const linha = document.createElement('div');
        linha.innerHTML = '<span></span><button type="button" class="anexo-remover">✕</button>';
        linha.firstChild.textContent = `${curto(m.de)}–${curto(m.ate)} · ${m.db > 0 ? '+' : ''}${m.db} dB`;
        linha.lastChild.title = tr('Tirar este momento');
        linha.lastChild.addEventListener('click', () => {
          t.intensidade = momentos.filter((_, x) => x !== k);
          salvar();
        });
        caixaM.appendChild(linha);
      });
    }
    if (ehVideo) $('edInTransicao').value = t.transicao || 'corte';
    else $('edInTipo').value = t.tipo || 'musica';
    if ($('edInEnq')) $('edInEnq').value = t.enquadrar ?? 50;
    const lista = plano()[ed.sel.tipo];
    $('edInAplicar').addEventListener('click', () => {
      const novo = { ...t, de: segundos($('edInDe').value), ate: segundos($('edInAte').value), db: Number($('edInDb').value) };
      if (!ehVideo) novo.em = segundos($('edInEm').value);
      if (ehVideo) novo.transicao = $('edInTransicao').value;
      else novo.tipo = $('edInTipo').value;
      if ($('edInEnq') && Number($('edInEnq').value) !== (t.enquadrar ?? 50)) Object.assign(novo, { enquadrar: Number($('edInEnq').value), enquadrarManual: true });
      if ([novo.de, novo.ate, novo.db, novo.em ?? 0].some((n) => !Number.isFinite(n))) return ($('edStatus').textContent = tr('Tempo inválido: use mm:ss (ex.: 01:52.5).'));
      lista[ed.sel.i] = novo;
      salvar();
    });
    $('edInTirar').addEventListener('click', () => {
      lista.splice(ed.sel.i, 1);
      ed.sel = null;
      salvar();
    });
    if (ehVideo) {
      const mover = (d) => {
        const j = ed.sel.i + d;
        if (j < 0 || j >= lista.length) return;
        [lista[ed.sel.i], lista[j]] = [lista[j], lista[ed.sel.i]];
        ed.sel.i = j;
        salvar();
      };
      $('edInAntes').addEventListener('click', () => mover(-1));
      $('edInDepois').addEventListener('click', () => mover(1));
    }
  }

  async function salvar() {
    ed.mudou = true;
    const r = await api.editor.salvarPlano(plano());
    if (r?.avisos?.length) $('edStatus').textContent = `${tr('O código ajustou')}: ${r.avisos.join(' · ')}`;
    else if (r?.ok) $('edStatus').textContent = tr('Plano atualizado ✓ — a prévia já mostra a mudança.');
    mostrar(r);
  }

  /* ------------------------------ prévia ------------------------------ */
  function abrirNaPrevia(token, rotulo) {
    video.hidden = false;
    $('edPreviaVazia').hidden = true;
    $('edPreviaRotulo').textContent = rotulo || '';
    const src = `augpt-video://v/${token}`;
    if (video.getAttribute('src') !== src) video.src = src;
  }
  async function verArquivo(id, de, ate, rotulo) {
    const r = await api.editor.previa(id);
    if (!r?.ok) return;
    abrirNaPrevia(r.token, rotulo);
    ed.fimDoTrecho = ate;
    ed.vendoExportado = false;
    const ir = () => {
      video.currentTime = de || 0;
      video.play().catch(() => {});
    };
    if (video.readyState >= 1) ir();
    else video.addEventListener('loadedmetadata', ir, { once: true });
  }
  // a edição no player: a prévia (o plano de agora, 360p) ou, pedido assim, o vídeo exportado
  function tocarExportado(em = 0, qual = 'previa') {
    const ex = (qual === 'previa' && ed.projeto.previa) || ed.projeto.exportado || ed.projeto.previa;
    if (!ex) return;
    abrirNaPrevia(ex.token, ex === ed.projeto.previa ? tr('Prévia da edição (360p) — o vídeo final sai em "Aprovar e exportar"') : `${tr('Vídeo exportado')} · ${ex.caminho.split(/[\\/]/).pop()}`);
    ed.fimDoTrecho = null;
    ed.vendoExportado = true;
    const ir = () => {
      video.currentTime = em;
      video.play().catch(() => {});
    };
    if (video.readyState >= 1 && video.getAttribute('src')?.endsWith(ex.token)) ir();
    else video.addEventListener('loadedmetadata', ir, { once: true });
  }
  video.addEventListener('timeupdate', () => {
    if (ed.fimDoTrecho != null && video.currentTime >= ed.fimDoTrecho) {
      video.pause();
      ed.fimDoTrecho = null;
    }
    const cabeca = $('edCabeca');
    if (cabeca && ed.vendoExportado && plano()?.duracao) {
      cabeca.hidden = false;
      cabeca.style.left = `calc(92px + (100% - 92px) * ${Math.min(1, video.currentTime / plano().duracao)})`;
    } else if (cabeca) cabeca.hidden = true;
  });

  /* ------------------------------ ações ------------------------------ */
  function mostrar(r) {
    if (r?.projeto) ed.projeto = r.projeto;
    if (r && r.ok === false && !r.interrompido) $('edStatus').textContent = `${tr('erro')}: ${r.error}`;
    if (ed.sel && !plano()?.[ed.sel.tipo]?.[ed.sel.i]) ed.sel = null;
    pintarMidia();
    prepararDublagem();
    pintarBotoes();
    pintarConversa();
    pintarLinha();
  }

  async function tarefa(qual, status, fn) {
    ed.ocupado = qual;
    $('edStatus').textContent = status;
    pintarBotoes();
    pintarMidia();
    const inicio = Date.now();
    const r = await fn();
    ed.ocupado = '';
    ed.progresso = {};
    mostrar(r);
    return { r, s: Math.round((Date.now() - inicio) / 1000) };
  }

  $('edAdicionar').addEventListener('click', async () => mostrar(await api.editor.adicionar()));

  $('edAnalisar').addEventListener('click', async () => {
    const { r, s } = await tarefa('analisando', tr('Analisando os arquivos, um por vez (o modelo principal sai da placa enquanto o Qwen3-VL vê os vídeos)…'), () => api.editor.analisar());
    if (r?.ok) $('edStatus').textContent = r.interrompido ? tr('Análise parada.') : `${tr('Análise pronta')} (${s} s) ✓`;
    api.agent.aquecer({ forcar: true }).catch(() => {}); // o modelo principal volta à placa
  });

  async function pedir(pedido) {
    ed.mudou = true;
    // a mensagem aparece na hora; a resposta vem com o plano
    ed.projeto.conversa = [...(ed.projeto.conversa || []), { papel: 'usuario', texto: pedido || tr('A IA cria: decida tudo sozinha.') }];
    pintarConversa();
    const { r, s } = await tarefa('planejando', tr('O editor está montando o plano…'), () => api.editor.planejar(pedido));
    if (r?.ok) {
      $('edPedido').value = '';
      $('edStatus').textContent = `${tr('Plano pronto')} (${s} s) ✓ — ${tr('a prévia já está no player; peça mudanças ou exporte.')}`;
    } else {
      ed.projeto.conversa.pop();
      pintarConversa();
    }
  }
  $('edAuto').addEventListener('click', () => pedir(''));
  $('edEnviar').addEventListener('click', () => {
    const texto = $('edPedido').value.trim();
    if (texto) pedir(texto);
  });
  $('edPedido').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !$('edEnviar').disabled) {
      e.preventDefault();
      $('edEnviar').click();
    }
  });

  $('edExportar').addEventListener('click', async () => {
    const { r, s } = await tarefa('exportando', tr('Exportando…'), () => api.editor.exportar());
    if (r?.ok) {
      $('edStatus').textContent = `${tr('Vídeo exportado')} (${s} s) ✓`;
      tocarExportado(0, 'exportado');
    } else if (r?.interrompido) $('edStatus').textContent = tr('Parado.');
  });
  $('edMostrar').addEventListener('click', () => api.editor.mostrar());
  $('edParar').addEventListener('click', () => api.editor.cancelar());

  $('edLimpar').addEventListener('click', async () => {
    if (ed.projeto?.arquivos.length && !confirm(tr('Começar outro projeto? A lista, o plano e a conversa saem daqui (os arquivos e os vídeos exportados continuam no computador).'))) return;
    ed.sel = null;
    video.removeAttribute('src');
    video.hidden = true;
    $('edPreviaVazia').hidden = false;
    $('edPreviaRotulo').textContent = '';
    mostrar(await api.editor.limpar());
    $('edStatus').textContent = '';
  });

  window.carregarEditor = async () => {
    ed.projeto = await api.editor.estado();
    mostrar(null);
    if ((ed.projeto.previa || ed.projeto.exportado) && !video.getAttribute('src')) {
      tocarExportado(0);
      video.pause();
    }
    // sem prévia do plano de agora (projeto de antes da prévia): monta uma
    if (plano()?.video?.length && !ed.projeto.previa) api.editor.montarPrevia();
  };

  window.editorEvento = (canal, dados) => {
    if (canal !== 'editor-progresso' || !ed.projeto) return;
    if (dados.previa) {
      $('edPreviaEstado').textContent = dados.previa.pronta ? '' : dados.previa.texto || '';
      if (dados.previa.pronta) {
        ed.projeto.previa = { token: dados.previa.token, caminho: dados.previa.caminho };
        // a prévia nova entra no player — vendo a edição, no mesmo ponto; com um trecho escolhido, no começo dele
        // na edição. Só não interrompe um arquivo de origem tocando agora.
        // uma mudança sua (barra, inspetor, arrastar, chat) entra sempre e toca, para ouvir o resultado na hora
        const suaMudanca = ed.mudou;
        ed.mudou = false;
        if (suaMudanca || ed.vendoExportado || video.paused || !video.getAttribute('src')) {
          const tocando = suaMudanca || (!video.paused && ed.vendoExportado);
          const em = ed.vendoExportado ? video.currentTime || 0 : inicioNaEdicao(ed.sel);
          tocarExportado(Math.min(em, Math.max(0, (plano()?.duracao || 1) - 0.5)));
          if (!tocando) video.addEventListener('playing', () => video.pause(), { once: true });
        }
      }
      return;
    }
    if (dados.exportando) {
      if (dados.texto) $('edStatus').textContent = dados.texto;
      return;
    }
    if (!dados.id) return;
    ed.progresso[dados.id] = dados.fim ? '' : dados.texto;
    if (dados.fim) api.editor.estado().then((p) => mostrar({ projeto: p }));
    else pintarMidia();
  };
  window.addEventListener('resize', () => !$('viewEditorIA').hidden && pintarLinha());
})();
