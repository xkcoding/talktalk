import { mock, test } from "bun:test";

mock.module("./clock", () => ({})); /* bad */

test("uses real time", async () => {
  const started = Date.now(); /* bad */
  const now = new Date(); /* bad */
  await Bun.sleep(10); /* bad */
  setTimeout(() => {}, 5); /* bad */
  performance.now(); /* bad */
  while (started > 0) { /* bad */
    break;
  }
  for (;;) { /* bad */
    break;
  }
  return now;
});

test("flaky", () => {}, { retry: 3 }); /* bad */
test.only("focused", () => {}); /* bad */
test.skip("skipped without note", () => {}); /* bad */
