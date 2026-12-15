'use strict';

/**
 * "E aí" pesquisava na web (27/10, análise do Davi: 15 s e 2 páginas lidas). O \b do SEM_BUSCA não fecha
 * depois de letra acentuada; e o modelo podia pedir busca mesmo assim. Agora o código decide.
 */

const fs = require('fs');
const path = require('path');
const nucleo = require('../../src/agent/nucleo');

module.exports = [
  {
    nome: 'cumprimento sem busca: "E aí", "Olá!", "e aí, tudo bem?", "Ei Jarvis, tudo bem?" não pesquisam; "e aí, quem ganhou o jogo?" e "bom dia, como vai o mercado hoje?" pesquisam',
    tipo: 'unidade',
    executar() {
      const sim = ['E aí', 'Olá!', 'e aí, tudo bem?', 'Bom dia, tudo bem?', 'oi AuGPT', 'valeu!', 'Ei Jarvis, tudo bem?', 'Boa noite'];
      const nao = ['e aí, qual o preço da rtx 5080?', 'e ai quem ganhou o jogo', 'oi, me ajuda com uma coisa', 'bom dia, como vai o mercado hoje?', 'Olá, qual a capital da Austrália?'];
      const ent = (p) => nucleo.lerEntendimento('{"precisa_buscar": true, "assuntos": []}', p);
      return [
        ...sim.map((t) => (nucleo.soCumprimento(t) && ent(t).precisaBuscar === false) || `devia ficar sem busca: ${t}`),
        ...nao.map((t) => (!nucleo.soCumprimento(t) && ent(t).precisaBuscar === true) || `devia buscar: ${t}`),
      ];
    },
  },
  {
    nome: 'atividade: a busca mostra os sites que achou ("achou: uol.com.br, infomoney.com.br")',
    tipo: 'unidade',
    executar() {
      const ler = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
      return [
        /emit\('fonte', \{ tipo: 'busca', provedor: 'web', consultas: \[q\], resultados: [^}]*, dominios \}\)/.test(ler('src/agent/nucleo/index.js')) || 'evento com os domínios',
        /tr\('achou: \{s\}'/.test(ler('renderer/app-eventos.js')) || 'tela',
      ];
    },
  },
  {
    nome: 'agradecer com "ajudou muito" não pesquisa (14/12: o Gemma 4 12B pesquisava em 2 de 5)',
    tipo: 'unidade',
    executar() {
      const nucleo = require('../../src/agent/nucleo');
      const busca = (p) => nucleo.lerEntendimento('{"precisa_buscar": false, "conversa": false}', p).precisaBuscar;
      return [
        ...['obrigado, ajudou muito!', 'Valeu, me ajudou demais'].map((t) => !busca(t) || `devia ficar sem busca: ${t}`),
        ...['obrigado, e quem ganhou o jogo?', 'quem ajudou muito o Brasil na guerra?'].map((t) => busca(t) || `devia buscar: ${t}`),
      ];
    },
  },
  {
    nome: '"cuidados ao comprar X" é guia, e as listas que ficam são as mais ligadas à pergunta (14/12, carro usado: 71 → 85 de 124 pontos)',
    tipo: 'unidade',
    executar() {
      const { lerEntendimento, listasSoParaComprar } = require('../../src/agent/nucleo');
      const produto = (p) => lerEntendimento('{"precisa_buscar": true, "produto": true}', p).produto;
      const f = (n, tipoFonte, ordemNoMaterial) => ({ n, url: `https://site${n}.com/`, tipoFonte, ordemNoMaterial });
      const ficou = listasSoParaComprar([f(1, 'comunidade', 0), f(2, 'teste', 1), f(5, 'afiliado', 4), f(7, 'afiliado', 3), f(8, 'afiliado', 2)]).map((x) => x.n);
      return [
        ...['quais cuidados eu devo ter antes de comprar um carro usado?', 'o que olhar ao comprar um notebook usado?', 'como evitar golpes ao comprar celular na OLX?'].map((p) => !produto(p) || `é guia: ${p}`),
        ...['Qual o melhor mouse até R$ 300?', 'quais os melhores celulares e o que devo avaliar?', 'fone de ouvido dunu titan s'].map((p) => produto(p) || `é produto: ${p}`),
        ficou.join() === '1,2,8,7' || `listas: ${ficou}`,
      ];
    },
  },
];
