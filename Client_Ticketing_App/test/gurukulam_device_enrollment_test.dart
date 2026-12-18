import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:client_ticketing_app/features/raise_ticket/gurukulam_requester_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _AppClient extends Fake implements HttpClient {
  final paths = <String>[];
  final decisions = <String>[];
  static const month = '2027-01-01';
  String? session;
  String supplyStatus = 'pending';
  Map<String, dynamic>? supplyTicket;
  Map<String, dynamic>? regularTicket;

  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async {
    final path = url.pathSegments.contains('receipts')
        ? 'receipts'
        : url.pathSegments.last;
    paths.add(path);
    return _AppRequest((json, headers) {
      if (path == 'password-sign-in') {
        expect(url.pathSegments, contains('demo-device'));
        expect(json['login_id'], '0000000001');
        expect(json['password'], 'fixture-password');
        session = json['device_token'] as String;
        expect(session, matches(r'^apgmp_[a-f0-9]{64}
        session = json['device_session'] as String;
        return {'requester_id': 'maple-grove-principal'};
      }
      expect(headers[HttpHeaders.authorizationHeader], 'Bearer $session');
      if (path == 'supplies' && method == 'POST') {
        expect(json.keys, unorderedEquals(['month', 'status']));
        expect(json['month'], month);
        supplyStatus = json['status'] as String;
        decisions.add(supplyStatus);
        if (supplyStatus == 'not_received') {
          supplyTicket ??= {
            'id': 'fixtures-supplies',
            'reference': 'FIXTURE-001',
            'status': 'open',
            'area': 'Cleaning Supplies',
            'issue': 'Monthly cleaning supplies not received.',
          };
        }
        return {'month': month, 'status': supplyStatus, 'ticket': supplyTicket};
      }
      if (path == 'tickets' && method == 'POST') {
        expect(json['area_id'], 'area-building');
        expect(json['issue'], 'Fixture drain issue');
        expect(json['photo'], isNotEmpty);
        regularTicket = {
          'id': 'fixture-regular',
          'reference': 'FIXTURE-002',
          'status': 'open',
          'area': 'School Building',
          'issue': json['issue'],
        };
        return {'ticket': regularTicket};
      }
      return switch (path) {
        'session' => {'requester_id': 'maple-grove-principal'},
        'schools' => {
          'schools': [
            {
              'name': 'Maple Grove Demo School',
              'areas': [
                {
                  'id': 'area-building',
                  'code': 'SCHOOL_BUILDING',
                  'name': 'School Building',
                },
                {'id': 'area-open', 'code': 'OPEN_AREA', 'name': 'Open Area'},
              ],
            },
          ],
        },
        'tickets' => {
          'tickets': [
            if (regularTicket != null) regularTicket,
            if (supplyTicket != null) supplyTicket,
          ],
          'has_more': false,
        },
        'receipts' => {'ticket': regularTicket},
        'supplies' => {
          'reviews': [
            if (supplyStatus != 'received')
              {
                'month': month,
                'status': supplyStatus,
                'reference': supplyTicket?['reference'],
              },
          ],
        },
        'sign-out' => {'signed_out': true},
        _ => throw StateError('Unexpected requester API route'),
      };
    });
  }

  @override
  void close({bool force = false}) {}

  @override
  set connectionTimeout(Duration? value) {}
}

class _Headers extends Fake implements HttpHeaders {
  final values = <String, Object>{};

  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    values[name] = value;
  }

  @override
  set contentType(ContentType? value) {}
}

class _AppRequest extends Fake implements HttpClientRequest {
  _AppRequest(this.respond);
  final Map<String, dynamic> Function(Map<String, dynamic>, Map<String, Object>)
  respond;

  @override
  final _Headers headers = _Headers();

  @override
  set followRedirects(bool value) {}

  String _body = '';

  @override
  void write(Object? object) => _body = object.toString();

  @override
  Future<HttpClientResponse> close() async => _AppResponse(
    respond(_body.isEmpty ? {} : jsonDecode(_body), headers.values),
  );
}

class _AppResponse extends Stream<List<int>> implements HttpClientResponse {
  _AppResponse(this.body);
  final Map<String, dynamic> body;

  @override
  int get statusCode => 200;

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => Stream.value(utf8.encode(jsonEncode(body))).listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> _enroll(WidgetTester tester) async {
  await tester.pumpWidget(const MaterialApp(home: GurukulamRequesterScreen()));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField), '0000000000');
  await tester.tap(find.text('Sign In'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 250));
  expect(find.text('Enroll This Device'), findsOneWidget);
  expect(find.text('Verification Code'), findsNothing);
  await tester.enterText(
    find.widgetWithText(TextField, 'Enrollment Code'),
    'a' * 32,
  );
  await tester.pump();
  await tester.tap(find.text('Enroll'));
  await tester.pumpAndSettle();
}

