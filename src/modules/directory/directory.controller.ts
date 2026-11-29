import { BadRequestException, Body, Controller, Get, Header, Param, Patch, Post, Query, StreamableFile, UploadedFile, UseGuards, UseInterceptors, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { Connection, mongo, isObjectIdOrHexString } from 'mongoose';
import { DirectoryAccessGuard } from './directory-access.guard';
import { AdminGuard } from '../auth/admin.guard';
import { DirectoryQueryDto, SupplierDto, SupplierProductInlineDto, SupplierUpdateDto } from './directory.dto';
import { DirectoryService } from './directory.service';

const maxCatalogAssetBytes = 15 * 1024 * 1024;
const detectCatalogAssetType = (data: Buffer) => {
  if (data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
};

@ApiTags('material-suppliers')
@ApiBearerAuth()
@UseGuards(DirectoryAccessGuard)
@Controller('directory/material-suppliers')
export class DirectoryController {
  constructor(
    private readonly directory: DirectoryService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  private get assets() {
    return this.connection.db!.collection<{ _id: string; data: mongo.Binary; type: string; fileName: string }>('supplier_catalog_assets');
  }

  @Get('categories')
  @Header('Cache-Control', 'private, max-age=300, stale-while-revalidate=600')
  categories() {
    return this.directory.categories();
  }

  @Post('assets')
  @ApiConsumes('multipart/form-data')
  @UseGuards(AdminGuard)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: maxCatalogAssetBytes, files: 1, fields: 0 } }))
  async uploadCatalogAsset(@UploadedFile() file?: { buffer: Buffer; originalname?: string }) {
    if (!file?.buffer?.length || file.buffer.length > maxCatalogAssetBytes) {
      throw new BadRequestException('فایل کاتالوگ معتبر نیست یا حجم آن بیش از ۱۵ مگابایت است.');
    }
    const type = detectCatalogAssetType(file.buffer);
    if (!type) throw new BadRequestException('فقط فایل PDF یا تصویر JPEG، PNG و WebP پذیرفته می‌شود.');
    const id = createHash('sha256').update(file.buffer).digest('hex');
    const extension = type === 'application/pdf' ? 'pdf' : type.slice('image/'.length);
    const rawName = (file.originalname || 'company-catalog')
      .normalize('NFKC').replace(/[\u0000-\u001f\u007f\/\\]/g, '').trim();
    const baseName = (rawName.replace(/\.[^.]*$/, '').trim() || 'company-catalog').slice(0, 160);
    const safeName = baseName + '.' + extension;
    await this.assets.updateOne(
      { _id: id },
      { $setOnInsert: { type, fileName: safeName, data: new mongo.Binary(file.buffer) } },
      { upsert: true },
    );
    return { url: '/directory/material-suppliers/assets/' + id, fileName: safeName, mimeType: type };
  }

  @Get('assets/:id')
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  async readCatalogAsset(@Param('id') id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new NotFoundException();
    const asset = await this.assets.findOne({ _id: id });
    if (!asset) throw new NotFoundException();
    const disposition = 'inline; filename="supplier-catalog.' + (asset.type === 'application/pdf' ? 'pdf' : asset.type.slice('image/'.length)) + '"';
    return new StreamableFile(asset.data.value(), { type: asset.type, disposition });
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@Query() query: DirectoryQueryDto) {
    return this.directory.list(query);
  }

  @Get('manage')
  @UseGuards(AdminGuard)
  @Header('Cache-Control', 'private, no-store')
  manage(@Query() query: DirectoryQueryDto) {
    return this.directory.list(query, true);
  }

  @Post()
  @UseGuards(AdminGuard)
  create(@Body() body: SupplierDto) {
    return this.directory.save(body);
  }

  @Patch(':id/products/:productId')
  @UseGuards(AdminGuard)
  updateProduct(@Param('id') id: string, @Param('productId') productId: string, @Body() body: SupplierProductInlineDto) {
    if (!isObjectIdOrHexString(id) || !isObjectIdOrHexString(productId)) throw new BadRequestException('شناسه معتبر نیست.');
    return this.directory.updateProduct(id, productId, body);
  }

  @Patch(':id')
  @UseGuards(AdminGuard)
  update(@Param('id') id: string, @Body() body: SupplierUpdateDto) {
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('شناسه معتبر نیست.');
    return this.directory.save(body, id);
  }
}
