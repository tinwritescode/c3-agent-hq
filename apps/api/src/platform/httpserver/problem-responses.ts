import { applyDecorators, HttpStatus } from '@nestjs/common';
import { ApiResponse, getSchemaPath, type OpenAPIObject } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import {
  IDEMPOTENCY_HEADER_NAME,
  IDEMPOTENCY_REPLAYED_HEADER,
} from '../idempotency/idempotency.types';

import {
  httpStatusTitle,
  PROBLEM_JSON_CONTENT_TYPE,
  problemDetailsSchema,
} from './problem-details';

type PathItem = OpenAPIObject['paths'][string];
type Operation = NonNullable<PathItem['get']>;
type ResponseObject = Exclude<Operation['responses'][string], { $ref: string } | undefined>;
type HeadersObject = NonNullable<ResponseObject['headers']>;

/** One schema per status, so the generated error types are a union discriminated by `status`. */
function problemSchema<const Status extends number>(status: Status) {
  return problemDetailsSchema.extend({
    status: z.literal(status).meta({ description: 'HTTP status code', example: status }),
  });
}

class BadRequestProblem extends createZodDto(problemSchema(HttpStatus.BAD_REQUEST)) {}
class UnauthorizedProblem extends createZodDto(problemSchema(HttpStatus.UNAUTHORIZED)) {}
class NotFoundProblem extends createZodDto(problemSchema(HttpStatus.NOT_FOUND)) {}
class ConflictProblem extends createZodDto(problemSchema(HttpStatus.CONFLICT)) {}
class PreconditionFailedProblem extends createZodDto(
  problemSchema(HttpStatus.PRECONDITION_FAILED),
) {}
class PayloadTooLargeProblem extends createZodDto(problemSchema(HttpStatus.PAYLOAD_TOO_LARGE)) {}
class UnsupportedMediaTypeProblem extends createZodDto(
  problemSchema(HttpStatus.UNSUPPORTED_MEDIA_TYPE),
) {}
class UnprocessableEntityProblem extends createZodDto(
  problemSchema(HttpStatus.UNPROCESSABLE_ENTITY),
) {}
class PreconditionRequiredProblem extends createZodDto(
  problemSchema(HttpStatus.PRECONDITION_REQUIRED),
) {}
class TooManyRequestsProblem extends createZodDto(problemSchema(HttpStatus.TOO_MANY_REQUESTS)) {}
class InternalServerErrorProblem extends createZodDto(
  problemSchema(HttpStatus.INTERNAL_SERVER_ERROR),
) {}
class BadGatewayProblem extends createZodDto(problemSchema(HttpStatus.BAD_GATEWAY)) {}
class ServiceUnavailableProblem extends createZodDto(
  problemSchema(HttpStatus.SERVICE_UNAVAILABLE),
) {}

const PROBLEM_DTO_BY_STATUS = {
  [HttpStatus.BAD_REQUEST]: BadRequestProblem,
  [HttpStatus.UNAUTHORIZED]: UnauthorizedProblem,
  [HttpStatus.NOT_FOUND]: NotFoundProblem,
  [HttpStatus.CONFLICT]: ConflictProblem,
  [HttpStatus.PRECONDITION_FAILED]: PreconditionFailedProblem,
  [HttpStatus.PAYLOAD_TOO_LARGE]: PayloadTooLargeProblem,
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: UnsupportedMediaTypeProblem,
  [HttpStatus.UNPROCESSABLE_ENTITY]: UnprocessableEntityProblem,
  [HttpStatus.PRECONDITION_REQUIRED]: PreconditionRequiredProblem,
  [HttpStatus.TOO_MANY_REQUESTS]: TooManyRequestsProblem,
  [HttpStatus.INTERNAL_SERVER_ERROR]: InternalServerErrorProblem,
  [HttpStatus.BAD_GATEWAY]: BadGatewayProblem,
  [HttpStatus.SERVICE_UNAVAILABLE]: ServiceUnavailableProblem,
} as const;

export type ProblemStatus = keyof typeof PROBLEM_DTO_BY_STATUS;

/** Pass as `extraModels` so every problem schema lands in `components.schemas`. */
export const PROBLEM_MODELS = Object.values(PROBLEM_DTO_BY_STATUS);

