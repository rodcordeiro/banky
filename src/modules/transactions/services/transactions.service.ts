import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager, FindManyOptions, MoreThan, Repository } from 'typeorm';
import { createHash, randomUUID } from 'crypto';
import { z } from 'zod';

import { BaseService } from '@/common/services/base.service';
import { AccountsService } from '@/modules/accounts/services/accounts.service';
import { AccountsEntity } from '@/modules/accounts/entities/accounts.entity';
import { CategoriesEntity } from '@/modules/categories/entities/categories.entity';
import { ParameterValueEntity } from '@/modules/parameters/entities/parameters.entity';
import { ParameterValuesService } from '@/modules/parameters/services/parameters.service';
import { PaginationService } from '@/core/paginate/paginate.service';

import { TransactionsEntity } from '@/modules/transactions/entities/transactions.entity';
import {
  TransactionOperationEntity,
  TransactionOperationFailure,
} from '@/modules/transactions/entities/transaction-operation.entity';
import { CreateTransactionDTO } from '@/modules/transactions/dto/create.dto';
import { QueryTransactionsDTO } from '../dto/query.dto';
import { CreateTransferTransactionDTO } from '../dto/transfer.dto';
import { CreditPaymentTransactionDTO } from '../dto/credit.dto';

type TransactionRegistration = CreateTransactionDTO & { owner: string };
type TransferRegistration = CreateTransferTransactionDTO & { owner: string };
type RegistrationReceipt = Pick<TransactionsEntity, 'id'>;
type TransactionOperationResult =
  | { status: 'completed'; transactionId: string }
  | { status: 'failed'; httpStatus: number }
  | { status: 'indeterminate' };

const keyedRegistrationDate = z.iso
  .date()
  .refine(date => date >= '1970-01-02' && date <= '2038-01-19');

@Injectable()
export class TransactionsService extends BaseService<TransactionsEntity> {
  override repository = this._repository;
  constructor(
    @Inject('TRANSACTIONS_REPOSITORY')
    private readonly _repository: Repository<TransactionsEntity>,
    private readonly _accountsService: AccountsService,
    paginateService: PaginationService,
    private readonly _parametersService: ParameterValuesService,
  ) {
    super(paginateService);
  }
  async listAll(query: QueryTransactionsDTO & { owner: string }) {
    return this.findAll(
      {
        limit: query.limit ?? 10,
        page: query.page ?? 1,
      },
      {
        select: [
          'id',
          'date',
          'account',
          'category',
          'createdAt',
          'updatedAt',
          'description',
          'value',
        ],
        relations: {
          account: true,
          category: true,
        },
        order: {
          date: 'desc',
        },
        where: {
          owner: { id: query.owner },
          category: query.category ? { id: query.category } : undefined,
          updatedAt: query.lastUpdated
            ? MoreThan(new Date(query.lastUpdated))
            : undefined,
        },
      } as unknown as FindManyOptions<TransactionsEntity>,
    );
  }

  /** Registers the transaction and applies its balance change in one commit. */
  async store(data: TransactionRegistration): Promise<TransactionsEntity>;
  async store(
    data: TransactionRegistration,
    operationKey: string,
  ): Promise<RegistrationReceipt>;
  async store(
    data: TransactionRegistration,
    operationKey?: string,
  ): Promise<TransactionsEntity | RegistrationReceipt> {
    if (!operationKey) {
      return this._repository.manager.transaction(manager =>
        this.register(manager, data),
      );
    }

    return this.registerOperation(
      data.owner,
      operationKey,
      [
        data.id ?? null,
        data.account,
        data.category,
        data.date,
        data.description,
        data.value,
        data.expectedDirection ?? null,
      ],
      manager => {
        if (
          data.id !== undefined &&
          (!data.id.trim() || Array.from(data.id).length > 255)
        ) {
          throw new BadRequestException(
            'Transaction ID must contain 1 to 255 characters',
          );
        }
        this.validateKeyedRegistration(data);
        return this.register(manager, data, true);
      },
    );
  }

