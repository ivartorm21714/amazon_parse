import { config as loadEnv } from 'dotenv';
import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';

async function bootstrap() {
  loadEnv();

  const logger = new Logger('DbSmoke');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'error', 'warn'],
  });

  try {
    const prisma = app.get(PrismaService);

    const [productsCount, reviewsCount] = await Promise.all([
      prisma.product.count(),
      prisma.review.count(),
    ]);

    logger.log(`Products count: ${productsCount}`);
    logger.log(`Reviews count: ${reviewsCount}`);

    if (productsCount > 0) {
      const sampleProduct = await prisma.product.findFirst({
        include: {
          reviews: {
            take: 1,
            orderBy: { reviewDate: 'desc' },
          },
        },
      });

      if (!sampleProduct) {
        logger.log('No sample product found (unexpected).');
      } else {
        const truncate = (value: string | null | undefined, max: number) => {
          if (!value) return '';
          return value.length > max ? `${value.slice(0, max - 1)}…` : value;
        };

        logger.log('Sample product with one latest review:');
        logger.log(
          JSON.stringify(
            {
              id: sampleProduct.id,
              asin: sampleProduct.asin,
              title: truncate(sampleProduct.title, 160),
              url: truncate(sampleProduct.url, 200),
              averageRating: sampleProduct.averageRating,
              ratingsCount: sampleProduct.ratingsCount,
              lastSyncedAt: sampleProduct.lastSyncedAt,
              reviews:
                sampleProduct.reviews?.map((r) => ({
                  amazonId: r.amazonId,
                  rating: r.rating,
                  title: truncate(r.title, 120),
                  reviewDate: r.reviewDate,
                })) ?? [],
            },
            null,
            2,
          ),
        );
      }
    } else {
      logger.log('No products found yet. Run `npm run parse:category` first.');
    }
  } finally {
    await app.close();
  }
}

bootstrap().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('DB smoke checker failed', error);
  process.exit(1);
});
