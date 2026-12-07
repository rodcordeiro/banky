import { randomUUID } from 'node:crypto';
import { INestApplication, VersioningType } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ZodValidationPipe } from 'nestjs-zod';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { AccountsEntity } from '@/modules/accounts/entities/accounts.entity';
import { AccountsService } from '@/modules/accounts/services/accounts.service';
import { AuthService } from '@/modules/auth/services/auth.service';
import { JwtStrategy } from '@/modules/auth/strategies/jwt.strategy';
import { CategoriesController } from '@/modules/categories/controllers/categories.controller';
import { CategoriesEntity } from '@/modules/categories/entities/categories.entity';
import { CategoriesService } from '@/modules/categories/services/categories.service';
import { ParameterValuesService } from '@/modules/parameters/services/parameters.service';
import { PaymentsEntity } from '@/modules/payments/entities/payments.entity';
import { TransactionsController } from '@/modules/transactions/controllers/transactions.controller';
import { TransactionOperationEntity } from '@/modules/transactions/entities/transaction-operation.entity';
import { TransactionsEntity } from '@/modules/transactions/entities/transactions.entity';
import { TransactionsService } from '@/modules/transactions/services/transactions.service';
import { UsersEntity } from '@/modules/users/entities/users.entity';
import { PaginationService } from '@/core/paginate/paginate.service';
import { TransactionOperations1781278085299 } from '@/core/database/migrations/1781278085299-transaction_operations';
import { TransactionDate1720644096008 } from '@/core/database/migrations/1720644096008-transaction_date';
import { EncryptUtils } from '@/common/utils/encrypt.util';

// The suite creates and drops its own temporary schema on this test server.
const mysqlUrl = process.env.TEST_MYSQL_URL;
const describeMySql = mysqlUrl ? describe : describe.skip;

