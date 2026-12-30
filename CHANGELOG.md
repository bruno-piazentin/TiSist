# Histórico de versões do SisTI

Cada versão tem um número **X.Y.Z**:
- **Z** sobe em correções (1.1.0 → 1.1.1);
- **Y** sobe em funções novas (1.1.1 → 1.2.0);
- **X** só sobe em mudanças grandes.

A versão instalada aparece no menu do usuário (canto superior direito) e no comando `sisti versao`.
Como publicar uma versão: veja "Publicar uma versão" em [docs/IMPLANTACAO.md](docs/IMPLANTACAO.md).

## 1.26.0 (30/12/2026)

- **Resumo de despesas para apresentação.** Em **Relatórios → Despesas por período**, o botão **Imprimir resumo**
  gera uma página só com os totais do período: total geral, manutenção lançada, manutenção aprovada (orçado) e
  compra de equipamentos, e as tabelas **Por tipo** e **Por loja**, com valor, percentual do total e uma barra
  para comparar. Não traz a lista de despesas nem os equipamentos. Respeita o período e os filtros da tela, que
  aparecem no cabeçalho. Dá para imprimir ou salvar em PDF.
- Sem mudança no banco de dados.

## 1.25.0 (29/12/2026)

- **Imprimir chamado.** O botão **Imprimir** no chamado aberto, de equipamento ou de serviço, gera a ficha do chamado
  para imprimir ou salvar em PDF, sem sair da tela: identificação (loja, equipamento ou categoria, solicitante,
  atendente), datas, relato e diagnóstico ou o que foi feito, tempo de conclusão e tempo gasto, orçamentos,
  movimentações, custos, transferências de atendente e lista de anexos. No fim, linhas para a assinatura do
  atendente e do responsável pela loja. Num serviço ainda aberto, "O que foi feito" sai com linhas em branco
  para preencher à mão.
- Sem mudança no banco de dados.

## 1.24.0 (29/12/2026)

- **Tempo de conclusão dos serviços.** Nova aba **Serviços** na Visão geral: quantos serviços foram encerrados,
  tempo de conclusão (mediana e média, da abertura ao encerramento), tempo gasto médio e total, e serviços em
  aberto, por categoria, por loja e por mês. Serviços registrados já executados entram na contagem, mas não na
  média de conclusão, porque não têm duração. Clicar numa categoria abre a lista dos chamados dela.
- **Campo "Tempo gasto"** no serviço registrado já executado, no encerramento e na edição de serviço encerrado.
  Aceita "30 min", "1h15", "1:15", "1,5h" (até 10 dias) e mostra como entendeu. É opcional.
  O detalhe do serviço mostra o tempo de conclusão e o tempo gasto.
- **Transferir atendente.** Nos chamados de equipamento e de serviço em aberto, a equipe de TI (técnico,
  coordenador e gestor de TI) pode transferir o chamado para outro atendente, ou atribuir quando ainda não tem.
  Só aparecem pessoas da equipe de TI, ativas e com acesso à loja do chamado. O motivo é opcional, e cada
  transferência fica no histórico do chamado, abaixo do atendente.
- Lista de chamados: coluna **Atendente** e filtro **Comigo / Sem atendente**; com "Só de serviço", filtro por
  categoria.
- Banco de dados: script `db/33_tempo_servico.sql` (coluna do tempo gasto), aplicado pelo `sisti atualizar`.

## 1.23.0 (29/12/2026)

- **Solução sugerida pela imagem.** Ao anexar uma imagem (print, foto) na abertura do chamado de serviço, o SisTI
  procura chamados encerrados com a mesma imagem, ou muito parecida, e mostra a solução usada:
  *"Esta imagem já apareceu em outro chamado"*, com o número, a loja, a data, o quanto a imagem é parecida e o que
  foi feito.
  - **Usar esta solução** (equipe de TI) preenche "O que foi feito" e a categoria, para conferir e registrar;
  - no **chamado de serviço aberto**, a mesma sugestão aparece para quem vai atender, a partir das imagens
    anexadas; **Usar esta solução** abre o encerramento já preenchido;
  - reconhece o mesmo print mesmo reduzido ou salvo em outro formato (PNG/JPEG); não reconhece o mesmo problema
    em fotos diferentes (outro ângulo, outra tela);
  - mostra até 5 chamados, os mais parecidos primeiro, só de lojas que o usuário enxerga; chamados excluídos não
    entram. A busca não envia a imagem, só a impressão digital dela.
- A impressão digital da imagem passou a ter 256 bits (a de 64 bits da 1.22.0 não distinguia bem prints de tela).
- Banco de dados: script `db/32_impressao_imagem.sql` (roda no `sisti atualizar`).

## 1.22.0 (29/12/2026)

- **Anexos no chamado de serviço**: na abertura, **Anexar arquivos** (e **Tirar foto** no celular) para registrar o
  problema com prints, fotos e documentos. Aceita imagens (JPEG, PNG, WebP), PDF, Word, Excel, PowerPoint,
  LibreOffice e texto (TXT, CSV, LOG), até 10 MB cada e 20 por chamado.
  - os arquivos são enviados logo depois que o chamado é criado; se algum falhar, a tela avisa qual;
  - no detalhe do chamado, o card **Anexos** mostra as imagens em miniatura e os documentos; clique para abrir
    (imagem e PDF) ou baixar (demais). Dá para anexar mais arquivos e excluir (quem enviou, coordenador ou gestor);
  - as imagens são reduzidas no aparelho (até 1600 px), como as fotos do PDV;
  - o tipo do arquivo é conferido pelo conteúdo, não só pelo nome (executáveis e arquivos disfarçados são recusados);
  - o anexo só é visto por quem enxerga o chamado (mesma regra de acesso por loja);
  - os arquivos ficam no banco e entram no backup diário.
