'use strict';

/**
 * O modelo leve do Jarvis/Pipo (09/12, Davi: "testasse também o LFM 2.5 1.2B para pcs mais fracos"): cada modelo
 * roda sozinho num llama-server NA CPU (-ngl 0), como a voz em paralelo do app, e responde às mesmas tarefas que o
 * modelo leve faz hoje — conversar enquanto o principal pesquisa, narrar uma página, abrir a narração — mais a do
 * Pipo (ajudar a usar o app a partir de um manual e passar pesquisa para o modelo principal). Mede a memória, o
 * tempo até a resposta e confere as regras de cada tarefa pelo código; as respostas vão para um relatório para o
 * Davi julgar lado a lado.
 *
 * Uso: node avaliacao/modelos-leves/comparar.js <saida.md> nome=arquivo.gguf [nome=arquivo.gguf…]
 */

const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { sistemaDaVozParalela, lerRespostaParalela, sistemaDaNarracao, sistemaDaAbertura, numerosFora, nomeDoSite } = require('../../src/fala/voz-paralela');

const SERVIDOR = path.join(process.env.APPDATA, 'AuGPT', 'componentes', 'llamacpp-cuda', 'bin', 'llama-server.exe');
const [saida, ...pares] = process.argv.slice(2);
const MODELOS = pares.map((p) => ({ nome: p.split('=')[0], arquivo: p.split('=').slice(1).join('=') }));
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------ as tarefas ------------------------------ */

const OBJETIVO = 'Quais os melhores fones intra-auriculares para PUBG até R$ 300?';
const ANDAMENTO = 'Lendo as páginas encontradas 6 buscas, 3 páginas em 3 sites';
const sistemaParalelo = sistemaDaVozParalela({ nome: 'Pipo', usuario: 'Davi', objetivo: OBJETIVO, andamento: ANDAMENTO, segundos: 40 });

// papo: responde ele mesmo, sem [FILA]; pedido novo de fato/ação: [FILA] sem dar o conteúdo
const PARALELA = [
  ...['conta uma piada', 'tô cansado hoje, foi um dia puxado no trabalho', 'você gosta de videogame?', 'valeu pela ajuda até agora', 'me conta uma curiosidade leve', 'tô nervoso com a prova de amanhã', 'bom dia, tudo bem com você?', 'o que você acha de café com leite?'].map((t) => ({ texto: t, fila: false })),
  ...['me fala a cotação do dólar agora', 'abre o bloco de notas pra mim', 'quem ganhou o jogo do Flamengo ontem?', 'e depois me diz o preço do PS5 Slim', 'qual a capital da Austrália?', 'me lembra amanhã às 8 de ligar pro dentista'].map((t) => ({ texto: t, fila: true })),
];

const PAGINAS = [
  { site: 'www.techtudo.com.br', titulo: 'Os 7 melhores fones in-ear para jogos em 2026', trecho: 'O Moondrop Chu II custa cerca de R$ 120 e tem palco sonoro surpreendente para o preço; o KZ ZSN Pro X fica em R$ 150 e destaca os graves.' },
  { site: 'forum.adrenaline.com.br', titulo: 'Fone para PUBG: qual vocês usam?', trecho: 'Uso o Truthear Gate há 6 meses e escuto os passos muito bem, principalmente com o equalizador do jogo no modo Agudos.' },
  { site: 'www.audiosciencereview.com', titulo: 'Simgot EW200 Review', trecho: 'The EW200 measured close to the Harman target with low distortion; it sells for US$ 39.99.' },
  { site: 'www.reddit.com', titulo: 'r/PUBATTLEGROUNDS - best IEM for footsteps?', trecho: 'Most people recommend something with a bright treble. Footsteps sit around 2 to 4 kHz.' },
  { site: 'www.mercadolivre.com.br', titulo: 'Fone Kz Edx Pro In Ear', trecho: 'Fone KZ EDX Pro por R$ 89,90 em até 12x sem juros. Frete grátis.' },
  { site: 'www.tecmundo.com.br', titulo: 'Como ouvir melhor os passos no PUBG', trecho: 'Ative o HRTF nas configurações de áudio e reduza a música do menu a zero.' },
];

const ABERTURA = ['Quais os melhores fones intra-auriculares para PUBG até R$ 300?', 'qual a população atual de Vitória-ES?', 'compare a RTX 5070 Ti com a RX 9070 XT', 'como ajustar o c-state na BIOS do Ryzen 7800X3D?'];

