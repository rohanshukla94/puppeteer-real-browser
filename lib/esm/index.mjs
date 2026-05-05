import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { launch, Launcher } from "chrome-launcher";
import puppeteer from "rebrowser-puppeteer-core";
import kill from "tree-kill";
import { pageController } from "./module/pageController.mjs";

const CHROME_PATH_CANDIDATES = [
  process.env.CHROME_PATH,
  process.env.CHROME_BIN,
  process.env.PUPPETEER_EXECUTABLE_PATH,
  "/run/current-system/sw/bin/chromium",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);

function normalizeHeadlessMode(headless) {
  if (headless === "auto") {
    return false;
  }

  if (headless === true) {
    return "new";
  }

  return headless;
}

function resolveChromePath(chromePath) {
  if (chromePath) {
    return chromePath;
  }

  return CHROME_PATH_CANDIDATES.find((candidate) => fs.existsSync(candidate));
}

function withAutomationControlled(flags) {
  const nextFlags = flags.filter(
    (flag) => !flag.startsWith("--disable-component-update")
  );
  const disableFeaturesIndex = nextFlags.findIndex((flag) =>
    flag.startsWith("--disable-features=")
  );

  if (disableFeaturesIndex >= 0) {
    const [prefix, value = ""] = nextFlags[disableFeaturesIndex].split("=", 2);
    const features = new Set(value.split(",").filter(Boolean));
    features.add("AutomationControlled");
    nextFlags[disableFeaturesIndex] = `${prefix}=${Array.from(features).join(",")}`;
    return nextFlags;
  }

  nextFlags.push("--disable-features=AutomationControlled");
  return nextFlags;
}

function normalizeFlags(flags) {
  const flagMap = new Map();

  for (const flag of flags) {
    if (!flag) {
      continue;
    }

    const key = flag.startsWith("--") ? flag.split("=", 1)[0] : flag;
    flagMap.set(key, flag);
  }

  return Array.from(flagMap.values());
}

function buildChromeFlags({
  args,
  headless,
  proxy,
  ignoreAllFlags,
  defaultFlags,
}) {
  const baseFlags = ignoreAllFlags
    ? []
    : withAutomationControlled(defaultFlags.slice());

  return normalizeFlags([
    ...baseFlags,
    ...args,
    ...(headless !== false ? [`--headless=${headless}`] : []),
    ...(proxy && proxy.host && proxy.port
      ? [`--proxy-server=${proxy.host}:${proxy.port}`]
      : []),
    ...(ignoreAllFlags ? [] : ["--no-sandbox", "--disable-dev-shm-usage"]),
  ]);
}

function shouldStartXvfb({ headless, disableXvfb, Xvfb }) {
  return (
    process.platform === "linux" &&
    disableXvfb === false &&
    headless === false &&
    !process.env.DISPLAY &&
    Xvfb
  );
}

async function maybeStartXvfb({ headless, disableXvfb }) {
  let Xvfb = null;

  try {
    ({ default: Xvfb } = await import("xvfb"));
  } catch {
    Xvfb = null;
  }

  if (!shouldStartXvfb({ headless, disableXvfb, Xvfb })) {
    return null;
  }

  try {
    const session = new Xvfb({
      silent: true,
      xvfb_args: ["-screen", "0", "1920x1080x24", "-ac"],
    });
    session.startSync();
    return session;
  } catch (error) {
    console.warn(
      "xvfb could not be started on Linux. Install it with `sudo apt-get install xvfb`.\n" +
        error.message
    );
    return null;
  }
}

function killProcessTree(pid) {
  if (!pid) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    try {
      kill(pid, "SIGKILL", () => resolve());
    } catch {
      resolve();
    }
  });
}

function resolveUserDataDir(userDataDir) {
  if (typeof userDataDir !== "undefined") {
    return {
      userDataDir,
      temporaryUserDataDir: null,
    };
  }

  const temporaryUserDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "puppeteer-real-browser-")
  );

  return {
    userDataDir: temporaryUserDataDir,
    temporaryUserDataDir,
  };
}

function removeDirectory(directory) {
  if (!directory) {
    return;
  }

  try {
    fs.rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
    });
  } catch {
    // ignore
  }
}

function createCleanup({ xvfbsession, getChrome, temporaryUserDataDir }) {
  let cleanedUp = false;

  return async () => {
    if (cleanedUp) {
      return;
    }

    cleanedUp = true;
    const chrome = getChrome();

    if (xvfbsession) {
      try {
        xvfbsession.stopSync();
      } catch {
        // ignore
      }
    }

    if (chrome && typeof chrome.kill === "function") {
      try {
        await Promise.resolve(chrome.kill());
      } catch {
        // ignore
      }
    }

    await killProcessTree(chrome && chrome.pid);
    removeDirectory(temporaryUserDataDir);
  };
}

async function getPuppeteer(plugins) {
  if (!plugins.length) {
    return puppeteer;
  }

  const { addExtra } = await import("puppeteer-extra");
  const puppeteerWithPlugins = addExtra(puppeteer);

  for (const plugin of plugins) {
    puppeteerWithPlugins.use(plugin);
  }

  return puppeteerWithPlugins;
}

export async function connect({
  args = [],
  headless = false,
  customConfig = {},
  proxy = {},
  turnstile = false,
  connectOption = {},
  disableXvfb = false,
  plugins = [],
  ignoreAllFlags = false,
} = {}) {
  const normalizedHeadless = normalizeHeadlessMode(headless);
  const xvfbsession = await maybeStartXvfb({
    headless: normalizedHeadless,
    disableXvfb,
  });
  const { userDataDir, temporaryUserDataDir } = resolveUserDataDir(
    customConfig.userDataDir
  );
  let chrome = null;
  const cleanup = createCleanup({
    xvfbsession,
    getChrome: () => chrome,
    temporaryUserDataDir,
  });

  try {
    const chromeFlags = buildChromeFlags({
      args,
      headless: normalizedHeadless,
      proxy,
      ignoreAllFlags,
      defaultFlags: Launcher.defaultFlags(),
    });
    const chromePath = resolveChromePath(customConfig.chromePath);

    chrome = await launch({
      ignoreDefaultFlags: true,
      chromeFlags,
      userDataDir,
      ...(chromePath ? { chromePath } : {}),
      ...customConfig,
    });

    const puppeteerInstance = await getPuppeteer(plugins);
    const browser = await puppeteerInstance.connect({
      browserURL: `http://127.0.0.1:${chrome.port}`,
      ...connectOption,
    });
    const attachedPages = new WeakSet();

    browser.once("disconnected", () => {
      void cleanup();
    });

    const attachToPage = async (page) => {
      if (!page || attachedPages.has(page)) {
        return page;
      }

      attachedPages.add(page);
      return pageController({
        page,
        proxy,
        turnstile,
        plugins,
      });
    };

    browser.on("targetcreated", async (target) => {
      if (target.type() !== "page") {
        return;
      }

      try {
        await attachToPage(await target.page());
      } catch {
        // ignore page setup failures for transient targets
      }
    });

    let pages = await browser.pages();
    if (pages.length === 0) {
      pages = [await browser.newPage()];
    }

    pages = await Promise.all(pages.map((page) => attachToPage(page)));

    return {
      browser,
      page: pages[0],
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
