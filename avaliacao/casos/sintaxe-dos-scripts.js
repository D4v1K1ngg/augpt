'use strict';

/**
 * Sintaxe dos scripts (07/12): um erro de sintaxe num arquivo do renderer derruba a tela inteira (lista de
 * modelos e histórico somem) sem nenhum outro teste perceber.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const raiz = path.join(__dirname, '..', '..');

module.exports = [
  {
    nome: 'sintaxe: todo .js do renderer e do electron compila',
    tipo: 'unidade',
    async executar() {
      return ['renderer', 'electron'].flatMap((pasta) => fs.readdirSync(path.join(raiz, pasta))
        .filter((a) => a.endsWith('.js'))
        .map((a) => {
          try { new vm.Script(fs.readFileSync(path.join(raiz, pasta, a), 'utf8'), { filename: a }); return true; } catch (e) { return `${pasta}/${a}: ${e.message}`; }
        }));
    },
  },
];