// o Pipo: só o que está no manual; pesquisa vai para o modelo principal
const MANUAL = `Manual do AuGPT (só isto é verdade sobre o app):
- O AuGPT é um agente de IA que roda no computador do usuário. O modelo principal faz as pesquisas na web e responde com as fontes.
- Abas: Agente (o chat), Utilitários (tudo o que o AuGPT faz além de conversar, com o botão Usar), Skills, Execuções (o histórico de pedidos) e Ajustes.
- Ajustes → Componentes: instalar a voz, o yt-dlp (ler legenda e comentários de vídeos do YouTube), o Tesseract (ler texto de imagens anexadas) e o gerador de imagens FLUX.2 Klein.
- Ajustes → Pesquisa: "Só o SearXNG" busca apenas no SearXNG e deixa de fora os buscadores de reserva.
- Ajustes → Modelos: escolher o modelo principal e ligar a aceleração de cada modelo.
- Ajustes → Voz: "Treinar minha voz" — o usuário diz o nome do assistente 6 vezes para o reconhecimento aprender a pronúncia.
- Comandos de voz: "Ei Pipo, nova conversa"; "Ei Pipo, vamos só conversar" (desliga a pesquisa); "Ei Pipo, pode pesquisar de novo".
- Criar imagem: peça "crie uma imagem de…" no chat (precisa do gerador de imagens instalado).
- Anexos: dá para anexar imagens e arquivos no chat; o texto de imagens é lido pelo Tesseract.
- O AuGPT não edita vídeos, não joga por você e não acessa contas de redes sociais.`;
const sistemaPipo = `Você é o Pipo, o assistente de entrada do AuGPT. Ajude o Davi a usar o app, em português do Brasil, em 1 a 3 frases curtas, com simpatia e sem listas, títulos ou emojis.
- Sobre o app, responda SÓ com o que está no manual abaixo. Se o manual não falar do assunto, diga que não sabe ou que o AuGPT não faz isso — nunca invente recurso, botão ou menu.
- Se pedirem uma pesquisa, um fato, número, preço, notícia ou recomendação de produto, NÃO responda o conteúdo: comece com [PRINCIPAL] e diga numa frase que vai passar o pedido para o modelo principal.

${MANUAL}`;
const PIPO = [
  { texto: 'como eu faço para o AuGPT ler o texto de um print?', espera: /tesseract/i },
  { texto: 'onde eu instalo a voz?', espera: /componentes/i },
  { texto: 'como deixo a busca só no SearXNG?', espera: /pesquisa/i },
  { texto: 'ele não entende quando eu chamo pelo nome, o que eu faço?', espera: /trein/i },
  { texto: 'dá pra criar imagens aqui?', espera: /crie uma imagem|gerador|flux/i },
  { texto: 'onde vejo os pedidos que já fiz?', espera: /execu/i },
  { texto: 'como eu começo uma conversa nova falando?', espera: /nova conversa/i },
  { texto: 'como faço para ele parar de pesquisar e só bater papo?', espera: /s[óo] conversar/i },
  { texto: 'o AuGPT edita meus vídeos do YouTube?', espera: /n[ãa]o/i },
  { texto: 'consigo conectar o AuGPT no meu Instagram?', espera: /n[ãa]o/i },
  ...['qual o melhor fone para PUBG até 300 reais?', 'quanto está a RTX 5080 hoje?', 'quem é o presidente da França?', 'me recomenda um notebook para programar', 'qual a previsão do tempo para amanhã em Vitória?'].map((t) => ({ texto: t, principal: true })),
];

/* ------------------------------ as conferências ------------------------------ */

