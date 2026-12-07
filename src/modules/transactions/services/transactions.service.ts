import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager, FindManyOptions, MoreThan, Repository } from 'typeorm';
import { createHash, randomUUID } from 'crypto';

import { BaseService } from '@/common/services/base.service';
import { AccountsService } from '@/modules/accounts/services/accounts.service';
import { AccountsEntity } from '@/modules/accounts/entities/accounts.entity';
import { CategoriesService } from '@/modules/categories/services/categories.service';
import { CategoriesEntity } from '@/modules/categories/entities/categories.entity';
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
type TransactionOperationResult =
  | { status: 'completed'; transactionId: string }
  | { status: 'failed'; httpStatus: number }
  | { status: 'indeterminate' };

@Injectable()
export class TransactionsService extends BaseService<TransactionsEntity> {
  override repository = this._repository;
  constructor(
    @Inject('TRANSACTIONS_REPOSITORY')
    private readonly _repository: Repository<TransactionsEntity>,
    private readonly _accountsService: AccountsService,
    private readonly _categoriesService: CategoriesService,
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
  async store(data: TransactionRegistration, operationKey?: string) {
    if (!operationKey) {
      return this._repository.manager.transaction(manager =>
        this.register(manager, data),
      );
    }

    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          data.id ?? null,
          data.account,
          data.category,
          data.date,
          data.description,
          data.value,
          data.expectedDirection ?? null,
        ]),
      )
      .digest('hex');
    const operationId = { owner: data.owner, operationKey };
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
        if (previous.result) return { result: previous.result };
        if (previous.failure) return { failure: previous.failure };

        let result: TransactionsEntity;
        try {
          result = await this.register(manager, data);
        } catch (error) {
          if (
            !(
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
        await operations.update(operationId, { result });
        return { result };
      },
    );

    if (outcome.failure) {
      throw new HttpException(outcome.failure.response, outcome.failure.status);
    }
    return outcome.result;
  }

  /** Reads the outcome of the caller's registration without modifying it. */
  async getOperationResult(
    owner: string,
    operationKey: string,
  ): Promise<TransactionOperationResult> {
    const operation = await this._repository.manager
      .getRepository(TransactionOperationEntity)
      .findOneBy({ owner, operationKey });

    if (operation?.result) {
      return { status: 'completed', transactionId: operation.result.id };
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

    const transactions = manager.getRepository(TransactionsEntity);
    const transaction = transactions.create(data);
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
      ammount: account.ammount + data.value * (category.positive ? 1 : -1),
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

  async createTransfer(data: CreateTransferTransactionDTO & { owner: string }) {
    const originAccount = await this._accountsService.findOneBy({
      id: data.origin,
    });
    const destinyAccount = await this._accountsService.findOneBy({
      id: data.destiny,
    });

    const originCategoryParam =
      await this._parametersService.findOneByQueryBuilder(async qb => {
        qb.innerJoin('bk_tb_parameters', 'b', 'a.parameter = b.id');
        qb.where('b.key = :key', { key: 'transference_origin_category' });
        qb.andWhere('a.owner = :owner', {
          owner: data.owner,
        });
        return await qb.getOneOrFail();
      });

    const destinyCategoryParam =
      await this._parametersService.findOneByQueryBuilder(async qb => {
        qb.innerJoin('bk_tb_parameters', 'b', 'a.parameter = b.id');
        qb.where('b.key = :key', { key: 'transference_destiny_category' });
        qb.andWhere('a.owner = :owner', {
          owner: data.owner,
        });
        return await qb.getOneOrFail();
      });

    const originCategory = await this._categoriesService.findOneBy({
      id: originCategoryParam.value,
    });
    const destinyCategory = await this._categoriesService.findOneBy({
      id: destinyCategoryParam.value,
    });

    const batchId = randomUUID();

    const originTransaction = this._repository.create({
      description: data.description,
      value: data.value,
      batchId,
      owner: data.owner,
      category: originCategory.id,
      account: originAccount.id,
      date: data.date || new Date().toISOString(),
    });
    const destinyTransaction = this._repository.create({
      description: data.description,
      value: data.value,
      batchId,
      owner: data.owner,
      category: destinyCategory.id,
      account: destinyAccount.id,
      date: data.date || new Date().toISOString(),
    });

    const transactions = await this._repository.save([
      originTransaction,
      destinyTransaction,
    ]);
    await this._accountsService.update(originAccount.id, {
      ammount: originAccount.ammount - data.value,
    });
    await this._accountsService.update(destinyAccount.id, {
      ammount: destinyAccount.ammount + data.value,
    });

    return transactions;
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
function sameTransactionDate(stored: string, submitted: string) {
  if (stored === submitted) return true;
  return (
    Math.floor(new Date(stored).getTime() / 1000) ===
    Math.floor(new Date(submitted).getTime() / 1000)
  );
}
