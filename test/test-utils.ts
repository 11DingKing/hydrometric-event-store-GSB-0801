import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { execSync } from 'node:child_process';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';

export function getTestDatabaseUrl(): string {
  const url = process.env.DATABASE_URL_TEST;
  if (!url) {
    throw new Error('DATABASE_URL_TEST must be set to run e2e tests');
  }
  return url;
}

export async function createTestApp(): Promise<INestApplication> {
  process.env.DATABASE_URL = getTestDatabaseUrl();
  process.env.NODE_ENV = 'test';

  try {
    execSync('npx prisma migrate deploy', {
      env: { ...process.env, DATABASE_URL: getTestDatabaseUrl() },
      cwd: process.cwd(),
      stdio: 'pipe',
    });
  } catch (error) {
    throw new Error(`Failed to apply migrations to test database: ${String(error)}`);
  }

  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication();
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  await app.listen(0);
  return app;
}

export async function resetDatabase(app: INestApplication): Promise<void> {
  const prisma = app.get(PrismaService);
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "observations", "stations" RESTART IDENTITY CASCADE;');
}
