import { config as loadEnv } from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { ParserService } from './parser.service';

async function bootstrap() {
  // загружаем переменные окружения из файла env в корне backend чтобы раннер вёл себя как основное приложение
  loadEnv();

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'error', 'warn', 'debug'],
  });

  const parser = app.get(ParserService);

  const categoryUrl =
    process.env.AMAZON_CATEGORY_URL ??
    'https://www.amazon.com/s?i=electronics&rh=n%3A172541&page=1';

  const maxProducts = process.env.PARSE_MAX_PRODUCTS
    ? parseInt(process.env.PARSE_MAX_PRODUCTS, 10)
    : 20;

  await parser.parseCategory({ categoryUrl, maxProducts });

  await app.close();
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Parser runner failed', error);
  process.exit(1);
});
