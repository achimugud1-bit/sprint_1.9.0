// Stable Render entry point (`npm run start`). Composition lives in src/app/.
import { pathToFileURL } from 'node:url';
import { describeConfig, loadConfig } from './src/config/index.mjs';
import { createBrowserService } from './src/app/create-app.mjs';
import { createLogger } from './src/observability/redact.mjs';

export { createBrowserService };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const logger = createLogger();
  const config = loadConfig();
  logger.info('service.starting', describeConfig(config));
  if (config.problems.length > 0) {
    logger.warn('service.misconfigured', { problems: config.problems });
  }
  createBrowserService({ config, logger }).listen(config.port, '0.0.0.0', () => {
    logger.info('service.listening', { port: config.port });
  });
}
