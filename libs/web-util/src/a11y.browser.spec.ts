import { afterEach, expect, test } from 'vitest';

import { expectNoA11yViolations } from './a11y';

afterEach(() => {
  document.body.innerHTML = '';
});

test('passes for accessible WCAG 2.2 AA markup', async () => {
  const container = document.createElement('main');
  container.innerHTML = `
    <h1>Notes</h1>
    <form>
      <label for="note-title">Title</label>
      <input id="note-title" type="text" />
      <button type="submit">Save</button>
    </form>
  `;
  document.body.append(container);

  await expect(expectNoA11yViolations(container)).resolves.toBeUndefined();
});

test('fails when an element violates WCAG 2.2 AA', async () => {
  const container = document.createElement('div');
  container.innerHTML = `
    <img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>" />
    <button type="button"></button>
  `;
  document.body.append(container);

  await expect(expectNoA11yViolations(container)).rejects.toThrow(/image-alt/);
  await expect(expectNoA11yViolations(container)).rejects.toThrow(/button-name/);
});
