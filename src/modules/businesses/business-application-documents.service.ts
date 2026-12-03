import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { basename } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';

export const MAX_BUSINESS_APPLICATION_DOCUMENT_BYTES = 2 * 1024 * 1024;
export const businessApplicationUploadFields = [
  { name: 'ownerIdentity', maxCount: 1 },
  { name: 'businessLicense', maxCount: 1 },
  { name: 'registrationNotice', maxCount: 1 },
  { name: 'latestChanges', maxCount: 1 },
  { name: 'taxCertificate', maxCount: 1 },
];

export type BusinessApplicationUploadFile = {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
};

export type BusinessApplicationUploadFiles = Record<string, BusinessApplicationUploadFile[] | undefined>;

type DocumentMetadata = {
  kind: string;
  fileName: string;
  storageKey: string;
  mimeType: string;
  size: number;
};

@Injectable()
export class BusinessApplicationDocumentsService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly config: ConfigService,
  ) {}

  async save(
    applicationId: Types.ObjectId,
    companyType: string,
    files: BusinessApplicationUploadFiles | undefined,
    existing: DocumentMetadata[] = [],
  ): Promise<{ documents: DocumentMetadata[]; replacedStorageKeys: string[]; createdStorageKeys: string[] }> {
    const uploads = Object.entries(files ?? {}).flatMap(([kind, rows]) =>
      (rows ?? []).map(file => ({ kind, file })),
    );
    if (uploads.length > businessApplicationUploadFields.length) {
      throw new BadRequestException('تعداد مدارک بارگذاری‌شده بیش از حد مجاز است.');
    }

    for (const { kind, file } of uploads) {
      if (!businessApplicationUploadFields.some(field => field.name === kind)) {
        throw new BadRequestException('نوع مدرک بارگذاری‌شده معتبر نیست.');
      }
      if (!file?.buffer || file.buffer.length < 1 || file.buffer.length > MAX_BUSINESS_APPLICATION_DOCUMENT_BYTES ||
        !this.validFile(file)) {
        throw new BadRequestException('نوع یا حجم یکی از مدارک معتبر نیست. فقط PDF، JPG، PNG یا WEBP تا ۲ مگابایت پذیرفته می‌شود.');
      }
    }

    const uploadedKinds = new Set(uploads.map(item => item.kind));
    const retained = existing.filter(document => !uploadedKinds.has(document.kind));
    const resultingKinds = new Set([...retained.map(document => document.kind), ...uploadedKinds]);
    const requiredKinds = ['ownerIdentity', 'businessLicense'];
    if (companyType !== 'individual') requiredKinds.push('registrationNotice');
    const missing = requiredKinds.filter(kind => !resultingKinds.has(kind));
    if (missing.length) {
      throw new BadRequestException('بارگذاری مدرک هویتی صاحب کسب‌وکار، مجوز فعالیت و برای شخصیت حقوقی آگهی تأسیس الزامی است.');
    }

    const key = this.encryptionKey();
    const collection = this.connection.db!.collection('business_application_documents');
    await collection.createIndex({ storageKey: 1 }, { unique: true });
    await collection.createIndex({ applicationId: 1, kind: 1 });

    const documents: DocumentMetadata[] = [...retained];
    const createdStorageKeys: string[] = [];
    const replacedStorageKeys = existing
      .filter(document => uploadedKinds.has(document.kind))
      .map(document => document.storageKey);

    try {
      for (const { kind, file } of uploads) {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const encrypted = Buffer.concat([cipher.update(file.buffer), cipher.final()]);
        const storageKey = randomUUID();
        const fileName = this.safeFileName(file.originalname);
        await collection.insertOne({
          applicationId,
          storageKey,
          kind,
          fileName,
          mimeType: file.mimetype,
          size: file.buffer.length,
          data: encrypted.toString('base64'),
          iv: iv.toString('base64'),
          authTag: cipher.getAuthTag().toString('base64'),
          createdAt: new Date(),
        });
        createdStorageKeys.push(storageKey);
        documents.push({ kind, fileName, storageKey, mimeType: file.mimetype, size: file.buffer.length });
      }
    } catch (error) {
      if (createdStorageKeys.length) {
        await collection.deleteMany({ applicationId, storageKey: { $in: createdStorageKeys } }).catch(() => undefined);
      }
      throw error;
    }

    return { documents, replacedStorageKeys, createdStorageKeys };
  }

  async remove(applicationId: Types.ObjectId, storageKeys: string[]) {
    if (!storageKeys.length) return;
    await this.connection.db!.collection('business_application_documents')
      .deleteMany({ applicationId, storageKey: { $in: storageKeys } });
  }

  async download(applicationId: Types.ObjectId, storageKey: string) {
    const document = await this.connection.db!.collection('business_application_documents')
      .findOne({ applicationId, storageKey });
    if (!document) throw new NotFoundException('فایل مدرک پیدا نشد.');
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.encryptionKey(),
        Buffer.from(String(document.iv), 'base64'),
      );
      decipher.setAuthTag(Buffer.from(String(document.authTag), 'base64'));
      const buffer = Buffer.concat([
        decipher.update(Buffer.from(String(document.data), 'base64')),
        decipher.final(),
      ]);
      return {
        buffer,
        fileName: String(document.fileName || 'business-document'),
        mimeType: String(document.mimeType || 'application/octet-stream'),
      };
    } catch {
      throw new ServiceUnavailableException('رمزگشایی مدرک امکان‌پذیر نیست؛ کلید رمزنگاری سرور را بررسی کنید.');
    }
  }

  private encryptionKey(): Buffer {
    const value = this.config.get<string>('BUSINESS_APPLICATION_DOCUMENT_ENCRYPTION_KEY') ?? '';
    if (!/^[a-f0-9]{64}$/i.test(value)) {
      throw new ServiceUnavailableException(
        'کلید رمزنگاری مدارک کسب‌وکار تنظیم نشده است. BUSINESS_APPLICATION_DOCUMENT_ENCRYPTION_KEY باید ۶۴ رقم هگزادسیمال باشد.',
      );
    }
    return Buffer.from(value, 'hex');
  }

  private safeFileName(value: string): string {
    const name = basename(String(value ?? '').replace(/\\/g, '/'))
      .replace(/[^\p{L}\p{N}._ -]/gu, '_')
      .trim()
      .slice(0, 120);
    return name || 'business-document';
  }

  private validFile(file: BusinessApplicationUploadFile): boolean {
    const bytes = file.buffer;
    if (file.mimetype === 'image/jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (file.mimetype === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (file.mimetype === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (file.mimetype === 'application/pdf') return bytes.toString('ascii', 0, 5) === '%PDF-';
    return false;
  }
}
