# Publicar o dashboard de finanças pessoais

A fonte MySQL lê duas visões exclusivas de um titular. O UUID do titular faz parte das definições privadas das visões. Os filtros do painel operam sobre o conjunto já isolado. O JSON importável usa uma referência à fonte e pode ser versionado sem credenciais ou dados financeiros.

## Preparar o MySQL

1. Valide em MySQL 8 com o mesmo esquema da implantação, incluindo a migration `1781278085299-transaction_operations`. Confirme a coluna `bk_tb_transactions.date` como `TIMESTAMP` no esquema implantado e `CONVERT_TZ('2026-03-01 02:30:00', '+00:00', 'America/Sao_Paulo')` como `2026-02-28 23:30:00`. Carregue as tabelas de fuso do MySQL se a conversão retornar `NULL`.
2. Leia o [modelo das visões](01-visoes.sql) e gere uma cópia privada no ambiente. Substitua todos os marcadores pelos valores abaixo. Use UUIDs canônicos para titular, tipos de pagamento e categorias. Os marcadores terminados em `_HEX__` recebem o JSON codificado como bytes UTF-8 em hexadecimal, sem prefixo, para preservar IDs de lançamentos que contenham aspas ou barras invertidas. Por exemplo, `[]` vira `5b5d` e `{}` vira `7b7d`.

   | Marcador | Valor |
   | --- | --- |
   | `__BANKY_OWNER_ID__` | UUID do titular, validado nas contas e categorias do ambiente. |
   | `__BANKY_CARD_PAYMENT_IDS_JSON__` | Array JSON dos UUIDs que representam cartão de crédito no catálogo `bk_tb_payments`. Confira os IDs associados às contas do titular e separe cartões de débito e outros meios conforme o catálogo real. |
   | `__BANKY_LEGACY_INTERNAL_CATEGORY_IDS_JSON__` | Array JSON dos IDs de categorias históricas do titular usadas exclusivamente em transferências ou pagamento de fatura. Reconcilie alterações nos parâmetros com histórico e lotes. Use `[]` se nenhuma categoria foi substituída. |
   | `__BANKY_LEGACY_INTERNAL_TRANSACTION_IDS_HEX__` | Codificação hexadecimal do array JSON dos IDs de lançamentos internos históricos já confirmados em categorias de uso misto. Use `5b5d` se a auditoria não encontrar casos desse tipo. |
   | `__BANKY_DATE_OVERRIDES_HEX__` | Codificação hexadecimal do objeto JSON com o ID do lançamento como chave e data civil `AAAA-MM-DD` como valor. Use `7b7d` quando a auditoria confirmar que o padrão atende todo o histórico. |

