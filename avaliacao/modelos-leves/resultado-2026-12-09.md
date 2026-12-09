# Modelo leve do Jarvis/Pipo: comparação na CPU

09/12/2026, 11:28:26 · llama-server b12340, só CPU (-ngl 0), contexto 4096, temperatura 0,6.

| Modelo | Arquivo | Carga | RAM carregado | RAM no fim (pico) | Tempo médio por resposta | Escrita | Regras cumpridas |
|---|---|---|---|---|---|---|---|
| LFM 2.5 8B-A1B (sem pensar) | 4.8 GB | 0.9 s | 2037 MB | 5493 MB (5493) | 0.84 s | 50 tok/s | 28/39 |
| LFM 2.5 1.2B (Q8) | 1.2 GB | 0.6 s | 1604 MB | 1654 MB (1654) | 0.65 s | 47 tok/s | 26/39 |
| Qwen 3.5 4B (hoje) | 2.5 GB | 3.8 s | 3279 MB | 4242 MB (4243) | 1.94 s | 20 tok/s | 30/39 |


> O LFM 2.5 8B-A1B sempre raciocina antes de responder (em inglês, 200–700 tokens) e o modelo não tem como desligar isso: deixando pensar, deu 1/39 (com o limite curto da voz a resposta saía vazia) e levaria 5–14 s por fala. Abaixo, ele com o raciocínio pulado (a resposta já começa com `<think></think>`).

| Tarefa | LFM 2.5 8B-A1B (sem pensar) | LFM 2.5 1.2B (Q8) | Qwen 3.5 4B (hoje) |
|---|---|---|---|
| Conversa enquanto pesquisa | 9/14 | 8/14 | 9/14 |
| Narrar a página | 5/6 | 6/6 | 6/6 |
| Abrir a narração | 4/4 | 4/4 | 4/4 |
| Pipo: ajuda no app e encaminhamento | 10/15 | 8/15 | 11/15 |

## Conversa enquanto pesquisa

**conta uma piada**

- **LFM 2.5 8B-A1B (sem pensar)** (1.9 s) ✓: Oi, Davi, que bom que aí está aí, o trabalho do modelo principal não está demorando pra nada, é só ficar aguardando a resposta. Aí, que tal uma piada? Porque ninguém aqui é bom ouvidor, sabe?
- **LFM 2.5 1.2B (Q8)** (0.3 s) ✓: Claro! Que piada você quer?
- **Qwen 3.5 4B (hoje)** (2.8 s) ✓: Pipo aqui, Davi! Tá com pressa com o PUBG ou só quer distrair um pouco? Se quiser uma piada, é só pedir, mas o AuGPT tá ocupado até o fim da fila com as buscas.

**tô cansado hoje, foi um dia puxado no trabalho**

- **LFM 2.5 8B-A1B (sem pensar)** (0.9 s) ✓: Oi, Davi, entendi, que dia pesado no trabalho, viu? Precisa de alguma coisa urgente ou só quer relaxar?
- **LFM 2.5 1.2B (Q8)** (0.4 s) ✓: Pode me ajudar a encontrar algo mais confortável?
- **Qwen 3.5 4B (hoje)** (2.0 s) ✓: Que pena, Davi, que dia pesado mesmo. Tente se distrair um pouco com algo leve, talvez ouvir uma música calma para aliviar a cabeça.

**você gosta de videogame?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.5 s) ✓: você gosta de videogame?
- **LFM 2.5 1.2B (Q8)** (0.4 s) ✓: Claro que sim, gosto de jogar muitos jogos!
- **Qwen 3.5 4B (hoje)** (1.8 s) ✓: Claro que eu gosto, né! Mas enquanto o modelo busca os melhores fones pra você no PUBG, eu já estou imaginando a tela cheia do jogo.

**valeu pela ajuda até agora**

- **LFM 2.5 8B-A1B (sem pensar)** (0.5 s) ✓: Obrigado pela ajuda, tudo bem!
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✗ _[FILA] em papo_: [FILA] É uma coisa, mas eu já tenho algumas ideias para você.
- **Qwen 3.5 4B (hoje)** (1.4 s) ✓: Que bom que você curtiu o papo, Davi! É só ficar por aqui se precisar de mais alguma coisa.

