import "reflect-metadata";
import { ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import compression from "compression";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { AppModule } from "./app.module";
import { ProblemDetailsFilter } from "./common/filters/problem-details.filter";
import { PrismaService } from "./common/prisma.service";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  app.use(helmet());
  app.use(compression());
  app.use(cookieParser());
  app.enableCors({
    origin: config.get<string>("CORS_ORIGIN", "http://localhost:3000"),
    credentials: true,
  });

  // Production deploys sit behind a load balancer/reverse proxy (ALB,
  // nginx-ingress, etc.) — without this, req.ip resolves to the proxy's
  // own IP for every request, silently defeating per-IP rate limiting
  // (both the app-wide ThrottlerModule and RedisRateLimitGuard) by
  // making every client share one bucket. `1` trusts exactly one hop
  // (the immediate proxy) rather than blindly trusting the whole
  // X-Forwarded-For chain, which a client could otherwise spoof to
  // impersonate a different IP and dodge rate limits entirely.
  //
  // `INestApplication`'s own type doesn't expose Express-specific
  // methods like `.set()` (it abstracts over Fastify too) — going
  // through `getHttpAdapter().getInstance()` gets the real, properly-typed
  // Express instance underneath rather than reaching for `as any`.
  app
    .getHttpAdapter()
    .getInstance()
    .set("trust proxy", config.get<number>("TRUST_PROXY_HOPS", 1));

  app.setGlobalPrefix("api/v1", { exclude: ["health", "health/ready"] });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new ProblemDetailsFilter());

  const prisma = app.get(PrismaService);
  await prisma.enableShutdownHooks(app);

  // Wires SIGTERM/SIGINT to app.close() — without this, a container
  // orchestrator's SIGTERM (sent before SIGKILL on every rolling
  // deploy/scale-down) just kills the process outright: in-flight
  // requests dropped mid-response, the outbox poll timer never cleared,
  // Redis/Temporal connections never closed cleanly. Every OnModuleDestroy
  // hook in this app (RedisService, TemporalClientService,
  // OutboxDispatcherService, PrismaService above) only runs when
  // something actually calls app.close() — this is what makes sure a
  // real deploy does.
  app.enableShutdownHooks();

  if (config.get<string>("NODE_ENV") !== "production") {
    const swaggerConfig = new DocumentBuilder()
      .setTitle("Stock Journal API")
      .setDescription("Phase 1: identity, trades, journal, analytics")
      .setVersion("0.1.0")
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup("api/docs", app, document);
  }

  const port = config.get<number>("PORT", 4000);
  await app.listen(port);
  console.log(`core listening on :${port}`);
}

void bootstrap();
