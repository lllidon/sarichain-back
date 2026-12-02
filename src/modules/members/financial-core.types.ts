export type Entry = {
  accountCode: string;
  currency: 'TOMAN' | 'KARSA';
  debitMinor: string;
  creditMinor: string;
  memberId?: string;
};

export type DepositMethod = 'test_gateway' | 'bank_transfer';
