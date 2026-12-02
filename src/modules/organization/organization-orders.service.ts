import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { AccessContext } from '../auth/access';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { BranchOrder } from './organization.schemas';

@Injectable()
export class OrganizationOrdersService {
  constructor(@InjectModel(BranchOrder.name) private readonly orders: Model<BranchOrder>) {}

  async listOrders(access: AccessContext, { page, limit }: CatalogQueryDto) {
    if (access.role !== 'management' && !access.branchId) return { items: [], total: 0, page, limit };
    const filter = access.role === 'management' ? {} : { branchId: access.branchId };
    const [items, total] = await Promise.all([
      this.orders.find(filter).select('number status branchId createdAt').populate('branchId', 'name')
        .sort({ _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.orders.countDocuments(filter),
    ]);
    return { items, total, page, limit };
  }
}