3. Compare amostras das datas gravadas com a data informada na origem. A API codifica datas civis das operações com chave como meia-noite UTC. A visão usa o recibo da operação para preservar o dia civil do lançamento e de sua contraparte no mesmo lote. Ela converte os demais instantes para São Paulo. Reconcilie datas civis históricas sem recibo, registrando as exceções confirmadas. Confira também categorias históricas reutilizadas em despesas reais antes de aplicar uma exclusão por categoria inteira.
4. Em uma sessão administrativa, prepare uma conta definidora bloqueada para login. Substitua `banky_db` pelo schema efetivo e conceda as leituras abaixo. Em seguida, selecione esse schema e execute a cópia configurada do SQL na sessão administrativa. [Controle de acesso para visões no MySQL](https://dev.mysql.com/doc/refman/8.0/en/stored-objects-security.html)

```sql
CREATE USER 'banky_financas_definer'@'localhost' ACCOUNT LOCK;
GRANT SELECT (id, name, owner, paymentType, ammount)
  ON `banky_db`.bk_tb_accounts TO 'banky_financas_definer'@'localhost';
GRANT SELECT (id)
  ON `banky_db`.bk_tb_payments TO 'banky_financas_definer'@'localhost';
GRANT SELECT (id, name, owner, classification, positive, internal)
  ON `banky_db`.bk_tb_categories TO 'banky_financas_definer'@'localhost';
GRANT SELECT (id, owner, account, category, description, value, `date`, batch_id)
  ON `banky_db`.bk_tb_transactions TO 'banky_financas_definer'@'localhost';
GRANT SELECT (owner, transaction_id)
  ON `banky_db`.bk_tb_transaction_operations TO 'banky_financas_definer'@'localhost';
GRANT SELECT (owner, value, parameter)
  ON `banky_db`.bk_tb_parameter_values TO 'banky_financas_definer'@'localhost';
GRANT SELECT (id, `key`)
  ON `banky_db`.bk_tb_parameters TO 'banky_financas_definer'@'localhost';
```

5. Crie uma conta nova para a fonte do Grafana, restrita à origem de rede da instância e com TLS. Armazene a senha gerada no gerenciador de segredos. Substitua os nomes de exemplo pelo schema e pela origem efetivos.

```sql
CREATE USER 'banky_grafana_reader'@'grafana-origem'
  IDENTIFIED BY RANDOM PASSWORD REQUIRE SSL;
GRANT SELECT ON `banky_db`.`banky_grafana_accounts`
  TO 'banky_grafana_reader'@'grafana-origem';
GRANT SELECT ON `banky_db`.`banky_grafana_transactions`
  TO 'banky_grafana_reader'@'grafana-origem';
```

## Validar e publicar

1. No banco de validação, use dois titulares sintéticos com contas, cartão, transações e categorias distintas. Inclua receitas, despesas de todas as classes, categoria vazia, uma transferência de duas parcelas, um pagamento de fatura de uma parcela e datas junto à virada do mês. Confirme que compras no cartão entram na despesa, transferências e pagamento ficam visíveis na movimentação e os grupos reconciliam com o consolidado.
2. Conecte com a própria credencial do Grafana. Rode `SHOW GRANTS FOR CURRENT_USER()` e verifique os privilégios efetivos, inclusive papéis. As visões sem filtros devem revelar somente IDs sintéticos do titular escolhido. Confirme a ausência dos IDs conhecidos do segundo titular mesmo com filtros manipulados. `SELECT 1 FROM bk_tb_accounts LIMIT 0` e `SELECT 1 FROM bk_tb_transactions LIMIT 0` devem falhar por falta de privilégio. Em validação, tente `UPDATE banky_grafana_accounts SET account_name = account_name WHERE 1 = 0` e confirme a rejeição por falta de privilégio de escrita.
3. Valide o par com recibo, viradas de dia em São Paulo e zero linhas com `transaction_day IS NULL`. Repita o teste em uma sessão com fuso diferente de UTC. Em validação, aplique `EXPLAIN` às consultas de resumo e detalhamento com os parâmetros resolvidos, na sessão de provisionamento autorizada a inspecionar as visões. Confira que a leitura aplica o recorte por titular na origem e registre o custo observado sem expor valores financeiros.
4. Crie uma fonte MySQL privada no Grafana com a conta de leitura dedicada. O Grafana escapa aspas em variáveis com `:sqlstring` duplicando a aspa simples. Confira na própria fonte que `SELECT FIND_IN_SET('NO_BACKSLASH_ESCAPES', @@SESSION.sql_mode) > 0 AS sqlstring_seguro;` retorna `1` em novas conexões. Se precisar configurar o modo, use uma inicialização de sessão aplicável a todas as conexões dessa fonte e valide-a antes da publicação. Restrinja a pasta, o dashboard e o acesso à fonte ao titular e aos administradores autorizados. Confira o acesso com a conta do titular e com uma conta de teste sem autorização. Mantenha o compartilhamento externo desativado.
5. Importe o JSON apontando a referência MySQL para essa fonte. Ao atualizar o painel em uso, preserve seu UID e sua pasta e retenha uma exportação privada da versão anterior. Consulte o UID após o envio, confira a versão retornada e abra os painéis autenticado. Teste conta, classificação e categoria, meses vazios, denominador zero, falha da fonte no ambiente de validação, mês anterior mais curto e os seis meses do histórico. Registre o resultado sem exportar lançamentos ou saldos reais.

## Rollback

Remova o painel importado ou restaure a versão anterior pelo histórico do Grafana após revisar qual fonte essa versão usa. Remova a fonte dedicada e revogue os dois `GRANT SELECT` da conta Grafana. Elimine a credencial criada para esse painel. Remova as visões após verificar que nenhum consumidor ainda as usa e depois remova a conta definidora. Faça as ações no schema, na organização e na pasta usados na implantação.
