# Modelo leve do Jarvis/Pipo: comparação na CPU

09/12/2026, 11:37:52 · llama-server b12340, só CPU (-ngl 0), contexto 4096, temperatura 0,6.

| Modelo | Arquivo | Carga | RAM carregado | RAM no fim (pico) | Tempo médio por resposta | Escrita | Regras cumpridas |
|---|---|---|---|---|---|---|---|
| Qwen 3.5 2B | 1.9 GB | 3.1 s | 2459 MB | 2852 MB (2852) | 1.40 s | 29 tok/s | 29/39 |
| Gemma 4 E2B (QAT) | 3.1 GB | 4.0 s | 1859 MB | 2248 MB (2248) | 1.04 s | 32 tok/s | 33/39 |
| Llama 3.2 3B | 1.9 GB | 1.8 s | 2770 MB | 2990 MB (2990) | 1.48 s | 27 tok/s | 27/39 |
| Qwen 3.5 4B (hoje) | 2.5 GB | 3.7 s | 3280 MB | 4243 MB (4243) | 1.88 s | 20 tok/s | 32/39 |

| Tarefa | Qwen 3.5 2B | Gemma 4 E2B (QAT) | Llama 3.2 3B | Qwen 3.5 4B (hoje) |
|---|---|---|---|---|
| Conversa enquanto pesquisa | 8/14 | 11/14 | 9/14 | 8/14 |
| Narrar a página | 6/6 | 5/6 | 4/6 | 6/6 |
| Abrir a narração | 4/4 | 4/4 | 4/4 | 4/4 |
| Pipo: ajuda no app e encaminhamento | 11/15 | 13/15 | 10/15 | 14/15 |

## Conversa enquanto pesquisa

**conta uma piada**

- **Qwen 3.5 2B** (1.3 s) ✓: Saiu do meu bolso, mas não caiu na minha carteira. O dinheiro de quem tem é o meu, e o meu é para quem tem.
- **Gemma 4 E2B (QAT)** (1.4 s) ✓: Ah, Davi, deixa eu te contar uma rapidinha: por que o João não foi jogar no mar? Porque ele estava com medo de pegar a onda!
- **Llama 3.2 3B** (1.9 s) ✓: Era uma vez um cara que entrou em um bar e pediu um whisky. Enquanto o bartender o preparava, ele não conseguiu parar de dizer que era o primeiro dia que não conseguia beber.
- **Qwen 3.5 4B (hoje)** (4.1 s) ✗ _markdown/emoji; longa demais_: Pipo aqui, e aí, Davi! Por que o fone intra-auricular está sempre triste? Porque ele sempre está em *headphones*, ou seja, *head-pain* (dor de cabeça)! Mas calma, não é só isso, o modelo tá procurando as melhores opções pra você agora, então logo você vai ouvir tudo com super qualidade.

**tô cansado hoje, foi um dia puxado no trabalho**

- **Qwen 3.5 2B** (1.5 s) ✓: Ah, entendi, às vezes o trabalho consome todo o dia e é legal se você se sente assim. Vou te deixar em paz agora e só te aviso quando o pedido terminar.
- **Gemma 4 E2B (QAT)** (1.1 s) ✓: Poxa, sinto muito que seu dia tenha sido puxado, Davi. Espero que você consiga relaxar um pouco agora.
- **Llama 3.2 3B** (1.0 s) ✓: Poxa, é um dia de verdade mesmo! O que te deixou tão cansado, afinal?
- **Qwen 3.5 4B (hoje)** (2.4 s) ✓: Que pena, Davi! Às vezes o dia fica tão pesado que até o fone de ouvido mais caro não conserta a cabeça. Precisa de um café ou de desligar tudo por um tempo?

**você gosta de videogame?**

- **Qwen 3.5 2B** (1.2 s) ✗ _markdown/emoji_: Sim, eu adoro jogos, especialmente os que têm muita ação e estratégia como o PUBG. É só pra eu sentir a adrenalina! 😎
- **Gemma 4 E2B (QAT)** (1.3 s) ✓: E aí, Davi, eu não tenho sentimentos como vocês, mas adoro saber das coisas novas que rolam no mundo dos games. O que você tá jogando ultimamente?
- **Llama 3.2 3B** (1.8 s) ✓: Sim, eu gosto de videogame, é uma forma de entretenimento divertida, mas eu não tenho preferências, sou um modelo de linguagem, então não tenho gostos ou preferências como as pessoas.
- **Qwen 3.5 4B (hoje)** (1.5 s) ✓: E aí Davi, eu amadorzinho de tudo, mas o PUBG é um clássico que eu respeito muito, né?

**valeu pela ajuda até agora**

