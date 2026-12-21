import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const issueTokenSchema = z.strictObject({
  username: z.string().min(1).meta({
    description: 'Account username (dev default: demo)',
    example: 'demo',
  }),
  password: z.string().min(1).meta({
    description: 'Account password (dev default: demo1234)',
    example: 'demo1234',
  }),
});

export class IssueTokenDto extends createZodDto(issueTokenSchema) {}

export const tokenResponseSchema = z.object({
  access_token: z.string().meta({
    description: 'Signed HS256 JWT bearer token',
  }),
  token_type: z.literal('Bearer').meta({
    description: 'HTTP Authorization scheme',
    example: 'Bearer',
  }),
  expires_in: z.number().int().meta({
    description: 'Token lifetime in seconds',
    example: 3600,
  }),
});

export class TokenResponseDto extends createZodDto(tokenResponseSchema) {}

export const principalResponseSchema = z.object({
  user_id: z.string().meta({
    description: 'Authenticated subject identifier',
    example: 'user_2abc123',
  }),
  role: z.string().meta({
    description: 'Assigned authorization role',
    example: 'member',
  }),
});

export class PrincipalResponseDto extends createZodDto(principalResponseSchema) {}
