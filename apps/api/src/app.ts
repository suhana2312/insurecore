import fs from 'node:fs';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { config } from './config.js';
import { getDb } from './db/index.js';
import { notFound } from './errors.js';
import { errorHandler } from './middleware/errorHandler.js';
import { metricsState, requestContextMiddleware } from './middleware/requestContext.js';
import { adminRouter } from './routes/admin.js';
import { authRouter } from './routes/auth.js';
import { claimsRouter } from './routes/claims.js';
import { policiesRouter } from './routes/policies.js';
import { productsRouter } from './routes/products.js';
import { quotesRouter } from './routes/quotes.js';
import { settlementsRouter } from './routes/settlements.js';
import { webhooksRouter } from './routes/webhooks.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(
    cors({
      origin: config.corsOrigin.split(',').map((o) => o.trim()),
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token', 'X-Request-Id', 'Idempotency-Key'],
    })
  );

  // Preserve raw body for HMAC-SHA256 webhook signature verification
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = Buffer.from(buf);
      },
    })
  );
  app.use(express.urlencoded({ extended: false }));
  app.use(requestContextMiddleware);

  // Basic API rate limiter (relaxed in test mode)
  if (config.nodeEnv !== 'test') {
    app.use(
      '/api/',
      rateLimit({
        windowMs: 60_000,
        max: 240,
        standardHeaders: true,
        legacyHeaders: false,
      })
    );
  }

  // Operational endpoints
  app.get('/', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'insurecore-api',
      docs: '/docs',
      health: '/health',
      ready: '/ready',
      metrics: '/metrics',
      apiBase: '/api/v1',
    });
  });

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'insurecore-api',
      environment: config.appEnv,
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  app.get('/ready', async (_req, res) => {
    try {
      const db = await getDb();
      await db.query('SELECT 1');
      res.json({ status: 'ready', database: db.engine });
    } catch {
      res.status(503).json({ status: 'not_ready', database: 'unavailable' });
    }
  });

  app.get('/metrics', (_req, res) => {
    res.type('text/plain').send(
      [
        '# HELP insurecore_api_requests_total Total HTTP requests processed',
        '# TYPE insurecore_api_requests_total counter',
        `insurecore_api_requests_total ${metricsState.requestsTotal}`,
        `insurecore_api_requests_errors_total ${metricsState.requestsErrors}`,
        `insurecore_api_status_2xx ${metricsState.byStatus['2xx'] ?? 0}`,
        `insurecore_api_status_4xx ${metricsState.byStatus['4xx'] ?? 0}`,
        `insurecore_api_status_5xx ${metricsState.byStatus['5xx'] ?? 0}`,
      ].join('\n') + '\n'
    );
  });

  // OpenAPI Swagger UI (Assessment 13)
  if (fs.existsSync(config.openApiPath)) {
    try {
      const rawYaml = fs.readFileSync(config.openApiPath, 'utf-8');
      const spec = YAML.parse(rawYaml);
      app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec));
      app.get('/openapi.yaml', (_req, res) => res.type('text/yaml').send(rawYaml));
    } catch {
      // Ignore spec parse error at startup
    }
  }

  // Versioned REST API routes
  const api = express.Router();
  api.use('/auth', authRouter);
  api.use('/', productsRouter);
  api.use('/quotes', quotesRouter);
  api.use('/policies', policiesRouter);
  api.use('/claims', claimsRouter);
  api.use('/settlements', settlementsRouter);
  api.use('/', webhooksRouter);
  api.use('/admin', adminRouter);

  app.use('/api/v1', api);

  app.use((_req, _res, next) => next(notFound('API endpoint not found')));
  app.use(errorHandler);

  return app;
}
