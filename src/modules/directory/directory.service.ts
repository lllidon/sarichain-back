import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Error as MongooseError, Model, Types } from 'mongoose';
import { Tag } from '../catalog/tag.schema';
import { DirectoryQueryDto, normalizeDirectoryText, SupplierUpdateDto } from './directory.dto';
import { MaterialSupplier } from './directory.schema';
import { isMaterialSupplierSubcategory, MATERIAL_SUPPLIER_CATEGORIES } from './supplier-categories';

const escaped = (value: string) => value.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\const escaped = (value: string) => value.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');');
const publicFields = 'name phone alternatePhone contactName province city address hours description email website tagIds products';

@Injectable()
export class DirectoryService {
  constructor(
    @InjectModel(MaterialSupplier.name) private readonly suppliers: Model<MaterialSupplier>,
    @InjectModel(Tag.name) private readonly tags: Model<Tag>,
  ) {}

  categories() {
    return MATERIAL_SUPPLIER_CATEGORIES;
  }

  async list(query: DirectoryQueryDto, manage = false) {
    const search = query.search?.trim();
    const literal = search ? new RegExp(escaped(normalizeDirectoryText(search)), 'iu') : null;
    const productCriteria = {
      ...(!manage && { isActive: true }),
      ...(query.categoryId && { categoryId: query.categoryId }),
      ...(query.subcategoryId && { subcategoryId: query.subcategoryId }),
    };
    const hasProductFilter = Boolean(query.categoryId || query.subcategoryId);
    const filter = {
      ...(!manage && { isActive: true }),
      ...(query.city && { city: new RegExp('^' + escaped(query.city) + '$', 'iu') }),
      ...(query.province && { province: new RegExp('^' + escaped(query.province) + '$', 'iu') }),
      ...(query.tagId && { tagIds: query.tagId }),
      ...(hasProductFilter && { products: { $elemMatch: productCriteria } }),
      ...(literal && { $or: [
        { name: literal }, { contactName: literal }, { description: literal }, { phone: literal },
        { 'products.title': literal }, { 'products.brand': literal }, { 'products.description': literal },
      ] }),
    };
    const [items, total] = await Promise.all([
      this.suppliers.find(filter).select(manage ? publicFields + ' isActive priority feedbackCount positiveFeedbackCount feedbackScore' : publicFields)
        .sort({ priority: -1, feedbackScore: -1, feedbackCount: -1, _id: 1 }).skip((query.page - 1) * query.limit).limit(query.limit)
        .populate('tagIds', 'name').lean().exec(),
      this.suppliers.countDocuments(filter).exec(),
    ]);
    const visibleItems = items.map(supplier => {
      const supplierMatchesSearch = Boolean(search && [supplier.name, supplier.contactName, supplier.description, supplier.phone]
        .some(value => value && literal?.test(value)));
      const products = (supplier.products ?? [])
        .filter(product => manage || product.isActive)
        .filter(product => !query.categoryId || product.categoryId === query.categoryId)
        .filter(product => !query.subcategoryId || product.subcategoryId === query.subcategoryId)
        .filter(product => !literal || supplierMatchesSearch ||
          [product.title, product.brand, product.description].some(value => value && literal.test(value)))
        .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
      return { ...supplier, products };
    });
    return { items: visibleItems, total, page: query.page, limit: query.limit };
  }

  async save(input: SupplierUpdateDto, id?: string) {
    if (Object.values(input).some(value => value === null)) throw new BadRequestException('مقدار خالی نامعتبر است.');
    const supplier = id ? await this.suppliers.findById(id).exec() : new this.suppliers();
    if (!supplier) throw new NotFoundException('تأمین‌کننده پیدا نشد.');
    if (input.tagIds && await this.tags.countDocuments({ _id: { $in: input.tagIds } }) !== input.tagIds.length) {
      throw new BadRequestException('یک یا چند تگ وجود ندارد.');
    }
    if (input.products) {
      const currentIds = new Set(((supplier.products ?? []) as unknown as Array<{ _id: Types.ObjectId }>).map(product => product._id.toString()));
      const submittedIds = new Set<string>();
      for (const product of input.products) {
        if (!isMaterialSupplierSubcategory(product.categoryId, product.subcategoryId)) {
          throw new BadRequestException('زیرگروه انتخاب‌شده با گروه محصول هم‌خوانی ندارد.');
        }
        if (product._id) {
          if (!currentIds.has(product._id) || submittedIds.has(product._id)) {
            throw new BadRequestException('شناسه یکی از محصولات متعلق به این تأمین‌کننده نیست.');
          }
          submittedIds.add(product._id);
        }
      }
    }
    const changes = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
    supplier.set(changes);
    if (supplier.positiveFeedbackCount > supplier.feedbackCount) throw new BadRequestException('تعداد بازخورد مثبت از کل بازخورد بیشتر است.');
    supplier.feedbackScore = (supplier.positiveFeedbackCount + 2) / (supplier.feedbackCount + 4);
    try {
      return await supplier.save();
    } catch (error) {
      if (error instanceof MongooseError.ValidationError) throw new BadRequestException('اطلاعات تأمین‌کننده معتبر نیست.');
      if (error instanceof MongooseError.VersionError) throw new ConflictException('رکورد تغییر کرده است. فهرست را دوباره باز کنید.');
      throw error;
    }
  }
}
