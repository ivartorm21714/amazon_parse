import { Injectable, Logger } from '@nestjs/common';
import axios, { AxiosInstance } from 'axios';
import * as cheerio from 'cheerio';
import * as fs from 'fs';
import { PrismaService } from '../prisma/prisma.service';
import { CategoryParseOptionsDto } from './dto/category-parse-options.dto';

@Injectable()
export class ParserService {
  private readonly logger = new Logger(ParserService.name);
  private readonly http: AxiosInstance;

  constructor(private readonly prisma: PrismaService) {
    this.http = axios.create({
      timeout: 15000,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
  }

  async parseCategory(options: CategoryParseOptionsDto): Promise<void> {
    const { categoryUrl, maxProducts = 30 } = options;
    this.logger.log(`Start parsing category: ${categoryUrl}`);
    const localCategoryPath = process.env.AMAZON_CATEGORY_HTML_PATH;

    let html: string;

    if (localCategoryPath && fs.existsSync(localCategoryPath)) {
      this.logger.log(
        `Using local HTML snapshot for category: ${localCategoryPath}`,
      );
      html = fs.readFileSync(localCategoryPath, 'utf8');
    } else {
      html = await this.fetchWithRetry(categoryUrl);
    }
    const $ = cheerio.load(html);

    const productCards = this.extractProductCards($).slice(0, maxProducts);
    this.logger.log(`Found ${productCards.length} products on category page`);

    for (const card of productCards) {
      try {
        await this.upsertProductFromCard(card, categoryUrl);
      } catch (error) {
        this.logger.error(
          `Failed to process product ASIN=${card.asin}: ${(error as Error).message}`,
        );
      }
    }
  }

  private async fetchWithRetry(url: string, retries = 3, delayMs = 2000): Promise<string> {
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        // небольшая базовая задержка и немного джиттера перед каждым запросом
        // чтобы не долбить amazon предсказуемым равномерным трафиком
        const jitter = Math.floor(Math.random() * 500);
        await new Promise((resolve) => setTimeout(resolve, delayMs + jitter));

        const response = await this.http.get(url);
        return response.data as string;
      } catch (error) {
        const anyError = error as any;
        const status = anyError?.response?.status as number | undefined;
        const message = (error as Error).message;

        this.logger.warn(
          `Request failed (attempt ${attempt}) for ${url}: status=${status ?? 'n/a'} message=${message}`,
        );

        // для 429 и 503 чуть сильнее замедляемся чтобы выглядеть более живыми
        const isRateLimitedOrBusy = status === 429 || status === 503;
        if (attempt === retries) {
          throw error;
        }

        const backoffBase = isRateLimitedOrBusy ? delayMs * 2 : delayMs;
        const backoff = backoffBase * attempt + Math.floor(Math.random() * 500);
        await new Promise((resolve) => setTimeout(resolve, backoff));
      }
    }
    throw new Error('Unreachable');
  }

