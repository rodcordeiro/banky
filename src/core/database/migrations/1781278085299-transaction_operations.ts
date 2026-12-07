import { MigrationInterface, QueryRunner, Table } from 'typeorm';

const TABLE = 'bk_tb_transaction_operations';

export class TransactionOperations1781278085299 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      new Table({
        name: TABLE,
        engine: 'InnoDB',
        columns: [
          { name: 'owner', type: 'varchar', length: '255', isPrimary: true },
          {
            name: 'operation_key',
            type: 'varchar',
            length: '36',
            isPrimary: true,
          },
          { name: 'fingerprint', type: 'char', length: '64' },
          {
            name: 'transaction_id',
            type: 'varchar',
            length: '255',
            isNullable: true,
          },
          { name: 'failure', type: 'text', isNullable: true },
        ],
        foreignKeys: [
          {
            name: 'FK_transaction_operation_owner',
            columnNames: ['owner'],
            referencedTableName: 'bk_tb_user',
            referencedColumnNames: ['id'],
            onDelete: 'CASCADE',
            onUpdate: 'CASCADE',
          },
        ],
      }),
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable(TABLE);
  }
}