  /** Serializes registration by owner and key, recording its durable outcome. */
  private async registerOperation(
    owner: string,
    operationKey: string,
    fingerprintFields: readonly unknown[],
    register: (manager: EntityManager) => Promise<RegistrationReceipt>,
  ): Promise<RegistrationReceipt> {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(fingerprintFields))
      .digest('hex');
    const operationId = { owner, operationKey };
    const outcome = await this._repository.manager.transaction(
      async manager => {
        const operations = manager.getRepository(TransactionOperationEntity);
        // This upsert leaves the existing fingerprint intact and takes an exclusive key lock.
        await operations
          .createQueryBuilder()
          .insert()
          .values({ ...operationId, fingerprint })
          .orUpdate(['operation_key'])
          .updateEntity(false)
          .execute();

        const previous = await operations.findOneByOrFail(operationId);
        if (previous.fingerprint !== fingerprint) {
          throw new ConflictException(
            'Idempotency key belongs to different data',
          );
        }
        if (previous.transactionId) return { id: previous.transactionId };
        if (previous.failure) return { failure: previous.failure };

        let result: RegistrationReceipt;
        try {
          result = await register(manager);
        } catch (error) {
          if (
            !(
              error instanceof BadRequestException ||
              error instanceof NotFoundException ||
              error instanceof ConflictException
            )
          ) {
            throw error;
          }
          const failure: TransactionOperationFailure = {
            status: error.getStatus(),
            response: error.getResponse(),
          };
          await operations.update(operationId, { failure });
          return { failure };
        }
        await operations.update(operationId, { transactionId: result.id });
        return { id: result.id };
      },
    );

