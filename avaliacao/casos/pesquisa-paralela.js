'use strict';

/** Pesquisa mais rápida (07/12, Davi: "buscar melhorias no SearchNG… paralelizar algumas coisas na pesquisa e no modelo principal"). */

const { sitePulado, anotarLeitura } = require('../../src/agent/loop-nucleo');
const { classificarFontes } = require('../../src/agent/tipo-de-fonte');

module.exports = [
  {
    nome: 'pesquisa: site que falha 2 vezes seguidas fica 30 min sem leitura; uma falha só não pula; leitura que abre zera a conta',
    tipo: 'unidade',
    executar() {
      const t = Date.now();
      anotarLeitura('falha.teste', false, t);
      const umaFalha = sitePulado('falha.teste', t);
      anotarLeitura('falha.teste', false, t);
      anotarLeitura('volta.teste', false, t);
      anotarLeitura('volta.teste', true, t);
      anotarLeitura('volta.teste', false, t);
      return [
        umaFalha === false || 'uma falha já pulou',
        sitePulado('falha.teste', t + 1000) === true || 'duas falhas não pularam',
        sitePulado('falha.teste', t + 31 * 60_000) === false || 'passou dos 30 min e continua pulado',
        sitePulado('volta.teste', t) === false || 'a leitura que abriu não zerou a conta',
      ];
    },
  },
  {
    nome: 'pesquisa: o modelo principal julga as fontes 4 de cada vez quando pedido (llama.cpp) e uma por vez sem o pedido (Ollama)',
    tipo: 'unidade',
    async executar() {
      const medir = async (opcoes) => {
        let agora = 0;
        let pico = 0;
        const perguntar = async () => {
          agora += 1;
          pico = Math.max(pico, agora);
          await new Promise((r) => setTimeout(r, 5));
          agora -= 1;
          return 'forum';
        };
        const fontes = Array.from({ length: 8 }, (_, i) => ({ url: `https://site${i}.exemplo/p`, titulo: `p${i}`, trechos: ['texto'] }));
        await classificarFontes(fontes, { perguntar, ...opcoes });
        return pico;
      };
      const quatro = await medir({ paralelo: 4 });
      const um = await medir({});
      return [quatro === 4 || `com paralelo 4: ${quatro} juntas`, um === 1 || `sem o pedido: ${um} juntas`];
    },
  },
  {
    nome: 'tipo de fonte (08/12): o veredito de cada página fica guardado em disco — a mesma página não vai ao modelo de novo, nem depois de reabrir o app; outra página do mesmo site vai',
    tipo: 'unidade',
    async executar() {
      const fs = require('fs');
      const os = require('os');
      const path = require('path');
      const tipo = require('../../src/agent/tipo-de-fonte');
      const arquivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'augpt-tipos-')), 'tipos-de-fonte.json');
      const pagina = (url) => ({ url, titulo: 'C-states on AMD: enabled or disabled?', trechos: ['Long text about C-states and gaming on Ryzen X3D.'] });
      let perguntas = 0;
      const perguntar = async () => {
        perguntas += 1;
        return 'teste';
      };
      tipo._limparMemoria();
      try {
        await tipo.classificarFontes([pagina('https://exemplo-x.com/c-states')], { perguntar, arquivoDaMemoria: arquivo });
        const primeira = perguntas;
        tipo._limparMemoria(); // como reabrir o app: só o arquivo sobra
        const [a, b] = [pagina('https://exemplo-x.com/c-states'), pagina('https://exemplo-x.com/outra')];
        await tipo.classificarFontes([a, b], { perguntar, arquivoDaMemoria: arquivo });
        return [
          primeira === 1 || `primeira: ${primeira}`,
          (a.tipoPor === 'memoria' && a.tipoFonte === 'teste') || JSON.stringify(a),
          (perguntas === 2 && b.tipoPor === 'principal') || `outra página do site: ${perguntas} ${b.tipoPor}`,
          Object.keys(JSON.parse(fs.readFileSync(arquivo, 'utf8'))).length === 2 || 'as duas no arquivo',
        ];
      } finally {
        tipo._limparMemoria();
        fs.rmSync(path.dirname(arquivo), { recursive: true, force: true });
      }
    },
  },
];
