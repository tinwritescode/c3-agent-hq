import { describe, it } from 'bun:test';

import { RuleTester } from 'oxlint/plugins-dev';

RuleTester.describe = describe;
// RuleTester reads `.only` from this function, and Bun throws on that read when CI is set.
RuleTester.it = (name, run) => {
  it(name, run);
};

export { RuleTester };
