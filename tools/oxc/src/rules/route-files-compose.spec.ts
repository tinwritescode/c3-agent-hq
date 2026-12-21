import { RuleTester } from '../../test/rule-tester.ts';

import { routeFilesCompose } from './route-files-compose.ts';

const ROUTE = '/repo/apps/web/src/routes/notes/index.tsx';

const tester = new RuleTester({ languageOptions: { parserOptions: { lang: 'tsx' } } });

tester.run('route-files-compose', routeFilesCompose, {
  valid: [
    ...[
      "import { createFileRoute } from '@tanstack/react-router';",
      "import { listNotesOptions } from '@c3/api-contract/react-query';",
      "import { NoteList } from '@c3/web-feature-notes';",
      "import { ErrorPage } from '@c3/web-ui/error-page';",
      "import { z } from 'zod';",
      "import appCss from '../styles/app.css?url';",
      "import type { ReactNode } from 'react';",
      "import { type ReactNode } from 'react';",
    ].map((code) => ({ filename: ROUTE, code })),
    {
      filename: '/repo/libs/web-feature-notes/src/note-list/note-list.tsx',
      code: "import { useSuspenseQuery } from '@tanstack/react-query';",
    },
    {
      filename: '/repo/apps/web/src/routes/notes/-index.spec.tsx',
      code: "import { expect } from 'vitest';",
    },
  ],
  invalid: [
    ...[
      "import { useState } from 'react';",
      "import { type ReactNode, useState } from 'react';",
      "import { useQuery } from '@tanstack/react-query';",
      "import { useForm } from 'react-hook-form';",
      "import { Button } from 'radix-ui';",
      // The SDK: a route goes through the generated query options.
      "import { listNotes } from '@c3/api-contract';",
    ].map((code) => ({ filename: ROUTE, code, errors: [{ messageId: 'compose' }] })),
    {
      filename: '/repo/apps/web/src/routes/__root.tsx',
      code: "import { useEffect } from 'react';",
      errors: [{ messageId: 'compose' }],
    },
  ],
});