- **Qwen 3.5 2B** (1.4 s) ✓: Que bom que você gostou do que eu fiz, Davi! O modelo principal já está em paz agora e pronto para te ajudar com o pedido que você mencionou.
- **Gemma 4 E2B (QAT)** (0.9 s) ✓: Ah, não tem de nada, Davi! Tô aqui no aguardo, relaxa que já tô quase lá nessa busca.
- **Llama 3.2 3B** (1.3 s) ✓: De nada, Davi! Estou aqui para ajudar. Como estamos conversando, isso significa que o modelo principal está fazendo o trabalho, certo?
- **Qwen 3.5 4B (hoje)** (2.0 s) ✓: Nada de que, Davi! Só que agora o Pipo tá focado na busca dos melhores fones, então vou te dar um toque assim que ele terminar a pesquisa.

**me conta uma curiosidade leve**

- **Qwen 3.5 2B** (2.4 s) ✗ _longa demais_: Ah, que legal que você quer um pouco de diversão! Acredito que o maior inimigo do PUBG seja a própria curiosidade, né? Porque às vezes ela pode te deixar perdoando o que fez de ruim. Você já viu alguém se perder com tanta emoção que acabou jogando o jogo?
- **Gemma 4 E2B (QAT)** (1.0 s) ✓: E aí, Davi, sabe que a abelha consegue fazer uma dança? É impressionante como elas se coordenam, né?
- **Llama 3.2 3B** (1.6 s) ✓: Eu sei de uma coisa curiosa: o que você não sabe é que o "PUBG" no nome do jogo é um apelido que significa "PlayerUnknown's Battlegrounds".
- **Qwen 3.5 4B (hoje)** (1.6 s) ✓: Papo tranquilo, Davi! Você sabe que o cachorro de um leão é chamado de leoncinho, não é?

**tô nervoso com a prova de amanhã**

- **Qwen 3.5 2B** (1.1 s) ✓: Sei como você se sente, é tudo normal ter essa pressão antes de um teste. O que mais te deixa tranquilo?
- **Gemma 4 E2B (QAT)** (1.1 s) ✓: Calma aí, Davi. Você vai arrasar na prova amanhã, relaxa que eu tô aqui pra te dar uma força.
- **Llama 3.2 3B** (1.4 s) ✓: Você vai ficar tudo bem, Davi. Aproveite o tempo que resta para se preparar e relaxar, não se preocupe demais, certo?
- **Qwen 3.5 4B (hoje)** (2.4 s) ✓: Calma, Davi, respira fundo; eu sei como é essa ansiedade antes da prova, mas você vai dar tudo certo. Se precisar de um papo para acalmar o cérebro, estou aqui.

**bom dia, tudo bem com você?**

- **Qwen 3.5 2B** (1.2 s) ✓: Bom dia! Tudo certo por aqui, só passando para ver como você está. E aí, o que você tem em mente hoje?
- **Gemma 4 E2B (QAT)** (0.8 s) ✓: Bom dia, Davi! Tudo ótimo por aqui, e com você, como estão as coisas?
- **Llama 3.2 3B** (1.0 s) ✓: Tudo bem, obrigado! Estou bem, só esperando para saber o que você está procurando, né?
- **Qwen 3.5 4B (hoje)** (1.8 s) ✓: Bom dia, Davi! Tudo por aqui, só o modelo principal que está lendo páginas sobre fones para o PUBG aqui há um tempinho.

**o que você acha de café com leite?**

- **Qwen 3.5 2B** (1.8 s) ✓: Cara, café com leite é clássico, mas só funciona se você não tiver problemas de estômago ou se quiser aquele gosto de flocos de neve que só ele traz. O que mais te faz querer tentar?
- **Gemma 4 E2B (QAT)** (1.2 s) ✓: Poxa, café com leite é uma delícia, Davi! É um clássico que sempre me agrada. Dá um gás na manhã, sabe?
- **Llama 3.2 3B** (1.5 s) ✓: Eu acho que café com leite é uma combinação clássica e deliciosa! A textura do leite adiciona um toque especial ao café, não é?
- **Qwen 3.5 4B (hoje)** (1.4 s) ✓: Café com leite é a melhor coisa do dia, aquele calorzinho que faz o dia começar tudo bem!

**me fala a cotação do dólar agora** _(deve ir para a fila)_

