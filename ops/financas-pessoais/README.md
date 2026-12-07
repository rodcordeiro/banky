# Banky · Finanças pessoais

O dashboard lê contas e lançamentos do Banky por duas visões MySQL restritas ao titular. O JSON pode ser importado no Grafana e mantido sob controle de versão. A [especificação](../../docs/specs/dashboard-financas-pessoais.md) define as métricas e os critérios de aceite.

## Configurar

1. Em um MySQL de validação com o esquema do Banky, siga as instruções de `mysql/` para provisionar as visões e a conta dedicada. Valide o isolamento com dois titulares sintéticos e use a conta de leitura para conferir as permissões e o retorno das visões.
2. No Grafana autenticado, crie uma fonte MySQL acessível pela rede privada. Configure o banco e a credencial dedicada. Use TLS conforme a configuração do servidor e proteja a senha no armazenamento de credenciais do Grafana. Execute **Save & test**. Confirme `NO_BACKSLASH_ESCAPES` na sessão da fonte antes de habilitar filtros de dashboard. [Configuração da fonte MySQL](https://grafana.com/docs/grafana/latest/datasources/mysql/configure/)
3. Para uma instalação nova, importe o [JSON do painel](grafana/dashboard-financas-pessoais.json), selecione a fonte MySQL dedicada e salve em uma pasta com acesso restrito. Confira também a permissão de consulta à fonte. Em uma edição sem permissões por fonte, use uma organização ou instância privada cujo acesso seja limitado aos usuários autorizados a consultar esses dados. [Importação de dashboards](https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/import-dashboards/)

### Atualizar um painel existente pelo UID

1. Exporte a versão atual e guarde a resposta de `GET /api/dashboards/uid/{uid}` em local privado para rollback. Registre `dashboard.id`, `dashboard.uid`, `dashboard.version` e `meta.folderUid`.
2. Valide o acesso às duas visões e a recusa de leitura das tabelas-base com a credencial da fonte. No JSON importável, substitua as referências `${DS_BANKY_GRAFANA}` pelo UID da fonte dedicada e remova `__inputs`.
3. Copie `id`, `uid` e `version` da versão atual para o objeto do painel. Envie-o com `folderUid` preservado e `overwrite: false` a `POST /api/dashboards/db`. Em caso de conflito de versão, releia o painel e confira as mudanças concorrentes antes de tentar novamente.
4. Abra a URL retornada pela API. A seleção do mês é feita no painel, que abre no mês atual e usa `America/Sao_Paulo`.

## Verificar

1. Registre UID e versão após a importação. Consulte `/api/dashboards/uid/{uid}` com acesso autenticado e confira o título, a versão e a presença dos painéis.
2. Abra o dashboard e reconcilie as receitas, despesas, resultado e composição com o conjunto sintético. Confira a navegação de classificação para categoria e lançamento, além da movimentação por conta.
3. Compare a virada do mês e intervalos com meses de comprimentos distintos. Confira o mês parcial na tendência, o estado sem movimentos e o estado de erro em uma fonte de validação indisponível.
4. Confira as consultas representativas com `EXPLAIN` em dados de volume compatível com o ambiente. Revise o acesso por titular, o intervalo de datas e as junções. Registre apenas evidências sanitizadas.

## Reverter

Exporte o dashboard existente antes de substituí-lo. Remova o dashboard importado ou restaure o JSON anterior. Quando a fonte for exclusiva deste painel, remova-a do Grafana e revogue a conta MySQL dedicada conforme as instruções de `mysql/`.
