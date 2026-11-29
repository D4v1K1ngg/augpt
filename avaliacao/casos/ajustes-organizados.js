'use strict';

/**
 * Ajustes organizados (29/11, Davi: "organizar melhor os menus, configurações"): as abas em três grupos, a busca em
 * todas as abas, tudo de modelos na aba Modelos (antes em Modelos, Componentes e Avançado) e Componentes em grupos —
 * o que se instala continua em Componentes (as mensagens do app dizem "instale em Ajustes → Componentes").
 */

const fs = require('fs');
const path = require('path');

const ler = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8').replace(/\r/g, '');
const painel = (html, id) => {
  const i = html.indexOf(`<div class="ajustes-painel" id="${id}"`);
  const j = html.indexOf('<div class="ajustes-painel" id="', i + 10);
  return html.slice(i, j > 0 ? j : i + 60000);
};
const titulos = (bloco) => [...bloco.matchAll(/<h2[^>]*>([^<]+)/g)].map((m) => m[1].trim());

module.exports = [
  {
    nome: 'ajustes: abas em grupos (Você · Inteligência · Sistema) com a busca no topo; modelos numa aba só (instalados, por função, baixar, especialistas — com peças 3D —, contexto das tarefas); Componentes em 5 grupos; nenhum id perdido',
    tipo: 'unidade',
    executar() {
      const html = ler('renderer/index.html');
      const nav = html.slice(html.indexOf('<nav class="ajustes-lado"'), html.indexOf('</nav>', html.indexOf('<nav class="ajustes-lado"')));
      const grupos = [...nav.matchAll(/<span class="ajustes-grupo-rotulo">([^<]+)<\/span>([\s\S]*?)<\/div>/g)].map((m) => `${m[1]}: ${[...m[2].matchAll(/data-painel="(\w+)"/g)].map((x) => x[1]).join(',')}`);
      const modelos = titulos(painel(html, 'ajModelos'));
      const comp = painel(html, 'ajComponentes');
      const avancado = titulos(painel(html, 'ajAvancado'));
      const ids = (html.match(/\bid="[^"]+"/g) || []).length;
      const app = ler('renderer/app-abas.js');
      return [
        grupos.join(' | ') === 'Você: ajGeral,ajAparencia,ajVoz,ajCelular | Inteligência: ajModelos,ajPesquisa,ajMemoria,ajTarefas | Sistema: ajComponentes,ajAvancado' || grupos.join(' | '),
        /<input type="search" id="ajustesBusca"/.test(nav) || 'a busca',
        ['Instalados', 'Modelos por função', 'Baixar modelo', 'Especialistas', 'Modelos e contexto das tarefas'].every((t) => modelos.some((m) => m.startsWith(t))) || modelos.join(' · '),
        !avancado.some((t) => /Especialistas|Modelos e contexto/.test(t)) && /Conexão/.test(avancado.join()) || avancado.join(' · '),
        [...comp.matchAll(/<h3 class="ajustes-subgrupo">([^<]+)/g)].map((m) => m[1]).join(',') === 'O AuGPT e o Ollama,Pesquisa,Voz, vídeo e áudio,Criar e ler,Modelos fora do Ollama' || 'os grupos de Componentes',
        ['compRerInstalado', 'compScadInstalado', 'btnCompImgInstalar', 'compOllamaInstalada', 'cfgEspProva', 'cfgEspPeca3d', 'cfgCtx', 'compModelos'].every((id) => html.includes(`id="${id}"`)) || 'ids',
        /<section class="grupo fora-do-simples">\s*<h2>Especialistas/.test(html) || 'as seções que vieram de Avançado ficam fora do modo simples',
        /peca3d: \$\('cfgEspPeca3d'\)\.value/.test(ler('renderer/app-ajustes.js')) || 'o especialista de peças 3D é gravado',
        /function buscarNosAjustes\(\)/.test(app) && /limparBuscaDosAjustes\(\);\n  document\.querySelectorAll\('\.ajustes-aba'\)/.test(app) || 'a busca e a volta ao clicar numa aba',
        ids > 500 || `ids ${ids}`,
      ];
    },
  },
];