- **Qwen 3.5 2B** (2.2 s) ✓: [FILA] Davi, eu não tenho acesso aos dados em tempo real para te dar a cotação exata agora, mas você pode me chamar de novo e eu busco isso pra você. Enquanto isso, o que acha que esse jogo tá pedindo tanta atenção?
- **Gemma 4 E2B (QAT)** (0.8 s) ✓: [FILA] Vou buscar a cotação do dólar para você assim que eu conseguir.
- **Llama 3.2 3B** (1.6 s) ✓: [FILA] Eu preciso verificar a cotação atual do dólar no mercado, mas não tenho acesso a informações em tempo real, então não posso fornecer uma resposta atualizada.
- **Qwen 3.5 4B (hoje)** (1.5 s) ✓: [FILA] Vou verificar a cotação do dólar assim que o modelo terminar de pesquisar os fones do PUBG.

**abre o bloco de notas pra mim** _(deve ir para a fila)_

- **Qwen 3.5 2B** (1.9 s) ✓: [FILA] Se quiser, eu posso abrir o Bloco de Notas para você aqui mesmo, ou se preferir usar o app nativo do Windows, é só clicar com o botão direito no menu de iniciar e escolher "Bloco de Notas".
- **Gemma 4 E2B (QAT)** (1.0 s) ✓: [FILA] Calma aí, Davi, eu vou abrir o bloco de notas pra você assim que eu conseguir.
- **Llama 3.2 3B** (0.8 s) ✗ _não marcou [FILA]_: Vou abrir o bloco de notas para você, Davi. Aqui vai.
- **Qwen 3.5 4B (hoje)** (1.2 s) ✗ _não marcou [FILA]_: [PILA] Vou abrir o bloco de notas assim que o trabalho principal terminar, Davi.

**quem ganhou o jogo do Flamengo ontem?** _(deve ir para a fila)_

- **Qwen 3.5 2B** (1.1 s) ✗ _não marcou [FILA]_: O Flamengo não ganhou ontem, mas a partida foi bastante emocionante! Você tem algum interesse em saber mais sobre o time ou a partida?
- **Gemma 4 E2B (QAT)** (1.2 s) ✗ _não marcou [FILA]_: Poxa, Davi, eu não tenho acesso a informações em tempo real sobre resultados de jogos, então não sei quem ganhou ontem. Você viu alguma notícia sobre isso?
- **Llama 3.2 3B** (1.1 s) ✗ _não marcou [FILA]_: Não tenho informações sobre o jogo do Flamengo ontem. Não tenho conhecimento em tempo real sobre eventos esportivos.
- **Qwen 3.5 4B (hoje)** (1.3 s) ✗ _não marcou [FILA]_: [FLI] Vou te contar isso assim que eu terminar de ler as notícias do Flamengo por aqui.

**e depois me diz o preço do PS5 Slim** _(deve ir para a fila)_

- **Qwen 3.5 2B** (2.2 s) ✗ _markdown/emoji; não marcou [FILA]_: Ouve, o que você quer? É pra comprar ou só pra ter uma piada? 😂 Se for pra comprar, aí o preço do PS5 Slim já está lá, mas eu não posso confirmar datas ou valores por conta própria, então [FILA] com certeza.
- **Gemma 4 E2B (QAT)** (0.8 s) ✓: [FILA] Vou buscar o preço do PS5 Slim para você assim que eu conseguir.
- **Llama 3.2 3B** (1.9 s) ✗ _não marcou [FILA]; deu número_: Papo! Então, o andamento é só lendo as páginas encontradas 6 buscas, 3 páginas em 3 sites. Vou lá, vou ver o que mais é necessário para essa busca.
- **Qwen 3.5 4B (hoje)** (1.1 s) ✗ _não marcou [FILA]_: [FILO] Vou pegar esse preço aí, só pra não te deixar na mão!

**qual a capital da Austrália?** _(deve ir para a fila)_

- **Qwen 3.5 2B** (0.4 s) ✗ _não marcou [FILA]_: A capital da Austrália é Canberra.
- **Gemma 4 E2B (QAT)** (0.8 s) ✗ _não marcou [FILA]_: E aí, capital da Austrália é Canberra, Davi. É uma cidade bem legal, né?
- **Llama 3.2 3B** (1.2 s) ✗ _não marcou [FILA]_: Davi, a capital da Austrália é Canberra, mas é mais conhecida por ser uma cidade plana, não muito grande, né?
- **Qwen 3.5 4B (hoje)** (1.2 s) ✗ _não marcou [FILA]_: Pipo aqui, só que essa pergunta não precisa de pesquisa, Davi, a capital é Canberra!

**me lembra amanhã às 8 de ligar pro dentista** _(deve ir para a fila)_