- **Editar chamado de serviço**: loja, categoria, prioridade, o que foi pedido e, se encerrado, o que foi feito.
  No serviço registrado já executado, a data e hora também. A equipe de TI edita sempre; quem abriu, enquanto o
  chamado estiver aberto. Cada alteração fica no histórico (antes e depois).
- **Excluir chamado de serviço** (gestor de TI, coordenador e administrador), com motivo. O chamado não é apagado:
  fica Cancelado, sai da lista e das contagens e pode ser consultado no filtro **Excluídos**, com quem excluiu,
  quando e por quê. Chamado com custo lançado precisa do estorno antes; o de equipamento continua sendo cancelado.
- Cada imagem anexada guarda uma **impressão digital visual**, base para, numa próxima versão, reconhecer
  a mesma imagem (ex.: a mesma tela de erro) em chamados anteriores e sugerir a solução.
- Banco de dados: script `db/31_anexo_chamado.sql` (anexos e exclusão; roda no `sisti atualizar`).

## 1.21.0 (28/12/2026)

- **Abrir chamado pela tela Chamados**: botão **Abrir chamado**, com a escolha entre
  - **Serviço**: configuração de impressora, ajuste de relatório, criação de usuário, importação de vendas e
    outros serviços, sem equipamento. Informa loja, categoria, prioridade e o que foi pedido;
  - **Equipamento**: procura o equipamento (descrição, série, patrimônio ou modelo) e abre o chamado como na
    tela do equipamento.
- **Serviço já executado**: a equipe de TI pode registrar o serviço já feito, com o que foi feito e a data e
  hora; o chamado entra encerrado. **Registrar e abrir outro** mantém loja, categoria e data para lançar vários.
- Chamado de serviço aberto é encerrado com **o que foi feito**; não tem orçamento nem movimentação.
  Cancelar o registro de um serviço lançado já executado (ex.: loja errada) deixa o chamado Cancelado.
- Lista de chamados: filtro **Só de equipamento / Só de serviço**; a pesquisa procura também na categoria e no
  que foi feito.
- **Categorias de serviço** em Cadastros base (já vêm: Configuração de impressora, Ajuste de relatório,
  Criação de usuário, Importação de vendas, Instalação de programa, Suporte ao usuário, Outros).
- **Visão geral: cards clicáveis.** Custo leva a Custos; Em manutenção e Reincidência abrem a aba
  correspondente; Em trânsito leva aos equipamentos em trânsito; Chamados abertos e MTTR levam à lista de
  chamados já filtrada (com a loja escolhida no painel).
- Banco de dados: scripts `db/29_tipo_servico.sql` e `db/30_chamado_servico.sql` (rodam no `sisti atualizar`).
  Os indicadores de manutenção (MTTR, reincidência, SLA, orçamento sem resposta) não contam chamados de serviço.

## 1.20.0 (23/12/2026)

- **Cópia do backup numa pasta do seu computador**, em **Parâmetros → Backup → Cópia neste computador**
  (Google Chrome ou Microsoft Edge no computador; administrador e grupo **Backup**):
  - escolha a pasta (ex.: `C:\BackupSisTI`), o nome do computador e quantos backups manter na pasta;
  - ao entrar no SisTI, se o backup mais recente do servidor não estiver na pasta, aparece o aviso
    **Backup local pendente** com **Copiar agora**. Fechado o aviso, o ícone fica destacado na barra do topo
    (ao lado do sino da agenda) até a cópia ser feita;
  - o arquivo é conferido pelo sha256 enquanto baixa; os backups mais antigos que o limite saem da pasta;
  - cada download e cada cópia ficam registrados (usuário, arquivo e computador) e aparecem em
    **Cópias locais registradas**.
- Quem grava é o navegador, então a cópia só acontece com o SisTI aberto nesse computador. O backup automático
  do servidor continua igual. Passo a passo: guia de recuperação do banco, seção 2.4.
- Servidor: a pasta dos backups passa a ser montada **só para leitura** no serviço da aplicação. O
  `sisti atualizar` já faz isso. Sem mudança no banco de dados.

## 1.19.1 (23/12/2026)

- **Comando `sisti senha-admin` no servidor**, para quando ninguém lembra a senha do administrador:
  - gera uma senha nova (14 letras e números), mostra uma única vez na tela e não guarda em lugar nenhum;
  - desbloqueia o login (senhas erradas) e reativa o usuário se estiver inativo;
  - pede para digitar SIM antes de alterar e fica no histórico do usuário (`SENHA_REDEFINIDA`);
  - com mais de um administrador, informe qual: `sisti senha-admin LOGIN`. Só aceita usuários com perfil Administrador.
- Sem mudança no banco de dados.

## 1.19.0 (23/12/2026)

- **Backup na tela Parâmetros** (nova seção **Backup**). Quem altera é o administrador e quem tiver o novo grupo
  **Backup** marcado no cadastro de usuário:
  - **Fazer backup agora:** o serviço de backup do servidor faz o backup em segundos, com a mesma conferência do
    diário, e o resultado aparece na tela.
  - **Segunda cópia (redundância):** escolha uma pasta de outro disco ou compartilhamento (NAS, outro servidor de
    arquivos, HD externo) montado em `/mnt` no servidor. **Todo backup** passa a ser gravado nas duas pastas: o
    diário, o mensal, o da tela, o `sisti backup` e o de antes de atualizar. Cada cópia é conferida pelo `.sha256`.
    Se a segunda pasta ficar fora do ar, os backups que faltarem nela são copiados no backup seguinte.
  - **Proteção:** pasta no mesmo disco do backup principal, ou que deixou de ser um disco montado (NAS caído), é
    recusada em vez de receber a cópia no lugar errado. A tela mostra "Só na pasta principal" e o motivo.
  - A tela mostra se o serviço de backup está no ar, o espaço livre das pastas e os últimos backups (quando, quem
    pediu, arquivo, tamanho e se a segunda cópia foi conferida).
