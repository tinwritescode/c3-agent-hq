import { publishStack, runsOnCompose } from './env/env';
import { startStack } from './stack';
import { startComposeStack } from './stack/compose';

/** Playwright calls the returned function after the last test. */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const { info, stop } = await (runsOnCompose() ? startComposeStack() : startStack());
  publishStack(info);
  return stop;
}