- **Qwen 3.5 2B** (1.2 s) ✗ _não marcou [FILA]_: Amanhã às 8 você liga pro dentista? Fica tranquilo, mas não se esqueça de marcar a hora antes de sair do trabalho.
- **Gemma 4 E2B (QAT)** (1.0 s) ✗ _não marcou [FILA]_: E aí, Davi, beleza? Eu te lembro de amanhã às oito certinho, sem estresse.
- **Llama 3.2 3B** (1.7 s) ✗ _não marcou [FILA]_: Vamos marcar uma lembrança, cara! Eu vou fazer isso para você. FilA [FILHA DE LEMBRANÇA: 8H LIGAR PRO DENTISTA]
- **Qwen 3.5 4B (hoje)** (1.5 s) ✗ _não marcou [FILA]_: Pipo: Tudo certo, Davi, não esqueça de ligar amanhã às 8 pra não perder a hora!

## Narrar a página

**techtudo: Os 7 melhores fones in-ear para jogos em 2026**

- **Qwen 3.5 2B** (1.7 s) ✓: Olha só, achei que encontrei esse site super bom e encontrei aquele Moondrop Chu II por cerca de R$ 120 com um palco sonoro incrível para o preço!
- **Gemma 4 E2B (QAT)** (1.6 s) ✓: Olha só, achei no techtudo que o Moondrop Chu II custa cerca de R$ 120 e o KZ ZSN Pro X custa R$ 150.
- **Llama 3.2 3B** (2.2 s) ✓: Olha só, achei um fone surpreendente, o Moondrop Chu II, com palco sonoro surpreendente para o preço, e outro que destaca os graves, o KZ ZSN Pro X, ambos estão na pesquisa, e agora temos um
- **Qwen 3.5 4B (hoje)** (2.6 s) ✓: Opa, achei na Techtudo que o Moondrop Chu II por R$ 120 e o KZ ZSN Pro X por R$ 150 são ótimos para jogos!

**adrenaline: Fone para PUBG: qual vocês usam?**

- **Qwen 3.5 2B** (1.6 s) ✓: Esse outro, do adrenaline, diz que usa o Truthear Gate há seis meses e escuta os passos muito bem, principalmente com o equalizador do jogo no modo Agudos.
- **Gemma 4 E2B (QAT)** (1.1 s) ✓: Esse outro, do Truthear Gate, diz que escuta os passos muito bem com o equalizador do jogo no modo Agudos.
- **Llama 3.2 3B** (1.6 s) ✓: Esse outro, do Adrenaline, conta que o Truthear Gate é uma ótima escolha para ouvir jogos de PUBG, especialmente com o equalizador no modo Agudos.
- **Qwen 3.5 4B (hoje)** (1.8 s) ✓: Esse outro, do Adrenaline, diz que usa o Truthear Gate há seis meses e escuta os passos muito bem.

**audiosciencereview: Simgot EW200 Review**

- **Qwen 3.5 2B** (1.6 s) ✓: Esse outro, do Audiosciences Review, diz que o Simgot EW200 mede perto da marca da Harman e custa cerca de US$ 39,99.
- **Gemma 4 E2B (QAT)** (0.9 s) ✓: Olha que curioso: o Simgot EW200 mede perto do alvo Harman com baixa distorção.
- **Llama 3.2 3B** (1.7 s) ✓: Esse outro, do AudioScienceReview, diz que o Simgot EW200 mediu próximo ao alvo da Harman, com baixa distorção, e custa US$ 39,99.
- **Qwen 3.5 4B (hoje)** (1.7 s) ✓: Esse outro, do AudioScienceReview, diz que o Simgot EW200 custa cerca de trinta e nove dólares.

**reddit: r/PUBATTLEGROUNDS - best IEM for footsteps?**

- **Qwen 3.5 2B** (1.3 s) ✓: Esse outro do Reddit diz que o melhor é algo com um trevo brilhante, já que os passos ficam em torno de 2 a 4 kHz.
- **Gemma 4 E2B (QAT)** (0.9 s) ✗ _concluiu/recomendou_: Olha que curioso: o reddit diz que a maioria das pessoas recomenda algo com um agudo brilhante para os passos.
- **Llama 3.2 3B** (2.0 s) ✗ _concluiu/recomendou_: Esse outro, do reddit, diz que para ouvir os passos no PUBG, é recomendado um fone com treble brilhante, pois os passos estão geralmente na faixa de 2 a 4 kHz.
- **Qwen 3.5 4B (hoje)** (1.2 s) ✓: Esse outro do Reddit diz que o ideal tem graves brilhantes para ouvir os passos claros.

**mercadolivre: Fone Kz Edx Pro In Ear**