void main() {
  const enrollment = bool.fromEnvironment(
    'GURUKULAM_REQUESTER_DEVICE_ENROLLMENT',
  );
  const supplies =
      enrollment && bool.fromEnvironment('ENABLE_GURUKULAM_MONTHLY_SUPPLIES');
  testWidgets(
    'Enrollment avoids OTP and a reopened screen uses the saved session',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      SharedPreferences.setMockInitialValues({});
      final client = _AppClient();
      await HttpOverrides.runZoned(() async {
        const app = MaterialApp(home: GurukulamRequesterScreen());
        await _enroll(tester);
        expect(find.text('Maple Grove Demo School'), findsOneWidget);
        expect(find.text('Open Tickets'), findsOneWidget);
        final loadPaths = ['schools', 'tickets', if (supplies) 'supplies'];
        expect(client.paths, ['enroll', ...loadPaths]);
        final beforeRestore = client.paths.length;

        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpWidget(app);
        await tester.pumpAndSettle();
        expect(find.text('Open Tickets'), findsOneWidget);
        expect(find.text('Registered Mobile Number'), findsNothing);
        expect(client.paths.skip(beforeRestore), ['session', ...loadPaths]);

        await tester.tap(find.byTooltip('Sign out'));
        await tester.pumpAndSettle();
        expect(client.paths.last, 'sign-out');
        expect(find.text('Registered Mobile Number'), findsOneWidget);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpWidget(app);
        await tester.pumpAndSettle();
        expect(client.paths.last, 'sign-out');
        expect(find.text('Registered Mobile Number'), findsOneWidget);
      }, createHttpClient: (_) => client);
    },
    skip: !enrollment,
  );

  testWidgets(
    'Create Ticket requires an area, issue and photo and returns to the open list',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      SharedPreferences.setMockInitialValues({});
      final client = _AppClient();
      final photo = File(
        '${Directory.systemTemp.path}/apg-photo-fixture-$pid.png',
      );
      photo.writeAsBytesSync(
        base64Decode(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        ),
      );
      addTearDown(() => photo.deleteSync());
      const picker = MethodChannel('plugins.flutter.io/image_picker');
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(picker, (_) async => photo.path);
      addTearDown(() => messenger.setMockMethodCallHandler(picker, null));

      await HttpOverrides.runZoned(() async {
        await _enroll(tester);
        await tester.tap(find.text('Create Ticket'));
        await tester.pumpAndSettle();
        final submit = find.widgetWithText(FilledButton, 'Submit Ticket');
        expect(find.text('Assigned School'), findsOneWidget);
        expect(find.text('Open Area'), findsOneWidget);
        expect(tester.widget<FilledButton>(submit).onPressed, isNull);
        await tester.tap(find.text('School Building'));
        await tester.enterText(
          find.widgetWithText(TextField, 'Describe Issue *'),
          'Fixture drain issue',
        );
        await tester.pumpAndSettle();
        expect(tester.widget<FilledButton>(submit).onPressed, isNull);
        await tester.ensureVisible(find.text('Camera'));
        await tester.runAsync(() async {
          await tester.tap(find.text('Camera'));
          await Future<void>.delayed(const Duration(milliseconds: 100));
        });
        await tester.pumpAndSettle();
        await tester.tap(submit);
        await tester.pumpAndSettle();
        expect(find.text('Open Tickets'), findsOneWidget);
        expect(find.textContaining('Ticket submitted'), findsOneWidget);
        expect(find.text('FIXTURE-002'), findsOneWidget);
        expect(find.text('Fixture drain issue'), findsOneWidget);
      }, createHttpClient: (_) => client);
    },
    skip: !enrollment,
  );

  testWidgets('Password test opens the shared Principal screens and restores the session', (tester) async {
    FlutterSecureStorage.setMockInitialValues({});
    SharedPreferences.setMockInitialValues({});
    final client = _AppClient();
    await HttpOverrides.runZoned(() async {
      const screen = MaterialApp(home: GurukulamRequesterScreen(mapleGrovePasswordDemo: true));
      await tester.pumpWidget(screen);
      await tester.pumpAndSettle();
      await tester.enterText(find.widgetWithText(TextField, 'Mobile Number or Demo ID'), '0000000001');
      final password = find.widgetWithText(TextField, 'Password');
      expect(tester.widget<TextField>(password).obscureText, isTrue);
      await tester.enterText(password, 'fixture-password');
      final submit = find.widgetWithText(FilledButton, 'Sign In');
      await tester.ensureVisible(submit);
      await tester.tap(submit);
      await tester.pumpAndSettle();
      expect(client.paths, ['password-sign-in', 'schools', 'tickets']);
      expect(find.text('Open Tickets'), findsOneWidget);
      expect(find.text('Maple Grove Demo School'), findsOneWidget);
      expect(find.text('Enroll This Device'), findsNothing);
      await tester.tap(find.text('Create Ticket'));
      await tester.pumpAndSettle();
      expect(find.text('Assigned School'), findsOneWidget);
      expect(find.text('School Building'), findsOneWidget);
      expect(find.text('Open Area'), findsOneWidget);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pumpWidget(screen);
      await tester.pumpAndSettle();
      expect(client.paths.skip(3), ['session', 'schools', 'tickets']);
      expect(find.text('Open Tickets'), findsOneWidget);
      expect(find.text('Password'), findsNothing);
    }, createHttpClient: (_) => client);
  }, skip: const String.fromEnvironment('BACKEND_API_URL').isEmpty);

  for (final reportMissingFirst in [false, true]) {
    testWidgets(
      reportMissingFirst
          ? 'Not Received keeps its month visible until Received'
          : 'Received creates no ticket',
      (tester) async {
        FlutterSecureStorage.setMockInitialValues({});
        SharedPreferences.setMockInitialValues({});
        final client = _AppClient();
        await HttpOverrides.runZoned(() async {
          await _enroll(tester);
          await tester.tap(find.text('Review Supplies'));
          await tester.pumpAndSettle();
          final submit = find.widgetWithText(FilledButton, 'Submit');
          expect(tester.widget<FilledButton>(submit).onPressed, isNull);
          if (reportMissingFirst) {
            await tester.tap(find.text('Not Received'));
            await tester.pumpAndSettle();
            await tester.tap(submit);
            await tester.pumpAndSettle();
            expect(find.text('Supplies ticket raised'), findsOneWidget);
            expect(find.text('FIXTURE-001'), findsOneWidget);
            await tester.tap(find.text('Back to Open Tickets'));
            await tester.pumpAndSettle();
            expect(find.text('Review Supplies'), findsOneWidget);
            await tester.tap(find.text('Review Supplies'));
            await tester.pumpAndSettle();
            expect(tester.widget<FilledButton>(submit).onPressed, isNull);
          }
          await tester.tap(find.text('Received'));
          await tester.pumpAndSettle();
          await tester.tap(submit);
          await tester.pumpAndSettle();
          expect(find.text('Supplies marked as received.'), findsOneWidget);
          await tester.tap(find.text('Back to Open Tickets'));
          await tester.pumpAndSettle();
          expect(find.text('Review Supplies'), findsNothing);
          expect(
            find.text('FIXTURE-001'),
            reportMissingFirst ? findsOneWidget : findsNothing,
          );
          expect(client.decisions, [
            if (reportMissingFirst) 'not_received',
            'received',
          ]);
        }, createHttpClient: (_) => client);
      },
      skip: !supplies,
    );
  }
}
));
        return {'requester_id': 'maple-grove-demo-credential'};
      }
      if (path == 'enroll') {
        session = json['device_session'] as String;
        return {'requester_id': 'maple-grove-principal'};
      }
      expect(headers[HttpHeaders.authorizationHeader], 'Bearer $session');
      if (path == 'supplies' && method == 'POST') {
        expect(json.keys, unorderedEquals(['month', 'status']));
        expect(json['month'], month);
        supplyStatus = json['status'] as String;
        decisions.add(supplyStatus);
        if (supplyStatus == 'not_received') {
          supplyTicket ??= {
            'id': 'fixtures-supplies',
            'reference': 'FIXTURE-001',
            'status': 'open',
            'area': 'Cleaning Supplies',
            'issue': 'Monthly cleaning supplies not received.',
          };
        }
        return {'month': month, 'status': supplyStatus, 'ticket': supplyTicket};
      }
      if (path == 'tickets' && method == 'POST') {
        expect(json['area_id'], 'area-building');
        expect(json['issue'], 'Fixture drain issue');
        expect(json['photo'], isNotEmpty);
        regularTicket = {
          'id': 'fixture-regular',
          'reference': 'FIXTURE-002',
          'status': 'open',
          'area': 'School Building',
          'issue': json['issue'],
        };
        return {'ticket': regularTicket};
      }
      return switch (path) {
        'session' => {'requester_id': 'maple-grove-principal'},
        'schools' => {
          'schools': [
            {
              'name': 'Maple Grove Demo School',
              'areas': [
                {
                  'id': 'area-building',
                  'code': 'SCHOOL_BUILDING',
                  'name': 'School Building',
                },
                {'id': 'area-open', 'code': 'OPEN_AREA', 'name': 'Open Area'},
              ],
            },
          ],
        },
        'tickets' => {
          'tickets': [
            if (regularTicket != null) regularTicket,
            if (supplyTicket != null) supplyTicket,
          ],
          'has_more': false,
        },
        'receipts' => {'ticket': regularTicket},
        'supplies' => {
          'reviews': [
            if (supplyStatus != 'received')
              {
                'month': month,
                'status': supplyStatus,
                'reference': supplyTicket?['reference'],
              },
          ],
        },
        'sign-out' => {'signed_out': true},
        _ => throw StateError('Unexpected requester API route'),
      };
    });
  }

  @override
  void close({bool force = false}) {}

  @override
  set connectionTimeout(Duration? value) {}
}

