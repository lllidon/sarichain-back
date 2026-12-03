import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongoSchema, Types } from 'mongoose';

export const businessApplicationStatuses = [
  'submitted', 'under_review', 'needs_information', 'rejected',
  'provisioning', 'provisioning_failed', 'active',
] as const;
export type BusinessApplicationStatus = typeof businessApplicationStatuses[number];

@Schema({ _id: false })
export class BusinessApplicationDocument {
  @Prop({ required: true, trim: true, maxlength: 60 }) kind!: string;
  @Prop({ required: true, trim: true, maxlength: 180 }) fileName!: string;
  @Prop({ required: true, trim: true, maxlength: 500 }) storageKey!: string;
  @Prop({ required: true, trim: true, maxlength: 100 }) mimeType!: string;
  @Prop({ required: true, min: 1, max: 10 * 1024 * 1024 }) size!: number;
}
const BusinessApplicationDocumentSchema = SchemaFactory.createForClass(BusinessApplicationDocument);

@Schema({ collection: 'business_applications', timestamps: true, strict: 'throw', optimisticConcurrency: true })
export class BusinessApplication extends Document {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) applicantMemberId!: Types.ObjectId;
  @Prop({ required: true, enum: ['individual', 'company', 'cooperative', 'other'] }) companyType!: string;
  @Prop({ required: true, trim: true, maxlength: 180 }) legalName!: string;
  @Prop({ trim: true, maxlength: 180 }) tradeName?: string;
  @Prop({ trim: true, uppercase: true, match: /^[A-Z]{3}$/ }) preferredCode?: string;
  @Prop({ trim: true, maxlength: 20 }) nationalId?: string;
  @Prop({ trim: true, maxlength: 30 }) registrationNumber?: string;
  @Prop({ trim: true, maxlength: 30 }) economicCode?: string;
  @Prop({ type: Date }) establishedAt?: Date;
  @Prop({ required: true, trim: true, maxlength: 160 }) managerName!: string;
  @Prop({ trim: true, maxlength: 20 }) managerNationalId?: string;
  @Prop({ trim: true, maxlength: 80 }) managerPosition?: string;
  @Prop({ required: true, trim: true, maxlength: 24 }) contactPhone!: string;
  @Prop({ trim: true, lowercase: true, maxlength: 254 }) email?: string;
  @Prop({ trim: true, maxlength: 100 }) province?: string;
  @Prop({ trim: true, maxlength: 100 }) city?: string;
  @Prop({ trim: true, maxlength: 10 }) provinceCode?: string;
  @Prop({ trim: true, maxlength: 10 }) cityCode?: string;
  @Prop({ required: true, trim: true, maxlength: 500 }) address!: string;
  @Prop({ trim: true, maxlength: 20 }) postalCode?: string;
  @Prop({ trim: true, maxlength: 32 }) landline?: string;
  @Prop({ trim: true, maxlength: 254 }) website?: string;
  @Prop({ type: [String], default: [] }) activityCategories!: string[];
  @Prop({ type: [String], enum: ['retail', 'wholesale'], default: [] }) salesChannels!: string[];
  @Prop({ trim: true, maxlength: 2000 }) activityDescription?: string;
  @Prop({ type: [BusinessApplicationDocumentSchema], default: [] }) documents!: BusinessApplicationDocument[];
  @Prop({ required: true, enum: businessApplicationStatuses, default: 'submitted', index: true }) status!: BusinessApplicationStatus;
  @Prop({ type: MongoSchema.Types.ObjectId }) reviewedBy?: Types.ObjectId;
  @Prop({ type: Date }) reviewedAt?: Date;
  @Prop({ trim: true, maxlength: 2000 }) reviewNote?: string;
  @Prop({ type: MongoSchema.Types.ObjectId }) tenantId?: Types.ObjectId;
  @Prop({ trim: true, uppercase: true, match: /^[A-Z]{3}$/ }) tenantCode?: string;
  @Prop({ type: Date }) submittedAt?: Date;
  @Prop({ type: Date }) approvedAt?: Date;
  @Prop({ type: Date }) provisionedAt?: Date;
  @Prop({ trim: true, maxlength: 500 }) provisioningError?: string;
}
export const BusinessApplicationSchema = SchemaFactory.createForClass(BusinessApplication);
BusinessApplicationSchema.index({ applicantMemberId: 1, status: 1, createdAt: -1 });
BusinessApplicationSchema.index({ tenantId: 1 }, { sparse: true });

@Schema({ collection: 'business_tenants', timestamps: true, strict: 'throw' })
export class BusinessTenant extends Document {
  @Prop({ required: true, unique: true, uppercase: true, trim: true, match: /^[A-Z]{3}$/ }) code!: string;
  @Prop({ required: true, unique: true, match: /^dehaat_[A-Z]{3}$/ }) databaseName!: string;
  @Prop({ required: true, trim: true }) clusterId!: string;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) ownerMemberId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) applicationId!: Types.ObjectId;
  @Prop({ required: true, enum: ['provisioning', 'provisioning_failed', 'active', 'suspended'], default: 'provisioning', index: true }) status!: string;
  @Prop({ required: true, trim: true, maxlength: 180 }) name!: string;
  @Prop({ trim: true, maxlength: 24 }) phone?: string;
  @Prop({ trim: true, lowercase: true, maxlength: 254 }) email?: string;
  @Prop({ type: Number, default: 1, min: 1 }) schemaVersion!: number;
  @Prop({ type: Date }) provisionedAt?: Date;
  @Prop({ trim: true, maxlength: 500 }) provisioningError?: string;
}
export const BusinessTenantSchema = SchemaFactory.createForClass(BusinessTenant);
BusinessTenantSchema.index({ ownerMemberId: 1, status: 1 });

@Schema({ collection: 'business_memberships', timestamps: true, strict: 'throw' })
export class BusinessMembership extends Document {
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) memberId!: Types.ObjectId;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, index: true }) tenantId!: Types.ObjectId;
  @Prop({ required: true, enum: ['owner', 'manager', 'employee'], default: 'owner' }) role!: string;
  @Prop({ required: true, enum: ['active', 'suspended', 'revoked'], default: 'active' }) status!: string;
  @Prop({ type: MongoSchema.Types.ObjectId }) invitedBy?: Types.ObjectId;
}
export const BusinessMembershipSchema = SchemaFactory.createForClass(BusinessMembership);
BusinessMembershipSchema.index({ memberId: 1, tenantId: 1 }, { unique: true });

export const businessModels = [
  { name: BusinessApplication.name, schema: BusinessApplicationSchema },
  { name: BusinessTenant.name, schema: BusinessTenantSchema },
  { name: BusinessMembership.name, schema: BusinessMembershipSchema },
];
