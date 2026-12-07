# Banky · Finanças pessoais

O dashboard lê contas e lançamentos do Banky por duas visões MySQL restritas ao titular. O JSON pode ser importado no Grafana e mantido sob controle de versão. A [especificação](../../docs/specs/dashboard-financas-pessoais.md) define as métricas e os critérios de aceite.

## Configurar

1. Em um MySQL de validação com o esquema do Banky, siga as instruções de `mysql/` para provisionar as visões e a conta dedicada. Valide o isolamento com dois titulares sintéticos e use a conta de leitura para conferir as permissões e o retorno das visões.
2. No Grafana autenticado, crie uma fonte MySQL acessível pela rede privada. Configure o banco e a credencial dedicada. Use TLS conforme a configuração do servidor e proteja a senha no armazenamento de credenciais do Grafana. Execute **Save & test**. [Configuração da fonte MySQL](https://grafana.com/docs/grafana/latest/datasources/mysql/configure/)
3. Importe o JSON em `grafana/`, selecione a fonte MySQL dedicada e salve em uma pasta com acesso restrito. Confira também a permissão de consulta à fonte. Em uma edição sem permissões por fonte, use uma organização ou instância privada cujo acesso seja limitado aos usuários autorizados a consultar esses dados. [Importação de dashboards](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/import-dashboards/)

## Verificar

1. Registre UID e versão após a importação. Consulte `/api/dashboards/uid/{uid}` com acesso autenticado e confira o título, a versão e a presença dos painéis.
2. Abra o dashboard e reconcilie as receitas, despesas, resultado e composição com o conjunto sintético. Confira a navegação de classificação para categoria e lançamento, além da movimentação por conta.
3. Compare a virada do mês e intervalos com meses de comprimentos distintos. Confira o mês parcial na tendência, o estado sem movimentos e o estado de erro em uma fonte de validação indisponível.
4. Confira as consultas representativas com `EXPLAIN` em dados de volume compatível com o ambiente. Revise o acesso por titular, o intervalo de datas e as junções. Registre apenas evidências sanitizadas.

## Reverter

Exporte o dashboard existente antes de substituí-lo. Remova o dashboard importado ou restaure o JSON anterior. Quando a fonte for exclusiva deste painel, remova-a do Grafana e revogue a conta MySQL dedicada conforme as instruções de `mysql/`.