class _Headers extends Fake implements HttpHeaders {
  final values = <String, Object>{};

  @override
  void set(String name, Object value, {bool preserveHeaderCase = false}) {
    values[name] = value;
  }

  @override
  set contentType(ContentType? value) {}
}

class _AppRequest extends Fake implements HttpClientRequest {
  _AppRequest(this.respond);
  final Map<String, dynamic> Function(Map<String, dynamic>, Map<String, Object>)
  respond;

  @override
  final _Headers headers = _Headers();

  @override
  set followRedirects(bool value) {}

  String _body = '';

  @override
  void write(Object? object) => _body = object.toString();

  @override
  Future<HttpClientResponse> close() async => _AppResponse(
    respond(_body.isEmpty ? {} : jsonDecode(_body), headers.values),
  );
}

class _AppResponse extends Stream<List<int>> implements HttpClientResponse {
  _AppResponse(this.body);
  final Map<String, dynamic> body;

  @override
  int get statusCode => 200;

  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) => Stream.value(utf8.encode(jsonEncode(body))).listen(
    onData,
    onError: onError,
    onDone: onDone,
    cancelOnError: cancelOnError,
  );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> _enroll(WidgetTester tester) async {
  await tester.pumpWidget(const MaterialApp(home: GurukulamRequesterScreen()));
  await tester.pumpAndSettle();
  await tester.enterText(find.byType(TextField), '0000000000');
  await tester.tap(find.text('Sign In'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 250));
  expect(find.text('Enroll This Device'), findsOneWidget);
  expect(find.text('Verification Code'), findsNothing);
  await tester.enterText(
    find.widgetWithText(TextField, 'Enrollment Code'),
    'a' * 32,
  );
  await tester.pump();
  await tester.tap(find.text('Enroll'));
  await tester.pumpAndSettle();
}

