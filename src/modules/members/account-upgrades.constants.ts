export const requestKinds = ['transport', 'producer'] as const;
export const documentKinds = ['nationalId', 'driverLicense', 'vehicleCard', 'productionProof'] as const;
export const uploadFields = [
  { name: 'nationalId', maxCount: 1 }, { name: 'driverLicense', maxCount: 1 },
  { name: 'vehicleCard', maxCount: 1 }, { name: 'productionProof', maxCount: 1 },
];
export const MAX_ACCOUNT_DOCUMENT_BYTES = 2 * 1024 * 1024;