    if (outcome.failure) {
      throw new HttpException(outcome.failure.response, outcome.failure.status);
    }
    return { id: outcome.id };
  }

  /** Validates the common fields sent by a client with an idempotency key. */
  private validateKeyedRegistration({
    date,
    description,
    value,
  }: Pick<TransactionRegistration, 'date' | 'description' | 'value'>) {
    if (!description.trim() || Array.from(description).length > 255) {
      throw new BadRequestException(
        'Description must contain 1 to 255 characters',
      );
    }
    if (!keyedRegistrationDate.safeParse(date).success) {
      throw new BadRequestException(
        'Date must be YYYY-MM-DD from 1970-01-02 to 2038-01-19',
      );
    }
    if (!Number.isFinite(value) || value <= 0) {
      throw new BadRequestException('Value must be a positive finite amount');
    }
  }

  /** Reads the outcome of the caller's registration without modifying it. */
  async getOperationResult(
    owner: string,
    operationKey: string,
  ): Promise<TransactionOperationResult> {
    const operation = await this._repository.manager
      .getRepository(TransactionOperationEntity)
      .findOneBy({ owner, operationKey });

    if (operation?.transactionId) {
      return { status: 'completed', transactionId: operation.transactionId };
    }
    if (operation?.failure) {
      return { status: 'failed', httpStatus: operation.failure.status };
    }
    return { status: 'indeterminate' };
  }

  /** Applies a validated registration within the caller's transaction. */
  private async register(
    manager: EntityManager,
    data: TransactionRegistration,
    keyed = false,
  ) {
    const accounts = manager.getRepository(AccountsEntity);
    const account = await accounts
      .createQueryBuilder('account')
      .where('account.id = :id AND account.owner = :owner', {
        id: data.account,
        owner: data.owner,
      })
      .setLock('pessimistic_write')
      .getOne();
    if (!account) throw new NotFoundException('Account not available');

    const category = await manager
      .getRepository(CategoriesEntity)
      .createQueryBuilder('category')
      .where('category.id = :id AND category.owner = :owner', {
        id: data.category,
        owner: data.owner,
      })
      .setLock('pessimistic_read')
      .getOne();
    if (!category) throw new NotFoundException('Category not available');
    if (
      data.expectedDirection &&
      (category.internal ||
        data.expectedDirection !== (category.positive ? 'credit' : 'debit'))
    ) {
      throw new ConflictException(
        'Category no longer matches the transaction preview',
      );
    }

    const balance = account.ammount + data.value * (category.positive ? 1 : -1);
    if (keyed && !Number.isFinite(balance)) {
      throw new BadRequestException(
        'Value exceeds the supported balance range',
      );
    }

    const transactions = manager.getRepository(TransactionsEntity);
    const transaction = transactions.create({
      ...data,
      // MySQL TIMESTAMP accepts an explicit offset independently of the session time zone.
      date: keyed ? `${data.date} 00:00:00+00:00` : data.date,
    });
    try {
      await transactions.insert(transaction);
    } catch (error) {
      if (error?.code !== 'ER_DUP_ENTRY') throw error;

      // Existing clients can retry a creation using their own transaction ID.
      const existing = data.id
        ? await transactions
            .createQueryBuilder('entry')
            .where('entry.id = :id AND entry.owner = :owner', data)
            .andWhere(
              'entry.account = :account AND entry.category = :category',
              data,
            )
            .setLock('pessimistic_read')
            .getOne()
        : null;
      if (
        existing &&
        existing.description === data.description &&
        existing.value === data.value &&
        sameTransactionDate(existing.date, data.date)
      ) {
        return transactions.merge(existing, {
          owner: data.owner,
          account: data.account,
          category: data.category,
        });
      }
      throw new ConflictException('Transaction already exists');
    }

    await accounts.update(account.id, {
      ammount: balance,
    });
    return transaction;
  }

  async uncategorized({ owner }: { owner: string }) {
    const uncategorizedPositiveParams =
      await this._parametersService.findOneByQueryBuilder(async qb => {
        qb.innerJoin('bk_tb_parameters', 'b', 'a.parameter = b.id');
        qb.where('b.key in (:key)', {
          key: 'unknown_positive_category',
        });
        qb.andWhere('a.owner = :owner', {
          owner,
        });
        return await qb.getOneOrFail();
      });

    const uncategorizedNegativeParams =
      await this._parametersService.findOneByQueryBuilder(async qb => {
        qb.innerJoin('bk_tb_parameters', 'b', 'a.parameter = b.id');
        qb.where('b.key in (:key)', {
          key: 'unknown_negative_category',
        });
        qb.andWhere('a.owner = :owner', {
          owner,
        });
        return await qb.getOneOrFail();
      });

    return this._repository
      .createQueryBuilder('a')
      .where('a.category in (:category)', {
        category: [
          uncategorizedPositiveParams.value,
          uncategorizedNegativeParams.value,
        ],
      })
      .getMany();
  }

  /** Records a transfer and both balance adjustments in one commit. */
  async createTransfer(
    data: TransferRegistration,
  ): Promise<TransactionsEntity[]>;
  async createTransfer(
    data: TransferRegistration,
    operationKey: string,
  ): Promise<RegistrationReceipt>;
  async createTransfer(data: TransferRegistration, operationKey?: string) {
    if (!operationKey) {
      return this._repository.manager.transaction(manager =>
        this.registerTransfer(manager, data),
      );
    }
    return this.registerOperation(
      data.owner,
      operationKey,
      [
        'transfer',
        data.origin,
        data.destiny,
        data.date,
        data.description,
        data.value,
      ],
      async manager => {
        this.validateKeyedRegistration(data);
        const [origin] = await this.registerTransfer(manager, {
          ...data,
          date: `${data.date} 00:00:00+00:00`,
        });
        return origin;
      },
    );
  }

  /** Locks both owned accounts before creating the linked entries. */
  private async registerTransfer(
    manager: EntityManager,
    data: TransferRegistration,
  ) {
    if (data.origin === data.destiny) {
      throw new BadRequestException('Transfer requires two distinct accounts');
    }
    if (!Number.isFinite(data.value) || data.value <= 0) {
      throw new BadRequestException('Value must be a positive finite amount');
    }

    const accounts = manager.getRepository(AccountsEntity);
    const accountIds = [data.origin, data.destiny].sort((left, right) =>
      left.toLowerCase().localeCompare(right.toLowerCase()),
    );
    const lockedAccounts = new Map<string, AccountsEntity>();
    for (const id of accountIds) {
      const account = await accounts
        .createQueryBuilder('account')
        .where('account.id = :id AND account.owner = :owner', {
          id,
          owner: data.owner,
        })
        .setLock('pessimistic_write')
        .getOne();
      if (!account) throw new NotFoundException('Account not available');
      lockedAccounts.set(id, account);
    }
    const origin = lockedAccounts.get(data.origin);
    const destiny = lockedAccounts.get(data.destiny);
    if (origin.id === destiny.id) {
      throw new BadRequestException('Transfer requires two distinct accounts');
    }

    const originCategory = await this.transferCategory(
      manager,
      data.owner,
      'transference_origin_category',
      false,
    );
    const destinyCategory = await this.transferCategory(
      manager,
      data.owner,
      'transference_destiny_category',
      true,
    );

    const originBalance = origin.ammount - data.value;
    const destinyBalance = destiny.ammount + data.value;
    if (!Number.isFinite(originBalance) || !Number.isFinite(destinyBalance)) {
      throw new BadRequestException(
        'Value exceeds the supported balance range',
      );
    }

    const transactions = manager.getRepository(TransactionsEntity);
    const details = {
      description: data.description,
      value: data.value,
      batchId: randomUUID(),
      owner: data.owner,
      date: data.date || new Date().toISOString(),
    };
    const entries = await transactions.save([
      transactions.create({
        ...details,
        account: origin.id,
        category: originCategory.id,
      }),
      transactions.create({
        ...details,
        account: destiny.id,
        category: destinyCategory.id,
      }),
    ]);
    await accounts.update(origin.id, { ammount: originBalance });
    await accounts.update(destiny.id, { ammount: destinyBalance });
    return entries;
  }

  /** Resolves an owned category with the expected direction from transfer settings. */
  private async transferCategory(
    manager: EntityManager,
    owner: string,
    key: string,
    positive: boolean,
  ) {
    const setting = await manager
      .getRepository(ParameterValueEntity)
      .createQueryBuilder('setting')
      .innerJoin('setting.parameter', 'parameter')
      .where('setting.owner = :owner AND parameter.key = :key', { owner, key })
      .setLock('pessimistic_read')
      .getOne();
    if (!setting) {
      throw new ConflictException('Transfer categories are not configured');
    }

    const category = await manager
      .getRepository(CategoriesEntity)
      .createQueryBuilder('category')
      .where('category.id = :id AND category.owner = :owner', {
        id: setting.value,
        owner,
      })
      .setLock('pessimistic_read')
      .getOne();
    if (!category || category.positive !== positive) {
      throw new ConflictException('Transfer categories are not configured');
    }
    return category;
  }

  async payCreditcart(data: CreditPaymentTransactionDTO & { owner: string }) {
    const originAccount = await this._accountsService.findOneBy({
      id: data.origin,
    });
    const destinyAccount = await this._accountsService.findOneBy({
      id: data.destiny,
    });

    const originCategoryParam =
      await this._parametersService.findOneByQueryBuilder(async qb => {
        qb.innerJoin('bk_tb_parameters', 'b', 'a.parameter = b.id');
        qb.where('b.key = :key', { key: 'credit_payment_category' });
        qb.andWhere('a.owner = :owner', {
          owner: data.owner,
        });
        return await qb.getOneOrFail();
      });

    const originTransaction = this._repository.create({
      description: 'Pagamento cartão de crédito',
      value: data.value,
      owner: data.owner,
      category: originCategoryParam.value,
      account: originAccount.id,
      date: data.date || new Date().toISOString(),
    });

    await this._repository.save([originTransaction]);

    await this._accountsService.update(originAccount.id, {
      ammount: originAccount.ammount - data.value,
    });
    await this._accountsService.update(destinyAccount.id, {
      ammount: destinyAccount.ammount + data.value,
    });
  }
}

/** Tolerates MySQL timestamp values returned with second precision. */
function sameTransactionDate(stored: string | Date, submitted: string) {
  if (stored === submitted) return true;
  const legacyDate = /^\d{4}-\d{2}-\d{2}$/.test(submitted)
    ? `${submitted}T00:00:00`
    : submitted;
  return (
    Math.floor(new Date(stored).getTime() / 1000) ===
    Math.floor(new Date(legacyDate).getTime() / 1000)
  );
}
