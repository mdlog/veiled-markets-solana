// Entry point: node dist/server.js (env from the process; see .env.example).
import { ConfigError, describeConfig, loadConfig } from './config.js';
import { createService } from './wiring.js';

async function main() {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (e) {
    // Config errors name the variable, never its value.
    process.stderr.write(`config error: ${(e as Error).message}\n`);
    process.exit(e instanceof ConfigError ? 2 : 1);
  }
  const svc = await createService(cfg);
  svc.app.log.info({ config: describeConfig(cfg) }, 'configuration');
  await svc.start();
  await svc.app.listen({ host: cfg.host, port: cfg.port });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    svc.app.log.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    await svc.stop().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => svc.app.log.error({ err: (e as Error)?.message }, 'unhandled rejection'));
}

main().catch((e) => {
  process.stderr.write(`fatal: ${(e as Error).message}\n`);
  process.exit(1);
});
