import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:client_ticketing_app/features/raise_ticket/gurukulam_requester_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _AppClient extends Fake implements HttpClient {
  final paths = <String>[];
  String? session;

  @override
  Future<HttpClientRequest> openUrl(String method, Uri url) async {
    final path = url.pathSegments.last;
    paths.add(path);
    return _AppRequest((json, headers) {
      if (path == 'enroll') {
        session = json['device_session'] as String;
        return {'requester_id': 'maple-grove-principal'};
      }
      expect(headers[HttpHeaders.authorizationHeader], 'Bearer $session');
      return switch (path) {
        'session' => {'requester_id': 'maple-grove-principal'},
        'schools' => {
          'schools': [
            {'name': 'Maple Grove Demo School', 'areas': []},
          ],
        },
        'tickets' => {'tickets': [], 'has_more': false},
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

void main() {
  const enrollment = bool.fromEnvironment(
    'GURUKULAM_REQUESTER_DEVICE_ENROLLMENT',
  );
  testWidgets(
    'Enrollment avoids OTP and a reopened screen uses the saved session',
    (tester) async {
      FlutterSecureStorage.setMockInitialValues({});
      SharedPreferences.setMockInitialValues({});
      final client = _AppClient();
      await HttpOverrides.runZoned(() async {
        const app = MaterialApp(home: GurukulamRequesterScreen());
        await tester.pumpWidget(app);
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
        expect(find.text('Maple Grove Demo School'), findsOneWidget);
        expect(find.text('Open Tickets'), findsOneWidget);
        expect(client.paths, ['enroll', 'schools', 'tickets']);

        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpWidget(app);
        await tester.pumpAndSettle();
        expect(find.text('Open Tickets'), findsOneWidget);
        expect(find.text('Registered Mobile Number'), findsNothing);
        expect(client.paths.skip(3), ['session', 'schools', 'tickets']);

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
}
