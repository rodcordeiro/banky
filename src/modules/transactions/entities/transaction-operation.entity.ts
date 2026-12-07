import { Column, Entity, PrimaryColumn } from 'typeorm';

export type TransactionOperationFailure = {
  status: number;
  response: string | object;
};

@Entity('bk_tb_transaction_operations', { synchronize: false })
export class TransactionOperationEntity {
  @PrimaryColumn({ type: 'varchar', length: 255 })
  owner: string;

  @PrimaryColumn({ name: 'operation_key', type: 'varchar', length: 36 })
  operationKey: string;

  @Column({ type: 'char', length: 64 })
  fingerprint: string;

  @Column({
    name: 'transaction_id',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  transactionId: string | null;

  @Column({ type: 'simple-json', nullable: true })
  failure: TransactionOperationFailure | null;
}