describeMySql('POST /api/v1/transactions (MySQL)', () => {
  const database = `banky_test_${randomUUID().replace(/-/g, '')}`;
  const jwtSecret = 'transaction-suite-jwt';
  const encryptionSecret = 'transaction-suite-encryption';
  let admin: DataSource;
  let source: DataSource;
  let app: INestApplication;
  let createdDatabase = false;
  let token: string;
  let account: AccountsEntity;
  let otherAccount: AccountsEntity;
  let credit: CategoriesEntity;
  let debit: CategoriesEntity;
  let otherCategory: CategoriesEntity;
  let ownChild: CategoriesEntity;
  let foreignChild: CategoriesEntity;
  let otherUser: UsersEntity;
  let user: UsersEntity;

  beforeAll(async () => {
    jest.replaceProperty(
      process,
      'env',
      Object.assign({}, process.env, {
        JWT_SECRET: jwtSecret,
        ENC_SECRET: encryptionSecret,
      }),
    );
    admin = await new DataSource({ type: 'mysql', url: mysqlUrl }).initialize();
    await admin.query(`CREATE DATABASE \`${database}\``);
    createdDatabase = true;

    const target = new URL(mysqlUrl);
    target.pathname = `/${database}`;
    source = await new DataSource({
      type: 'mysql',
      url: target.toString(),
      entities: [
        AccountsEntity,
        CategoriesEntity,
        PaymentsEntity,
        TransactionsEntity,
        TransactionOperationEntity,
        UsersEntity,
      ],
      synchronize: true,
      migrations: [TransactionOperations1781278085299],
    }).initialize();
    const fixture = source.createQueryRunner();
    try {
      // The entity declares a string, but production stores the date as TIMESTAMP.
      await fixture.dropColumn('bk_tb_transactions', 'date');
      await new TransactionDate1720644096008().up(fixture);
    } finally {
      await fixture.release();
    }
    await source.runMigrations();

    const module = await Test.createTestingModule({
      controllers: [TransactionsController, CategoriesController],
      providers: [
        TransactionsService,
        JwtStrategy,
        PaginationService,
        { provide: AuthService, useValue: {} },
        { provide: AccountsService, useValue: {} },
        CategoriesService,
        {
          provide: 'CATEGORIES_REPOSITORY',
          useValue: source.getRepository(CategoriesEntity),
        },
        { provide: ParameterValuesService, useValue: {} },
        {
          provide: 'TRANSACTIONS_REPOSITORY',
          useValue: source.getRepository(TransactionsEntity),
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(new ZodValidationPipe());
    await app.init();

    const users = source.getRepository(UsersEntity);
    user = await users.save(
      users.create({
        username: 'owner',
        name: 'Owner',
        password: 'test-password',
        refreshToken: '',
      }),
    );
    otherUser = await users.save(
      users.create({
        username: 'other',
        name: 'Other',
        password: 'test-password',
        refreshToken: '',
      }),
    );
    token = new JwtService({ secret: jwtSecret }).sign({
      payload: EncryptUtils.encrypt(
        { id: user.id, username: user.username },
        encryptionSecret,
      ),
    });

    const payment = await source
      .getRepository(PaymentsEntity)
      .save({ name: 'Cash' });
    const accounts = source.getRepository(AccountsEntity);
    account = await accounts.save({
      name: 'Owner account',
      ammount: 100,
      threshold: 0,
      paymentType: payment.id,
      owner: user.id,
    });
    otherAccount = await accounts.save({
      name: 'Other account',
      ammount: 100,
      threshold: 0,
      paymentType: payment.id,
      owner: otherUser.id,
    });
    const categories = source.getRepository(CategoriesEntity);
    credit = await categories.save({
      name: 'Credit',
      positive: true,
      owner: user.id,
    });
    debit = await categories.save({
      name: 'Debit',
      positive: false,
      owner: user.id,
    });
    otherCategory = await categories.save({
      name: 'Other',
      positive: true,
      owner: otherUser.id,
    });
    ownChild = await categories.save({
      name: 'Own child',
      positive: true,
      owner: user.id,
      category: credit.id,
    });
    foreignChild = await categories.save({
      name: 'Foreign child',
      positive: true,
      owner: otherUser.id,
      category: credit.id,
    });
  }, 30_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    try {
      await app?.close();
      if (source?.isInitialized) await source.destroy();
      if (createdDatabase) await admin.query(`DROP DATABASE \`${database}\``);
    } finally {
      if (admin?.isInitialized) await admin.destroy();
    }
  });

  beforeEach(async () => {
    await source
      .getRepository(AccountsEntity)
      .update(account.id, { ammount: 100 });
  });

  function post(
    category: CategoriesEntity,
    overrides = {},
    operationKey?: string,
    accessToken = token,
  ) {
    const call = request(app.getHttpServer())
      .post('/api/v1/transactions')
      .set('Authorization', `Bearer ${accessToken}`);
    if (operationKey !== undefined) call.set('Idempotency-Key', operationKey);
    return call.send({
      account: account.id,
      category: category.id,
      date: '2026-12-07',
      description: 'Test transaction',
      value: 10,
      ...overrides,
    });
  }

  function outcome(key: string, accessToken = token) {
    return request(app.getHttpServer())
      .get(`/api/v1/transactions/operations/${key}`)
      .set('Authorization', `Bearer ${accessToken}`);
  }

  async function balance() {
    const current = await source
      .getRepository(AccountsEntity)
      .findOneByOrFail({ id: account.id });
    return current.ammount;
  }

  it('commits credit and debit with the authenticated owner before returning 201', async () => {
    const response = await post(credit, { owner: otherUser.id }).expect(201);
    expect(response.body).toMatchObject({
      account: account.id,
      category: credit.id,
      value: 10,
    });
    expect(response.body.id).toEqual(expect.any(String));
    expect(response.body.owner).toBe(user.id);
    expect(response.body.createdAt).toEqual(expect.any(String));
    expect(response.body.updatedAt).toEqual(expect.any(String));
    expect(await balance()).toBe(110);

    await post(debit).expect(201);
    expect(await balance()).toBe(100);
  });

  it('rejects inaccessible accounts and categories with no side effects', async () => {
    const transactions = source.getRepository(TransactionsEntity);
    const before = await transactions.count();
    await post(credit, { account: otherAccount.id }).expect(404);
    await post(otherCategory).expect(404);
    expect(await transactions.count()).toBe(before);
    expect(await balance()).toBe(100);
  });

  it('lists only owned subcategories as candidates', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/categories')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const root = response.body.items.find(item => item.id === credit.id);
    expect(root.subcategories.map(child => child.id)).toEqual([ownChild.id]);
    await post(foreignChild).expect(404);
  });

  it('reverts the transaction when the balance update fails', async () => {
    const transactions = source.getRepository(TransactionsEntity);
    const before = await transactions.count();
    const operationKey = randomUUID();
    await source.query(`CREATE TRIGGER fail_balance BEFORE UPDATE ON bk_tb_accounts
      FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'test balance failure'`);
    try {
      await post(credit, {}, operationKey).expect(500);
      expect(await transactions.count()).toBe(before);
      expect(await balance()).toBe(100);
    } finally {
      await source.query('DROP TRIGGER fail_balance');
    }
    await post(credit, {}, operationKey).expect(201);
    expect(await transactions.count()).toBe(before + 1);
    expect(await balance()).toBe(110);
  });

  it('preserves both balance changes when requests run concurrently', async () => {
    await Promise.all([
      post(credit, { value: 25 }).expect(201),
      post(debit, { value: 4 }).expect(201),
    ]);
    expect(await balance()).toBe(121);
  });

  it('accepts a legacy caller retry with the same ID without changing the balance twice', async () => {
    const id = randomUUID();
    await post(credit, { id }).expect(201);
    const retry = await post(credit, { id }).expect(201);
    expect(retry.body.id).toBe(id);
    await post(credit, { id, value: 11 }).expect(409);
    expect(await balance()).toBe(110);
  });

  it('serializes concurrent requests and replays the original result after edits', async () => {
    const operationKey = randomUUID();
    const transactions = source.getRepository(TransactionsEntity);
    const countBefore = await transactions.count();
    const [first, concurrent] = await Promise.all([
      post(credit, {}, operationKey).expect(201),
      post(credit, {}, operationKey).expect(201),
    ]);
    expect(first.body).toEqual({ id: expect.any(String) });
    expect(concurrent.body).toEqual(first.body);
    expect(await transactions.count()).toBe(countBefore + 1);
    expect(await balance()).toBe(110);

    await transactions.update(first.body.id, { description: 'Edited later' });
    const replay = await post(credit, {}, operationKey).expect(201);
    expect(replay.body).toEqual(first.body);
    await post(credit, { value: 11 }, operationKey).expect(409);
    expect(await balance()).toBe(110);
  });

  it('scopes the same operation key to distinct authenticated owners', async () => {
    const operationKey = randomUUID();
    const first = await post(credit, {}, operationKey).expect(201);
    const otherToken = new JwtService({ secret: jwtSecret }).sign({
      payload: EncryptUtils.encrypt(
        { id: otherUser.id, username: otherUser.username },
        encryptionSecret,
      ),
    });
    const second = await post(
      otherCategory,
      { account: otherAccount.id },
      operationKey,
      otherToken,
    ).expect(201);
    expect(second.body.id).not.toBe(first.body.id);
    const secondEntry = await source
      .getRepository(TransactionsEntity)
      .createQueryBuilder('entry')
      .where('entry.id = :id AND entry.owner = :owner', {
        id: second.body.id,
        owner: otherUser.id,
      })
      .getOne();
    expect(secondEntry?.id).toBe(second.body.id);
    expect(await balance()).toBe(110);
  });

  it('replays terminal validation failures and rejects malformed keys', async () => {
    await post(credit, {}, 'invalid').expect(400);
    const operationKey = randomUUID();
    const first = await post(otherCategory, {}, operationKey).expect(404);
    const replay = await post(otherCategory, {}, operationKey).expect(404);
    expect(replay.body).toEqual(first.body);
    await post(credit, {}, operationKey).expect(409);
    expect(await balance()).toBe(100);
  });

  it('rejects a category whose direction or availability changed since preview', async () => {
    await post(credit, { expectedDirection: 'debit' }, randomUUID()).expect(
      409,
    );
    const categories = source.getRepository(CategoriesEntity);
    await categories.update(credit.id, { internal: true });
    try {
      await post(credit, { expectedDirection: 'credit' }, randomUUID()).expect(
        409,
      );
    } finally {
      await categories.update(credit.id, { internal: false });
    }
    expect(await balance()).toBe(100);
    await post(credit, { expectedDirection: 'credit' }, randomUUID()).expect(
      201,
    );
    expect(await balance()).toBe(110);
  });

  it.each([
    { date: '2038-01-20' },
    { date: '1970-01-01' },
    { date: '2026-12-07T00:00:00.000Z' },
    { date: '2026-02-30' },
    { description: ' ' },
    { description: 'x'.repeat(256) },
    { id: 'x'.repeat(256) },
    { value: 0 },
    { value: -10 },
  ])(
    'records invalid keyed data as a terminal failure: %j',
    async overrides => {
      const key = randomUUID();
      const invalid = await post(credit, overrides, key).expect(400);
      await post(credit, overrides, key).expect(400).expect(invalid.body);
      await outcome(key)
        .expect(200)
        .expect({ status: 'failed', httpStatus: 400 });
      expect(await balance()).toBe(100);
    },
  );

  it.each(['1970-01-02', '2038-01-19'])(
    'stores the supported boundary %s as UTC midnight in the migrated TIMESTAMP',
    async date => {
      const created = await post(credit, { date }, randomUUID()).expect(201);
      const [entry] = await source.query(
        'SELECT UNIX_TIMESTAMP(date) AS epoch FROM bk_tb_transactions WHERE id = ?',
        [created.body.id],
      );
      expect(Number(entry.epoch)).toBe(Date.parse(`${date}T00:00:00Z`) / 1000);
    },
  );

  it('records a terminal failure if a keyed amount would overflow the balance', async () => {
    await source
      .getRepository(AccountsEntity)
      .update(account.id, { ammount: 1e308 });
    const key = randomUUID();
    await post(credit, { value: 1e308 }, key).expect(400);
    await outcome(key)
      .expect(200)
      .expect({ status: 'failed', httpStatus: 400 });
    expect(await balance()).toBe(1e308);
  });

  it('recovers the committed transaction when the original response was discarded', async () => {
    const operationKey = randomUUID();
    const transactions = source.getRepository(TransactionsEntity);
    const count = await transactions.count();
    await outcome(operationKey).expect(200).expect({ status: 'indeterminate' });

    await post(credit, {}, operationKey).expect(201);
    const result = await outcome(operationKey.toUpperCase()).expect(200);
    expect(result.body).toEqual({
      status: 'completed',
      transactionId: expect.any(String),
    });
    const { transactionId } = result.body;
    await transactions.update(transactionId, { description: 'Edited later' });
    await outcome(operationKey)
      .expect(200)
      .expect({ status: 'completed', transactionId });
    expect(await transactions.count()).toBe(count + 1);
    expect(await balance()).toBe(110);
  });

  it('keeps recovery scoped to the authenticated owner and distinguishes failures', async () => {
    const operationKey = randomUUID();
    await post(otherCategory, {}, operationKey).expect(404);
    await outcome(operationKey)
      .expect(200)
      .expect({ status: 'failed', httpStatus: 404 });

    const otherToken = new JwtService({ secret: jwtSecret }).sign({
      payload: EncryptUtils.encrypt(
        { id: otherUser.id, username: otherUser.username },
        encryptionSecret,
      ),
    });
    await outcome(operationKey, otherToken)
      .expect(200)
      .expect({ status: 'indeterminate' });
    await outcome('invalid').expect(400);
    await request(app.getHttpServer())
      .get(`/api/v1/transactions/operations/${operationKey}`)
      .expect(401);
    expect(await balance()).toBe(100);
  });
});
