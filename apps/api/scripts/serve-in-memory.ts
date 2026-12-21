import { startTestServer } from '../src/test/http-test-helper';

/**
 * Serves the real API with in-memory repositories on a free port, so other projects can test
 * against it without a database. Prints the base URL, and stops when stdin closes.
 */
const server = await startTestServer();
process.stdout.write(`${server.baseUrl}\n`);

process.stdin.resume();
process.stdin.once('end', () => {
  void server.close().then(() => process.exit(0));
});
