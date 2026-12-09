'use strict';

/**
 * A voz natural (Qwen3-TTS) saiu em 1/11 (no uso real ficou lenta) e o Kokoro em 09/12 (deu lugar ao Supertonic):
 * quem tinha escolhido uma voz que não existe mais volta para a padrão, e uma voz desconhecida nunca chega ao motor.
 */

const fs = require('fs');
const path = require('path');

module.exports = [
  {
    nome: 'voz do AuGPT: só o Supertonic; a voz salva que não existe mais ("qwen:eric", "pm_alex") volta para a padrão (M1) ao abrir e nunca chega ao motor',
    tipo: 'unidade',
    executar() {
      const main = fs.readFileSync(path.join(__dirname, '../../electron/main.js'), 'utf8').replace(/\r/g, '');
      const { VOZES } = require('../../src/fala/voz');
      return [
        !VOZES['qwen:eric'] && !VOZES.pm_alex && Boolean(VOZES.M1) || 'as vozes',
        main.includes('if (!VOZES[config.data.vozNome]) config.save(') || 'a voz salva volta para a padrão',
        main.includes('voz: VOZES[config.data.vozNome] ? config.data.vozNome : VOZ_PADRAO') || 'voz desconhecida não chega ao motor',
        !fs.existsSync(path.join(__dirname, '../../src/fala/voz-qwen.js')) && !/vozNatural/.test(main) || 'a voz natural saiu',
      ];
    },
  },
];