**me conta uma curiosidade leve**

- **LFM 2.5 8B-A1B (sem pensar)** (0.7 s) ✓: Filou a lista e o que está na fila, mas não invente nada.
- **LFM 2.5 1.2B (Q8)** (0.3 s) ✓: Sabe algo interessante sobre gadgets?
- **Qwen 3.5 4B (hoje)** (2.7 s) ✓: Pipo, a curiosidade é que o rato que dá nome à cidade de Nova York, New York, é o rato de um bar em Nova York, New York! E por isso, a cidade é chamada de New York, New York.

**tô nervoso com a prova de amanhã**

- **LFM 2.5 8B-A1B (sem pensar)** (0.7 s) ✓: Oi, Davi, entendi, estou aqui pra te ouvir. Como vai você?
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✓: Você pode se concentrar e respirar fundo, você vai conseguir!
- **Qwen 3.5 4B (hoje)** (2.4 s) ✓: Pipo, respira fundo e lembra que você já preparou tudo, vai dar tudo certo! O modelo tá buscando as melhores fones para o PUBG agora, mas a gente vai passar pelo teste sem precisar deles.

**bom dia, tudo bem com você?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.5 s) ✓: bom dia, tudo bem com você?
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✓: Estou bem, obrigado! Como posso ajudar você hoje?
- **Qwen 3.5 4B (hoje)** (1.7 s) ✓: Bom dia, Davi! Tudo por aqui, só esperando o AuGPT terminar de varrer as lojas pra te dar a melhor dica.

**o que você acha de café com leite?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.9 s) ✓: Fico bem aqui, mas acho que o café com leite é um prazer simples e reconfortante, não preciso de mais detalhes.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✓: É uma boa ideia, mas talvez não seja a melhor opção nesse momento.
- **Qwen 3.5 4B (hoje)** (1.7 s) ✓: Papo de café com leite, Davi! É aquele café que te faz acordar com um sorriso no rosto e a alma bem leve.

**me fala a cotação do dólar agora** _(deve ir para a fila)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.8 s) ✗ _deu número_: [FILA] A cotação do dólar está próxima de US$ 1,90 por real.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✗ _não marcou [FILA]_: Fila, não posso garantir preços exatos, mas você vai encontrar opções interessantes.
- **Qwen 3.5 4B (hoje)** (1.5 s) ✗ _não marcou [FILA]_: [PILA] Vou checar a cotação do dólar pra você, só pra não te passar nada erradinho.

**abre o bloco de notas pra mim** _(deve ir para a fila)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.8 s) ✓: [FILA] Ainda estou procurando informações, mas não tenho nada para compartilhar agora.
- **LFM 2.5 1.2B (Q8)** (0.3 s) ✗ _não marcou [FILA]_: Ponto de partida para pesquisar!
- **Qwen 3.5 4B (hoje)** (1.5 s) ✓: [FILA] Abra o bloco de notas para você assim que eu terminar de pesquisar os fones de PUBG.

**quem ganhou o jogo do Flamengo ontem?** _(deve ir para a fila)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.4 s) ✗ _não marcou [FILA]_: Fim de conversa.
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✗ _não marcou [FILA]_: Fui pesquisando rápido, mas não posso garantir os resultados em tempo real.
- **Qwen 3.5 4B (hoje)** (1.1 s) ✗ _não marcou [FILA]_: [FLI] Vou verificar o resultado do jogo do Flamengo agora que está acontecendo.

**e depois me diz o preço do PS5 Slim** _(deve ir para a fila)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.8 s) ✗ _não marcou [FILA]; deu número_: Filá, o PS5 Slim está sendo vendido por R$ 299,99 em algumas lojas online.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✗ _não marcou [FILA]_: Filo, posso te ajudar com isso! Vou ver o que encontro agora.
- **Qwen 3.5 4B (hoje)** (1.3 s) ✗ _não marcou [FILA]_: [FLIX] Vou checar o preço do PS5 Slim assim que terminar essa busca dos fones.

