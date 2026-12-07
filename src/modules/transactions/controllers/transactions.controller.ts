import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';

import { Auth } from '@/common/decorators/auth.decorator';

import { TransactionsService } from '../services/transactions.service';
import { CreateTransactionDTO } from '../dto/create.dto';
import { QueryTransactionsDTO } from '../dto/query.dto';
import { CreateTransferTransactionDTO } from '../dto/transfer.dto';
import { CreditPaymentTransactionDTO } from '../dto/credit.dto';

const idempotencyKeyPipe = new ParseUUIDPipe({ optional: true });

@Auth()
@ApiTags('Transactions')
@ApiBearerAuth()
@Controller({
  version: '1',
  path: '/transactions',
})
export class TransactionsController {
  constructor(private readonly _service: TransactionsService) {}

  @Get()
  async index(
    @Req() req: AuthenticatedRequest,
    @Query() query: QueryTransactionsDTO,
  ) {
    return await this._service.listAll({
      ...query,
      owner: req.user.id,
    });
  }
  @Get('uncategorized')
  async uncategorized(@Req() req: AuthenticatedRequest) {
    return await this._service.uncategorized({
      owner: req.user.id,
    });
  }

  @Get('operations/:key')
  @ApiOkResponse({
    description: 'Completed, failed, or indeterminate registration.',
  })
  async operationResult(
    @Req() req: AuthenticatedRequest,
    @Param('key', ParseUUIDPipe) key: string,
  ) {
    return this._service.getOperationResult(req.user.id, key.toLowerCase());
  }

  @Get('/:id')
  async view(@Param('id') id: string) {
    return this._service.findOneBy({ id });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Stable UUID for retrying the same registration.',
  })
  @ApiCreatedResponse({
    description:
      'A keyed registration returns only its ID. Other requests return the transaction.',
  })
  async create(
    @Req() req: AuthenticatedRequest,
    @Body() data: CreateTransactionDTO,
    @Headers('idempotency-key')
    operationKey?: string,
  ) {
    const key = await idempotencyKeyPipe.transform(operationKey, {
      type: 'custom',
      data: 'Idempotency-Key',
    });
    const registration = { ...data, owner: req.user.id };
    return key
      ? this._service.store(registration, key.toLowerCase())
      : this._service.store(registration);
  }

  @Put('/:id')
  async update(
    @Req() req: AuthenticatedRequest,
    @Param('id') id: string,
    @Body() data: Partial<CreateTransactionDTO>,
  ) {
    return this._service.update(id, { ...data, owner: req.user.id });
  }

  @Delete('/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id') id: string) {
    return this._service.destroy(id);
  }

  @Post('transfer')
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description: 'Stable UUID for retrying the same transfer.',
  })
  @ApiCreatedResponse({
    description:
      'A keyed transfer returns the origin entry ID. Other requests return both entries.',
  })
  async createTransfer(
    @Req() req: AuthenticatedRequest,
    @Body() data: CreateTransferTransactionDTO,
    @Headers('idempotency-key') operationKey?: string,
  ) {
    const key = await idempotencyKeyPipe.transform(operationKey, {
      type: 'custom',
      data: 'Idempotency-Key',
    });
    const transfer = { ...data, owner: req.user.id };
    return key
      ? this._service.createTransfer(transfer, key.toLowerCase())
      : this._service.createTransfer(transfer);
  }
  @Post('credit-payment')
  @HttpCode(HttpStatus.OK)
  async creditPayment(
    @Req() req: AuthenticatedRequest,
    @Body() data: CreditPaymentTransactionDTO,
  ) {
    return this._service.payCreditcart({ ...data, owner: req.user.id });
  }
}
