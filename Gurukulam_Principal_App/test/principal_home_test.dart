import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gurukulam_principal_app/domain/principal_home.dart';
import 'package:gurukulam_principal_app/domain/school_catalog.dart';
import 'package:gurukulam_principal_app/screens/home_screen.dart';

void main() {
  const snapshot = PrincipalHome(
    schoolName: 'Sample school', reportingMonth: 'January 2027',
    oneTimeRequired: null, oneTimeSupplied: null,
    manpowerRequired: 5, manpowerDeployed: 4,
    consumablesScore: 0.5, consumablesTotal: 15,
    ticketsRaised: 3, ticketsClosed: 1, ticketsOpen: 2,
    checklistSatisfied: 10, checklistTotal: 20, checklistSubmitted: false,
  );
  test('MOU and checklist reference counts', () {
    expect(monthlyConsumables.length, 15);
    expect(dailyCheckingPoints.length, 20);
    expect(periodicMaintenance.length, 4);
    expect(suppliedScore(5, 10), .5);
    expect(suppliedScore(12, 10), 1);
    expect(() => suppliedScore(5, 0), throwsArgumentError);
  });
  test('unconfigured supply is not labelled zero', () {
    expect(snapshot.oneTimeRatio, 'Not updated');
    expect(snapshot.manpowerRatio, '4 / 5');
    expect(snapshot.vacancy, '1 vacant');
    expect(snapshot.consumablesRatio, '0.5 / 15');
  });
  testWidgets('home is strictly read-only', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: Scaffold(body: PrincipalHomeScreen(snapshot: snapshot))));
    expect(find.text('Supply Monitoring'), findsOneWidget);
    expect(find.byType(InkWell), findsNothing);
    expect(find.byType(TextButton), findsNothing);
    expect(find.byType(ElevatedButton), findsNothing);
    expect(find.byType(IconButton), findsNothing);
    await tester.scrollUntilVisible(find.text('10 / 20'), 100);
    expect(find.text('10 / 20'), findsOneWidget);
  });
}
