import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { OrganizationController } from './organization.controller';
import { OrganizationService } from './organization.service';
import { OrganizationTransportService } from './organization-transport.service';
import { OrganizationOrdersService } from './organization-orders.service';
import { OrganizationSettingsService } from './organization-settings.service';
import { StoreOrdersController } from './store-orders.controller';
import { StoreOrdersService } from './store-orders.service';
import { StoreOrdersQueryService } from './store-orders-query.service';
import { StoreOrdersCommandService } from './store-orders-command.service';
import { OrganizationKarshaController } from './organization-karsha.controller';
import { KarshaLedgerService } from '../members/karsha-ledger.service';
import { KarshaLedgerPolicyService } from '../members/karsha-ledger-policy.service';
import { KarshaLedgerQueryService } from '../members/karsha-ledger-query.service';
import { KarshaWalletDecayService } from '../members/karsha-wallet-decay.service';
import { KarshaWalletMutationService } from '../members/karsha-wallet-mutation.service';
import { organizationModels } from './organization.schemas';

@Module({
  imports: [AuthModule, MongooseModule.forFeature(organizationModels)],
  // Register the static store-orders routes before OrganizationController's dynamic :list routes.
  controllers: [StoreOrdersController, OrganizationKarshaController, OrganizationController],
  providers: [OrganizationService, OrganizationTransportService, OrganizationOrdersService, OrganizationSettingsService, StoreOrdersService, StoreOrdersQueryService, StoreOrdersCommandService, AccessTokenGuard, AdminGuard, KarshaLedgerService, KarshaLedgerPolicyService, KarshaLedgerQueryService, KarshaWalletDecayService, KarshaWalletMutationService],
  exports: [MongooseModule, KarshaLedgerService],
})
export class OrganizationModule {}
