import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const CreateTransactionSchema = z.object({
  id: z.string().optional(),
  description: z.string(),
  account: z.string(),
  category: z.string(),
  date: z.string(),
  value: z.number(),
  expectedDirection: z.enum(['credit', 'debit']).optional(),
});

export class CreateTransactionDTO extends createZodDto(
  CreateTransactionSchema,
) {
  /** Transaction id */
  @ApiPropertyOptional()
  id?: string;
  /** Transaction description */
  @ApiProperty()
  description: string;

  /** Transaction description */
  @ApiProperty()
  account: string;

  /** Transaction date */
  @ApiProperty()
  date: string;

  /** Transaction description */
  @ApiProperty()
  category: string;

  /** Transaction description */
  @ApiProperty()
  value: number;

  /** Direction approved in an external client's transaction preview. */
  @ApiPropertyOptional({ enum: ['credit', 'debit'] })
  expectedDirection?: 'credit' | 'debit';
}
