/// MOU reference list supplied 31 December. School-specific sanctioned
/// quotas must come from the authoritative backend, not these reference values.
class ConsumableSpec {
  const ConsumableSpec(this.code, this.name, this.quantity, this.unit);
  final String code, name, unit;
  final num quantity;
}

const monthlyConsumables = [
  ConsumableSpec('bleach', 'Bleaching powder', 25, 'kg'),
  ConsumableSpec('bathroom_cleaner', 'Surface Bathroom Cleaner', 10, 'L'),
  ConsumableSpec('air_freshener', 'Air Freshener', 5, 'L'),
  ConsumableSpec('toilet_brush', 'Toilet Brush', 1, 'pc'),
  ConsumableSpec('naphthalene', 'Naphthalene Balls', 250, 'g'),
  ConsumableSpec('soft_broom', 'Soft Brooms', 2, 'pc'),
  ConsumableSpec('coconut_broom', 'Coconut Broom Big', 10, 'pc'),
  ConsumableSpec('cobweb_stick', 'Cobweb Sticks', 1, 'pc'),
  ConsumableSpec('wet_mop', 'Wet Mops', 2, 'pc'),
  ConsumableSpec('wiper', 'Wipers', 1, 'pc'),
  ConsumableSpec('bucket', 'Buckets (Hard Plastic, 18 L)', 1, 'pc'),
  ConsumableSpec('mug', 'Mugs (1.5 L)', 1, 'pc'),
  ConsumableSpec('dust_bin', 'Dust Bins (HDPE, 80 L)', 1, 'pc'),
  ConsumableSpec('trash_bag', 'Trash Bags', 10, 'kg'),
  ConsumableSpec('gloves', 'Hand Gloves', 2, 'pc'),
];

const dailyCheckingPoints = [
  'Classroom Cleaning',
  'Lab / Practical Classroom Cleaning',
  'Principal Office Cleaning',
  'Office Room Cleaning',
  'All Corridors Cleaning',
  'Staircase Cleaning',
  'School Prayer Ground Cleaning',
  'Terrace Cleaning',
  'Male Student Washrooms Cleaning',
  'Female Student Washrooms Cleaning',
  'Office Staff Washrooms Cleaning',
  'Dormitory Cleaning',
  'Cobweb & Dusting',
  'All Doors and Fans Cleaning',
  'Dining Hall Cleaning',
  'RO Plant / Water Cooler Area Cleaning',
  'Playground Cleaning',
  'Roads Cleaning',
  'Store Room Cleaning',
  'Cleaning Materials Availability',
];

const periodicMaintenance = [
  ('Septic Tank Cleaning', 'Every 6 months or as required'),
  ('Garden and Bush Cleaning', 'Monthly'),
  ('Overhead Tank Cleaning', 'Every 6 months or as required'),
  ('Manholes and Drainage Line Cleaning', 'As required'),
];

num suppliedScore(num supplied, num required) {
  if (!supplied.isFinite || !required.isFinite || supplied < 0 || required <= 0) {
    throw ArgumentError('Invalid supplied or required quantity');
  }
  return (supplied / required).clamp(0, 1);
}