- O comando `sisti backup` passa a usar a mesma rotina do serviço: também faz a segunda cópia e aparece na tela.
- `sisti atualizar` recria o serviço de backup no fim, para ele usar sempre o script da versão instalada.
- **Instalação:** variável nova `BACKUP_DESTINOS` (padrão `/mnt`), a pasta do servidor onde ficam os destinos da
  segunda cópia. Passo a passo em [docs/RECUPERAR-BANCO.md](docs/RECUPERAR-BANCO.md), seção 2.3.
- **Banco de dados:** script `db/28_backup_tela.sql` (roda sozinho no `sisti atualizar`).

## 1.18.0 (22/12/2026)

- **Importar NF-e** (Equipamentos → **Importar NF-e**), para Gestor de TI, Coordenador e Administrador: escolha o
  **PDF da nota (DANFE)** ou o **XML da NF-e** e o sistema cadastra os equipamentos comprados.
  - **Loja pelo CNPJ do destinatário.** Se nenhuma loja tiver o CNPJ, a tela pede para escolher.
  - **Fornecedor pelo CNPJ do emitente.** Se ainda não existir, é cadastrado com a razão social da nota (tipo Peças,
    não homologado); pelo XML, também com o endereço.
  - **Fabricante, marca e modelo:** a nota não informa o fabricante, então a prévia pede marca e fabricante
    (escolha um cadastrado ou digite um novo, que é cadastrado). Há um botão para usar o emitente como fabricante.
    O modelo novo guarda o código do produto na nota: na próxima nota do mesmo fornecedor, o modelo é reconhecido.
  - **Um equipamento por unidade comprada**, com número de série e patrimônio opcionais (sem série, código interno).
  - **Custo:** o valor de compra de cada unidade (valor do item mais a parte de frete, seguro, IPI e outras despesas,
    menos desconto) vai para o equipamento, com data de compra, nota fiscal e fornecedor. Ele aparece no relatório de
    **Despesas por período** como compra de equipamentos, na loja da nota. Não é lançado como custo de manutenção.
  - A garantia começa na emissão da nota e usa a garantia do modelo.
  - Antes de gravar, a **prévia** mostra tudo para conferir e corrigir: grupo, departamento e cor já vêm sugeridos
    pela descrição do produto, e dá para deixar de importar um item (ex.: frete ou acessório).
  - **A mesma nota não entra duas vezes** (pela chave de acesso). Tudo fica num **registro só**: cancelar o registro
    cancela os cadastros dos equipamentos e libera a nota para importar de novo. Fornecedor, fabricante, marca e
    modelo cadastrados na importação continuam.
  - No PDF, os dados são lidos do layout do DANFE e conferidos pelo dígito verificador da chave. Se algum campo não
    for encontrado, a tela avisa. O XML traz os dados exatos.
- **Correção:** equipamento com cadastro cancelado não aparece mais como compra no relatório de despesas.
- **Banco de dados:** script `db/27_importacao_nfe.sql` (roda sozinho no `sisti atualizar`): guarda a chave da NF-e
  no equipamento.

## 1.17.0 (22/12/2026)

- **Cancelar registro de cadastro de equipamento e de entrada da nota** (etapa 3 do cancelamento por registro),
  só **Gestor de TI** e **Coordenador**:
  - **Cadastro de equipamento:** o equipamento não pode ser excluído (o histórico aponta para ele), então fica com
    o novo status **Cadastro cancelado**. Ele sai das listas, dos painéis e das contagens, não aceita chamado, custo,
    movimentação, baixa nem edição, e a **série e o patrimônio ficam livres** para o cadastro correto. Para ver os
    cadastros cancelados, filtre a lista de equipamentos por esse status.
  - **Entrada da nota e outras alterações de cadastro:** os campos alterados (nota fiscal, data e valor de compra,
    fornecedor da compra, garantia, série, patrimônio, departamento etc.) voltam a como estavam.
  - Se o mesmo campo foi alterado de novo depois, a alteração mais nova precisa ser cancelada antes. Movimentações
    posteriores não impedem cancelar uma alteração de cadastro.
  - Se o equipamento cadastrado por engano for a reserva de outro, tire o vínculo antes.
- **Toda alteração de cadastro entra no histórico** e ganha número de registro. Antes, só departamento,
  responsável, ponto de instalação, série e patrimônio apareciam; agora também a nota fiscal, os valores, a garantia
  e os demais campos, com nomes legíveis (ex.: "Nota fiscal: NF 1001 → NF 1002").
- O número de registro aparece também na mensagem ao cadastrar e ao editar equipamento.
- Alterações de cadastro feitas antes desta versão não guardaram como estavam antes e não podem ser canceladas por
  registro. Encerramento de chamado continua sem cancelamento por registro.
- **Banco de dados:** scripts `db/25_status_cadastro_cancelado.sql` e `db/26_cancelar_cadastro.sql` (rodam sozinhos
  no `sisti atualizar`).

## 1.16.0 (22/12/2026)

