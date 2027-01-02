import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gurukulam_principal_app/main.dart';

void main() {
  testWidgets('landing navigates to sign-in and back', (tester) async {
    await tester.pumpWidget(const GurukulamPrincipalApp());
    expect(find.text('Welcome, Principal'), findsOneWidget);
    await tester.ensureVisible(find.text('Login'));
    await tester.tap(find.text('Login'));
    await tester.pumpAndSettle();
    expect(find.text('Mobile Number:'), findsOneWidget);
    expect(find.text('Password:'), findsOneWidget);
    // The approved screen has no app bar; exercise the Android/system back route.
    expect(await tester.binding.handlePopRoute(), isTrue);
    await tester.pumpAndSettle();
    expect(find.text('Welcome, Principal'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('validation, reveal password, preview-only submit', (tester) async {
    await tester.pumpWidget(const GurukulamPrincipalApp());
    await tester.ensureVisible(find.text('Login'));
    await tester.tap(find.text('Login'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Sign In'));
    await tester.tap(find.text('Sign In'));
    await tester.pumpAndSettle();
    expect(find.text('Enter a valid 10-digit mobile number.'), findsOneWidget);
    expect(find.text('Enter your password.'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('mobile_number')), '9876543210');
    await tester.enterText(find.byKey(const Key('password')), 'test-only');
    await tester.ensureVisible(find.byTooltip('Show password'));
    await tester.tap(find.byTooltip('Show password'));
    await tester.pumpAndSettle();
    expect(find.byTooltip('Hide password'), findsOneWidget);
    await tester.ensureVisible(find.text('Sign In'));
    await tester.tap(find.text('Sign In'));
    await tester.pumpAndSettle();
    expect(find.text('UI preview'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('narrow viewport scrolls without overflow', (tester) async {
    await tester.binding.setSurfaceSize(const Size(320, 568));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(const GurukulamPrincipalApp());
    await tester.ensureVisible(find.text('Login'));
    await tester.tap(find.text('Login'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Sign In'));
    expect(tester.takeException(), isNull);
  });
}
