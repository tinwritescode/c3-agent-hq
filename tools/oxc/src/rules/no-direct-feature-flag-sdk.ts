import { defineRule, type ESTree } from '@oxlint/plugins';

const SOURCE = /\/(?:apps|libs)\/[^/]+\/src\//;
const ADAPTER_DIR =
  /\/(?:libs\/web-data-access\/src\/feature-flags|apps\/web\/src\/flags|apps\/api\/src\/platform\/feature-flags)\//;
const OPENFEATURE_SDK = /^@openfeature\//;
const VENDOR_FLAG_SDK =
  /^(?:@launchdarkly\/|launchdarkly-|@flagsmith\/|flagsmith(?:-|$)|@unleash\/|unleash-client$|@growthbook\/|@splitsoftware\/|@statsig\/|statsig-|@devcycle\/|@harnessio\/ff-)/;

/** Keeps feature flag evaluation behind our typed OpenFeature adapters. See docs/rules/feature-flags.md. */
export const noDirectFeatureFlagSdk = defineRule({
  meta: {
    type: 'problem',
    docs: {
      description: 'Import OpenFeature and vendor flag SDKs only in the feature-flags adapters.',
    },
    messages: {
      openfeature:
        'Import @openfeature/* only inside libs/web-data-access/src/feature-flags/, apps/web/src/flags/ or apps/api/src/platform/feature-flags/. Use useFeatureFlag, <FeatureFlag>, context.flags or FeatureFlags instead.',
      vendor:
        'Do not import a feature flag vendor SDK directly. Wrap it as an OpenFeature Provider inside apps/web/src/flags/ or apps/api/src/platform/feature-flags/ instead.',
    },
    schema: [],
  },
  create(context) {
    const file = context.filename.replaceAll('\\', '/');
    if (!SOURCE.test(file) || ADAPTER_DIR.test(file)) {
      return {};
    }
    const check = (source: ESTree.Node | null): void => {
      if (source?.type !== 'Literal' || typeof source.value !== 'string') {
        return;
      }
      if (OPENFEATURE_SDK.test(source.value)) {
        context.report({ node: source, messageId: 'openfeature' });
        return;
      }
      if (VENDOR_FLAG_SDK.test(source.value)) {
        context.report({ node: source, messageId: 'vendor' });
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
