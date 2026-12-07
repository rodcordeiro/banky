# Banky · Finanças pessoais

**Escopo aprovado** · Primeira versão do dashboard no Grafana. O repositório `rodcordeiro/banky` é responsável pelo contrato de leitura, pois mantém o esquema de contas, categorias e transações. O dashboard pode ser importado por JSON e usa o MySQL do Banky como fonte. O isolamento segue o [ADR 0001 do workspace](../../../docs/adr/0001-acesso-grafana-banky.md).

## Problema e solução

O titular precisa acompanhar quanto sobra no mês, quanto gasta em cada tipo de despesa e onde o dinheiro está disponível. O dashboard reúne o resultado mensal, os saldos atuais, a composição dos gastos e o histórico de seis meses. Cada grupo de gastos permite chegar aos lançamentos que explicam o total.

## Histórias de usuário

1. Como titular, quero abrir o mês corrente com o resultado e o gasto supérfluo em destaque para avaliar minha situação rapidamente.
2. Como titular, quero ver receitas, despesas e resultado para entender quanto sobrou ou faltou no mês.
3. Como titular, quero ver meus saldos atuais por conta e a posição dos cartões em separado para saber onde tenho dinheiro disponível.
4. Como titular, quero ver gastos essenciais, importantes, supérfluos, não controláveis e sem classificação para entender a composição das despesas.
5. Como titular, quero ver o total supérfluo, sua participação nas despesas e a variação mensal para identificar mudanças no padrão de consumo.
6. Como titular, quero abrir uma classificação, ver as categorias que mais pesaram e consultar os lançamentos para conferir os valores e revisar gastos sem classificação.
7. Como titular, quero filtrar a movimentação por conta para localizar compras, transferências e pagamentos de fatura.
8. Como titular, quero ver seis meses de tendência e identificar o mês parcial para interpretar a evolução dos gastos.
9. Como titular, quero distinguir um mês sem movimentos, uma comparação sem base e uma falha de consulta para interpretar corretamente os indicadores.
10. Como titular, quero acesso privado ao painel para manter meus dados financeiros restritos.

## Regras de cálculo e navegação

| Elemento | Regra |
| --- | --- |
| Calendário | Usar `America/Sao_Paulo`. Datas civis permanecem no dia informado. Confirmar no MySQL o formato efetivamente persistido para datas antigas e timestamps, converter timestamps para o fuso do painel e testar a virada do dia. O mês corrente vai do primeiro dia até hoje, inclusive. Meses históricos são completos. |
| Comparação mensal | Para o mês corrente, comparar do dia 1 até o mesmo dia ordinal do mês anterior, limitado ao último dia existente. Exibir os dois intervalos. Para meses fechados, comparar meses completos. |
| Receitas e despesas | Somar os valores dos lançamentos registrados elegíveis. `Category.positive` define crédito ou débito. Compras no cartão entram na data do lançamento. O resultado é receitas menos despesas. O consolidado usa todas as contas. |
| Movimentos internos | Excluir do consolidado categorias `internal`, as categorias de origem/destino configuradas para transferências e a categoria `credit_payment_category` do titular. Usar códigos e IDs do Banky. Verificar no conjunto de dados se categorias históricas foram substituídas e reconciliar os casos identificados antes do aceite. Os lançamentos persistidos continuam visíveis na conta onde foram registrados. O pagamento de fatura pode ter apenas um lançamento de origem, conforme o fluxo atual. |
| Classificação | Usar a classificação atual da categoria diretamente vinculada ao lançamento. Mapear `essencial`, `importante`, `opcional` e `nao_controlavel` para Essencial, Importante, Supérfluo e Não controlável. Exibir classificação vazia em Sem classificação. A soma dos grupos deve reconciliar com o total de despesas. |
| Supérfluos | Total em BRL. Participação = total supérfluo dividido pela despesa total. Variação = total atual menos total comparável, em BRL, e diferença dividida pelo total comparável em percentual. Exibir percentual indisponível quando seu denominador for zero. |
| Saldo e cartão | Exibir `Account.ammount` como saldo atual, identificado como independente da seleção de período. Agrupar cartões segundo o catálogo de tipos de pagamento do Banky, validando os tipos efetivamente cadastrados. Limite de crédito fica fora do cálculo de saldo disponível. |
| Detalhamento | Ordenar categorias por despesa decrescente. Preservar período e classificação ao abrir categorias e preservar também a categoria ao abrir lançamentos. Mostrar data, descrição, categoria, conta e valor. O filtro de conta atua no detalhamento e na movimentação, com o consolidado identificado como Todas as contas. |
| Tendência | Exibir o mês corrente e os cinco meses civis anteriores, com receitas, despesas, resultado e composição de gastos. Sinalizar o mês corrente como parcial e manter meses sem movimentos no eixo. |
| Estados e moeda | Exibir zero para totais de uma consulta bem-sucedida sem movimentos, acompanhado de indicação de período vazio. Sinalizar falha de consulta separadamente. Apresentar valores em BRL com precisão monetária e calcular percentuais antes do arredondamento visual. |