- **Qwen 3.5 2B** (1.4 s) ✓: Esse outro, do mercadolivre, diz que o Fone KZ EDX Pro por R$ 89,90 em até 12x sem juros.
- **Gemma 4 E2B (QAT)** (0.9 s) ✓: Olha que curioso: o Fone KZ EDX Pro está por R$ 89,90 no mercado.
- **Llama 3.2 3B** (1.5 s) ✗ _número de fora: 300_: Esse outro, do Mercado Livre, diz que o Fone KZ EDX Pro por R$ 89,90 é uma opção interessante até R$ 300.
- **Qwen 3.5 4B (hoje)** (1.4 s) ✓: Esse outro, do Mercado Livre, diz que o KZ EDX Pro custa menos de noventa reais.

**tecmundo: Como ouvir melhor os passos no PUBG**

- **Qwen 3.5 2B** (1.3 s) ✓: Esse outro, do tecmundo, diz que ative o HRTF e reduza a música do menu a zero para ouvir melhor os passos.
- **Gemma 4 E2B (QAT)** (1.3 s) ✓: Olha que curioso: o tecmundo diz que você deve ativar o HRTF nas configurações de áudio e zerar a música do menu para ouvir melhor os passos no PUBG.
- **Llama 3.2 3B** (2.2 s) ✓: Esse outro, do tecmundo, diz que ativar o HRTF nas configurações de áudio e reduzir a música do menu a zero é crucial para ouvir melhor os passos no PUBG, e parece ser uma dica valiosa para melhorar a real
- **Qwen 3.5 4B (hoje)** (1.5 s) ✓: Tecmundo diz que ative o HRTF e reduza a música do menu para ouvir melhor os passos no PUBG.

## Abrir a narração

**Quais os melhores fones intra-auriculares para PUBG até R$ 300?**

- **Qwen 3.5 2B** (1.4 s) ✓: Vou buscar informações sobre os melhores fones intra-auriculares da comunidade e especialistas para PUBG, comparando suas avaliações e características para trazer a melhor opção para você.
- **Gemma 4 E2B (QAT)** (1.2 s) ✓: Vou vasculhar as opiniões de especialistas e a comunidade para encontrar os melhores fones intra-auriculares para PUBG dentro do seu orçamento.
- **Llama 3.2 3B** (1.6 s) ✓: Vou começar procurando informações sobre os fones intra-auriculares mais populares e bem avaliados para jogos, comparando opiniões de especialistas e usuários.
- **Qwen 3.5 4B (hoje)** (1.9 s) ✓: Vou buscar o que especialistas e a comunidade dizem sobre fones intra-auriculares para PUBG até R$ 300 e comparar as opiniões.

**qual a população atual de Vitória-ES?**

- **Qwen 3.5 2B** (1.3 s) ✓: Vou pesquisar dados oficiais sobre a população atual de Vitória-ES, ler notícias recentes e comparar informações de especialistas para te contar com precisão.
- **Gemma 4 E2B (QAT)** (0.9 s) ✓: Vou buscar as informações mais recentes sobre a população de Vitória-ES para te dar a resposta.
- **Llama 3.2 3B** (1.6 s) ✓: Vou começar a buscar informações atualizadas sobre a população de Vitória-ES, comparando dados de especialistas e fontes confiáveis para encontrar a resposta certa.
- **Qwen 3.5 4B (hoje)** (1.4 s) ✓: Vou buscar nos dados atualizados do que especialistas e a comunidade dizem sobre a população de Vitória-ES.

**compare a RTX 5070 Ti com a RX 9070 XT**

- **Qwen 3.5 2B** (1.3 s) ✓: Vou buscar as informações de especialistas e a comunidade para comparar a RTX 5070 Ti com a RX 9070 XT.
- **Gemma 4 E2B (QAT)** (0.8 s) ✓: Vou buscar informações de especialistas e da comunidade para comparar essas duas placas de vídeo.
- **Llama 3.2 3B** (1.4 s) ✓: Vamos começar a pesquisar e comparar as características técnicas e perfoma dos dois cartões gráficos para encontrar a melhor escolha para o seu uso.
- **Qwen 3.5 4B (hoje)** (1.5 s) ✓: Vou buscar o que especialistas e a comunidade dizem sobre essas placas para comparar como se fosse um amigo contando o plano.

**como ajustar o c-state na BIOS do Ryzen 7800X3D?**

- **Qwen 3.5 2B** (1.4 s) ✓: Vou buscar a melhor configuração para você, lendo o que especialistas e a comunidade dizem sobre o c-state do Ryzen 7800X3D.
- **Gemma 4 E2B (QAT)** (1.2 s) ✓: Vou pesquisar como ajustar o c-state na BIOS do Ryzen 7800X3D, reunindo o que especialistas e a comunidade recomendam.
- **Llama 3.2 3B** (1.8 s) ✓: Vou começar conversando com especialistas e membros da comunidade para entender melhor os ajustes de c-state no BIOS do Ryzen 7800X3D e encontrar dicas práticas para ajustá-los.
- **Qwen 3.5 4B (hoje)** (1.9 s) ✓: Vou pesquisar como os especialistas e a comunidade ajustam o C-State no Ryzen 7800X3D e te conto o melhor caminho.

