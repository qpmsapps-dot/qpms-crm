/// A summary returned by the authenticated, school-scoped API.
/// Null counts mean requirements/data are unconfigured, never zero compliance.
class PrincipalHome {
  const PrincipalHome({
    required this.schoolName,
    required this.reportingMonth,
    required this.oneTimeRequired,
    required this.oneTimeSupplied,
    required this.manpowerRequired,
    required this.manpowerDeployed,
    required this.consumablesScore,
    required this.consumablesTotal,
    required this.ticketsRaised,
    required this.ticketsClosed,
    required this.ticketsOpen,
    required this.checklistSatisfied,
    required this.checklistTotal,
    required this.checklistSubmitted,
  });

  final String schoolName;
  final String reportingMonth;
  final int? oneTimeRequired, oneTimeSupplied;
  final int? manpowerRequired, manpowerDeployed;
  final num? consumablesScore;
  final int? consumablesTotal;
  final int ticketsRaised, ticketsClosed, ticketsOpen;
  final int checklistSatisfied, checklistTotal;
  final bool checklistSubmitted;

  String get vacancy {
    final required = manpowerRequired;
    final deployed = manpowerDeployed;
    if (required == null || deployed == null) return 'Not updated';
    return '${(required - deployed).clamp(0, required)} vacant';
  }

  String get oneTimeRatio => _ratio(oneTimeSupplied, oneTimeRequired);
  String get manpowerRatio => _ratio(manpowerDeployed, manpowerRequired);
  String get consumablesRatio => _ratio(consumablesScore, consumablesTotal);

  static String _ratio(num? actual, int? total) {
    if (actual == null || total == null || total <= 0) return 'Not updated';
    return '${actual % 1 == 0 ? actual.toInt() : double.parse(actual.toStringAsFixed(2))} / $total';
  }
}
