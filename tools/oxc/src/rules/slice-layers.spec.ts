import { RuleTester } from '../../test/rule-tester.ts';

import { sliceLayers } from './slice-layers.ts';

const at = (path: string): string => `/repo/apps/api/src/${path}`;
const DOMAIN = at('modules/note/domain/note.service.ts');
const INFRASTRUCTURE = at('modules/note/infrastructure/prisma-note.repository.ts');
const PRESENTATION = at('modules/note/presentation/note.controller.ts');

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'ts' } } });

tester.run('slice-layers', sliceLayers, {
  valid: [
    { filename: DOMAIN, code: "import { randomUUID } from 'node:crypto';" },
    { filename: DOMAIN, code: "import type { NoteRepository } from './note.repository';" },
    { filename: DOMAIN, code: "import type { AppLogger } from '../../../platform/logger/logger';" },
    {
      filename: DOMAIN,
      code: "import { type Cursor } from '../../../platform/pagination/pagination';",
    },
    { filename: DOMAIN, code: "import type { OwnerId } from '../../owner/domain/owner.model';" },
    { filename: INFRASTRUCTURE, code: "import { Injectable } from '@nestjs/common';" },
    {
      filename: INFRASTRUCTURE,
      code: "import { Prisma } from '../../../generated/prisma/client';",
    },
    { filename: INFRASTRUCTURE, code: "import { parseNote } from '../domain/note.model';" },
    { filename: PRESENTATION, code: "import { NoteService } from '../domain/note.service';" },
    { filename: PRESENTATION, code: "import { CreateNoteDto } from './note.dto';" },
    // The module and the composition root wire every layer.
    { filename: at('modules/note/note.module.ts'), code: "import './infrastructure/x';" },
    { filename: at('app-bootstrap.ts'), code: "import './modules/note/infrastructure/x';" },
    // Specs may set up any layer.
    {
      filename: at('modules/note/presentation/note.controller.spec.ts'),
      code: "import { PrismaNoteRepository } from '../infrastructure/prisma-note.repository';",
    },
    { filename: '/repo/libs/web-ui/src/domain/a.ts', code: "import { useState } from 'react';" },
  ],
  invalid: [
    ...[
      "import { Injectable } from '@nestjs/common';",
      "import type { Request } from 'express';",
      "import { z } from 'zod';",
      "import { Prisma } from '../../../generated/prisma/client';",
      "import type { PrismaService } from '../../../platform/database/prisma.service';",
      "import { PrismaNoteRepository } from '../infrastructure/prisma-note.repository';",
      "import { CreateNoteDto } from '../presentation/note.dto';",
      "export { Injectable } from '@nestjs/common';",
      "export * from '@nestjs/common';",
      "const nest = await import('@nestjs/common');",
      "type Req = import('express').Request;",
    ].map((code) => ({ filename: DOMAIN, code, errors: [{ messageId: 'domain' }] })),
    {
      filename: INFRASTRUCTURE,
      code: "import { CreateNoteDto } from '../presentation/note.dto';",
      errors: [{ messageId: 'infrastructure' }],
    },
    ...[
      "import { PrismaNoteRepository } from '../infrastructure/prisma-note.repository';",
      "import { Prisma } from '../../../generated/prisma/client';",
      "import type { PrismaService } from '../../../platform/database/prisma.service';",
      "import { PrismaClient } from '@prisma/client';",
    ].map((code) => ({ filename: PRESENTATION, code, errors: [{ messageId: 'presentation' }] })),
    ...[DOMAIN, INFRASTRUCTURE, PRESENTATION, at('modules/note/note.module.ts')].map(
      (filename) => ({
        filename,
        code: `import { x } from '${filename.endsWith('module.ts') ? '..' : '../..'}/tag/infrastructure/x';`,
        errors: [{ messageId: 'otherSlice' }],
      }),
    ),
    {
      filename: at('platform/httpserver/http-setup.ts'),
      code: "import { NoteService } from '../../modules/note/domain/note.service';",
      errors: [{ messageId: 'platform' }],
    },
  ],
});
