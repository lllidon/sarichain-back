import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Error as MongooseError } from 'mongoose';

@Injectable()
export class CatalogWriteCoordinator {
  private pending = Promise.resolve();

  write<T>(operation: () => Promise<T>) {
    const result = this.pending.then(operation).catch((error: unknown) => {
      if (error instanceof MongooseError.ValidationError || error instanceof MongooseError.StrictModeError) {
        throw new BadRequestException('مقادیر واردشده با ساختار رکورد مطابقت ندارند.');
      }
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        throw new ConflictException('شناسه یا نشانی واردشده تکراری است.');
      }
      throw error;
    });
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
}