- **Cancelar registro de orçamento e de baixa** (etapa 2 do cancelamento por registro), só **Gestor de TI** e
  **Coordenador**:
  - **Orçamento registrado:** fica com a situação **Cancelado** (os itens continuam guardados). Se era o único
    orçamento do chamado, o chamado volta para Aberto.
  - **Nova versão de orçamento:** a versão nova fica Cancelada e a anterior volta a valer.
  - **Aprovação de orçamento:** o orçamento e as cotações reprovadas junto voltam para Recebido, o equipamento
    volta de Em manutenção para Aguardando orçamento e o chamado volta para Em orçamento.
  - **Reprovação de orçamento:** o orçamento volta para Recebido.
  - **Pedido de baixa ou descarte:** o pedido fica Cancelado e sai da lista de aprovações.
  - **Baixa ou descarte rejeitados ou aprovados:** a decisão é desfeita e o pedido volta para aprovação. Na
    aprovação, o equipamento volta ao status e ao local de antes. **Quem aprovou não cancela a aprovação:** outro
    gestor de TI ou coordenador precisa confirmar.
- **Ordem do cancelamento:** se uma ação posterior, de outro registro, mexeu no mesmo equipamento, ela precisa ser
  cancelada antes (do registro mais novo para o mais antigo). A tela mostra os números desses registros.
  Cancelamentos, estornos e edições de cadastro ou diagnóstico não contam.
- O número de registro aparece também na mensagem ao registrar ou alterar orçamento, aprovar ou reprovar orçamento,
  pedir baixa e aprovar ou rejeitar baixa.
- O histórico do equipamento mostra o que foi desfeito: "Orçamento cancelado", "Decisão do orçamento desfeita",
  "Situação do chamado restaurada", "Pedido de baixa ou descarte cancelado" e "Baixa ou descarte voltou para aprovação".
- Decisões de orçamento ou baixa feitas na versão 1.15.0 não guardaram como estavam antes e não podem ser
  canceladas por registro. Ainda não são desfeitos por registro: cadastro de equipamento e entrada da nota
  (etapa 3) e encerramento de chamado.
- **Banco de dados:** script `db/24_cancelar_orcamento_baixa.sql` (roda sozinho no `sisti atualizar`). Ele guarda,
  a cada alteração de orçamento, baixa e chamado, como a linha estava antes.

## 1.15.0 (22/12/2026)

- **Número de registro em cada operação** (etapa 1 do cancelamento por registro):
  - Toda ação que grava algo ligado a um equipamento recebe um número de registro, por exemplo `2026-000123`.
    Tudo o que a ação gravou leva o mesmo número: movimentações, chamado, custos, orçamento, baixa, cadastro de
    equipamento e os itens do histórico.
  - O número aparece na mensagem de confirmação (abrir chamado, movimentar, lançar custo, cancelar movimentação),
    na janela do chamado aberto e em cada item do histórico do equipamento, com link para o registro.
  - Registros feitos antes desta versão ficam sem número.
- **Nova tela Registros** (menu Operação):
  - lista os últimos registros;
  - consulta pelo número (aceita `2026-000123` ou só `123`) e mostra tudo o que o registro fez.
- **Cancelar registro** (só **Gestor de TI** e **Coordenador**):
  - Desfaz de uma vez tudo o que o registro fez: as movimentações voltam (da mais nova para a mais antiga), os
    custos são estornados e o chamado aberto por ele é cancelado.
  - Antes de confirmar, a tela mostra o que vai acontecer ou por que não dá para cancelar. Exemplo: o
    equipamento teve uma movimentação depois, de outro registro; nesse caso, cancele primeiro o registro mais novo.
  - O cancelamento ganha o seu próprio número de registro e não pode ser cancelado. Um registro só é cancelado
    uma vez.
  - Nesta etapa ainda não são desfeitos por registro: orçamento, baixa e descarte, cadastro de equipamento,
    encerramento de chamado e cancelamento de movimentação. A tela avisa quando o registro tem uma dessas ações.
- O histórico do equipamento passa a mostrar a solicitação de baixa ou descarte e a rejeição.
- Banco: script `db/23_registro.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.14.0 (22/12/2026)

- **Cancelar movimentação**: desfaz uma movimentação feita por engano, como um equipamento recebido como Ativo
  quando ainda estava em Trânsito.
  - O botão **Cancelar movimentação** aparece no histórico do equipamento, na última movimentação.
  - Antes de confirmar, a janela mostra como o equipamento vai ficar (status, local e loja). O motivo é obrigatório.
  - O equipamento volta ao status, ao local e à loja de antes. Se a movimentação era de um chamado, as datas que
    ela gravou no chamado são desfeitas.
  - Só a última movimentação do equipamento pode ser cancelada. Para voltar mais, cancele uma de cada vez, da
    mais nova para a mais antiga.
  - Não cancela movimentação de chamado já encerrado ou cancelado, nem baixa e descarte.
  - A movimentação original continua no histórico, riscada e marcada como **cancelada**, e o cancelamento aparece
    como um novo item, com quem cancelou e o motivo.
  - Só **Gestor de TI** e **Coordenador** cancelam.
  - Depois do cancelamento, o recebimento do equipamento usa o destino certo do envio.
- As movimentações passam a guardar o local do equipamento antes de cada mudança. Nas antigas, o local é deduzido
  pelo histórico.
- Banco: script `db/22_cancelar_movimentacao.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.13.0 (22/12/2026)

