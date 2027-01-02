import 'package:flutter/material.dart';
import '../domain/principal_home.dart';
import '../widgets/principal_branding.dart';

/// This page intentionally has no actions, links, or tap targets.
class PrincipalHomeScreen extends StatelessWidget {
  const PrincipalHomeScreen({super.key, required this.snapshot});
  final PrincipalHome snapshot;

  @override
  Widget build(BuildContext context) {
    final s = snapshot;
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Text('Welcome, Principal', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
        const SizedBox(height: 5),
        Text(s.schoolName, style: const TextStyle(color: PrincipalBrand.muted)),
        const SizedBox(height: 24),
        _section('Supply Monitoring', [
          _row('One-time supply', s.oneTimeRatio),
          _row('Monthly manpower', s.manpowerRatio),
          _row('Vacancy', s.vacancy),
          _row('Monthly consumables', s.consumablesRatio),
        ], context, subtitle: s.reportingMonth),
        _section('Tickets', [
          _row('Raised', '${s.ticketsRaised}'),
          _row('Open', '${s.ticketsOpen}'),
          _row('Closed', '${s.ticketsClosed}'),
        ], context),
        _section("Today's Checklist", [
          _row('Completed', '${s.checklistSatisfied} / ${s.checklistTotal}'),
          _row('Pending', '${(s.checklistTotal - s.checklistSatisfied).clamp(0, s.checklistTotal)}'),
          _row('Status', s.checklistSubmitted ? 'Submitted' : 'Not submitted'),
        ], context),
      ],
    );
  }

  Widget _section(String title, List<Widget> rows, BuildContext context, {String? subtitle}) =>
    Padding(
      padding: const EdgeInsets.only(bottom: 20),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
        if (subtitle != null) Text(subtitle, style: const TextStyle(color: PrincipalBrand.muted, fontSize: 12)),
        const SizedBox(height: 8),
        const Divider(height: 1),
        ...rows,
      ]),
    );

  Widget _row(String label, String value) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 7),
    child: Row(children: [
      Expanded(child: Text(label, style: const TextStyle(fontSize: 14))),
      const SizedBox(width: 12),
      Flexible(child: Text(value, textAlign: TextAlign.right, style: const TextStyle(fontWeight: FontWeight.w700, color: PrincipalBrand.green))),
    ]),
  );
}
