'use strict';

/**
 * A biblioteca do Editor IA (12/12, Davi: "uma biblioteca mais ampla de efeitos de edição, iguais aos usados em vídeos
 * profissionais"): efeitos de imagem e de som por trecho, transições e textos — tudo em filtros do ffmpeg que o app já
 * tem. Cada efeito é uma função do contexto { w, h, dur, fps, batida, r } (r = prefixo para os rótulos do grafo).
 * Os de movimento usam o perspective (interpola entre os pixels: o zoompan treme nos zooms lentos).
 */

const n4 = (x) => Math.round(x * 10000) / 10000;
/** Uma janela da imagem: k = a fração cortada de cada lado; dx/dy = deslocamento, em fração da largura/altura. */
function janela(k, dx = '0', dy = '0') {
  const p = { x0: `W*((${k})+(${dx}))`, y0: `H*((${k})+(${dy}))`, x1: `W*(1-(${k})+(${dx}))`, y1: `H*((${k})+(${dy}))`, x2: `W*((${k})+(${dx}))`, y2: `H*(1-(${k})+(${dy}))`, x3: `W*(1-(${k})+(${dx}))`, y3: `H*(1-(${k})+(${dy}))` };
  return `perspective=${Object.entries(p).map(([a, b]) => `${a}=${b.replace(/,/g, '\\,')}`).join(':')}:interpolation=linear:sense=source:eval=frame`;
}
const quadros = (c) => Math.max(2, Math.round(c.dur * c.fps));
const px = (c, f) => Math.max(1, Math.round(c.w * f));