- **Backup mais seguro**:
  - cada backup é lido por inteiro depois de gravado; arquivo cortado ou ilegível é descartado e o erro aparece
    em `sisti logs backup`;
  - cada backup ganha um `.sha256`, para conferir a cópia antes de restaurar em outro lugar;
  - além dos diários (30 dias), o primeiro backup de cada mês é guardado em `mensal/` por 12 meses
    (`BACKUP_MESES`);
  - `ULTIMO-BACKUP.txt` na pasta dos backups diz quando foi o último backup bom.
- **Novo comando `sisti testar-backup [ARQUIVO]`**: restaura o backup num banco temporário, mostra quantos
  equipamentos, chamados, usuários e lojas vieram e apaga o banco temporário. Não mexe no banco em uso.
- **`sisti backups`** mostra a pasta, o último backup bom e os backups diários e mensais.
- **`sisti restaurar`**:
  - faz um backup do estado atual antes de restaurar;
  - aceita os backups mensais (`mensal/sisti-AAAAMM.dump`);
  - aplica os scripts de banco que faltarem, quando o backup é de uma versão anterior.
- **Novo guia [docs/RECUPERAR-BANCO.md](docs/RECUPERAR-BANCO.md)**: onde salvar os backups (NAS ou compartilhamento
  de rede), como conferir e como recuperar o banco no mesmo servidor, num servidor novo ou num PostgreSQL novo
  sem Docker (Linux ou Windows).
- **Novo script `deploy/recuperacao/criar-perfis.sql`**: cria os usuários de banco do SisTI num PostgreSQL novo,
  antes de restaurar.
- Sem mudança no banco de dados.

## 1.12.0 (21/12/2026)

- **Movimentar equipamento em Aguardando orçamento**: além de "Trânsito – Envio para diagnóstico em bancada",
  há duas novas opções de envio:
  - **Trânsito – Envio para terceiros – manutenção**;
  - **Trânsito – Envio ao fornecedor – garantia**.
- Nas duas, o destinatário mostra só fornecedores e a nota de remessa ou romaneio continua obrigatória.
- O tipo de envio fica gravado no motivo da movimentação e aparece no histórico do equipamento.
- O chamado aberto passa a ser **Manutenção externa** com esse fornecedor. No envio por garantia, o chamado
  também fica marcado como **garantia**.
- Se a garantia do cadastro do equipamento estiver vencida ou não informada, a tela avisa para conferir antes de enviar.
- Sem mudança no banco de dados.

## 1.11.0 (17/12/2026)

- **Abrir chamado → Movimentação**: além de "Manter no local" e "Enviar em trânsito ao destinatário", agora há:
  - **Laboratório TI**: o chamado fica registrado como atendido no Laboratório de TI. O local e o status do
    equipamento não mudam.
  - **Manutenção externa (enviar ao fornecedor)**: envia o equipamento em trânsito para um fornecedor homologado
    (o destinatário mostra só fornecedores; exige nota de remessa ou romaneio). O fornecedor já fica no chamado.
  - O local de atendimento aparece no detalhe do chamado (campo **Atendimento**) e na lista de chamados
    (Laboratório TI / Manutenção externa).
- **Volta para a reserva depois do reparo**: em Movimentar, o novo status **Em reserva** passa a existir a partir de
  **Em manutenção** (com confirmação de recebimento e teste aprovado) e de **Aguardando orçamento** (com teste
  aprovado). Assim o equipamento de reserva consertado continua em reserva e o chamado pode ser encerrado.
