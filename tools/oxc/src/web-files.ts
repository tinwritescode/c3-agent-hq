const WEB_SOURCE = /\/(?:apps\/web|libs\/web-[^/]+)\/src\//;
const TEST_CODE = /\.spec\.tsx?$|\.stories\.tsx$|\/src\/testing(?:\/|\.ts$)/;

/** Whether a file ships with the web app: its own source or a web library's, without test code. */
export function isWebSource(filename: string): boolean {
  const file = filename.replaceAll('\\', '/');
  return WEB_SOURCE.test(file) && !TEST_CODE.test(file);
}
