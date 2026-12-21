import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { CoreApi } from './api-surface';

export const healthResponseSchema = z.object({
  status: z.literal('ok').meta({
    description: 'Current service health status',
    example: 'ok',
  }),
});

export class HealthResponseDto extends createZodDto(healthResponseSchema) {}

@ApiTags('System')
@CoreApi()
@Controller()
export class HealthController {
  @Get('/healthz')
  @ApiOperation({
    operationId: 'health-check',
    summary: 'Health check',
    description: 'Returns service readiness status.',
  })
  @ApiOkResponse({ type: HealthResponseDto })
  check(): HealthResponseDto {
    return { status: 'ok' };
  }
}