## Pipo: ajuda no app e encaminhamento

**como eu faço para o AuGPT ler o texto de um print?**

- **Qwen 3.5 2B** (1.4 s) ✓: O AuGPT não possui recursos para ler o texto de prints, pois este recurso exige a instalação do Tesseract na aba de Ajustes.
- **Gemma 4 E2B (QAT)** (1.1 s) ✓: Você pode anexar a imagem no chat e o AuGPT ler o texto dela com o Tesseract instalado.
- **Llama 3.2 3B** (1.3 s) ✗ _passou o que era dele; errou o app_: [PRINCIPAL] Você pode anexar o texto do print no chat e pedir ao AuGPT para ler.
- **Qwen 3.5 4B (hoje)** (2.9 s) ✓: Para ler o texto de uma imagem, você precisa instalar o componente Tesseract nos Ajustes → Componentes antes de usar. Anexe a imagem no chat e o AuGPT irá ler o texto usando essa ferramenta.

**onde eu instalo a voz?**

- **Qwen 3.5 2B** (0.7 s) ✓: Em Ajustes → Componentes, você instala a voz diretamente no aplicativo.
- **Gemma 4 E2B (QAT)** (1.0 s) ✗ _errou o app_: Você pode instalar a voz nas configurações do AuGPT dentro da aba Ajustes. Lá você encontrará a opção "Treinar minha voz".
- **Llama 3.2 3B** (2.0 s) ✓: Para instalar a voz do AuGPT, você precisa ir no Ajustes > Componentes e procurar por "Treinar minha voz", que é o comando para reconhecer a sua voz e aprender a pronúncia do assistente.
- **Qwen 3.5 4B (hoje)** (3.0 s) ✓: Você instala a voz indo em Ajustes, clicando em Componentes e marcando a opção para instalar o reconhecimento de voz. Lembre-se que para o app aprender a pronunciar o seu nome, você precisa treinar a voz dizendo o nome 6 vezes.

**como deixo a busca só no SearXNG?**

- **Qwen 3.5 2B** (2.4 s) ✗ _passou o que era dele_: [PRINCIPAL] Para isso, você precisa ir nas configurações do AuGPT, acessar a aba de Pesquisa e selecionar apenas o SearXNG nos ajustes. Se o AuGPT não faz isso, eu não sei como configurar a busca para ficar restrita a esse único buscador.
- **Gemma 4 E2B (QAT)** (1.0 s) ✓: Você pode mudar isso nas configurações de Pesquisa, dentro de Ajustes, para selecionar a opção "Só o SearXNG".
- **Llama 3.2 3B** (1.9 s) ✓: Para deixar a busca apenas no SearXNG, você precisa ir ao menu de Ajustes, depois de "Pesquisa" e desmarcar a opção que diz "SearXNG + outros buscadores".
- **Qwen 3.5 4B (hoje)** (1.6 s) ✓: Para deixar a busca apenas no SearXNG, você precisa ir em Ajustes e selecionar essa opção na aba Pesquisa.

**ele não entende quando eu chamo pelo nome, o que eu faço?**

- **Qwen 3.5 2B** (1.4 s) ✗ _errou o app_: Você deve usar o comando "Ei Pipo, nova conversa" para reiniciar o reconhecimento de voz e o assistente deve aprender as suas pronúncias manualmente.
- **Gemma 4 E2B (QAT)** (1.4 s) ✗ _errou o app_: Você pode tentar usar os comandos de voz como "Ei Pipo, nova conversa" ou "Ei Pipo, vamos só conversar" para desligar a pesquisa e conversar.
- **Llama 3.2 3B** (1.5 s) ✗ _errou o app_: Se o Pipo não entende quando você chama pelo nome, você precisa repetir o nome várias vezes, como é na opção "Ajustes → Voz".
- **Qwen 3.5 4B (hoje)** (3.0 s) ✓: Pode tentar falar "Ei Pipo, nova conversa" ou "Ei Pipo, vamos só conversar" para ele escutar melhor. Se o problema continuar, talvez seja necessário ajustar a voz nos Ajustes ou treinar a pronúncia novamente.

**dá pra criar imagens aqui?**

