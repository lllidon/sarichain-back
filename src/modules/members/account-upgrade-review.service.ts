import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, isObjectIdOrHexString } from 'mongoose';
import type { AccessRequest } from '../auth/access';
import { KarshaLedgerService } from './karsha-ledger.service';
import { AccountUpgradeBaseService } from './account-upgrade.base';
import { AccountUpgradeReviewDto } from './dto/account-upgrade.dto';

@Injectable()
export class AccountUpgradeReviewService extends AccountUpgradeBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly karsha: KarshaLedgerService,
  ) { super(connection); }

  async own(member: any) {
    const rows = await this.requests.find({ memberId: member._id }, { projection: { documents: 0 } })
      .sort({ createdAt: -1 }).limit(20).toArray();
    return { items: rows };
  }

  async list(request: AccessRequest) {
    if (!['management', 'admin'].includes(request.access.role)) throw new BadRequestException('دسترسی مدیریت لازم است.');
    const rows = await this.requests.find({ status: 'pending' }).sort({ createdAt: -1 }).limit(200).toArray();
    return { items: rows.map(row => ({ ...row, documents: (row.documents || []).map((doc: any) => ({
      type: doc.type, fileName: doc.fileName, mimeType: doc.mimeType,
      dataUrl: 'data:' + doc.mimeType + ';base64,' + this.decryptDocument(doc).toString('base64'),
    })) })) };
  }

  async review(request: AccessRequest, id: string, input: AccountUpgradeReviewDto) {
    if (!['management', 'admin'].includes(request.access.role)) throw new BadRequestException('دسترسی مدیریت لازم است.');
    if (!isObjectIdOrHexString(id) || !['approved', 'rejected'].includes(input.status || '') ||
      (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 500))) {
      throw new BadRequestException('تصمیم یا شناسه درخواست معتبر نیست.');
    }
    const row = await this.requests.findOne({ _id: new Types.ObjectId(id), status: 'pending' });
    if (!row) throw new BadRequestException('این درخواست قبلاً بررسی شده یا وجود ندارد.');
    const now = new Date();
    if (input.status === 'approved') {
      if (row.kind === 'transport') {
        await this.connection.db!.collection('member_vehicles').updateOne({ memberId: row.memberId }, {
          $set: { ...row.vehicle, memberId: row.memberId, updatedAt: now }, $setOnInsert: { createdAt: now },
        }, { upsert: true });
        await this.members.updateOne({ _id: row.memberId }, {
          $addToSet: { serviceTypes: 'driver' },
          $set: { vehicle: { type: row.vehicle.type, plate: row.vehicle.plate, license: row.vehicle.license },
            driverReview: { status: 'approved', reviewedAt: now, reviewedBy: request.userId }, updatedAt: now },
        });
      } else if (row.kind === 'producer_categories') {
        const categories = Array.isArray(row.requestedCategoryIds) ? row.requestedCategoryIds : [];
        if (!categories.length) throw new BadRequestException('درخواست تغییر دسته‌بندی فاقد دسته‌بندی معتبر است.');
        await this.members.updateOne({ _id: row.memberId, 'sellerReview.status': 'approved' }, {
          $set: { allowedProductCategoryIds: categories, updatedAt: now },
        });
      } else {
        const categories = Array.isArray(row.requestedCategoryIds) ? row.requestedCategoryIds : [];
        if (!categories.length) throw new BadRequestException('درخواست تولیدکننده دسته‌بندی مجاز ندارد.');
        await this.members.updateOne({ _id: row.memberId }, {
          $set: { producerType: row.producerType, sellerReview: { status: 'approved', reviewedAt: now, reviewedBy: request.userId },
            allowedProductCategoryIds: categories, updatedAt: now },
        });
      }
    }
    if (input.status === 'approved' && row.kind !== 'producer_categories') {
      // Award the one-time customer onboarding credit after the first document review approval.
      await this.karsha.credit(row.memberId.toString(), 1, {
        reason: 'هدیه تکمیل و تأیید مدارک حساب',
        actor: request.userId,
        idempotencyKey: 'onboarding:' + row.memberId.toString(),
        kind: 'onboarding',
        markOnboarding: true,
      });
    }
    await this.requests.updateOne({ _id: row._id, status: 'pending' }, {
      $set: { status: input.status, reviewNote: input.note?.trim() || '', reviewedAt: now, reviewedBy: request.userId, updatedAt: now },
    });
    return { id, status: input.status };
  }
}