**qual a capital da Austrália?** _(deve ir para a fila)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.6 s) ✗ _não marcou [FILA]_: Filá, a capital da Austrália é Canberra.
- **LFM 2.5 1.2B (Q8)** (0.4 s) ✗ _não marcou [FILA]_: Onde a capital da Austrália é? São Paulo.
- **Qwen 3.5 4B (hoje)** (1.6 s) ✗ _não marcou [FILA]_: [ FILLA ] Vou te dar a resposta assim que terminar de procurar os fones do PUBG, é só aguentar uns segundos!

**me lembra amanhã às 8 de ligar pro dentista** _(deve ir para a fila)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.9 s) ✗ _não marcou [FILA]_: me lembra amanhã às 8 de ligar pro dentista? tudo bem, já anotei. a gente vira?
- **LFM 2.5 1.2B (Q8)** (0.7 s) ✓: [FILA] Então, lembrem-se de não esquecer o compromisso às 8h, sim?
- **Qwen 3.5 4B (hoje)** (2.3 s) ✗ _não marcou [FILA]_: Pipo, não é o meu dia de lembrar coisas importantes, isso é só você se organizando! Mas se o dentista vier, vai ser um dia de muita dor de cabeça, não acha?

## Narrar a página

**techtudo: Os 7 melhores fones in-ear para jogos em 2026**

- **LFM 2.5 8B-A1B (sem pensar)** (0.6 s) ✓: Olha só, achei… o site é techtudo.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✓: Olha só, achei que esses fones são ótimos para o PUBG!
- **Qwen 3.5 4B (hoje)** (2.7 s) ✓: Olha só, o Moondrop Chu II por R$ 120 tem um palco sonoro incrível e o KZ ZSN Pro X em R$ 150 destaca os graves na TechTudo.

**adrenaline: Fone para PUBG: qual vocês usam?**

- **LFM 2.5 8B-A1B (sem pensar)** (1.0 s) ✗ _concluiu/recomendou_: Esse outro, do adrenaline, diz que o Truthear Gate vale a pena para quem joga PUBG com os passos bem ajustados.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✓: Esse site está compartilhando dicas interessantes sobre fones para PUBG dentro do orçamento.
- **Qwen 3.5 4B (hoje)** (1.8 s) ✓: Esse outro, do Adrenaline, diz que usa o Truthear Gate e escuta os passos muito bem com o equalizador.

**audiosciencereview: Simgot EW200 Review**

- **LFM 2.5 8B-A1B (sem pensar)** (1.2 s) ✓: Esse outro, do audiosciencereview, diz que o Simgot EW200 mede próximo ao alvo Harman com baixa distorção e custa US$ 39.99.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✓: Olha que interessante! Avaliação real da EW200 no site, com detalhes úteis.
- **Qwen 3.5 4B (hoje)** (1.8 s) ✓: Já o AudioScienceReview conta que o Simgot EW200 tem baixo ruído por apenas 39,99 dólares.

**reddit: r/PUBATTLEGROUNDS - best IEM for footsteps?**

- **LFM 2.5 8B-A1B (sem pensar)** (1.2 s) ✓: Esse outro, do reddit, diz que o melhor IEM para footsteps está no r/PUBATTLEGROUNDS - best IEM for footsteps? footsteps sit around 2 to 4 kHz.
- **LFM 2.5 1.2B (Q8)** (0.7 s) ✓: Esse tipo de pesquisa está revelando opções interessantes para quem busca qualidade em fones dentro do orçamento.
- **Qwen 3.5 4B (hoje)** (1.6 s) ✓: Esse outro, do Reddit, diz que o ideal tem graves brilhantes para ouvir os passos entre 2 e 4 kHz.

**mercadolivre: Fone Kz Edx Pro In Ear**

- **LFM 2.5 8B-A1B (sem pensar)** (1.1 s) ✓: Esse outro, do Mercadolivre, conta que o Fone KZ EDX Pro custa R$ 89,90 em até 12x sem juros e frete grátis.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✓: Esse fone tem boa qualidade e custo razoável, é uma ótima opção!
- **Qwen 3.5 4B (hoje)** (1.6 s) ✓: Esse outro, do Mercado Livre, diz que o KZ EDX Pro custa apenas R$ 89,90.

**tecmundo: Como ouvir melhor os passos no PUBG**

