import { ServiceUnavailableException } from '@nestjs/common';
import { Connection } from 'mongoose';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export abstract class AccountUpgradeBaseService {
  constructor(protected readonly connection: Connection) {}

  protected get requests() { return this.connection.db!.collection('account_upgrade_requests'); }
  protected get members() { return this.connection.db!.collection('members'); }

  protected encryptionKey() {
    // TEMPORARY DEVELOPMENT KEY. Replace with a secret environment variable before production.
    const value = process.env.ACCOUNT_UPGRADE_ENCRYPTION_KEY || '73617269636861696e2d74656d702d6b657973617269636861696e2d74656d70';
    if (!/^[a-f0-9]{64}$/i.test(value)) {
      throw new ServiceUnavailableException('کلید رمزنگاری مدارک ارتقای حساب روی سرور تنظیم نشده است.');
    }
    return Buffer.from(value, 'hex');
  }

  protected encryptDocument(data: Buffer) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return { data: encrypted.toString('base64'), iv: iv.toString('base64'), authTag: cipher.getAuthTag().toString('base64') };
  }

  protected validDocument(file: { mimetype: string; buffer: Buffer }) {
    const bytes = file.buffer;
    if (file.mimetype === 'image/jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (file.mimetype === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (file.mimetype === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (file.mimetype === 'application/pdf') return bytes.toString('ascii', 0, 5) === '%PDF-';
    return false;
  }

  protected decryptDocument(document: { data: string; iv: string; authTag: string }) {
    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey(), Buffer.from(document.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(document.authTag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(document.data, 'base64')), decipher.final()]);
  }
}
