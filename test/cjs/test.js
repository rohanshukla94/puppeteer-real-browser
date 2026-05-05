const test = require("node:test");
const assert = require("node:assert");
const { connect } = require("../../lib/cjs/index.js");

const smokeOptions = {
  args: ["--window-size=1280,800", "--no-first-run", "--no-default-browser-check"],
  headless: true,
  turnstile: false,
  disableXvfb: true,
  customConfig: {},
  connectOption: {
    defaultViewport: null,
  },
  plugins: [],
};

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForInstrumentation(page, timeout = 5000) {
  const start = Date.now();

  while (typeof page.realClick !== "function") {
    if (Date.now() - start > timeout) {
      throw new Error("Timed out waiting for page instrumentation.");
    }

    await wait(100);
  }
}

test("connect adds real cursor helpers and patches mouse coordinates", { timeout: 30000 }, async () => {
  const { browser, page } = await connect(smokeOptions);

  try {
    assert.strictEqual(typeof page.realClick, "function");
    assert.ok(page.realCursor);

    await page.goto(
      `data:text/html,${encodeURIComponent(`
        <button id="target" style="margin:80px;width:160px;height:60px">Click</button>
        <div id="result">pending</div>
        <script>
          document.getElementById('target').addEventListener('click', (event) => {
            document.getElementById('result').textContent = JSON.stringify({
              deltaX: event.screenX - event.clientX,
              deltaY: event.screenY - event.clientY,
              screenX: window.screenX,
              screenY: window.screenY
            });
          });
        </script>
      `)}`,
      { waitUntil: "load" }
    );

    await page.waitForSelector("#target");
    await page.click("#target");
    await page.waitForFunction(
      () => document.querySelector("#result").textContent !== "pending"
    );

    const result = JSON.parse(
      await page.$eval("#result", (element) => element.textContent)
    );
    assert.strictEqual(result.deltaX, result.screenX);
    assert.strictEqual(result.deltaY, result.screenY);
  } finally {
    await browser.close();
  }
});

test("new pages are instrumented automatically", { timeout: 30000 }, async () => {
  const { browser } = await connect(smokeOptions);

  try {
    const newPage = await browser.newPage();
    await waitForInstrumentation(newPage);

    assert.strictEqual(typeof newPage.realClick, "function");
    assert.ok(newPage.realCursor);

    await newPage.goto("data:text/html,<title>smoke</title>", {
      waitUntil: "load",
    });

    const userAgent = await newPage.evaluate(() => navigator.userAgent);
    assert.ok(userAgent.includes("Chrome"));

    await newPage.close();
  } finally {
    await browser.close();
  }
});