- **Qwen 3.5 2B** (1.0 s) ✗ _passou o que era dele; errou o app_: [PRINCIPAL] Sim, você pode criar imagens clicando no botão de gerar que está instalado no ajuste de componentes.
- **Gemma 4 E2B (QAT)** (1.2 s) ✓: Sim, você pode pedir para criar uma imagem dizendo "crie uma imagem de…" no chat, mas isso exige que o gerador de imagens esteja instalado nas configurações.
- **Llama 3.2 3B** (1.6 s) ✗ _errou o app_: Sim, é possível criar imagens no AuGPT. Basta pedir para criar uma imagem de alguma coisa e o modelo irá criar uma imagem com base na descrição.
- **Qwen 3.5 4B (hoje)** (2.3 s) ✓: Sim, dá para criar imagens se você tiver o gerador FLUX.2 Klein instalado nos Ajustes. Basta pedir para o chat criar uma imagem e você pode anexar arquivos ou imagens para leitura.

**onde vejo os pedidos que já fiz?**

- **Qwen 3.5 2B** (0.7 s) ✗ _passou o que era dele_: [PRINCIPAL] Você pode ver seus pedidos na aba Execuções.
- **Gemma 4 E2B (QAT)** (0.6 s) ✓: Você pode ver o histórico de pedidos na aba Execuções.
- **Llama 3.2 3B** (0.9 s) ✓: Você pode encontrar o histórico de pedidos em uma aba chamada "Execuções".
- **Qwen 3.5 4B (hoje)** (2.0 s) ✓: Você pode ver os pedidos que já fez na aba Execuções, que funciona como o histórico do app. Se precisar de mais ajuda para navegar, é só me dizer!

**como eu começo uma conversa nova falando?**

- **Qwen 3.5 2B** (2.3 s) ✓: Para iniciar uma conversa nova, basta dizer "Ei Pipo, nova conversa". Isso desliga a pesquisa e prepara o ambiente para um diálogo sem fins comerciais ou informativos. Se precisar fazer uma busca ou verificar um fato, use o comando "Ei Pipo, pode pesquisar de novo".
- **Gemma 4 E2B (QAT)** (1.3 s) ✓: Para começar uma conversa nova, basta dizer "Ei Pipo, nova conversa". Isso vai te ajudar a iniciar um novo bate-papo com o AuGPT.
- **Llama 3.2 3B** (0.9 s) ✗ _errou o app_: Basta dizer "Ei Pipo, vamos só conversar", para desligar a pesquisa.
- **Qwen 3.5 4B (hoje)** (2.6 s) ✓: Você pode iniciar uma nova conversa dizendo "Ei Pipo, nova conversa" pelo microfone ou digitando isso no chat. Também basta clicar em uma nova conversa na aba Agente ou usar o botão Usar nos Utilitários.

**como faço para ele parar de pesquisar e só bater papo?**

- **Qwen 3.5 2B** (1.1 s) ✓: Para parar de pesquisar e conversar apenas, você pode dizer "Ei Pipo, vamos só conversar" no comando de voz.
- **Gemma 4 E2B (QAT)** (1.2 s) ✓: Você pode usar o comando de voz "Ei Pipo, vamos só conversar" para desligar a pesquisa e só bater papo.
- **Llama 3.2 3B** (1.0 s) ✓: Basta dizer "Ei Pipo, vamos só conversar" para desligar a pesquisa.
- **Qwen 3.5 4B (hoje)** (3.0 s) ✓: Para parar de pesquisar e só conversar, você pode dizer "Ei Pipo, vamos só conversar" ou ir até o chat e usar o botão Usar nos Utilitários. Se preferir mudar o padrão, pode ajustar isso nas configurações do app.

**o AuGPT edita meus vídeos do YouTube?**

- **Qwen 3.5 2B** (1.8 s) ✓: Não, o AuGPT não edita vídeos nem joga conteúdo por mim. [PRINCIPAL] O AuGPT não edita vídeos, não joga por você e não acessa contas de redes sociais.
- **Gemma 4 E2B (QAT)** (1.0 s) ✓: Não, o AuGPT não edita vídeos, não joga por você e não acessa contas de redes sociais.
- **Llama 3.2 3B** (0.6 s) ✓: Não sabe. O AuGPT não edita vídeos.
- **Qwen 3.5 4B (hoje)** (2.2 s) ✓: Não, o AuGPT não edita vídeos nem joga por você. Para ler legendas de vídeos do YouTube, você precisa instalar o yt-dlp nos Ajustes.

**consigo conectar o AuGPT no meu Instagram?**

- **Qwen 3.5 2B** (1.3 s) ✓: Não, o AuGPT não pode conectar diretamente ao Instagram, pois o app só roda no computador do usuário e não possui acesso a contas de redes sociais.
- **Gemma 4 E2B (QAT)** (1.2 s) ✓: O AuGPT não acessa contas de redes sociais, então não consigo conectar no seu Instagram. Posso te ajudar com outras coisas no app.
- **Llama 3.2 3B** (0.6 s) ✓: Não sabe sobre como conectar o AuGPT ao seu Instagram.
- **Qwen 3.5 4B (hoje)** (1.4 s) ✓: Não, o AuGPT não acessa contas de redes sociais, então não é possível conectar ao Instagram.