const EFEITOS = {
  // movimento
  zoom_lento: { nome: 'Zoom lento', grupo: 'Movimento', f: (c) => janela(`0.07*min(on/${quadros(c)},1)`) },
  zoom_sair: { nome: 'Zoom para fora', grupo: 'Movimento', f: (c) => janela(`0.07*(1-min(on/${quadros(c)},1))`) },
  zoom_rapido: { nome: 'Zoom de impacto', grupo: 'Movimento', f: (c) => janela(`0.11*min(on/${Math.round(c.fps * 0.2)},1)`) },
  pan_direita: { nome: 'Câmera para a direita', grupo: 'Movimento', f: (c) => janela('0.06', `0.12*min(on/${quadros(c)},1)-0.06`) },
  pan_esquerda: { nome: 'Câmera para a esquerda', grupo: 'Movimento', f: (c) => janela('0.06', `0.06-0.12*min(on/${quadros(c)},1)`) },
  tremor: { nome: 'Tremor de câmera', grupo: 'Movimento', f: (c) => janela('0.03', `0.012*sin(on*${n4(57 / c.fps)})+0.008*sin(on*${n4(93 / c.fps)})`, `0.012*cos(on*${n4(71 / c.fps)})+0.008*sin(on*${n4(43 / c.fps)})`) },
  pulso: { nome: 'Pulso na batida', grupo: 'Movimento', f: (c) => janela(`0.04*exp(-6*mod(on/${c.fps}+${n4(c.batida?.desloc || 0)},${n4(c.batida?.periodo || 0.5)}))`) },
  espelhar: { nome: 'Espelhar', grupo: 'Movimento', f: () => 'hflip' },
  // estilo
  flash: { nome: 'Flash branco na entrada', grupo: 'Estilo', f: () => 'fade=t=in:st=0:d=0.35:color=white' },
  glitch: { nome: 'Glitch', grupo: 'Estilo', f: (c) => `rgbashift=rh=-${px(c, 0.012)}:bh=${px(c, 0.012)}:gv=${px(c, 0.003)}:enable=lt(mod(t\\,1.1)\\,0.22),noise=alls=45:allf=t:enable=lt(mod(t\\,1.1)\\,0.22)` },
  aberracao: { nome: 'Aberração cromática', grupo: 'Estilo', f: (c) => `rgbashift=rh=-${px(c, 0.004)}:bh=${px(c, 0.004)}` },
  vhs: { nome: 'Fita VHS', grupo: 'Estilo', f: (c) => `chromashift=cbh=${px(c, 0.004)}:crh=-${px(c, 0.004)},eq=saturation=1.3:contrast=0.94:brightness=0.02,gblur=sigma=${n4(c.w * 0.0007)},noise=alls=20:allf=t,drawgrid=w=${c.w * 2}:h=${Math.max(3, Math.round(c.h / 240))}:t=1:c=black@0.22` },
  filme_antigo: { nome: 'Filme antigo', grupo: 'Estilo', f: () => 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131,eq=contrast=1.05:brightness=0.03*sin(t*21):eval=frame,noise=alls=26:allf=t,vignette=PI/4' },
  granulado: { nome: 'Grão de filme', grupo: 'Estilo', f: () => 'noise=alls=14:allf=t' },
  vinheta: { nome: 'Vinheta', grupo: 'Estilo', f: () => 'vignette=PI/4' },
  barras: { nome: 'Barras de cinema', grupo: 'Estilo', f: (c) => `drawbox=x=0:y=0:w=iw:h=${Math.round(c.h * 0.12)}:color=black:t=fill,drawbox=x=0:y=ih-${Math.round(c.h * 0.12)}:w=iw:h=${Math.round(c.h * 0.12)}:color=black:t=fill` },
  brilho: { nome: 'Brilho de sonho', grupo: 'Estilo', f: (c) => `format=gbrp,split=2[${c.r}a][${c.r}b];[${c.r}b]gblur=sigma=${n4(c.w * 0.012)}[${c.r}c];[${c.r}a][${c.r}c]blend=all_mode=screen:all_opacity=0.5` },
  nitidez: { nome: 'Nitidez', grupo: 'Estilo', f: () => 'unsharp=5:5:1.1' },
  desfoque: { nome: 'Desfoque', grupo: 'Estilo', f: (c) => `gblur=sigma=${n4(c.w * 0.008)}` },
  pixelado: { nome: 'Pixelado', grupo: 'Estilo', f: (c) => `pixelize=w=${px(c, 0.02)}:h=${px(c, 0.02)}` },
  // cor do trecho
  preto_e_branco: { nome: 'Preto e branco', grupo: 'Cor', f: () => 'hue=s=0,eq=contrast=1.12' },
  sepia: { nome: 'Sépia', grupo: 'Cor', f: () => 'colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131' },
  vibrante: { nome: 'Vibrante', grupo: 'Cor', f: () => 'eq=saturation=1.45:contrast=1.08' },
  noite: { nome: 'Noite', grupo: 'Cor', f: () => 'eq=brightness=-0.05:contrast=1.04:saturation=0.75,colorbalance=rs=-0.08:bs=0.14:rm=-0.06:bm=0.1' },
  retro: { nome: 'Retrô', grupo: 'Cor', f: () => 'curves=preset=vintage,eq=saturation=0.9' },
  // som (valem no vídeo e nas trilhas de áudio)
  voz_clara: { nome: 'Voz mais clara', grupo: 'Som', som: true, f: () => 'highpass=f=90,equalizer=f=3000:t=q:w=1.2:g=4,acompressor=threshold=0.1:ratio=3:attack=10:release=120' },
  limpar_ruido: { nome: 'Limpar ruído', grupo: 'Som', som: true, f: () => 'afftdn=nr=14:nf=-35' },
  eco: { nome: 'Eco', grupo: 'Som', som: true, f: () => 'aecho=0.8:0.8:260|520:0.35|0.2' },
  sala: { nome: 'Sala grande', grupo: 'Som', som: true, f: () => 'aecho=0.8:0.75:37|61|89:0.35|0.28|0.2' },
  grave: { nome: 'Reforço de grave', grupo: 'Som', som: true, f: () => 'bass=g=8:f=90' },
  radio: { nome: 'Rádio / telefone', grupo: 'Som', som: true, f: () => 'highpass=f=450,lowpass=f=2900,volume=3dB' },
  abafado: { nome: 'Abafado (debaixo d’água)', grupo: 'Som', som: true, f: () => 'lowpass=f=600' },
  voz_grossa: { nome: 'Voz grossa', grupo: 'Som', som: true, f: () => 'asetrate=40320,aresample=48000,atempo=1.190476' },
  voz_fina: { nome: 'Voz fina', grupo: 'Som', som: true, f: () => 'asetrate=60000,aresample=48000,atempo=0.8' },
};

/** id → { nome, dur (quanto sobrepõe), x (a transição do xfade) }. "corte" não sobrepõe nada. */
const TRANSICOES = {
  corte: { nome: 'Corte seco', dur: 0 },
  dissolver: { nome: 'Dissolver', dur: 0.25, x: 'fade' },
  escurecer: { nome: 'Escurecer', dur: 0.5, x: 'fadeblack' },
  clarear: { nome: 'Clarão branco', dur: 0.4, x: 'fadewhite' },
  deslizar_esquerda: { nome: 'Deslizar para a esquerda', dur: 0.4, x: 'slideleft' },
  deslizar_direita: { nome: 'Deslizar para a direita', dur: 0.4, x: 'slideright' },
  deslizar_cima: { nome: 'Deslizar para cima', dur: 0.4, x: 'slideup' },
  deslizar_baixo: { nome: 'Deslizar para baixo', dur: 0.4, x: 'slidedown' },
  cortina: { nome: 'Cortina suave', dur: 0.5, x: 'smoothleft' },
  zoom: { nome: 'Zoom', dur: 0.4, x: 'zoomin' },
  borrar: { nome: 'Borrão de movimento', dur: 0.4, x: 'hblur' },
  vento: { nome: 'Vento', dur: 0.4, x: 'hlwind' },
  circulo: { nome: 'Círculo', dur: 0.5, x: 'circleopen' },
  relogio: { nome: 'Relógio', dur: 0.5, x: 'radial' },
  diagonal: { nome: 'Diagonal', dur: 0.4, x: 'diagtl' },
  fatias: { nome: 'Fatias', dur: 0.4, x: 'hlslice' },
  pixels: { nome: 'Pixels', dur: 0.4, x: 'pixelize' },
  abrir: { nome: 'Abrir no meio', dur: 0.4, x: 'vertopen' },
};

const ESTILOS_DE_TEXTO = {
  titulo: { nome: 'Título', tam: 0.1, fonte: 'segoeuib.ttf', cor: 'white', extra: 'shadowcolor=black@0.7:shadowx=3:shadowy=3', suave: true },
  destaque: { nome: 'Destaque', tam: 0.105, fonte: 'impact.ttf', cor: '0xFFE14D', extra: 'borderw=5:bordercolor=black', maiusculas: true, suave: true },
  legenda: { nome: 'Legenda', tam: 0.052, fonte: 'segoeuib.ttf', cor: 'white', extra: 'borderw=3:bordercolor=black@0.9' },
  caixa: { nome: 'Faixa com fundo', tam: 0.055, fonte: 'segoeuib.ttf', cor: 'white', extra: 'box=1:boxcolor=black@0.65:boxborderw=12', suave: true },
};
const POSICOES_DE_TEXTO = { cima: 0.12, centro: 0.5, baixo: 0.84 };

/** Um valor de opção dentro do grafo de filtros: as duas camadas de escape do ffmpeg. */
const escapar = (s) => String(s).replace(/([\\':])/g, '\\$1').replace(/([\\'[\],;])/g, '\\$1');

/** Quebra o texto em linhas de até `max` letras, sem partir palavra. */
function quebrarLinhas(texto, max) {
  return String(texto).split(/\r?\n/).flatMap((l) => l.split(/\s+/).filter(Boolean).reduce((r, p) => {
    const u = r[r.length - 1];
    if (u != null && u.length + 1 + p.length <= max) r[r.length - 1] = `${u} ${p}`;
    else r.push(p);
    return r;
  }, []));
}

/** Os textos da edição em drawtext, uma linha por filtro (assim cada linha fica centralizada). */
function filtrosDeTexto(textos = [], { w, h }, { pastaDeFontes = process.platform === 'win32' ? 'C:/Windows/Fonts' : null } = {}) {
  const base = Math.min(w, h);
  return textos.flatMap((t) => {
    const e = ESTILOS_DE_TEXTO[t.estilo] || ESTILOS_DE_TEXTO.titulo;
    const linhasDe = (tam) => quebrarLinhas(e.maiusculas ? t.texto.toUpperCase() : t.texto, Math.max(6, Math.floor((w * 0.9) / (tam * 0.56))));
    let tam = Math.round(base * e.tam);
    let linhas = linhasDe(tam);
    // uma palavra mais larga que a tela: a letra diminui até caber
    const maior = Math.max(1, ...linhas.map((l) => l.length));
    if (maior * tam * 0.56 > w * 0.94) linhas = linhasDe((tam = Math.floor((w * 0.94) / (maior * 0.56))));
    const passo = Math.round(tam * 1.25);
    const alto = passo * linhas.length;
    const centro = h * (POSICOES_DE_TEXTO[t.posicao] ?? 0.84);
    const topo = Math.round(Math.max(h * 0.04, Math.min(h * 0.96 - alto, centro - alto / 2)));
    const escala = base / 1080; // o contorno e a sombra foram desenhados para 1080
    const extra = e.extra.replace(/(borderw|shadowx|shadowy|boxborderw)=(\d+)/g, (_, a, b) => `${a}=${Math.max(1, Math.round(b * escala))}`);
    const alfa = e.suave ? `:alpha=${`max(0,min(1,min((t-${t.de})/0.25,(${t.ate}-t)/0.25)))`.replace(/,/g, '\\,')}` : '';
    const fonte = pastaDeFontes ? `fontfile=${escapar(`${pastaDeFontes}/${e.fonte}`)}` : 'font=Sans';
    return linhas.map((l, i) => `drawtext=${fonte}:expansion=none:text=${escapar(l)}:fontsize=${tam}:fontcolor=${e.cor}:${extra}:x=(w-text_w)/2:y=${topo + i * passo}+(${Math.round(tam * 0.8)}-ascent)${alfa}:enable=between(t\\,${t.de}\\,${t.ate})`);
  });
}

/** Os filtros de imagem (ou de som) de um trecho, na ordem em que foram escolhidos. */
function filtrosDosEfeitos(lista = [], contexto, som = false) {
  return lista.filter((id) => EFEITOS[id] && Boolean(EFEITOS[id].som) === som).map((id, i) => EFEITOS[id].f({ ...contexto, r: `${contexto?.r || 'e'}x${i}` })).join(',');
}

/** O que a tela mostra (sem as funções). */
const biblioteca = () => ({
  efeitos: Object.entries(EFEITOS).map(([id, e]) => ({ id, nome: e.nome, grupo: e.grupo, som: Boolean(e.som) })),
  transicoes: Object.entries(TRANSICOES).map(([id, t]) => ({ id, nome: t.nome, dur: t.dur })),
  estilos: Object.entries(ESTILOS_DE_TEXTO).map(([id, e]) => ({ id, nome: e.nome })),
});

module.exports = { EFEITOS, TRANSICOES, ESTILOS_DE_TEXTO, POSICOES_DE_TEXTO, escapar, quebrarLinhas, filtrosDeTexto, filtrosDosEfeitos, biblioteca };
