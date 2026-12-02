import { Injectable } from '@nestjs/common';
import { CatalogCollection } from './catalog-collection';
import { CatalogWriteDto } from './catalog-write.dto';
import { CatalogDeleteService } from './catalog-delete.service';
import { CatalogEntryWriteService } from './catalog-entry-write.service';
import { CatalogTagWriteService } from './catalog-tag-write.service';

@Injectable()
export class CatalogWriteService {
  constructor(
    private readonly tags: CatalogTagWriteService,
    private readonly entries: CatalogEntryWriteService,
    private readonly deletes: CatalogDeleteService,
  ) {}

  createTag(name: string) { return this.tags.createTag(name); }
  save(collection: CatalogCollection, input: CatalogWriteDto, id?: string) { return this.entries.save(collection, input, id); }
  delete(collection: CatalogCollection, id: string) { return this.deletes.delete(collection, id); }
}
