-- Render this template in a private deployment directory. See the runbook.
CREATE
  DEFINER = 'banky_financas_definer'@'localhost'
  SQL SECURITY DEFINER
VIEW banky_grafana_accounts AS
SELECT
  a.id AS account_id,
  a.name AS account_name,
  CAST(a.ammount AS DECIMAL(30, 10)) AS balance,
  JSON_CONTAINS('__BANKY_CARD_PAYMENT_IDS_JSON__', JSON_QUOTE(p.id)) AS is_card
FROM bk_tb_accounts AS a
JOIN bk_tb_payments AS p ON p.id = a.paymentType
WHERE a.owner = '__BANKY_OWNER_ID__';

CREATE
  DEFINER = 'banky_financas_definer'@'localhost'
  SQL SECURITY DEFINER
VIEW banky_grafana_transactions AS
SELECT
  entry.transaction_id,
  COALESCE(
    CAST(
      JSON_UNQUOTE(JSON_EXTRACT(
        CONVERT(UNHEX('__BANKY_DATE_OVERRIDES_HEX__') USING utf8mb4),
        CONCAT('$.', JSON_QUOTE(entry.transaction_id))
      )) AS DATE
    ),
    CASE
      WHEN entry.has_civil_date THEN DATE(entry.utc_datetime)
      ELSE DATE(CONVERT_TZ(entry.utc_datetime, '+00:00', 'America/Sao_Paulo'))
    END
  ) AS transaction_day,
  entry.description,
  entry.category_id,
  entry.category_name,
  entry.account_id,
  entry.account_name,
  entry.amount,
  entry.positive,
  entry.classification,
  entry.eligible
FROM (
  SELECT
    t.id AS transaction_id,
    TIMESTAMPADD(SECOND, UNIX_TIMESTAMP(t.`date`), '1970-01-01 00:00:00') AS utc_datetime,
    -- For keyed transfers, the receipt references the origin of the pair.
    EXISTS (
      SELECT 1
      FROM bk_tb_transaction_operations AS operation
      JOIN bk_tb_transactions AS recorded
        ON recorded.id = operation.transaction_id AND recorded.owner = operation.owner
      WHERE operation.owner = t.owner
        AND (recorded.id = t.id OR recorded.batch_id = NULLIF(t.batch_id, ''))
    ) AS has_civil_date,
    t.description,
    c.id AS category_id,
    c.name AS category_name,
    a.id AS account_id,
    a.name AS account_name,
    CAST(ABS(t.value) AS DECIMAL(30, 10)) AS amount,
    c.positive,
    CASE
      WHEN c.classification IN ('essencial', 'importante', 'opcional', 'nao_controlavel')
        THEN c.classification
      ELSE 'unclassified'
    END AS classification,
    CASE
      WHEN c.internal = 1 THEN 0
      WHEN JSON_CONTAINS('__BANKY_LEGACY_INTERNAL_CATEGORY_IDS_JSON__', JSON_QUOTE(c.id)) THEN 0
      WHEN JSON_CONTAINS(
        CONVERT(UNHEX('__BANKY_LEGACY_INTERNAL_TRANSACTION_IDS_HEX__') USING utf8mb4),
        JSON_QUOTE(t.id)
      ) THEN 0
      WHEN EXISTS (
        SELECT 1
        FROM bk_tb_parameter_values AS v
        JOIN bk_tb_parameters AS p ON p.id = v.parameter
        WHERE v.owner = t.owner
          AND v.value = c.id
          AND p.`key` IN (
            'transference_origin_category',
            'transference_destiny_category',
            'credit_payment_category'
          )
      ) THEN 0
      ELSE 1
    END AS eligible
  FROM bk_tb_transactions AS t
  JOIN bk_tb_accounts AS a ON a.id = t.account AND a.owner = t.owner
  JOIN bk_tb_categories AS c ON c.id = t.category AND c.owner = t.owner
  WHERE t.owner = '__BANKY_OWNER_ID__'
) AS entry;