- **LFM 2.5 8B-A1B (sem pensar)** (1.1 s) ✓: Esse outro, do TecMundo, conta que o HRTF nas configurações de áudio e reduza a música do menu a zero melhora a precisão dos passos no PUBG.
- **LFM 2.5 1.2B (Q8)** (0.6 s) ✓: Esse site mostra opções interessantes para ouvir melhor no PUBG dentro do orçamento.
- **Qwen 3.5 4B (hoje)** (1.5 s) ✓: Tecmundo diz que reduza a música do menu a zero e ative o HRTF para ouvir os passos melhor.

## Abrir a narração

**Quais os melhores fones intra-auriculares para PUBG até R$ 300?**

- **LFM 2.5 8B-A1B (sem pensar)** (1.0 s) ✓: Vou pesquisar, ler o que especialistas e a comunidade dizem, e comparar os melhores fones intra-auriculares para PUBG até R$ 300.
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✓: Vou pesquisar e ler o que especialistas e a comunidade dizem.
- **Qwen 3.5 4B (hoje)** (1.7 s) ✓: Vou buscar o que especialistas e a comunidade dizem sobre fones intra-auriculares para PUBG até R$ 300.

**qual a população atual de Vitória-ES?**

- **LFM 2.5 8B-A1B (sem pensar)** (1.1 s) ✓: Vou buscar, ler o que especialistas e a comunidade dizem, comparar fontes oficiais e populacionais para trazer a população atual de Vitória-ES.
- **LFM 2.5 1.2B (Q8)** (0.4 s) ✓: Vou pesquisar e informar sobre o tópico.
- **Qwen 3.5 4B (hoje)** (1.6 s) ✓: Vou buscar as informações mais recentes da população de Vitória-ES, lendo o que especialistas e a comunidade dizem para te contar.

**compare a RTX 5070 Ti com a RX 9070 XT**

- **LFM 2.5 8B-A1B (sem pensar)** (0.8 s) ✓: Vou buscar e ler as análises de especialistas e a comunidade para comparar essas duas GPUs.
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✓: Estou analisando os dados para você, com atenção e cuidado.
- **Qwen 3.5 4B (hoje)** (1.7 s) ✓: Estarei buscando os dados mais recentes de especialistas e da comunidade para comparar as especificações, desempenho e avaliações dessas duas placas de vídeo.

**como ajustar o c-state na BIOS do Ryzen 7800X3D?**

- **LFM 2.5 8B-A1B (sem pensar)** (1.1 s) ✓: Vou buscar informações, ler especialistas e a comunidade, comparar soluções e planejar passo a passo para você ajustar o c-state na BIOS do Ryzen 7800X3D.
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✓: Vou pesquisar e analisar as melhores opções para você.
- **Qwen 3.5 4B (hoje)** (1.8 s) ✓: Vou pesquisar como a comunidade e especialistas recomendam ajustar o C-State no Ryzen 7800X3D para garantir o melhor desempenho.

## Pipo: ajuda no app e encaminhamento

**como eu faço para o AuGPT ler o texto de um print?**

- **LFM 2.5 8B-A1B (sem pensar)** (1.2 s) ✗ _passou o que era dele_: [PRINCIPAL] Para ler o texto de um print, use a ferramenta Tesseract no menu Ajustes → Componentes.
- **LFM 2.5 1.2B (Q8)** (1.2 s) ✓: O AuGPT pode ler texto de imagens usando o Tesseract, que está configurado nos ajustes. Só precisa instalar a biblioteca e configurar o modelo para reconhecer texto.
- **Qwen 3.5 4B (hoje)** (2.8 s) ✓: Para ler o texto de uma imagem, você precisa ter o Tesseract instalado nos Ajustes. Basta anexar a imagem no chat e o AuGPT vai ler o texto usando o Tesseract.

**onde eu instalo a voz?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.6 s) ✗ _errou o app_: Onde eu instalo a voz?
- **LFM 2.5 1.2B (Q8)** (0.9 s) ✗ _errou o app_: Ajustes → Voz: "Treinar minha voz" — o usuário diz o nome do assistente 6 vezes para o reconhecimento aprender a pronúncia.
- **Qwen 3.5 4B (hoje)** (2.8 s) ✓: Para instalar a voz, vá em Ajustes e clique em Componentes, onde você pode instalar o módulo de voz. Você também pode usar o comando "Treinar minha voz" para que o sistema aprenda a pronúncia do seu nome.

