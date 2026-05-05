async function clickBox(page, box) {
  if (!box || !box.width || !box.height) {
    return false;
  }

  const x = box.x + Math.min(30, box.width / 2);
  const y = box.y + box.height / 2;

  await page.mouse.click(x, y, { delay: 50 });
  return true;
}

async function clickElement(page, element) {
  if (!element) {
    return false;
  }

  const box = await element.boundingBox();
  return clickBox(page, box);
}

async function clickParentElement(page, element) {
  const parent = await element.evaluateHandle((node) => node.parentElement);

  try {
    return await clickElement(page, parent);
  } finally {
    await parent.dispose().catch(() => {});
  }
}

async function clickSelectors(page, selector, useParent = false) {
  const elements = await page.$$(selector);
  let clicked = false;

  for (const element of elements) {
    try {
      const didClick = useParent
        ? await clickParentElement(page, element)
        : await clickElement(page, element);
      clicked = didClick || clicked;
    } catch {
      // ignore element-specific click failures
    } finally {
      await element.dispose().catch(() => {});
    }
  }

  return clicked;
}

async function getHeuristicBoxes(page) {
  return page.evaluate(() => {
    const selectors = ["div", "iframe"];
    const seen = new Set();
    const boxes = [];

    const pushBox = (rect) => {
      const key = `${rect.x}:${rect.y}:${rect.width}:${rect.height}`;
      if (seen.has(key)) {
        return;
      }

      seen.add(key);
      boxes.push({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      });
    };

    for (const selector of selectors) {
      document.querySelectorAll(selector).forEach((node) => {
        try {
          const rect = node.getBoundingClientRect();
          const style = window.getComputedStyle(node);
          const isVisible =
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            style.opacity !== "0";
          const hasTurnstileShape =
            rect.width >= 290 &&
            rect.width <= 320 &&
            rect.height >= 40 &&
            (!node.querySelector("*") || node.tagName === "IFRAME");

          if (isVisible && hasTurnstileShape) {
            pushBox(rect);
          }
        } catch {
          // ignore heuristic inspection failures
        }
      });
    }

    return boxes;
  });
}

async function checkTurnstile({ page }) {
  if (!page || (page.isClosed && page.isClosed())) {
    return false;
  }

  const clickedHiddenResponse = await clickSelectors(
    page,
    '[name="cf-turnstile-response"]',
    true
  ).catch(() => false);
  const clickedIframes = await clickSelectors(
    page,
    [
      'iframe[src*="challenges.cloudflare.com"]',
      'iframe[src*="turnstile"]',
      'iframe[title*="Cloudflare security challenge"]',
    ].join(",")
  ).catch(() => false);

  if (clickedHiddenResponse || clickedIframes) {
    return true;
  }

  const boxes = await getHeuristicBoxes(page).catch(() => []);
  let clicked = false;

  for (const box of boxes) {
    try {
      const didClick = await clickBox(page, box);
      clicked = didClick || clicked;
    } catch {
      // ignore heuristic click failures
    }
  }

  return clicked;
}

module.exports = { checkTurnstile };
