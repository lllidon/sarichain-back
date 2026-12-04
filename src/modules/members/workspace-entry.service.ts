import { BadRequestException, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo, Types, isObjectIdOrHexString } from 'mongoose';
import { LocationsService } from '../locations/locations.service';
import { CatalogQueryDto } from '../catalog/catalog-query.dto';
import { maxUploadImageBytes, prepareUploadedImage } from '../catalog/image-processing';
import { WorkspaceEntryDto, LocationEntryDto } from './dto/web-workspace.dto';
import { Section } from './workspace.constants';
import { WebWorkspaceBaseService } from './web-workspace.base';

@Injectable()
export class WorkspaceEntryService extends WebWorkspaceBaseService {
  constructor(
    @InjectConnection() connection: Connection,
    private readonly locations: LocationsService,
  ) { super(connection); }

  async list(member: any, section: Section, page: number, limit: number) {
    const filter = section === Section.Bulletin ? { section } : { section, memberId: member._id };
    const [items, total] = await Promise.all([
      this.entries.find(filter, { projection: { section: 0, photo: 0 } }).sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit).limit(limit).toArray(),
      this.entries.countDocuments(filter),
    ]);
    return {
      items: items.map(({ _id, memberId, title, details, location, photoType, offer, createdAt }) =>
        ({ id: _id, title, details, location, hasPhoto: photoType ? true : undefined, offer, createdAt, owned: member._id.equals(memberId) })),
      total, page, limit,
    };
  }

  async locationOptions(member: any) {
    const rows = await this.entries.find({ section: Section.Orchards, memberId: member._id }, {
      projection: { title: 1, 'location.city': 1, 'location.latitude': 1, 'location.longitude': 1 },
    }).sort({ title: 1, _id: 1 }).toArray();
    return rows.filter(row => {
      const latitude = row.location?.latitude;
      const longitude = row.location?.longitude;
      return latitude !== null && latitude !== undefined && longitude !== null && longitude !== undefined &&
        Number.isFinite(Number(latitude)) && Math.abs(Number(latitude)) <= 90 &&
        Number.isFinite(Number(longitude)) && Math.abs(Number(longitude)) <= 180;
    }).map(row => ({ id: row._id, title: row.title, city: row.location?.city }));
  }

  async createLocation(member: any, input: LocationEntryDto, file?: { buffer: Buffer }) {
    const placement = await this.locations.memberPlacement({ provinceCode: input.provinceCode, cityCode: input.cityCode });
    const image = file ? await prepareUploadedImage(file.buffer) : null;
    const { insertedId } = await this.entries.insertOne({
      section: Section.Orchards, memberId: member._id, title: input.title, details: input.details?.trim() ?? '',
      location: { ...placement, type: input.type, latitude: input.latitude, longitude: input.longitude },
      ...(image && { photo: new mongo.Binary(image.data), photoType: image.type }),
      createdAt: new Date(),
    });
    return { id: insertedId };
  }

  async locationImage(member: any, id: string) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException();
    const entry = await this.entries.findOne({ _id: new Types.ObjectId(id), section: Section.Orchards, memberId: member._id },
      { projection: { photo: 1, photoType: 1 } });
    if (!entry?.photo || !entry.photoType) throw new NotFoundException();
    return new StreamableFile(entry.photo.value(), { type: entry.photoType });
  }

  async create(member: any, section: Section, input: WorkspaceEntryDto) {
    const { insertedId } = await this.entries.insertOne({
      section, memberId: member._id, title: input.title, details: input.details, createdAt: new Date(),
    });
    return { id: insertedId };
  }

  async remove(member: any, section: Section, id: string) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException();
    const result = await this.entries.deleteOne({ _id: new Types.ObjectId(id), section, memberId: member._id });
    if (!result.deletedCount) throw new NotFoundException();
  }
}