## Fonte, acesso e entrega

- Fornecer visões de leitura para contas e lançamentos com os campos exigidos pelos painéis. Os vínculos com contas, categorias e parâmetros precisam respeitar a titularidade em todas as junções pertinentes. Aplicar as mesmas regras de elegibilidade nas consultas de resumo e detalhamento.
- Usar credencial dedicada com `SELECT` apenas sobre as visões do titular e acesso privado ao Grafana autenticado. Configurar credenciais no ambiente de destino. Usar referência de fonte no JSON e evitar dados financeiros reais no artefato, nos exemplos e nas evidências compartilhadas.
- Entregar JSON importável do dashboard e instruções de configuração das visões, da credencial, da fonte e da verificação. Avaliar o plano das consultas em ambiente de validação. A configuração documenta como remover o painel e revogar a credencial dedicada em caso de rollback.
- O ponto de integração é Grafana → fonte MySQL → visões. Os consumidores HTTP, mobile e MCP seguem seus contratos atuais. A validação com dados reais depende do schema implantado e do acesso privado ao ambiente.

## Critérios de aceite e verificação

1. Em MySQL de validação, preparar dados sintéticos de dois titulares, com receita, despesas de todas as classificações, categoria sem classificação, compra no cartão, transferência em duas parcelas, pagamento de fatura com um lançamento e saldos conhecidos. Conferir que os totais batem com a soma manual e que o detalhamento reconcilia com cada painel.
2. Com a credencial real de leitura do ambiente de validação, consultar as visões, confirmar ausência de dados do outro titular mesmo com filtros manipulados e verificar que acesso às tabelas-base e tentativas de escrita são rejeitados.
3. Exercitar navegação e filtros por meio do dashboard importado. Confirmar que compras entram no período correto, movimentos internos aparecem na movimentação registrada e o saldo atual continua identificado ao trocar o período.
4. Validar mês vazio, denominador zero, falha de fonte, virada de mês no fuso do painel, datas antigas e comparação com mês anterior mais curto. Confirmar os seis meses e a indicação do mês parcial.
5. Após importar ou publicar, consultar o dashboard pelo UID, conferir sua versão no Grafana e abrir os painéis com a fonte configurada. Registrar evidências sanitizadas da reconciliação e do isolamento.

## Fora de escopo

- Metas, alertas, projeções, pontuação de saúde financeira e orçamento automatizado.
- Saldos históricos, conciliação bancária externa e previsão ou fechamento de fatura.
- Edição de lançamentos e categorias pelo Grafana, acesso a múltiplos titulares e publicação pública.
- Mudanças de contrato HTTP, mobile ou MCP e alterações nas tabelas transacionais do Banky.
