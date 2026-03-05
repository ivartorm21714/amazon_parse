import { Test, TestingModule } from '@nestjs/testing';
import * as cheerio from 'cheerio';
import { ParserService } from './parser.service';
import { PrismaService } from '../prisma/prisma.service';

describe('ParserService (HTML parsing helpers)', () => {
  let service: ParserService;

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ParserService,
        {
          provide: PrismaService,
          useValue: {}, // простая заглушка тут базу сознательно не трогаем
        },
      ],
    }).compile();

    service = module.get<ParserService>(ParserService);
  });

  it('extractProductCards корректно парсит товары из HTML категории', () => {
    const html = `
      <div class="s-main-slot">
        <div data-asin="ASIN123" data-component-type="s-search-result">
          <h2>
            <a href="/dp/ASIN123"><span>Super Headphones</span></a>
          </h2>
          <span aria-label="4.5 out of 5 stars"></span>
          <span>1,234</span>
        </div>
        <div data-asin="" data-component-type="s-search-result">
          <!-- пустой asin должен быть проигнорирован -->
        </div>
      </div>
    `;

    const $ = cheerio.load(html);
    const result = (service as any).extractProductCards($) as Array<{
      asin: string;
      title: string;
      url: string;
      rating?: number;
      ratingsCount?: number;
    }>;

    expect(result).toHaveLength(1);
    const [product] = result;
    expect(product.asin).toBe('ASIN123');
    expect(product.title).toBe('Super Headphones');
    expect(product.url).toBe('https://www.amazon.com/dp/ASIN123');
    expect(product.rating).toBe(4.5);
    expect(product.ratingsCount).toBe(1234);
  });

  it('extractReviews корректно парсит отзывы из HTML страницы отзывов', () => {
    const html = `
      <div id="cm_cr-review_list">
        <div class="review" id="R123">
          <i class="review-rating"><span>5.0 out of 5 stars</span></i>
          <a class="review-title"><span>Amazing product</span></a>
          <span class="review-text-content"><span>Loved it, great sound!</span></span>
          <span class="review-date">Reviewed in the United States on January 1, 2024</span>
          <span class="a-profile-name">John Doe</span>
          <a class="a-profile" href="/gp/profile/amzn1.account.ABC"></a>
          <span class="a-color-state">Verified Purchase</span>
          <span class="cr-vote"><span class="a-size-base">10 people found this helpful</span></span>
        </div>
      </div>
    `;

    const $ = cheerio.load(html);
    const result = (service as any).extractReviews($) as Array<{
      amazonId: string;
      rating: number;
      title?: string;
      body: string;
      reviewDate: Date;
      authorName?: string;
      authorProfileUrl?: string;
      verifiedPurchase?: boolean;
      helpfulCount?: number;
    }>;

    expect(result).toHaveLength(1);
    const [review] = result;

    expect(review.amazonId).toBe('R123');
    expect(review.rating).toBe(5);
    expect(review.title).toBe('Amazing product');
    expect(review.body).toBe('Loved it, great sound!');
    expect(review.authorName).toBe('John Doe');
    expect(review.authorProfileUrl).toBe('https://www.amazon.com/gp/profile/amzn1.account.ABC');
    expect(review.verifiedPurchase).toBe(true);
    expect(review.helpfulCount).toBe(10);
    expect(review.reviewDate instanceof Date).toBe(true);
    expect(Number.isNaN(review.reviewDate.getTime())).toBe(false);
  });
});
