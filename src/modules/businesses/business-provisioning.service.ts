import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class BusinessProvisioningService {
  constructor(private readonly config: ConfigService) {}

  async provision(tenant: any): Promise<void> {
    const baseUrl = this.config.get<string>('BUSINESS_BACKEND_URL')?.replace(/\/+$/, '');
    const token = this.config.get<string>('BUSINESS_PROVISIONING_TOKEN');
    if (!baseUrl || !token) {
      throw new ServiceUnavailableException('Business provisioning endpoint is not configured.');
    }
    const payload = {
      tenantId: String(tenant._id),
      businessId: String(tenant._id),
      businessCode: tenant.code,
      clusterId: tenant.clusterId,
      databaseName: tenant.databaseName,
      schemaVersion: tenant.schemaVersion ?? 1,
      business: {
        coreMemberId: String(tenant.ownerMemberId),
        name: tenant.name,
        phone: tenant.phone,
        email: tenant.email,
      },
    };
    let response: Response;
    try {
      response = await fetch(baseUrl + '/api/internal/tenants/provision', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-core-provisioning-token': token,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ServiceUnavailableException('Business backend provisioning endpoint is unavailable.');
    }
    if (!response.ok) {
      const message = await response.text().catch(() => '');
      throw new ServiceUnavailableException(
        message.slice(0, 300) || 'Business tenant provisioning failed.',
      );
    }
  }
}