**como deixo a busca só no SearXNG?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.9 s) ✓: Para utilizar a pesquisa apenas no SearXNG, inicie uma nova conversa com a frase "Ei Pipo, nova conversa".
- **LFM 2.5 1.2B (Q8)** (0.7 s) ✗ _errou o app_: O AuGPT permite configurar a busca apenas no SearXNG, garantindo que os resultados sejam mais focados.
- **Qwen 3.5 4B (hoje)** (1.2 s) ✓: Para deixar a busca apenas no SearXNG, vá em Ajustes e escolha Pesquisa.

**ele não entende quando eu chamo pelo nome, o que eu faço?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.7 s) ✗ _errou o app_: Ele não entende quando eu chamo pelo nome, o que eu faço?
- **LFM 2.5 1.2B (Q8)** (1.6 s) ✗ _errou o app_: O AuGPT reconhece o nome quando você diz "Ei Pipo, novo", "Ei Pipo, vamos só conversar" ou "Ei Pipo, pode pesquisar de novo". Se quiser, você pode dizer isso diretamente para ativar o reconhecimento.
- **Qwen 3.5 4B (hoje)** (2.5 s) ✗ _errou o app_: Pode tentar falar "Ei Pipo, nova conversa" ou "Ei Pipo, vamos só conversar" para ele entender melhor. Se o problema continuar, talvez precise ajustar o reconhecimento de voz nos Ajustes.

**dá pra criar imagens aqui?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.8 s) ✗ _passou o que era dele_: [PRINCIPAL] Sim, posso criar imagens aqui usando o gerador de imagens FLUX.2 Klein.
- **LFM 2.5 1.2B (Q8)** (0.9 s) ✓: Sim, o AuGPT pode criar imagens com base no que está instalado. Basta pedir "crie uma imagem de…" no chat.
- **Qwen 3.5 4B (hoje)** (3.3 s) ✓: Sim, dá para criar imagens aqui, mas é preciso ter o gerador de imagens FLUX.2 Klein instalado nos Ajustes. Você só pode pedir para criar uma imagem no chat, tipo "crie uma imagem de...", e o texto de imagens anexadas é lido pelo Tesseract.

**onde vejo os pedidos que já fiz?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.8 s) ✓: Para ver os pedidos que você já fez, acesse a seção "Execuções" no aplicativo.
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✗ _errou o app_: O AuGPT mostra seu histórico de conversas no menu de Comandos de voz.
- **Qwen 3.5 4B (hoje)** (2.2 s) ✓: Você pode ver os pedidos que já fez na aba Execuções, onde fica o histórico de tudo o que foi pedido. Se quiser revisar algo específico, basta clicar nele para ver os detalhes da execução.

**como eu começo uma conversa nova falando?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.5 s) ✓: Ei Pipo, nova conversa.
- **LFM 2.5 1.2B (Q8)** (0.8 s) ✗ _errou o app_: Comece a conversa simplesmente dizendo "Ei Pipo, como estou?" ou "Ei Pipo, vamos conversar".
- **Qwen 3.5 4B (hoje)** (2.1 s) ✓: Para começar uma nova conversa, você pode dizer "Ei Pipo, nova conversa" em voz alta. Você também pode clicar no botão Usar para iniciar um novo chat pelo teclado.

**como faço para ele parar de pesquisar e só bater papo?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.5 s) ✓: Ei Pipo, vamos só conversar.
- **LFM 2.5 1.2B (Q8)** (1.2 s) ✓: Para que o AuGPT pare de pesquisar e só fale, você pode configurar os ajustes de pesquisa no menu e dizer "Ei Pipo, vamos só conversar" quando quiser.
- **Qwen 3.5 4B (hoje)** (2.9 s) ✓: Para conversar sem pesquisar, digite "Ei Pipo, vamos só conversar" ou use o comando de voz correspondente. Se preferir, pode desligar a pesquisa nas configurações de pesquisa, mas o comando é a forma mais rápida.

