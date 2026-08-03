import { ValidationPipe, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded } from 'express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
  });

  // Stations can retransmit thousands of records in one batch; allow large JSON
  // payloads (up to 10 MB) while keeping a sane upper bound.
  app.use(json({ limit: '10mb' }));
  app.use(urlencoded({ limit: '10mb', extended: true }));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.enableShutdownHooks();

  const config = new DocumentBuilder()
    .setTitle('Hydrometric Event Store')
    .setDescription(
      'Water regime & rainfall time-series event store. Observations are immutable; corrections form version chains. Supports idempotent batch ingest, time-window queries, current value, and full history.',
    )
    .setVersion('1.0.0')
    .addTag('stations')
    .addTag('observations')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port);
  Logger.log(`Application running on http://localhost:${port}`, 'Bootstrap');
  Logger.log(`OpenAPI docs at http://localhost:${port}/api/docs`, 'Bootstrap');
}

void bootstrap();
