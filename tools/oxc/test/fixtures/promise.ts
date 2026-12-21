export const wait = new Promise<void>((done) => {
  setTimeout(done, 1);
});
