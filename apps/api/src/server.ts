import { createApp } from './app.js';
import { assertProductionSecrets, config } from './config.js';
import { closeDb, getDb } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { seedDatabase } from './db/seed.js';
import { logger } from './logger.js';
import { warmUpRatingService } from './services/ratingClient.js';

async function bootstrap() {
  assertProductionSecrets();
  const db = await getDb();
  await runMigrations(db);
  if (!config.isProdLike) {
    await seedDatabase(db);
  }

  const app = createApp();
  const server = app.listen(config.port, '0.0.0.0', () => {
    logger.info('InsureCore API server listening', {
      port: config.port,
      environment: config.appEnv,
      databaseEngine: db.engine,
      docsUrl: `http://localhost:${config.port}/docs`,
    });
    // Fire-and-forget warm-up ping so FastAPI wakes alongside Express on cloud hosts
    void warmUpRatingService();
  });

  const shutdown = async (signal: string) => {
    logger.info('Graceful shutdown initiated', { signal });
    server.close(async () => {
      await closeDb();
      logger.info('Graceful shutdown complete');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.error('Failed to start InsureCore API', {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