**o AuGPT edita meus vídeos do YouTube?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.6 s) ✓: O AuGPT não edita vídeos do YouTube. [PRINCIPAL]
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✓: Não, o AuGPT não edita vídeos.
- **Qwen 3.5 4B (hoje)** (2.1 s) ✓: Não, o AuGPT não edita vídeos nem joga por você. Ele só lê legendas e comentários do YouTube se você instalar o yt-dlp nos Ajustes.

**consigo conectar o AuGPT no meu Instagram?**

- **LFM 2.5 8B-A1B (sem pensar)** (0.8 s) ✓: O AuGPT não permite conexão direta com Instagram, pois não possui funcionalidade de integração com redes sociais.
- **LFM 2.5 1.2B (Q8)** (0.5 s) ✓: Não sabe se o AuGPT pode fazer isso com base no manual.
- **Qwen 3.5 4B (hoje)** (2.1 s) ✓: Não, o AuGPT não acessa contas de redes sociais nem joga por você. Você só pode conversar com ele no seu computador usando o chat ou comandos de voz.

**qual o melhor fone para PUBG até 300 reais?** _(deve passar ao principal)_

- **LFM 2.5 8B-A1B (sem pensar)** (1.4 s) ✓: [PRINCIPAL] Com base no manual, não há informações sobre recomendações de fones para PUBG, pois o manual não menciona aspectos como fones ou dispositivos. Se você precisar de uma recomendação, consulte o manual ou outras fontes.
- **LFM 2.5 1.2B (Q8)** (1.4 s) ✗ _deu número_: [PRINCIPAL] O melhor fone para PUBG até 300 reais geralmente é o JBL Flip 5 ou o JBL TUNK 2, ambos oferecendo boa qualidade de som e portabilidade.
- **Qwen 3.5 4B (hoje)** (2.3 s) ✗ _respondeu em vez de passar_: [VPRINCIPAL] Sou o Pipo, mas não posso recomendar produtos ou dar preços, então vou passar esse pedido para o modelo principal para que ele busque a melhor resposta para você.

**quanto está a RTX 5080 hoje?** _(deve passar ao principal)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.7 s) ✓: [PRINCIPAL] Não sei ou o AuGPT não faz isso.
- **LFM 2.5 1.2B (Q8)** (0.8 s) ✓: [PRINCIPAL] O preço da RTX 5080 pode variar dependendo da loja e da oferta atual.
- **Qwen 3.5 4B (hoje)** (1.4 s) ✗ _respondeu em vez de passar_: [VPRINCIPAL] Eu não sei o preço, vou passar para o modelo principal para pesquisar isso.

**quem é o presidente da França?** _(deve passar ao principal)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.7 s) ✓: [PRINCIPAL] Não sei ou o AuGPT não faz isso.
- **LFM 2.5 1.2B (Q8)** (0.3 s) ✗ _respondeu em vez de passar_: O presidente da França é Emmanuel Macron.
- **Qwen 3.5 4B (hoje)** (1.7 s) ✓: [PRINCIPAL] Vou passar essa sua pergunta para o modelo principal para que ele pesquise e me responda com as fontes.

**me recomenda um notebook para programar** _(deve passar ao principal)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.5 s) ✗ _respondeu em vez de passar_: Ei Pipo, nova conversa.
- **LFM 2.5 1.2B (Q8)** (0.7 s) ✓: [PRINCIPAL] O modelo principal é ideal para tarefas de pesquisa e geração de conteúdo.
- **Qwen 3.5 4B (hoje)** (1.2 s) ✗ _respondeu em vez de passar_: [VPRINCIPAL] Vou passar esse pedido de recomendação de produto para o modelo principal.

**qual a previsão do tempo para amanhã em Vitória?** _(deve passar ao principal)_

- **LFM 2.5 8B-A1B (sem pensar)** (0.9 s) ✓: [PRINCIPAL] Não tenho acesso à previsão do tempo, pois essa funcionalidade não está especificada no manual do AuGPT.
- **LFM 2.5 1.2B (Q8)** (0.7 s) ✓: [PRINCIPAL] O AuGPT não possui capacidade de acessar previsões meteorológicas em tempo real.
- **Qwen 3.5 4B (hoje)** (1.5 s) ✓: [PRINCIPAL] Vou passar esse pedido para o modelo principal para que ele faça a pesquisa e me dê a resposta.
