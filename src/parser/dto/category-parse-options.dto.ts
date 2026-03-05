export class CategoryParseOptionsDto {
  categoryUrl: string; // url страницы категории amazon по сути обычный листинг товаров
  maxProducts?: number; // мягкий лимит по количеству товаров чтобы демонстрация не растягивалась
}
