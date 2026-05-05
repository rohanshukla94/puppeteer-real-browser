const { createCursor } = require("ghost-cursor");
const { checkTurnstile } = require("./turnstile.js");

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function notifyPlugins(page, plugins) {
  for (const plugin of plugins) {
    if (!plugin || typeof plugin.onPageCreated !== "function") {
      continue;
    }

    try {
      await plugin.onPageCreated(page);
    } catch {
      // ignore plugin hook failures
    }
  }
}

async function pageController({
  page,
  proxy = {},
  turnstile = false,
  plugins = [],
}) {
  let solveStatus = Boolean(turnstile);

  page.once("close", () => {
    solveStatus = false;
  });

  if (proxy.username && proxy.password) {
    await page.authenticate({
      username: proxy.username,
      password: proxy.password,
    });
  }

  await page.evaluateOnNewDocument(() => {
    const patchCoordinate = (property, clientProperty, screenProperty) => {
      const descriptor = Object.getOwnPropertyDescriptor(
        MouseEvent.prototype,
        property
      );

      if (descriptor && descriptor.configurable === false) {
        return;
      }

      Object.defineProperty(MouseEvent.prototype, property, {
        configurable: true,
        enumerable: descriptor ? descriptor.enumerable : true,
        get() {
          return this[clientProperty] + window[screenProperty];
        },
      });
    };

    patchCoordinate("screenX", "clientX", "screenX");
    patchCoordinate("screenY", "clientY", "screenY");
  });

  await notifyPlugins(page, plugins);

  if (solveStatus) {
    void (async () => {
      while (solveStatus && !(page.isClosed && page.isClosed())) {
        try {
          await checkTurnstile({ page });
        } catch {
          // ignore turnstile errors
        }

        await wait(1000);
      }
    })();
  }

  const cursor = createCursor(page);
  page.realCursor = cursor;
  page.realClick = cursor.click.bind(cursor);

  return page;
}

module.exports = { pageController };
