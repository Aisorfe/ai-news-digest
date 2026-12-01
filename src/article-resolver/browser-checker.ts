import type { launch as launchBrowser } from 'puppeteer' with {
  'resolution-mode': 'import',
};
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type BrowserContext = Awaited<ReturnType<Browser['createBrowserContext']>>;
type LaunchOptions = NonNullable<Parameters<typeof launchBrowser>[0]>;
import { errorInfo, httpUrl } from './article-resolver.types';
import type { ArticleInspection } from './article-resolver.types';
import { inspectHtml } from './article-inspector';
import { setTimeout as delay } from 'node:timers/promises';

/** One lazily launched browser per batch, with a fresh context for each article. */
export function createBrowserChecker({
  launch = launchPuppeteer,
  timeoutMs = 30000,
  renderTimeoutMs = 10000,
  headless = true,
}: {
  launch?: (options: LaunchOptions) => Promise<Browser>;
  timeoutMs?: number;
  renderTimeoutMs?: number;
  headless?: boolean;
} = {}) {
  let browserPromise: Promise<Browser> | undefined;
  return {
    async check(
      url: string,
      { minWords = 200 }: { minWords?: number } = {},
    ): Promise<ArticleInspection> {
      let context: BrowserContext | undefined;
      try {
        url = httpUrl(url);
        browserPromise ??= launch({ headless, timeout: timeoutMs });
        const browser = await browserPromise;
        context = await browser.createBrowserContext();
        const page = await context.newPage();
        await page.setViewport({ width: 1440, height: 1000 });
        await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
        page.setDefaultTimeout(timeoutMs);
        const warnings = [];
        let status: number | undefined;
        // Track the latest main-document response, including redirects/reloads.
        page.on('response', (response) => {
          const request = response.request();
          if (
            request.isNavigationRequest() &&
            request.frame() === page.mainFrame()
          ) {
            status = response.status();
          }
        });
        try {
          const response = await page.goto(url, {
            waitUntil: 'domcontentloaded',
            timeout: timeoutMs,
          });
          if (response) status = response.status();
        } catch (error) {
          if (
            !(error instanceof Error) ||
            error.name !== 'TimeoutError' ||
            status === undefined
          )
            throw error;
          // A slow subresource must not discard an already loaded document.
          warnings.push('Navigation timed out; inspecting the loaded document');
        }
        const renderDeadline = Date.now() + renderTimeoutMs;
        try {
          await page.waitForNetworkIdle({
            idleTime: 1000,
            concurrency: 2,
            timeout: renderTimeoutMs,
          });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== 'TimeoutError')
            throw error;
          warnings.push(
            'Network did not become idle before the render deadline; content may be incomplete',
          );
        }
        const contentType = await page.evaluate(() => document.contentType);
        if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
          return {
            status,
            finalUrl: page.url(),
            classification:
              status !== undefined && [401, 403, 429].includes(status)
                ? 'blocked'
                : status !== undefined && (status < 200 || status >= 300)
                  ? 'http_error'
                  : 'non_html',
            articleTextPresent: false,
            evidence: [
              `Browser document Content-Type: ${contentType}`,
              ...warnings,
            ],
          };
        }
        let result: ArticleInspection;
        let finalUrl;
        // Network idle can occur before delayed application code starts loading
        // the article. Recheck sparse documents within the same render budget.
        do {
          finalUrl = page.url();
          const html = await page.content();
          if (Buffer.byteLength(html) > 10_000_000)
            throw new Error('Rendered HTML exceeds 10 MB inspection limit');
          result = inspectHtml(html, {
            url: finalUrl,
            status: status ?? 200,
            minWords,
          });
          if (
            !['dynamic_suspected', 'insufficient_text'].includes(
              result.classification,
            ) ||
            Date.now() >= renderDeadline
          )
            break;
          await delay(Math.min(1000, Math.max(0, renderDeadline - Date.now())));
        } while (true);
        return {
          ...result,
          status,
          finalUrl,
          evidence: [
            ...result.evidence,
            'Inspected browser DOM after JavaScript execution',
            ...warnings,
          ],
        };
      } catch (error) {
        return {
          classification: 'browser_failed',
          articleTextPresent: null,
          evidence: [errorInfo(error).message, errorInfo(error).code].filter(
            (value): value is string => Boolean(value),
          ),
        };
      } finally {
        await context?.close().catch(() => {});
      }
    },
    async close() {
      if (browserPromise) {
        const browser = await browserPromise.catch(() => null);
        await browser?.close();
        browserPromise = undefined;
      }
    },
  };
}

async function launchPuppeteer(options: LaunchOptions): Promise<Browser> {
  const { default: puppeteer } = await import('puppeteer');
  return puppeteer.launch(options);
}
