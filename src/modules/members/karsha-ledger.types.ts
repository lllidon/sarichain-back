export type KarshaCreditOptions = {
  reason: string; actor?: string; idempotencyKey: string; kind?: string;
  markOnboarding?: boolean; counterAccountCode?: string;
};
export type KarshaDebitOptions = {
  reason: string; actor?: string; idempotencyKey: string; type?: string; counterAccountCode?: string;
};
export type KarshaEscrowTransferOptions = {
  fromAccountCode: string; toAccountCode: string; reason: string; idempotencyKey: string; actor?: string;
};
export type KarshaLedgerQuery = { memberId?: string; page?: number; limit?: number };