void main() {
  const enrollment = bool.fromEnvironment(
    'GURUKULAM_REQUESTER_DEVICE_ENROLLMENT',
  );
  const supplies =
      enrollment && bool.fromEnvironment('ENABLE_GURUKULAM_MONTHLY_SUPPLIES');
  testWidgets(
    'Enrollment avoids OTP and a reopened screen uses the saved session',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      SharedPreferences.setMockInitialValues({});
      final client = _AppClient();
      await HttpOverrides.runZoned(() async {
        const app = MaterialApp(home: GurukulamRequesterScreen());
        await _enroll(tester);
        expect(find.text('Maple Grove Demo School'), findsOneWidget);
        expect(find.text('Open Tickets'), findsOneWidget);
        final loadPaths = ['schools', 'tickets', if (supplies) 'supplies'];
        expect(client.paths, ['enroll', ...loadPaths]);
        final beforeRestore = client.paths.length;

        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpWidget(app);
        await tester.pumpAndSettle();
        expect(find.text('Open Tickets'), findsOneWidget);
        expect(find.text('Registered Mobile Number'), findsNothing);
        expect(client.paths.skip(beforeRestore), ['session', ...loadPaths]);

        await tester.tap(find.byTooltip('Sign out'));
        await tester.pumpAndSettle();
        expect(client.paths.last, 'sign-out');
        expect(find.text('Registered Mobile Number'), findsOneWidget);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpWidget(app);
        await tester.pumpAndSettle();
        expect(client.paths.last, 'sign-out');
        expect(find.text('Registered Mobile Number'), findsOneWidget);
      }, createHttpClient: (_) => client);
    },
    skip: !enrollment,
  );

  testWidgets(
    'Create Ticket requires an area, issue and photo and returns to the open list',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      SharedPreferences.setMockInitialValues({});
      final client = _AppClient();
      final photo = File(
        '${Directory.systemTemp.path}/apg-photo-fixture-$pid.png',
      );
      photo.writeAsBytesSync(
        base64Decode(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        ),
      );
      addTearDown(() => photo.deleteSync());
      const picker = MethodChannel('plugins.flutter.io/image_picker');
      final messenger = tester.binding.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(picker, (_) async => photo.path);
      addTearDown(() => messenger.setMockMethodCallHandler(picker, null));

      await HttpOverrides.runZoned(() async {
        await _enroll(tester);
        await tester.tap(find.text('Create Ticket'));
        await tester.pumpAndSettle();
        final submit = find.widgetWithText(FilledButton, 'Submit Ticket');
        expect(find.text('Assigned School'), findsOneWidget);
        expect(find.text('Open Area'), findsOneWidget);
        expect(tester.widget<FilledButton>(submit).onPressed, isNull);
        await tester.tap(find.text('School Building'));
        await tester.enterText(
          find.widgetWithText(TextField, 'Describe Issue *'),
          'Fixture drain issue',
        );
        await tester.pumpAndSettle();
        expect(tester.widget<FilledButton>(submit).onPressed, isNull);
        await tester.ensureVisible(find.text('Camera'));
        await tester.runAsync(() async {
          await tester.tap(find.text('Camera'));
          await Future<void>.delayed(const Duration(milliseconds: 100));
        });
        await tester.pumpAndSettle();
        await tester.tap(submit);
        await tester.pumpAndSettle();
        expect(find.text('Open Tickets'), findsOneWidget);
        expect(find.textContaining('Ticket submitted'), findsOneWidget);
        expect(find.text('FIXTURE-002'), findsOneWidget);
        expect(find.text('Fixture drain issue'), findsOneWidget);
      }, createHttpClient: (_) => client);
    },
    skip: !enrollment,
  );

  for (final reportMissingFirst in [false, true]) {
    testWidgets(
      reportMissingFirst
          ? 'Not Received keeps its month visible until Received'
          : 'Received creates no ticket',
      (tester) async {
        FlutterSecureStorage.setMockInitialValues({});
        SharedPreferences.setMockInitialValues({});
        final client = _AppClient();
        await HttpOverrides.runZoned(() async {
          await _enroll(tester);
          await tester.tap(find.text('Review Supplies'));
          await tester.pumpAndSettle();
          final submit = find.widgetWithText(FilledButton, 'Submit');
          expect(tester.widget<FilledButton>(submit).onPressed, isNull);
          if (reportMissingFirst) {
            await tester.tap(find.text('Not Received'));
            await tester.pumpAndSettle();
            await tester.tap(submit);
            await tester.pumpAndSettle();
            expect(find.text('Supplies ticket raised'), findsOneWidget);
            expect(find.text('FIXTURE-001'), findsOneWidget);
            await tester.tap(find.text('Back to Open Tickets'));
            await tester.pumpAndSettle();
            expect(find.text('Review Supplies'), findsOneWidget);
            await tester.tap(find.text('Review Supplies'));
            await tester.pumpAndSettle();
            expect(tester.widget<FilledButton>(submit).onPressed, isNull);
          }
          await tester.tap(find.text('Received'));
          await tester.pumpAndSettle();
          await tester.tap(submit);
          await tester.pumpAndSettle();
          expect(find.text('Supplies marked as received.'), findsOneWidget);
          await tester.tap(find.text('Back to Open Tickets'));
          await tester.pumpAndSettle();
          expect(find.text('Review Supplies'), findsNothing);
          expect(
            find.text('FIXTURE-001'),
            reportMissingFirst ? findsOneWidget : findsNothing,
          );
          expect(client.decisions, [
            if (reportMissingFirst) 'not_received',
            'received',
          ]);
        }, createHttpClient: (_) => client);
      },
      skip: !supplies,
    );
  }
}