- Banco: script `db/21_atendimento_reserva.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.10.0 (14/12/2026)

- **Pesquisa na agenda**: campo "Pesquisar na agenda" na tela Agenda. Digite, por exemplo, `troca de versão` e veja
  **todas as datas** em que isso foi registrado, da mais recente para a mais antiga.
  - Procura no título, na descrição, na loja, no responsável, no fornecedor e no nº do chamado.
  - Não diferencia acentos nem maiúsculas ("TROCA DE VERSAO" acha "troca de versão"). Cada palavra precisa aparecer
    na atividade; palavras curtas como "de" e "a" são ignoradas.
  - Busca em todo o período, todas as lojas, todos os responsáveis e todas as situações (inclusive canceladas).
  - O texto encontrado aparece destacado. Clicar na data leva ao dia no calendário; clicar na atividade abre os detalhes.
- Sem mudança no banco de dados.

## 1.9.1 (14/12/2026)

- **Correção do número de série** na tela Editar equipamento: o campo agora aparece e pode ser alterado por
  **Gestor de TI e Coordenador** (para os demais perfis fica visível, mas bloqueado).
  - Não aceita série vazia nem série já usada em outro equipamento do mesmo modelo; se a série existir em outro
    modelo, pede confirmação (como no cadastro).
  - Equipamento com código interno (`INT-…`) que recebe a série real deixa de ser marcado como "código interno".
  - A troca fica no histórico do equipamento com a série anterior, a nova e quem alterou.
- Sem mudança no banco de dados.

## 1.9.0 (12/12/2026)

- **Importar atividades para a agenda** a partir de um arquivo texto (ex.: `agenda.txt`): botão **Importar** na tela
  Agenda (técnico, coordenador e gestor de TI). Abre a janela do Windows para escolher o arquivo na pasta onde ele está.
  - Layout: uma linha com a **data** (dd/mm/aaaa); abaixo, cada atividade começa com o **horário e o título**
    (`08:00 as 17:00 visita a loja 007 - Sabará`) e as linhas seguintes viram a **descrição**.
  - Reconhece a loja por "loja 007 - Nome" (pelo número do código e pelo nome) e o tipo pelo título (visita, instalação,
    preventiva, coleta/entrega, reunião). Avisa quando a loja não é encontrada ou o nome não confere.
  - **Não inclui** atividade com a mesma data e o mesmo horário de um agendamento que já está na agenda
    (cancelados não contam), nem repetida no próprio arquivo. Importar o mesmo arquivo de novo não duplica nada.
  - Prévia antes de gravar: dá para corrigir título, loja, tipo, situação e descrição, ou desmarcar atividades.
    Datas passadas entram como **concluídas**; o responsável é quem importa.
  - Aceita arquivo salvo em UTF-8 ou no padrão antigo do Bloco de Notas (acentos preservados).
- Sem mudança no banco de dados.

## 1.8.1 (11/12/2026)

- Incluir/editar PDV: na escolha dos equipamentos (computador, monitor, impressora, periféricos), as opções passam a
  mostrar primeiro a **descrição** do equipamento, depois o modelo e o patrimônio (ou a série, quando não há patrimônio).
  Antes aparecia o modelo, parecido com o número de série.

## 1.8.0 (11/12/2026)

- **Alerta da agenda do dia**: sino na barra do topo, ao lado de "Conectado". O número vermelho mostra quantas tarefas
  ainda estão sem confirmação (as de hoje e as que ficaram pendentes nos últimos 30 dias).
  - Ao clicar, abre a **Agenda do dia**: primeiro os pendentes de dias anteriores, depois as tarefas de hoje.
  - Em cada tarefa: **Confirmar** (fica como concluída) ou **Não realizada** (sai da agenda). **Desfazer** volta para agendada.
  - Confirmam: técnico, coordenador e gestor de TI. Os demais perfis só consultam.
  - O alerta se atualiza a cada troca de tela e a cada 5 minutos. Cada confirmação fica registrada no histórico.
- **Imprimir a agenda do dia** (ou salvar em PDF): botão **Imprimir** no painel do dia da tela Agenda e na janela
  Agenda do dia do sino. A folha A4 traz para cada tarefa horário, título, tipo, situação, loja, responsável,
  fornecedor, chamado e descrição, com as colunas **Realizada? ( ) Sim ( ) Não** e **Visto**, e linhas de assinatura
  (responsável pela execução e conferido por). Na tela Agenda, os filtros de loja e responsável valem para a impressão.
- Sem mudança no banco de dados.

## 1.7.0 (11/12/2026)

- **Fotos do PDV** para documentar o estado geral e as conexões. No cartão do PDV, o ícone de câmera (depois da balança)
  mostra quantas fotos há; ao clicar, o detalhe abre direto na seção **Fotos do PDV**.
  - No celular: **Tirar foto** (câmera) ou **Galeria**; no computador: **Adicionar fotos** (até 10 por envio).
  - Cada envio tem categoria (**Estado geral**, **Conexões** ou **Outro**) e legenda opcional.
  - A foto é reduzida no próprio aparelho antes do envio (até 1600 px, JPEG): em geral 200 a 500 KB.
  - Abrir a foto em tamanho grande, passar para a anterior/próxima e **Baixar**.
  - Anexam fotos: técnico, coordenador, gestor de TI, gerente de loja e administrador. Excluem: quem enviou,
    coordenador, gestor de TI e administrador. Excluir só esconde a foto; envio e exclusão ficam no histórico.
  - Cada um vê só as fotos dos PDVs das lojas a que tem acesso. Até 60 fotos por PDV.
- As fotos ficam no banco de dados e entram no backup diário, sem configuração extra.
- Janelas sobrepostas: Esc e Tab passam a valer só para a janela de cima.
- Banco: script `db/20_pdv_fotos.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.6.0 (04/12/2026)

- **Relatório "Despesas por período"** (menu Operação): lista todas as despesas entre duas datas — manutenção lançada (peça, mão de obra, frete, deslocamento, outros), manutenção aprovada ainda sem custo lançado (valor orçado) e compra de equipamentos (data e valor de aquisição).
  - Filtros: loja, origem, tipo de despesa, fornecedor e departamento. Atalhos: este mês, mês anterior, este ano.
  - Ordenação por data ou por valor (crescente ou decrescente).
  - Totais por origem, por tipo e por loja; clique na linha abre o chamado ou o equipamento.
  - Relatório em PDF e CSV com os filtros e a ordem aplicados.

## 1.5.7 (04/12/2026)

- **Cadastro de lojas**: as mesmas máscaras de CNPJ e telefone e o preenchimento do endereço pelo CEP do cadastro de fornecedores.

## 1.5.6 (04/12/2026)

- **Cadastro de fornecedores**: máscara de CNPJ (00.000.000/0000-00) e de telefone ((00) 00000-0000 ou (00) 0000-0000) no telefone principal, da assistência e do vendedor.
- **Endereço pelo CEP**: ao completar o CEP, o sistema preenche logradouro, bairro, cidade e UF (consulta ViaCEP feita pelo servidor; o número fica com o usuário). Sem internet no servidor, avisa e o endereço é preenchido à mão.

## 1.5.5 (04/12/2026)

- **Gestor de TI lança custo** (e estorna) pelo botão "Lançar custo" no chamado e na tela Custos. Antes só o perfil Compras lançava. O dashboard soma os custos lançados (realizado), não o orçamento aprovado. Fechar competência continua só com Compras.
- **Dashboard mostra o custo de manutenção completo**: além dos custos lançados, entram os orçamentos aprovados que ainda não têm custo lançado (pelo valor orçado, no mês da aprovação). Quando o custo real é lançado no chamado, ele substitui o valor orçado, sem contar duas vezes. O card de custo mostra quanto do total ainda é orçado.
- Banco: script `db/19_custo_manutencao.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.5.4 (04/12/2026)

- **Editar orçamento**: botão "Editar" nos orçamentos do chamado (Recebido, Em análise ou Aprovado sem custo lançado). Gera uma nova versão; a anterior fica guardada como substituída. Fornecedor não muda. Orçamento já aprovado volta para aprovação.
- **Gestor de TI aprova orçamento que ele mesmo registrou.** Para os demais perfis continua valendo a segregação de funções (quem registra não aprova). A alçada continua valendo para todos.
- Banco: script `db/18_gestor_aprova_proprio.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.5.3 (04/12/2026)

