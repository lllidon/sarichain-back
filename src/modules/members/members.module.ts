import { CartModule } from '../cart/cart.module';
import { WebCartController } from './web-cart.controller';
import { WebWeeklyBasketController } from './web-weekly-basket.controller';
import { WebWeeklyBasketSubscriptionController, OrganizationWeeklyBasketsController } from './weekly-basket-subscription.controller';
import { WeeklyBasketSubscriptionService } from './weekly-basket-subscription.service';
import { WeeklyBasketManagementService } from './weekly-basket-management.service';
import { WeeklyBasketOccurrenceService } from './weekly-basket-occurrence.service';
import { WeeklyBasketAdminService } from './weekly-basket-admin.service';
import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { WebWorkspaceController } from './web-workspace.controller';
import { WebWorkspaceService } from './web-workspace.service';
import { WorkspaceEntryService } from './workspace-entry.service';
import { WorkspaceOfferService } from './workspace-offer.service';
import { WorkspaceVehicleService } from './workspace-vehicle.service';
import { WebTransportOrdersController } from './web-transport-orders.controller';
import { WebDeliveryController, WebOrdersController } from './web-orders.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { AuthModule } from '../auth/auth.module';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AdminGuard } from '../auth/admin.guard';
import { LocationsModule } from '../locations/locations.module';
import { OrganizationModule } from '../organization/organization.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { MarketplaceAccountController } from './marketplace-account.controller';
import { AccountUpgradesController } from './account-upgrades.controller';
import { AccountUpgradesService } from './account-upgrades.service';
import { AccountUpgradeSubmissionService } from './account-upgrade-submission.service';
import { AccountUpgradeReviewService } from './account-upgrade-review.service';
import { MarketplaceAccounts } from './marketplace-account.service';
import { MarketplaceMigration } from './marketplace-migration.service';
import { memberModels } from './member.schemas';
import { MembersController } from './members.controller';
import { MembersService } from './members.service';
import { MemberDirectoryService } from './member-directory.service';
import { MemberMutationService } from './member-mutation.service';
import { OrderPersistenceService } from './order-persistence.service';
import { OrderPersistenceCreateService } from './order-persistence-create.service';
import { OrderPersistenceQueryService } from './order-persistence-query.service';
import { InventoryWorkflowService } from './inventory-workflow.service';
import { InventoryReservationService } from './inventory-reservation.service';
import { InventoryAccountingPostingService } from './inventory-accounting-posting.service';
import { InventoryStockQueryService } from './inventory-stock-query.service';
import { MarketplaceKarshaController } from './marketplace-karsha.controller';
import { InventoryController } from './inventory.controller';
import { SellerFulfillmentController } from './seller-fulfillment.controller';
import { SellerFulfillmentService } from './seller-fulfillment.service';
import { MarketplaceDriverOrdersController } from './marketplace-driver-orders.controller';
import { MarketplaceDriverOrderService } from './marketplace-driver-order.service';
import { DriverOrderQueryService } from './driver-order-query.service';
import { DriverOrderAcceptanceService } from './driver-order-acceptance.service';
import { DriverOrderPickupService } from './driver-order-pickup.service';
import { DriverOrderDeliveryService } from './driver-order-delivery.service';
import { OrderSettlementService } from './order-settlement.service';
import { CategoryCommissionService } from './category-commission.service';
import { WebOrderService } from './web-order.service';
import { WebOrderCheckoutService } from './web-order-checkout.service';
import { WebOrderCheckoutPreparationService } from './web-order-checkout-preparation.service';
import { WebOrderCheckoutPaymentService } from './web-order-checkout-payment.service';
import { WebOrderCheckoutTrackingService } from './web-order-checkout-tracking.service';
import { WebOrderPickupService } from './web-order-pickup.service';
import { WebOrderQueryService } from './web-order-query.service';
import { WebDeliveryQuoteService } from './web-delivery-quote.service';
import { KarshaLedgerService } from './karsha-ledger.service';
import { KarshaLedgerPolicyService } from './karsha-ledger-policy.service';
import { KarshaLedgerQueryService } from './karsha-ledger-query.service';
import { KarshaWalletDecayService } from './karsha-wallet-decay.service';
import { KarshaWalletMutationService } from './karsha-wallet-mutation.service';
import { FinancialCoreService } from './financial-core.service';
import { FinancialDepositService } from './financial-deposit.service';
import { FinancialWithdrawalService } from './financial-withdrawal.service';
import { FinancialAdminService } from './financial-admin.service';
import { FinancialRateService } from './financial-rate.service';
import { FinancialReconciliationService } from './financial-reconciliation.service';
import { WebFinancialController, AdminFinancialController, TestGatewayPageController } from './financial-core.controller';

@Module({
  imports: [CartModule, ProductsModule, AuthModule, OrganizationModule, LocationsModule, ThrottlerModule.forRoot([{ ttl: 60_000, limit: 10 }]), MongooseModule.forFeature(memberModels)],
  controllers: [WebFinancialController, AdminFinancialController, TestGatewayPageController, MembersController, MarketplaceAccountController, MarketplaceKarshaController, AccountUpgradesController, WebOrdersController, WebDeliveryController, SellerFulfillmentController, WebWorkspaceController, WebTransportOrdersController, MarketplaceDriverOrdersController, WebCartController, WebWeeklyBasketController, WebWeeklyBasketSubscriptionController, OrganizationWeeklyBasketsController, InventoryController],
  providers: [AccountUpgradesService, AccountUpgradeSubmissionService, AccountUpgradeReviewService, MarketplaceDriverOrderService, DriverOrderQueryService, DriverOrderAcceptanceService, DriverOrderPickupService, DriverOrderDeliveryService, WebWorkspaceService, WorkspaceEntryService, WorkspaceOfferService, WorkspaceVehicleService, FinancialCoreService, FinancialDepositService, FinancialWithdrawalService, FinancialAdminService, FinancialRateService, FinancialReconciliationService, CategoryCommissionService, KarshaLedgerService, KarshaLedgerPolicyService, KarshaLedgerQueryService, KarshaWalletDecayService, KarshaWalletMutationService, MembersService, MemberDirectoryService, MemberMutationService, AccessTokenGuard, AdminGuard, MarketplaceAccounts, MarketplaceMigration, OrderPersistenceService, OrderPersistenceCreateService, OrderPersistenceQueryService, InventoryWorkflowService, InventoryReservationService, InventoryAccountingPostingService, InventoryStockQueryService, SellerFulfillmentService, OrderSettlementService, WebOrderService, WebOrderCheckoutService, WebOrderCheckoutPreparationService, WebOrderCheckoutPaymentService, WebOrderCheckoutTrackingService, WebOrderPickupService, WebOrderQueryService, WebDeliveryQuoteService, WeeklyBasketSubscriptionService, WeeklyBasketManagementService, WeeklyBasketOccurrenceService, WeeklyBasketAdminService],
  exports: [MarketplaceAccounts, AccessTokenGuard, AdminGuard, InventoryWorkflowService, SellerFulfillmentService],
})
export class MembersModule {}
