import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { json, urlencoded } from 'express';
import { AppModule } from '../src/app.module';

export async function createTestApp(): Promise<INestApplication> {
  process.env.DATABASE_URL = process.env.DATABASE_URL_TEST_OVERRIDE ?? process.env.DATABASE_URL;
  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleFixture.createNestApplication();
  app.use(json({ limit: '10mb' }));
  app.use(urlencoded({ limit: '10mb', extended: true }));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  return app;
}

export function getPrisma(): PrismaClient {
  return new PrismaClient();
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.observation.deleteMany();
  await prisma.batchRequest.deleteMany();
  await prisma.station.deleteMany();
  // Reset the auto-increment id sequences so pagination tests are deterministic.
  await prisma.$executeRawUnsafe('ALTER SEQUENCE observations_id_seq RESTART WITH 1;');
  await prisma.$executeRawUnsafe('ALTER SEQUENCE batch_requests_id_seq RESTART WITH 1;');
}

export async function closeApp(app: INestApplication, prisma: PrismaClient): Promise<void> {
  await app.close();
  await prisma.$disconnect();
}