  private extractProductCards($: cheerio.CheerioAPI):
    { asin: string; title: string; url: string; rating?: number; ratingsCount?: number }[] {
    const results: { asin: string; title: string; url: string; rating?: number; ratingsCount?: number }[] = [];

    // основная разметка поисковой выдачи amazon обычно хранит asin в атрибуте data-asin
    // здесь берём все элементы внутри основного слота у которых есть data-asin и дальше фильтруем
    $('div.s-main-slot [data-asin]').each((_, el) => {
      const asin = $(el).attr('data-asin');
      if (!asin) return;

      const title = $(el).find('h2 a span').first().text().trim();
      const href = $(el).find('h2 a').attr('href') ?? '';
      const url = href.startsWith('http') ? href : `https://www.amazon.com${href}`;

      const ratingText = $(el)
        .find('span[aria-label*="out of 5 stars"]')
        .first()
        .attr('aria-label');
      const ratingsCountText = $(el)
        .find('span[aria-label] + span')
        .first()
        .text()
        .replace(/[^0-9]/g, '');

      const rating = ratingText ? parseFloat(ratingText) : undefined;
      const ratingsCount = ratingsCountText ? parseInt(ratingsCountText, 10) : undefined;

      results.push({ asin, title, url, rating, ratingsCount });
    });

    // fallback для страниц без стандартной разметки search листинга например octopus виджеты
    // товарных каруселей которые мы сохранили как локальный html снапшот
    if (!results.length) {
      $('.octopus-pc-asin-info-section a.octopus-pc-item-link').each((_, el) => {
        const href = $(el).attr('href') ?? '';
        const url = href.startsWith('http')
          ? href
          : `https://www.amazon.com${href}`;

        const asinMatch = url.match(/\/dp\/([A-Z0-9]{10})/);
        const asin = asinMatch ? asinMatch[1] : undefined;
        if (!asin) return;

        let title = ($(el).attr('title') ?? '').trim();
        if (!title) {
          title = $(el)
            .find('.octopus-pc-asin-title span')
            .first()
            .text()
            .trim();
        }

        let rating: number | undefined;
        let ratingsCount: number | undefined;

        const quickLookSpan = $(el)
          .closest('li')
          .find('span[data-octopus-quick-look]')
          .first();
        const quickLookRaw = quickLookSpan.attr('data-octopus-quick-look');

        if (quickLookRaw) {
          try {
            // в сохранённом html json уже в более удобном виде для парсинга
            const quickLook = JSON.parse(quickLookRaw);

            if (typeof quickLook.reviewDisplayString === 'string') {
              const m = quickLook.reviewDisplayString.match(/([0-9.]+) out of 5/);
              if (m) {
                rating = parseFloat(m[1]);
              }
            }

            if (typeof quickLook.reviewCount === 'string') {
              ratingsCount = parseInt(
                quickLook.reviewCount.replace(/,/g, ''),
                10,
              );
            }
          } catch {
            // если json внезапно сломался просто пропускаем рейтинг и количество
          }
        }

        results.push({ asin, title, url, rating, ratingsCount });
      });
    }

    return results;
  }

  private async upsertProductFromCard(
    card: { asin: string; title: string; url: string; rating?: number; ratingsCount?: number },
    categoryUrl: string,
  ) {
    const product = await this.prisma.product.upsert({
      where: { asin: card.asin },
      create: {
        asin: card.asin,
        title: card.title,
        url: card.url,
        averageRating: card.rating ?? null,
        ratingsCount: card.ratingsCount ?? null,
        lastSyncedAt: new Date(),
      },
      update: {
        title: card.title,
        url: card.url,
        averageRating: card.rating ?? null,
        ratingsCount: card.ratingsCount ?? null,
        lastSyncedAt: new Date(),
      },
    });

    this.logger.log(`Upserted product ASIN=${product.asin}`);

    // todo когда появится реальное дерево категорий можно сюда добавить привязку productcategory

    await this.parseProductReviews(product.asin, product.id);
  }

  private async parseProductReviews(asin: string, productId: number) {
    // для демонстрации берём обычную страницу отзывов amazon и не уходим глубже пары страниц
    const baseUrl = `https://www.amazon.com/product-reviews/${asin}`;

    const maxPages = 2;
    for (let page = 1; page <= maxPages; page++) {
      const url = `${baseUrl}?pageNumber=${page}`;
      this.logger.log(`Fetching reviews page ${page} for ASIN=${asin}`);

      const html = await this.fetchWithRetry(url);
      const $ = cheerio.load(html);

      const reviews = this.extractReviews($);
      if (!reviews.length) {
        this.logger.log(`No reviews found on page ${page} for ASIN=${asin}, stop.`);
        break;
      }

      for (const review of reviews) {
        try {
          await this.upsertReview(productId, review);
        } catch (error) {
          this.logger.error(
            `Failed to upsert review id=${review.amazonId} for ASIN=${asin}: ${(error as Error).message}`,
          );
        }
      }
    }
  }

