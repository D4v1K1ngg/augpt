'use strict';

/**
 * O tempo do modelo por tarefa (05/12, Davi: "separe"): o relatório somava tudo em "modelo" — 39 s por pesquisa,
 * em média, sem saber de quem. Cada chamada leva a etiqueta `tarefa`; sem etiqueta vira "outros"; o julgamento
 * do tipo de fonte, que chama o modelo por fora do chamar, aparece como "tipoDeFonte".
 */

const { medirDeps } = require('../../src/agent/nucleo');

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = [
  {
    nome: 'tempos: o modelo separado por tarefa (pesquisador, notas, outros, tipoDeFonte), e o total "modelo" continua',
    tipo: 'unidade',
    async executar() {
      const tempos = { somas: {} };
      const deps = medirDeps({
        tempos,
        chamar: async () => { await espera(20); return { content: '' }; },
        julgarFonte: async () => { await espera(20); return '{}'; },
        decidir: null,
      });
      await deps.chamar([], { tarefa: 'pesquisador', tools: [] });
      await deps.chamar([], { tarefa: 'pesquisador', tools: [] });
      await deps.chamar([], { tarefa: 'notas', json: true });
      await deps.chamar([]);
      await deps.julgarFonte('x', { timeoutMs: 100 });
      const t = tempos.modeloPorTarefa || {};
      return [
        t.pesquisador >= 30 && t.notas >= 15 && t.outros >= 15 && t.tipoDeFonte >= 15 || JSON.stringify(t),
        // o total de sempre: as 4 chamadas do chamar (o julgamento da fonte fica só na tarefa, como antes ficava fora)
        tempos.somas.modelo >= 60 && tempos.somas.modelo < t.pesquisador + t.notas + t.outros + 30 || JSON.stringify(tempos.somas),
        deps.decidir === null || 'decidir ausente continua ausente',
      ];
    },
  },
];