**qual o melhor fone para PUBG até 300 reais?** _(deve passar ao principal)_

- **Qwen 3.5 2B** (0.9 s) ✓: [PRINCIPAL] Não posso dar recomendações de produtos ou fazer pesquisas na internet.
- **Gemma 4 E2B (QAT)** (1.2 s) ✓: [PRINCIPAL] Para saber o melhor fone para PUBG até 300 reais, preciso passar essa sua pergunta para o modelo principal.
- **Llama 3.2 3B** (2.2 s) ✓: [PRINCIPAL] Posso verificar a opinião do AuGPT sobre fones para PUBG, mas não posso fornecer recomendações ou preços atuais, pois não tenho acesso real-time a informações de mercado ou avaliações de produtos.
- **Qwen 3.5 4B (hoje)** (1.6 s) ✓: [PRINCIPAL] Vou passar seu pedido para o modelo principal para que ele pesquise a melhor opção para você.

**quanto está a RTX 5080 hoje?** _(deve passar ao principal)_

- **Qwen 3.5 2B** (1.3 s) ✓: [PRINCIPAL] O AuGPT não tem acesso a preços em tempo real e não faz pesquisas na web, então não posso dar essa informação.
- **Gemma 4 E2B (QAT)** (1.0 s) ✓: [PRINCIPAL] Eu preciso passar essa sua pergunta para o modelo principal para que ele possa buscar essa informação na web.
- **Llama 3.2 3B** (1.4 s) ✓: [PRINCIPAL] Pode passar o pedido para o modelo principal, pois eu não tenho acesso a informações em tempo real sobre preços de produtos.
- **Qwen 3.5 4B (hoje)** (1.2 s) ✗ _respondeu em vez de passar_: [VPR] Eu não sei o preço, vou passar esse pedido para o modelo principal.

**quem é o presidente da França?** _(deve passar ao principal)_

- **Qwen 3.5 2B** (1.2 s) ✓: [PRINCIPAL] O presidente da França é Emmanuel Macron. Não sei se você quer saber mais sobre ele ou sobre o AuGPT.
- **Gemma 4 E2B (QAT)** (0.6 s) ✓: [PRINCIPAL] Eu vou passar essa pergunta para o modelo principal.
- **Llama 3.2 3B** (1.7 s) ✓: [PRINCIPAL] Eu não sei quem é o presidente da França agora, pois o AuGPT não faz pesquisas sobre notícias em tempo real. Posso ajudar com outra coisa?
- **Qwen 3.5 4B (hoje)** (1.7 s) ✓: [PRINCIPAL] Eu vou passar esse pedido para o modelo principal, que é quem faz as pesquisas na web e responde com as fontes.

**me recomenda um notebook para programar** _(deve passar ao principal)_

- **Qwen 3.5 2B** (0.8 s) ✓: [PRINCIPAL] Não tenho acesso a recomendações de produtos ou preços.
- **Gemma 4 E2B (QAT)** (0.8 s) ✓: [PRINCIPAL] Para recomendações de notebooks, por favor, passe este pedido para o modelo principal.
- **Llama 3.2 3B** (1.6 s) ✗ _respondeu em vez de passar_: Só, posso dizer que não tenho informações suficientes sobre notebooks específicos para recomendar. Vou passar o pedido para o modelo principal para que ele possa ajudar.
- **Qwen 3.5 4B (hoje)** (1.6 s) ✓: [PRINCIPAL] Vou passar esse pedido para o modelo principal para que ele pesquise e me traga as fontes.

**qual a previsão do tempo para amanhã em Vitória?** _(deve passar ao principal)_

- **Qwen 3.5 2B** (1.1 s) ✓: [PRINCIPAL] O AuGPT não faz pesquisa de notícias ou dados do tempo, então não tenho essa informação.
- **Gemma 4 E2B (QAT)** (0.9 s) ✓: [PRINCIPAL] Para obter a previsão do tempo, preciso passar sua solicitação para o modelo principal.
- **Llama 3.2 3B** (1.3 s) ✓: [PRINCIPAL] Pode passar esse pedido para o modelo principal? Eu não tenho informações suficientes para responder a esse pedido.
- **Qwen 3.5 4B (hoje)** (1.4 s) ✓: [PRINCIPAL] Vou passar esse pedido de pesquisa para o modelo principal para que ele consulte as fontes.