function problemResponse(status: ProblemStatus): ResponseObject {
  return {
    description: httpStatusTitle(status),
    content: {
      [PROBLEM_JSON_CONTENT_TYPE]: {
        schema: { $ref: getSchemaPath(PROBLEM_DTO_BY_STATUS[status]) },
      },
    },
  };
}

/**
 * Documents the problem+json statuses a handler itself can answer with. Statuses coming from the
 * shared HTTP stack (auth, body reader, validation, limits, timeouts) are added to every operation
 * by `documentHttpStack`, so do not repeat them here.
 */
export function ApiProblemResponses(...statuses: ProblemStatus[]): MethodDecorator {
  return applyDecorators(
    ...statuses.map((status) => ApiResponse({ status, ...problemResponse(status) })),
  );
}

const REQUEST_ID_HEADER: HeadersObject = {
  'X-Request-Id': {
    description: 'Id of this request, for support and log correlation',
    required: true,
    schema: { type: 'string' },
  },
};

const RATE_LIMIT_HEADERS: HeadersObject = {
  'Retry-After': {
    description: 'Seconds to wait before retrying',
    required: true,
    schema: { type: 'integer', minimum: 1, example: 1 },
  },
  'X-RateLimit-Limit': {
    description: 'Burst size of the rate limit that was exceeded',
    required: true,
    schema: { type: 'integer', minimum: 1, example: 40 },
  },
};

const REPLAYED_HEADER: HeadersObject = {
  [IDEMPOTENCY_REPLAYED_HEADER]: {
    description: 'Present when the response is a replay of an earlier request with the same key',
    schema: { type: 'string', enum: ['true'] },
  },
};

interface OperationTraits {
  readonly hasBody: boolean;
  readonly hasParameters: boolean;
  readonly isIdempotent: boolean;
  readonly isSecured: boolean;
  readonly isRateLimited: boolean;
}

function httpStackStatuses(traits: OperationTraits): ProblemStatus[] {
  const statuses: ProblemStatus[] = [
    HttpStatus.INTERNAL_SERVER_ERROR,
    HttpStatus.SERVICE_UNAVAILABLE,
  ];
  if (traits.isRateLimited) {
    statuses.push(HttpStatus.TOO_MANY_REQUESTS);
  }
  if (traits.isSecured) {
    statuses.push(HttpStatus.UNAUTHORIZED);
  }
  if (traits.hasBody) {
    statuses.push(
      HttpStatus.BAD_REQUEST,
      HttpStatus.PAYLOAD_TOO_LARGE,
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    );
  }
  if (traits.hasBody || traits.hasParameters) {
    statuses.push(HttpStatus.UNPROCESSABLE_ENTITY);
  }
  if (traits.isIdempotent) {
    statuses.push(HttpStatus.CONFLICT);
  }
  return statuses;
}

function documentOperation(operation: Operation, isRateLimited: boolean): void {
  const parameters = (operation.parameters ?? []).filter((parameter) => 'in' in parameter);
  const isIdempotent = parameters.some(({ name }) => name === IDEMPOTENCY_HEADER_NAME);
  const statuses = httpStackStatuses({
    hasBody: operation.requestBody !== undefined,
    hasParameters: parameters.some((parameter) => parameter.in !== 'header'),
    isIdempotent,
    isSecured: (operation.security ?? []).length > 0,
    isRateLimited,
  });
  for (const status of statuses) {
    operation.responses[status] ??= problemResponse(status);
  }

  for (const [status, response] of Object.entries(operation.responses)) {
    if (!response || '$ref' in response) {
      continue;
    }
    response.headers = {
      ...response.headers,
      ...REQUEST_ID_HEADER,
      ...(status === String(HttpStatus.TOO_MANY_REQUESTS) ? RATE_LIMIT_HEADERS : {}),
      ...(isIdempotent && status.startsWith('2') ? REPLAYED_HEADER : {}),
    };
  }
}

/**
 * Adds what the shared HTTP stack in `bootstrapHttpApp` contributes to every operation: the
 * problem+json statuses answered before or around the handler, and the headers it sets.
 * Documentation only; the wire behaviour stays that of Go C3.
 */
export function documentHttpStack(options: {
  readonly document: OpenAPIObject;
  readonly isRateLimited: (path: string) => boolean;
}): void {
  for (const [path, item] of Object.entries(options.document.paths)) {
    for (const operation of [item.get, item.post, item.put, item.patch, item.delete]) {
      if (operation) {
        documentOperation(operation, options.isRateLimited(path));
      }
    }
  }
}
