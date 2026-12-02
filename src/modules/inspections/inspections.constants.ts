export const locationTypes = ['orchard', 'farmland', 'greenhouse', 'nursery'] as const;
export const specialties = [...locationTypes, 'crop_quality', 'all-crops'] as const;
export const activeAssignmentStates = ['offered', 'accepted', 'report_submitted'];