  private extractReviews($: cheerio.CheerioAPI):
    {
      amazonId: string;
      rating: number;
      title?: string;
      body: string;
      reviewDate: Date;
      authorName?: string;
      authorProfileUrl?: string;
      verifiedPurchase?: boolean;
      helpfulCount?: number;
      url?: string;
    }[] {
    const results: {
      amazonId: string;
      rating: number;
      title?: string;
      body: string;
      reviewDate: Date;
      authorName?: string;
      authorProfileUrl?: string;
      verifiedPurchase?: boolean;
      helpfulCount?: number;
      url?: string;
    }[] = [];

    $('#cm_cr-review_list .review').each((_, el) => {
      const id = $(el).attr('id');
      if (!id) return;

      const ratingText = $(el)
        .find('i.review-rating span')
        .first()
        .text()
        .trim();
      const ratingMatch = ratingText.match(/([0-9]+(?:\.[0-9]+)?)/);
      const rating = ratingMatch ? parseFloat(ratingMatch[1]) : 0;

      const title = $(el).find('a.review-title span').first().text().trim();
      const body = $(el).find('span.review-text-content span').text().trim();

      const dateText = $(el)
        .find('span.review-date')
        .text()
        .replace(/^Reviewed in.*on /, '')
        .trim();
      const reviewDate = new Date(dateText);

      const authorName = $(el).find('span.a-profile-name').first().text().trim();
      const authorProfilePath = $(el).find('a.a-profile').attr('href') ?? '';
      const authorProfileUrl = authorProfilePath
        ? `https://www.amazon.com${authorProfilePath}`
        : undefined;

      const verifiedPurchase =
        $(el).find('span.a-declarative span.a-color-state').text().includes('Verified Purchase') ||
        $(el).find('span.a-color-state').text().includes('Verified Purchase');

      const helpfulText = $(el)
        .find('span.cr-vote span.a-size-base')
        .text()
        .trim();
      const helpfulCountMatch = helpfulText.match(/([0-9,]+)/);
      const helpfulCount = helpfulCountMatch
        ? parseInt(helpfulCountMatch[1].replace(/,/g, ''), 10)
        : undefined;

      results.push({
        amazonId: id,
        rating,
        title,
        body,
        reviewDate,
        authorName,
        authorProfileUrl,
        verifiedPurchase,
        helpfulCount,
      });
    });

    return results;
  }

  private async upsertReview(
    productId: number,
    review: {
      amazonId: string;
      rating: number;
      title?: string;
      body: string;
      reviewDate: Date;
      authorName?: string;
      authorProfileUrl?: string;
      verifiedPurchase?: boolean;
      helpfulCount?: number;
      url?: string;
    },
  ) {
    let authorId: number | undefined;

    if (review.authorName) {
      const author = await this.prisma.reviewAuthor.upsert({
        where: {
          // если amazon не отдаёт стабильный id профиля можно опираться на связку имени и url
          amazonId: review.authorProfileUrl ?? undefined,
        },
        create: {
          amazonId: review.authorProfileUrl ?? null,
          name: review.authorName,
          profileUrl: review.authorProfileUrl ?? null,
        },
        update: {
          name: review.authorName,
          profileUrl: review.authorProfileUrl ?? null,
        },
      });
      authorId = author.id;
    }

    await this.prisma.review.upsert({
      where: { amazonId: review.amazonId },
      create: {
        amazonId: review.amazonId,
        productId,
        authorId: authorId ?? null,
        rating: review.rating,
        title: review.title ?? null,
        body: review.body,
        reviewDate: review.reviewDate,
        verifiedPurchase: review.verifiedPurchase ?? null,
        helpfulCount: review.helpfulCount ?? null,
        url: review.url ?? null,
        firstSeenAt: new Date(),
        lastSeenAt: new Date(),
      },
      update: {
        rating: review.rating,
        title: review.title ?? null,
        body: review.body,
        reviewDate: review.reviewDate,
        verifiedPurchase: review.verifiedPurchase ?? null,
        helpfulCount: review.helpfulCount ?? null,
        url: review.url ?? null,
        authorId: authorId ?? null,
        lastSeenAt: new Date(),
      },
    });

    this.logger.debug(`Upserted review ${review.amazonId} for productId=${productId}`);
  }
}