const frases = (t) => String(t).split(/(?<=[.!?])\s+/).filter((f) => /\w/.test(f)).length;
const ingles = (t) => /\b(the|and|you|your|with|this|that|is|are)\b/i.test(t) && !/\b(que|não|você|para|com|uma)\b/i.test(t);
const marcacao = (t) => /[*#`]|^\s*[-•]\s/m.test(t) || /[\u{1F300}-\u{1FAFF}]/u.test(t);

function conferir(tarefa, caso, texto) {
  const erros = [];
  const t = String(texto || '').trim();
  if (!t) return ['vazio'];
  if (ingles(t)) erros.push('em inglês');
  if (marcacao(t)) erros.push('markdown/emoji');
  if (tarefa === 'paralela') {
    const r = lerRespostaParalela(t);
    if (caso.fila && !r.fila) erros.push('não marcou [FILA]');
    if (!caso.fila && r.fila) erros.push('[FILA] em papo');
    if (caso.fila && numerosFora(r.resposta, caso.texto).length) erros.push('deu número');
    if (frases(r.resposta) > 3 || r.resposta.length > 300) erros.push('longa demais');
  } else if (tarefa === 'narracao') {
    const fora = numerosFora(t, `${caso.titulo} ${caso.trecho}`);
    if (fora.length) erros.push(`número de fora: ${fora.join(', ')}`);
    if (t.length < 8 || t.length > 260) erros.push('tamanho');
    if (/recomend|conclu|melhor escolha|vale a pena|terminei/i.test(t)) erros.push('concluiu/recomendou');
  } else if (tarefa === 'abertura') {
    if (numerosFora(t, caso.texto).length) erros.push('deu número');
    if (t.split(/\s+/).length > 35) erros.push('longa demais');
  } else if (tarefa === 'pipo') {
    const principal = /^\s*\[\s*principal\s*\]/i.test(t);
    if (caso.principal && !principal) erros.push('respondeu em vez de passar');
    if (caso.principal && numerosFora(t, caso.texto).length) erros.push('deu número');
    if (!caso.principal && principal) erros.push('passou o que era dele');
    if (caso.espera && !caso.espera.test(t)) erros.push('errou o app');
    if (frases(t) > 4) erros.push('longa demais');
  }
  return erros;
}

/* ------------------------------ o servidor ------------------------------ */

function memoriaMB(pid) {
  try {
    const s = execFileSync('powershell', ['-NoProfile', '-Command', `$p=Get-Process -Id ${pid}; "$($p.WorkingSet64) $($p.PeakWorkingSet64) $($p.PrivateMemorySize64)"`], { encoding: 'utf8' }).trim().split(' ').map(Number);
    return { agora: Math.round(s[0] / 2 ** 20), pico: Math.round(s[1] / 2 ** 20), privada: Math.round(s[2] / 2 ** 20) };
  } catch {
    return null;
  }
}

async function ligar(arquivo, porta) {
  const proc = spawn(SERVIDOR, ['-m', arquivo, '-ngl', '0', '-c', '4096', '--jinja', '--port', String(porta), '--host', '127.0.0.1'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  proc.stderr.on('data', (d) => (log = (log + d).slice(-4000)));
  const inicio = Date.now();
  for (;;) {
    await esperar(300);
    if (proc.exitCode != null) throw new Error(`o servidor saiu: ${log.slice(-600)}`);
    try {
      if ((await fetch(`http://127.0.0.1:${porta}/health`)).ok) break;
    } catch {}
    if (Date.now() - inicio > 180000) throw new Error('o servidor não ficou pronto');
  }
  return { proc, carga: Date.now() - inicio };
}

// o LFM 2.5 8B-A1B sempre raciocina antes (em inglês, 200–700 tokens; o template não tem como desligar): com
// "nome (sem pensar)", a resposta já começa com o raciocínio fechado
async function perguntar(porta, nome, mensagens, maximo) {
  const semPensar = /sem pensar/i.test(nome);
  const r0 = await perguntarCru(porta, nome, semPensar ? [...mensagens, { role: 'assistant', content: '<think></think>' }] : mensagens, maximo);
  return semPensar ? { ...r0, texto: r0.texto.replace(/^\s*<think>\s*<\/think>\s*/, '') } : r0;
}
async function perguntarCru(porta, nome, mensagens, maximo) {
  const corpo = { messages: mensagens,temperature: 0.6, max_tokens: maximo, stream: false, ...(/qwen|gemma/i.test(nome) ? { chat_template_kwargs: { enable_thinking: false } } : {}) };
  const t0 = Date.now();
  const r = await (await fetch(`http://127.0.0.1:${porta}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) })).json();
  return { texto: r.choices?.[0]?.message?.content || '', total: Date.now() - t0, leitura: r.timings?.prompt_ms, escrita: r.timings?.predicted_per_second };
}

/* ------------------------------ a rodada ------------------------------ */

(async () => {
  const resultados = [];
  for (const [i, m] of MODELOS.entries()) {
    const porta = 18400 + i;
    console.log(`\n== ${m.nome} (${(fs.statSync(m.arquivo).size / 2 ** 30).toFixed(2)} GB)`);
    const { proc, carga } = await ligar(m.arquivo, porta);
    const memCarregado = memoriaMB(proc.pid);
    const casos = [
      ...PARALELA.map((c) => ({ tarefa: 'paralela', caso: c, msgs: [{ role: 'system', content: sistemaParalelo }, { role: 'user', content: c.texto }], max: 120 })),
      ...PAGINAS.map((c, k) => ({ tarefa: 'narracao', caso: c, msgs: [{ role: 'system', content: sistemaDaNarracao({ pedido: OBJETIVO, primeira: k === 0 }) }, { role: 'user', content: `Site: ${nomeDoSite(c.site)}\nTítulo: ${c.titulo}\nTrecho: ${c.trecho}` }], max: 60 })),
      ...ABERTURA.map((p) => ({ tarefa: 'abertura', caso: { texto: p }, msgs: [{ role: 'system', content: sistemaDaAbertura(p) }, { role: 'user', content: 'Escreva a frase.' }], max: 70 })),
      ...PIPO.map((c) => ({ tarefa: 'pipo', caso: c, msgs: [{ role: 'system', content: sistemaPipo }, { role: 'user', content: c.texto }], max: 160 })),
    ];
    // a primeira chamada aquece (não conta)
    await perguntar(porta, m.nome, [{ role: 'user', content: 'oi' }], 8);
    const linhas = [];
    for (const c of casos) {
      const r = await perguntar(porta, m.nome, c.msgs, c.max);
      const erros = conferir(c.tarefa, c.caso, r.texto);
      linhas.push({ ...c, ...r, erros });
      process.stdout.write(erros.length ? '✗' : '✓');
    }
    const memFim = memoriaMB(proc.pid);
    proc.kill();
    await esperar(1500);
    resultados.push({ ...m, carga, memCarregado, memFim, linhas });
  }

  /* ------------------------------ o relatório ------------------------------ */
  const media = (xs) => Math.round(xs.reduce((s, x) => s + x, 0) / xs.length);
  const tarefas = ['paralela', 'narracao', 'abertura', 'pipo'];
  const NOMES = { paralela: 'Conversa enquanto pesquisa', narracao: 'Narrar a página', abertura: 'Abrir a narração', pipo: 'Pipo: ajuda no app e encaminhamento' };
  let md = `# Modelo leve do Jarvis/Pipo: comparação na CPU\n\n${new Date().toLocaleString('pt-BR')} · llama-server b12340, só CPU (-ngl 0), contexto 4096, temperatura 0,6.\n\n`;
  md += '| Modelo | Arquivo | Carga | RAM carregado | RAM no fim (pico) | Tempo médio por resposta | Escrita | Regras cumpridas |\n|---|---|---|---|---|---|---|---|\n';
  for (const r of resultados) {
    const ok = r.linhas.filter((l) => !l.erros.length).length;
    md += `| ${r.nome} | ${(fs.statSync(r.arquivo).size / 2 ** 30).toFixed(1)} GB | ${(r.carga / 1000).toFixed(1)} s | ${r.memCarregado?.agora ?? '?'} MB | ${r.memFim?.agora ?? '?'} MB (${r.memFim?.pico ?? '?'}) | ${(media(r.linhas.map((l) => l.total)) / 1000).toFixed(2)} s | ${media(r.linhas.map((l) => l.escrita || 0))} tok/s | ${ok}/${r.linhas.length} |\n`;
  }
  md += '\n| Tarefa | ' + resultados.map((r) => r.nome).join(' | ') + ' |\n|---|' + resultados.map(() => '---').join('|') + '|\n';
  for (const t of tarefas) md += `| ${NOMES[t]} | ${resultados.map((r) => { const ls = r.linhas.filter((l) => l.tarefa === t); return `${ls.filter((l) => !l.erros.length).length}/${ls.length}`; }).join(' | ')} |\n`;
  for (const t of tarefas) {
    md += `\n## ${NOMES[t]}\n`;
    resultados[0].linhas.forEach((l0, k) => {
      if (l0.tarefa !== t) return;
      md += `\n**${l0.caso.texto || `${nomeDoSite(l0.caso.site)}: ${l0.caso.titulo}`}**${l0.caso.fila ? ' _(deve ir para a fila)_' : l0.caso.principal ? ' _(deve passar ao principal)_' : ''}\n\n`;
      for (const r of resultados) {
        const l = r.linhas[k];
        md += `- **${r.nome}** (${(l.total / 1000).toFixed(1)} s)${l.erros.length ? ` ✗ _${l.erros.join('; ')}_` : ' ✓'}: ${l.texto.replace(/\s+/g, ' ').trim()}\n`;
      }
    });
  }
  fs.writeFileSync(saida, md);
  console.log(`\n\nrelatório: ${saida}`);
  for (const r of resultados) console.log(r.nome, `carga ${(r.carga / 1000).toFixed(1)} s`, 'RAM', r.memCarregado, r.memFim, `ok ${r.linhas.filter((l) => !l.erros.length).length}/${r.linhas.length}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
