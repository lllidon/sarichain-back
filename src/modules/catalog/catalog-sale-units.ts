export type CatalogSaleUnitDimension = 'count' | 'mass' | 'volume' | 'length' | 'area' | 'package';

export type CatalogSaleUnit = {
  code: string;
  name: string;
  dimension: CatalogSaleUnitDimension;
  symbol: string;
};

export const CATALOG_SALE_UNITS: readonly CatalogSaleUnit[] = [
  { code: 'mg', name: 'میلی‌گرم', dimension: 'mass', symbol: 'mg' },
  { code: 'g', name: 'گرم', dimension: 'mass', symbol: 'g' },
  { code: 'kg', name: 'کیلوگرم', dimension: 'mass', symbol: 'kg' },
  { code: 'ton', name: 'تن', dimension: 'mass', symbol: 't' },
  { code: 'ml', name: 'میلی‌لیتر', dimension: 'volume', symbol: 'ml' },
  { code: 'l', name: 'لیتر', dimension: 'volume', symbol: 'L' },
  { code: 'm3', name: 'متر مکعب', dimension: 'volume', symbol: 'm³' },
  { code: 'piece', name: 'عدد', dimension: 'count', symbol: 'عدد' },
  { code: 'pair', name: 'جفت', dimension: 'count', symbol: 'جفت' },
  { code: 'dozen', name: 'دوجین', dimension: 'count', symbol: 'دوجین' },
  { code: 'mm', name: 'میلی‌متر', dimension: 'length', symbol: 'mm' },
  { code: 'cm', name: 'سانتی‌متر', dimension: 'length', symbol: 'cm' },
  { code: 'm', name: 'متر', dimension: 'length', symbol: 'm' },
  { code: 'km', name: 'کیلومتر', dimension: 'length', symbol: 'km' },
  { code: 'm2', name: 'متر مربع', dimension: 'area', symbol: 'm²' },
  { code: 'ha', name: 'هکتار', dimension: 'area', symbol: 'ha' },
  { code: 'pack', name: 'بسته', dimension: 'package', symbol: 'بسته' },
  { code: 'box', name: 'جعبه', dimension: 'package', symbol: 'جعبه' },
  { code: 'carton', name: 'کارتن', dimension: 'package', symbol: 'کارتن' },
  { code: 'bag', name: 'کیسه', dimension: 'package', symbol: 'کیسه' },
  { code: 'sack', name: 'گونی', dimension: 'package', symbol: 'گونی' },
  { code: 'crate', name: 'سبد', dimension: 'package', symbol: 'سبد' },
  { code: 'basket', name: 'سبد میوه', dimension: 'package', symbol: 'سبد' },
  { code: 'tray', name: 'شانه', dimension: 'package', symbol: 'شانه' },
  { code: 'container', name: 'ظرف', dimension: 'package', symbol: 'ظرف' },
  { code: 'bucket', name: 'سطل', dimension: 'package', symbol: 'سطل' },
  { code: 'drum', name: 'بشکه', dimension: 'package', symbol: 'بشکه' },
  { code: 'pallet', name: 'پالت', dimension: 'package', symbol: 'پالت' },
  { code: 'bottle', name: 'بطری', dimension: 'package', symbol: 'بطری' },
  { code: 'can', name: 'قوطی', dimension: 'package', symbol: 'قوطی' },
  { code: 'bundle', name: 'دسته', dimension: 'package', symbol: 'دسته' },
  { code: 'roll', name: 'رول', dimension: 'package', symbol: 'رول' },
];
