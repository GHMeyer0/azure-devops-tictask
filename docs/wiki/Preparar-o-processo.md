# Preparar o processo

O TicTask trabalha com o processo que a organização já usa (Agile, Scrum ou um processo herdado). Ele
não altera o processo: o que for preciso, um administrador da organização cria uma vez.

## Estado Stopped na Task

A pausa deixa a task num estado "começada, ninguém trabalhando nela". Por padrão é **Stopped**, que
não existe no processo Agile original.

Para criar: *Organization settings › Process › (seu processo herdado) › Task › States › New state*,
nome **Stopped**, categoria **In Progress**.

Outro nome também serve: configure em
[Configurações › Estados e motivos](Configurar-o-TicTask.md#estados-e-motivos). Sem nenhum estado de
pausa válido, a pausa aponta o tempo mas não muda o estado.

> A extensão não cria estados: isso exige ser administrador do processo e daria a todos os usuários
> da extensão permissão para alterar o processo da organização.

## Projetos com outro processo

Numa organização com vários projetos, cada um pode usar um processo diferente. Desde a 0.11.1 o
TicTask confere os estados que o tipo de work item tem no projeto dele e troca o estado configurado
pelo equivalente quando ele não existe ali:

| Configurado | Usado quando não existe (o primeiro que o tipo tiver) |
|---|---|
| Em andamento (padrão **Active**) | In Progress (Scrum), Doing (Basic), Committed (PBI do Scrum) |
| Concluída (padrão **Closed**) | Done, Completed, Resolved |
| Pausa (padrão **Stopped**) | nenhum: a pausa aponta o tempo e a task fica como está |

Assim, apontar numa task "To Do" de um projeto Scrum leva a task para **In Progress** e o PBI pai para
**Committed**, em vez de uma gravação recusada. Até a 0.11.0 o TicTask tentava gravar "Active" e o
Azure DevOps recusava (o apontamento era desfeito, com aviso).

**Estados com nomes próprios** (ex.: Aberto / Em Desenvolvimento / Fechado / Removido, com os
herdados ocultos): desde a 0.11.4, quando nenhum nome da tabela existe, vale a **categoria** do estado
no processo: o primeiro estado *In Progress* (que não seja de pausa) é o de andamento, o primeiro
*Completed* é o de conclusão, os *Proposed* começam o trabalho e os *Completed*/*Removed* contam como
fechados. Se mesmo assim o processo recusar o estado ("not in the list of supported values"), as horas
são apontadas, o estado da task fica como estava e aparece um aviso para ajustar o estado à mão.

## Regras de estimativa

Alguns processos herdados têm regras na Task como:

- de **New** para **Active**, exigir *Original Estimate* e *Remaining Work*;
- com a task **Active**, deixar o *Original Estimate* somente leitura.

O TicTask lida com isso: iniciar o timer numa task sem estimativa pede a estimativa antes, e ela é
gravada numa revisão separada, antes da mudança de estado. Sem essa ordem, o ADO responde
`TF401320: Rule Error for field Original Estimate`.

Há processos que deixam o *Original Estimate* **sempre** somente leitura (`Error code: ReadOnly,
InvalidNotOldValue`). Nesse caso a estimativa pedida pelo TicTask (ao iniciar, apontar ou pausar
numa task sem estimativa, e ao criar tasks) não pode ir para o campo. Desde a 0.11.3:

- o TicTask tenta gravar e, se o processo recusar, grava de novo sem o Original Estimate: a estimativa
  fica só no *Remaining Work* e aparece um aviso;
- para nem tentar, desligue *Configurações › Geral › Gravar o Original Estimate*. Os diálogos passam a
  dizer que a estimativa vai para o Remaining.

Não desligue num processo que **exige** o Original Estimate para começar (de New para Active): sem o
campo, a mudança de estado é recusada.

## Campos obrigatórios

Processos podem exigir campos preenchidos na Task (`Rule Error for field … Error code: Required,
InvalidEmpty`). Uma regra assim recusa qualquer gravação de um item com o campo vazio, inclusive as
horas de uma task antiga. Desde a 0.11.5:

- **Description**: as tasks criadas pelo TicTask já nascem com descrição (o texto digitado e "Criada
  pelo TicTask a partir de #…"). Numa task ou WI pai existente sem descrição, se o processo exigir, o
  TicTask grava de novo com o título como descrição e avisa.
- **Outros campos** (por exemplo, um campo personalizado): o TicTask não tem como adivinhar o valor. O
  aviso diz qual campo preencher na task; o apontamento é desfeito para ser feito de novo depois.

## Tipos de WI pai

O grupo do TicTask funciona como "US" (escolher ou criar a task, somar as horas das filhas) nos tipos
listados em *Configurações › Geral › Tipos de WI pai*. O padrão é User Story, Technical Story e Bug; ajuste
aos nomes do seu processo.

## Bug tratado como task

Há times que tratam bug como task (*Project settings › Team configuration › Working with bugs › Bugs are
managed with tasks*): o Bug fica embaixo da User Story, no quadro da sprint, e não tem task embaixo.
Nesse caso as horas vão no próprio Bug. Desde a 0.12:

1. Em *Configurações › Geral › Também apontar direto em*, marque **Bug**. Ele sai de *Tipos de WI pai*.
2. No Bug, o grupo e a aba funcionam como numa Task: **▶ Iniciar**, **+ Apontar**, Completed = soma dos
   apontamentos e Remaining descontado. A User Story vai para Active ao começar, como com as tasks.
3. Na User Story, **▶ Iniciar** e **+ Apontar** mostram os Bugs filhos junto com as tasks; **Tasks
   padrão** continua criando Tasks.
4. **Concluir** leva o Bug para **Resolved** quando o tipo tem esse estado (Agile e CMMI): quem corrige
   resolve e quem testa fecha. Bugs Resolved saem de *Minhas tasks abertas*; iniciar trabalho num deles
   pede confirmação e reabre.
5. **Pausar** aponta o tempo e leva o Bug para o estado de pausa (**Stopped**) se o Bug tiver esse
   estado. Sem ele, o Bug continua Active e não aparece em **Paradas**: para ter o mesmo controle das
   tasks, inclua o estado Stopped no Bug do processo (como em [Estado Stopped na Task](#estado-stopped-na-task)).

No processo **Scrum**, Bug e Task têm *Remaining Work*, mas não *Completed Work* nem *Original
Estimate*. O TicTask grava só os campos que o tipo tem: as horas ficam nos apontamentos (Resumo,
Calendário, exportação) e o Remaining é descontado.

## Tipo Rotina

Para apontar [rotinas internas](Rotinas-internas.md) (treinamento, release notes, administrativo):

1. *Organization settings › Process › (seu processo herdado) › **New work item type***: nome
   **Rotina**, um ícone e uma cor que a diferencie da User Story. O tipo novo já vem com os estados
   New, Active e Closed.
2. Não inclua Story Points no layout: rotina não é entrega e não deve pesar na velocity.
3. *Process › (seu processo) › **Backlog levels** › Stories › Edit*: marque **Rotina**. Sem isso ela
   não aparece no backlog e no quadro da sprint e não aceita tasks como filhas no quadro.
4. No **quadro (Kanban)** de cada time, confirme o mapeamento dos estados da Rotina para as colunas
   (o ADO pede na primeira vez; senão, em Configurações do quadro › Colunas).
5. No TicTask, *Configurações › Geral › Tipos de WI pai*: inclua **Rotina**. Em *Configurações ›
   Atividades*, crie **Treinamento** e **Administrativo** (Activity no ADO: *Documentation*).

O nome não precisa ser "Rotina": o TicTask usa o que estiver em *Tipos de WI pai*. Um tipo de work item
criado no processo herdado não pode ser renomeado depois, então escolha o nome antes.

## Esconder o TicTask em alguns tipos

Para esconder o grupo e a aba em tipos onde não fazem sentido (ex.: Epic, Feature):
*Organization settings › Process › (processo) › tipo de WI › Layout* → ocultar o grupo **TicTask** e a
página **Apontamentos**.