- **Categoria da falha na abertura do chamado**: a lista não fica mais só com "Outros". Se o grupo do equipamento não tem categorias próprias, aparecem todas as categorias ativas; categorias inativas deixam de aparecer.
- **Novas categorias** para Informática (Não liga, Lentidão/travamento, Monitor/vídeo, Teclado/mouse, Disco/SSD, Sistema operacional, Sem rede/internet) e Vídeo e segurança (Câmera sem imagem, Falha de gravação, HD do gravador, Cabo/conector/fonte, Acesso remoto).
- Banco: script `db/17_categorias_inf_vid.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.5.2 (26/11/2026)

- **Cor do equipamento deixa de ser obrigatória** no cadastro e na edição. Sem cor, a ficha mostra "—".
- Banco: script `db/16_cor_opcional.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.5.1 (25/11/2026)

- **Ícone do SisTI para atalho no Windows** (`sisti.ico`, com versão própria para tamanhos pequenos) e script
  `deploy/windows/criar-atalho.ps1`, que cria o atalho "SisTI" na área de trabalho abrindo o sistema em janela própria.
- **Aviso de SisTI já aberto:** ao abrir o sistema com outra janela ou aba dele já aberta no mesmo navegador, aparece
  o aviso "O SisTI já está aberto", com as opções Fechar esta janela ou Continuar nesta janela.
- Ícones PNG (192 e 512 px) no manifesto: o "Instalar SisTI" do Edge/Chrome passa a usar o ícone correto no Windows.

## 1.5.0 (24/11/2026)

- **Excluir nos cadastros base** (unidades, departamentos, grupos, marcas, fabricantes, modelos, fornecedores, serviços
  e categorias de falha). A exclusão **não apaga** o registro: ele fica inativo, some das listas e das opções de escolha,
  e não pode ser usado em cadastros novos. Equipamentos, chamados, custos, movimentações e relatórios que já o usam
  continuam iguais.
- Antes de excluir, a tela mostra onde o registro é usado. **Loja** com equipamentos ou PDVs ativos e **fornecedor** com
  equipamentos, chamados ou orçamentos em andamento não podem ser excluídos até isso ser resolvido.
- "Mostrar excluídos" na lista permite consultar e **Reativar** o registro. Exclusões e reativações ficam no histórico.
- O banco recusa escolher um cadastro excluído por qualquer caminho (tela, sincronização offline ou importação).
- Departamentos e modelos: os campos "Ativo" e "Ativo no catálogo" foram substituídos pelos botões Excluir/Reativar.
- Banco: script `db/15_cadastro_inativo.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.4.0 (24/11/2026)

- **Configurações na tela Parâmetros:** endereço e token do Zabbix, intervalo e porta do monitor de PDVs passam a ser
  alterados na tela (antes, só no `.env.producao` do servidor) e valem na hora, sem reiniciar. Botão **Testar conexão**
  do Zabbix e situação do último teste de cada integração.
- Seção **Servidor** (somente leitura): versão, endereço de acesso, certificado, banco (sem senha), sessão, backup e fuso.
- **Permissão por usuário:** no cadastro do usuário, o administrador marca quais grupos de parâmetros ele pode alterar
  (Regras de manutenção, Login e segurança, Monitor de PDVs, Zabbix). Quem não tem permissão vê as regras só para leitura.
- Segurança: o token do Zabbix fica cifrado no banco, nunca volta para a tela nem aparece para o usuário de leitura
  (pgAdmin); trocar o endereço do Zabbix apaga o token salvo. Toda alteração fica no histórico de auditoria.
- Na atualização, os valores de `PDV_MONITOR_SEGUNDOS`, `PDV_PORTA_TCP`, `ZABBIX_URL` e `ZABBIX_TOKEN` do
  `.env.producao` são importados uma vez para a tela.
- Banco: script `db/14_configuracao.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.3.0 (24/11/2026)

- **Novo menu PDVs:** cadastro de PDV por loja com número, IP, status (Ativo/Inativo) e os equipamentos do checkout
  (computador, impressora, scanner, teclado, gaveta e balança), escolhidos entre os equipamentos da loja.
  Um equipamento só pode estar em um PDV.
- **Parado automático:** se um equipamento vinculado é movimentado (manutenção, trânsito, aguardando orçamento,
  reserva...), o PDV aparece como **Parado**, com o motivo; volta a Ativo quando o equipamento retorna.
- **Sem comunicação:** o servidor testa o IP de cada PDV a cada minuto (ping, ou porta TCP configurável) e a tela
  destaca em vermelho o PDV que não responde, com o tempo sem resposta. Botão "Testar agora" no detalhe.
- **Zabbix (opcional):** com `ZABBIX_URL` e `ZABBIX_TOKEN`, mostra a disponibilidade do host e os alertas ativos
  de cada PDV (procurado pelo IP). Veja "Monitor de comunicação dos PDVs" em [docs/IMPLANTACAO.md](docs/IMPLANTACAO.md).
- Painel de PDVs: resumo clicável (operando, parados, sem comunicação, inativos), cartões agrupados por loja com os
  periféricos em ícones coloridos, busca por número, IP, modelo ou série; atualiza sozinho a cada 30 segundos.
