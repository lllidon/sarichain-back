export const MATERIAL_SUPPLIER_CATEGORIES = [
  {
    id: 'crop-protection', name: 'سم و آفت‌کش',
    subcategories: [
      { id: 'insecticides', name: 'حشره‌کش' }, { id: 'fungicides', name: 'قارچ‌کش' },
      { id: 'herbicides', name: 'علف‌کش' }, { id: 'acaricides', name: 'کنه‌کش' },
      { id: 'biological-control', name: 'کنترل زیستی آفات' }, { id: 'adjuvants', name: 'روغن و مواد همراه سم' },
    ],
  },
  {
    id: 'fertilizers', name: 'کود و تغذیه گیاه',
    subcategories: [
      { id: 'macro-fertilizers', name: 'کودهای ماکرو' }, { id: 'micro-fertilizers', name: 'کودهای میکرو' },
      { id: 'organic-fertilizers', name: 'کودهای آلی و دامی' }, { id: 'bio-fertilizers', name: 'کودهای زیستی' },
      { id: 'soil-amendments', name: 'اصلاح‌کننده‌های خاک' }, { id: 'growth-stimulants', name: 'محرک رشد و اسیدهای آمینه' },
    ],
  },
  {
    id: 'seeds-plants', name: 'بذر، نشا و نهال',
    subcategories: [
      { id: 'field-seeds', name: 'بذر محصولات زراعی' }, { id: 'vegetable-seeds', name: 'بذر سبزی و صیفی' },
      { id: 'seedlings', name: 'نشا' }, { id: 'saplings', name: 'نهال و پایه' },
    ],
  },
  {
    id: 'irrigation', name: 'آبیاری و انتقال آب',
    subcategories: [
      { id: 'pipes', name: 'لوله و لوله‌های پلی‌اتیلن' }, { id: 'fittings', name: 'اتصالات' },
      { id: 'valves', name: 'شیرآلات و کنترل جریان' }, { id: 'filters', name: 'فیلتر و فیلتراسیون' },
      { id: 'pumps', name: 'پمپ و تجهیزات پمپاژ' }, { id: 'drip-irrigation', name: 'آبیاری قطره‌ای و نوار تیپ' },
      { id: 'sprinklers', name: 'آب‌پاش و تجهیزات بارانی' },
    ],
  },
  {
    id: 'machinery', name: 'ماشین‌آلات و ادوات کشاورزی',
    subcategories: [
      { id: 'tractors', name: 'تراکتور و متعلقات' }, { id: 'sprayers', name: 'سمپاش' },
      { id: 'tillage-tools', name: 'ادوات خاک‌ورزی و کاشت' }, { id: 'harvesting-tools', name: 'ادوات برداشت' },
      { id: 'machinery-parts', name: 'قطعات و لوازم یدکی' },
    ],
  },
  {
    id: 'greenhouse', name: 'تجهیزات گلخانه',
    subcategories: [
      { id: 'greenhouse-structures', name: 'سازه و پوشش گلخانه' }, { id: 'climate-control', name: 'کنترل اقلیم و تهویه' },
      { id: 'heating-cooling', name: 'گرمایش و سرمایش' }, { id: 'hydroponics', name: 'کشت هیدروپونیک' },
    ],
  },
  {
    id: 'tools-safety', name: 'ابزار و تجهیزات عمومی',
    subcategories: [
      { id: 'hand-tools', name: 'ابزار باغبانی و دستی' }, { id: 'safety-equipment', name: 'تجهیزات ایمنی' },
      { id: 'measurement-tools', name: 'ابزار اندازه‌گیری' }, { id: 'packaging', name: 'بسته‌بندی و ملزومات' },
    ],
  },
  {
    id: 'livestock', name: 'تجهیزات دام و طیور',
    subcategories: [
      { id: 'animal-feed', name: 'خوراک و مکمل دام و طیور' }, { id: 'livestock-equipment', name: 'تجهیزات دامداری' },
      { id: 'poultry-equipment', name: 'تجهیزات مرغداری' }, { id: 'milking-equipment', name: 'تجهیزات شیردوشی' },
    ],
  },
] as const;

export type MaterialSupplierCategoryId = typeof MATERIAL_SUPPLIER_CATEGORIES[number]['id'];

export function findMaterialSupplierCategory(id: string) {
  return MATERIAL_SUPPLIER_CATEGORIES.find(category => category.id === id);
}

export function isMaterialSupplierSubcategory(categoryId: string, subcategoryId: string) {
  return Boolean(findMaterialSupplierCategory(categoryId)?.subcategories.some(item => item.id === subcategoryId));
}
