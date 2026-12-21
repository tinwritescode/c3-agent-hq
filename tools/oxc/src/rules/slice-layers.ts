import { posix } from 'node:path';

import { defineRule, type ESTree } from '@oxlint/plugins';

const API_SOURCE = '/apps/api/src/';
const SLICE_PATH = /^modules\/([^/]+)\/(?:(domain|infrastructure|presentation)\/)?/;
/** What `domain/` may use besides itself: Node's own modules and framework-free platform code. */
const DOMAIN_PLATFORM = /^platform\/(?:logger|pagination)\//;
const DATABASE = /^(?:generated\/|platform\/database\/|@prisma\/)/;

type MessageId = 'domain' | 'infrastructure' | 'presentation' | 'otherSlice' | 'platform';

/** Keeps the imports of `apps/api/src` pointing inwards. See docs/rules/api-architecture.md. */
export const sliceLayers = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Limit what each layer of an API vertical slice may import.' },
    messages: {
      domain:
        'domain/ may import only domain/ files, node: modules, platform/logger and platform/pagination. Declare an interface here and implement it in infrastructure/.',
      infrastructure:
        'infrastructure/ may not import presentation/. Move the shared type to domain/.',
      presentation:
        'presentation/ may not reach the database or infrastructure/. Call a domain service, and wire its adapter in app-bootstrap.ts.',
      otherSlice:
        "Use another slice only through its domain/ folder; the rest is that slice's own.",
      platform:
        'platform/ may not import modules/. Pass what it needs in from the composition root.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/').split(API_SOURCE)[1];
    if (file === undefined || file.endsWith('.spec.ts')) {
      return {};
    }
    const check = (source: ESTree.Node | null): void => {
      if (source?.type !== 'Literal' || typeof source.value !== 'string') {
        return;
      }
      const target = source.value.startsWith('.')
        ? posix.join(posix.dirname(file), source.value)
        : source.value;
      const messageId = findViolation(file, target);
      if (messageId) {
        context.report({ node: source, messageId });
      }
    };
    return {
      ImportDeclaration: ({ source }) => {
        check(source);
      },
      ExportNamedDeclaration: ({ source }) => {
        check(source);
      },
      ExportAllDeclaration: ({ source }) => {
        check(source);
      },
      ImportExpression: ({ source }) => {
        check(source);
      },
      TSImportType: ({ source }) => {
        check(source);
      },
    };
  },
});

/** `file` is relative to `apps/api/src`; `target` is too, or it is a package name. */
function findViolation(file: string, target: string): MessageId | undefined {
  const [, targetSlice, targetLayer] = SLICE_PATH.exec(target) ?? [];
  if (file.startsWith('platform/')) {
    return targetSlice ? 'platform' : undefined;
  }
  const [, slice, layer] = SLICE_PATH.exec(file) ?? [];
  if (!slice) {
    return undefined;
  }
  if (targetSlice && targetSlice !== slice && targetLayer !== 'domain') {
    return 'otherSlice';
  }
  if (layer === 'domain') {
    const isAllowed =
      targetLayer === 'domain' || target.startsWith('node:') || DOMAIN_PLATFORM.test(target);
    return isAllowed ? undefined : 'domain';
  }
  if (layer === 'infrastructure') {
    return targetLayer === 'presentation' ? 'infrastructure' : undefined;
  }
  if (layer === 'presentation') {
    return targetLayer === 'infrastructure' || DATABASE.test(target) ? 'presentation' : undefined;
  }
  return undefined;
}