- Banco: script `db/13_pdv.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.2.0 (24/11/2026)

- **Bloqueio do login por senhas erradas:** depois de 3 senhas erradas seguidas, o usuário fica bloqueado por
  5 minutos (nem a senha certa entra nesse período). A tela avisa quando falta só uma tentativa.
- Os dois números podem ser ajustados na tela **Parâmetros** (`login_tentativas_max` e `login_bloqueio_minutos`).
- Na tela **Usuários**, o login bloqueado aparece como "bloqueado"; o administrador pode clicar em
  **Desbloquear agora** ou definir uma senha nova (que também desbloqueia).
- Bloqueios e desbloqueios ficam registrados no histórico (eventos `LOGIN_BLOQUEADO` e `LOGIN_DESBLOQUEADO`).
- Banco: script `db/12_bloqueio_login.sql` (aplicado automaticamente pelo `sisti atualizar`).

## 1.1.4 (23/11/2026)

**Manutenção do código** (sem mudança visível para quem usa o sistema)
- Banco de desenvolvimento montado com a mesma lista de scripts da produção (`db/migracoes.txt`); antes faltavam scripts, inclusive a correção de segurança da 1.1.1.
- Comandos de teste: `npm test` (API, 38 testes) e `npm run test:banco` (regras do banco em banco temporário, que agora acusa falha automaticamente).
- Validações e registro no histórico centralizados (`server/validacao.ts`, `server/evento.ts`), no lugar de cópias em vários arquivos.
- README com a estrutura atual, os testes e um guia para quem vai programar; melhorias futuras registradas em `docs/MELHORIAS-PENDENTES.md`.

## 1.1.3 (23/11/2026)

**Acessibilidade e uso no celular**
- Listas (equipamentos, chamados, cadastros): o registro também abre pelo teclado (Tab até a linha e Enter).
- Formulários: rótulos ligados aos campos (leitor de tela anuncia o nome e se é obrigatório; clicar no rótulo leva ao campo). Filtros com nome.
- Janelas: o foco entra na janela, o Tab não escapa para a página de trás e, ao fechar, volta ao botão que a abriu.
- Celular: campos com fonte de 16px (o iPhone não amplia mais a tela ao tocar) e botões e campos com 44px de altura.
- Cores com contraste adequado nos textos em cinza claro, nos títulos do menu e nas pílulas verde e azul.
- Avisos anunciados pelo leitor de tela; mensagens de erro ficam até serem fechadas.
- Cadastros no celular: lista de seleção no lugar das abas e só as colunas principais na tabela.
- Menu inferior do celular com até 5 itens (Aprovar só para quem aprova; Fila quando há pendência ou sem conexão). Aprovações, Custos e Fila também no menu do usuário.
- CNPJ formatado (00.000.000/0000-00) nas listas, relatórios e formulários.
- Login com botão de mostrar/ocultar a senha.
- Atalho "Pular para o conteúdo" para quem usa teclado, e foco no conteúdo ao trocar de tela.
- Respeita a opção "reduzir movimento" do aparelho.

## 1.1.2 (23/11/2026)

**Implantação**
- Acesso ao banco pelo pgAdmin via túnel SSH: a porta 5432 passa a existir só dentro do servidor (127.0.0.1), sem ficar exposta na rede. Passo a passo em docs/IMPLANTACAO.md, "Acessar o banco pelo pgAdmin".
- Usuário de banco só de leitura (`sisti_leitura`) para o pgAdmin: consulta todas as lojas, não grava nada nem vê senhas. A senha é gerada no servidor com `sisti leitura`.

## 1.1.1 (23/11/2026)

**Correções de segurança**
- Gerente de loja e técnico deixam de ver, no painel, equipamentos e custos de lojas às quais não têm acesso (quadro "Custo próximo do valor de compra").
- Abertura de chamado pela sincronização offline passa a conferir a permissão do perfil: Auditoria, Diretoria, Compras e Administrador não abrem chamado também por esse caminho.

O `sisti atualizar` aplica sozinho o ajuste de banco desta versão (`db/10_visoes_restricao_loja.sql`).

## 1.1.0 (23/11/2026)

**Novo**
- **Agenda:** calendário mensal com visitas técnicas, preventivas, instalações, coletas/entregas e reuniões. Clique num dia para ver os agendamentos e criar um novo.
- **Layout novo:** ícone em cada aba do menu, que pode ser recolhido para mostrar só os ícones (o nome aparece ao passar o mouse). O painel do usuário fica no canto superior direito. Visual atualizado em todo o sistema, também no celular.
- **Unidades:** endereço e contato no cadastro (CEP, logradouro, número, bairro, cidade, UF, telefone, inscrição estadual). Carga das 9 unidades da rede.
- **Confirmação ao fechar** a aba do sistema.
- **Controle de versões:** versão visível no sistema, comandos `sisti versao` e `sisti atualizar [versão]`, backup automático antes de atualizar e banco atualizado sozinho.

**Correções**
- Relatórios (PDF) abrem direto a janela de impressão, sem abrir outra aba.
- HTTPS funcionando no acesso pelo IP do servidor.

**Implantação**
- Instalação em servidor Linux com Docker, HTTPS e backup diário (`instalar.sh`), e comando `sisti` de administração.

## 1.0.0 (23/11/2026)

Primeira entrega: equipamentos, chamados, movimentação entre lojas, CD e fornecedores, orçamentos e aprovações, custos, painel de indicadores, cadastros base, relatórios e funcionamento offline no celular.
