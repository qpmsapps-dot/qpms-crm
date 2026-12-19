import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../services/app_config.dart';

part 'gurukulam_supplies.dart';

const enableGurukulamRequester = bool.fromEnvironment(
  'ENABLE_GURUKULAM_TICKETING',
);
const _deviceEnrollment = ClientAppConfig.gurukulamDeviceEnrollment;
const _principalPasswordFeature = bool.fromEnvironment(
  'ENABLE_GURUKULAM_PRINCIPAL_PASSWORD',
);
const _monthlySupplies = bool.fromEnvironment(
  'ENABLE_GURUKULAM_MONTHLY_SUPPLIES',
);
const _clientReview = bool.fromEnvironment('ENABLE_GURUKULAM_CLIENT_REVIEW');

enum _TicketTab {
  open('Open Tickets', 'Open'),
  pending('Awaiting Confirmation', 'To Confirm'),
  closed('Closed Tickets', 'Closed');

  const _TicketTab(this.label, this.chip);
  final String label;
  final String chip;
}

const _canvas = Color(0xffe6ecf4);
const _ink = Color(0xff191b23);
const _blue = Color(0xff004ac6);
const _surface = Color(0xffedf2f8);
const _muted = Color(0xff434655);

final _requesterTheme = ThemeData(
  colorScheme: ColorScheme.fromSeed(seedColor: _blue, primary: _blue),
  scaffoldBackgroundColor: _canvas,
  appBarTheme: const AppBarTheme(
    backgroundColor: _surface,
    foregroundColor: _ink,
    scrolledUnderElevation: 0,
    shape: Border(bottom: BorderSide(color: Colors.white)),
  ),
  filledButtonTheme: FilledButtonThemeData(
    style: FilledButton.styleFrom(
      minimumSize: const Size(0, 54),
      disabledBackgroundColor: const Color(0xffdce4ef),
      disabledForegroundColor: _muted,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    ),
  ),
  inputDecorationTheme: const InputDecorationTheme(
    filled: true,
    fillColor: Color(0xffdce4ef),
    border: OutlineInputBorder(
      borderRadius: BorderRadius.all(Radius.circular(12)),
      borderSide: BorderSide.none,
    ),
  ),
);

class GurukulamRequesterScreen extends StatefulWidget {
  const GurukulamRequesterScreen({
    super.key,
    this.mapleGrovePasswordDemo = false,
  });

  final bool mapleGrovePasswordDemo;

  @override
  State<GurukulamRequesterScreen> createState() =>
      _GurukulamRequesterScreenState();
}

class _GurukulamRequesterScreenState extends State<GurukulamRequesterScreen> {
  final _http = HttpClient()..connectionTimeout = const Duration(seconds: 15);
  final _mobile = TextEditingController();
  final _password = TextEditingController();
  final _issue = TextEditingController();
  final _scroll = ScrollController();
  final _picker = ImagePicker();
  static const _secureStorage = FlutterSecureStorage();
  bool _principalPasswordMode = true;
  bool get _demo => widget.mapleGrovePasswordDemo;
  bool get _canUsePrincipalPassword =>
      !_demo && _deviceEnrollment && _principalPasswordFeature;
  bool get _usesPassword =>
      _demo || (_canUsePrincipalPassword && _principalPasswordMode);
  bool get _usesDeviceSession => _demo || _deviceEnrollment;
  bool get _canReview => _usesDeviceSession && _clientReview;
  _TicketTab _ticketTab = _TicketTab.open;
  String get _deviceSessionKey => _demo
      ? 'gurukulam.maple-grove-password.${ClientAppConfig.backendApiUrl}'
      : 'gurukulam.device-session.${ClientAppConfig.backendApiUrl}';
  late bool _restorePending;
  String? _session;
  String? _requester;
  Map<String, dynamic>? _school;
  final _tickets = <Map<String, dynamic>>[];
  final _supplyReviews = <Map<String, dynamic>>[];
  Map<String, dynamic>? _receipt;
  Map<String, dynamic>? _detail;
  Future<Uint8List>? _detailPhoto;
  Future<Uint8List>? _afterPhoto;
  String? _area;
  Uint8List? _photo;
  String? _photoName;
  String? _requestId;
  String? _error;
  bool _creating = false;
  bool _busy = false;
  bool _hasMore = false;

  @override
  void initState() {
    super.initState();
    _restorePending = _usesDeviceSession;
    if (_usesDeviceSession) unawaited(_restoreDeviceSession());
  }

  Future<Uint8List> _request(
    String path, {
    Map<String, dynamic>? body,
    String? accessToken,
  }) async {
    final root = ClientAppConfig.backendApiUrl.replaceFirst(RegExp(r'/+$'), '');
    final surface = !_demo
        ? 'requester'
        : const {'session', 'sign-out', 'password-sign-in'}.contains(path)
        ? 'demo-device'
        : 'demo-device/principal';
    final url = Uri.parse(
      '$root/api/client-ticketing/gurukulam/$surface/$path',
    );
    if (_usesDeviceSession &&
        (url.scheme != 'https' ||
            !url.host.contains('.') ||
            url.host.endsWith('.localhost') ||
            InternetAddress.tryParse(url.host) != null ||
            url.userInfo.isNotEmpty)) {
      throw const FormatException('An HTTPS ticketing API is required.');
    }
    final request = await _http.openUrl(body == null ? 'GET' : 'POST', url);
    request.followRedirects = false;
    final session = accessToken ?? _session;
    if (session != null) {
      request.headers.set(HttpHeaders.authorizationHeader, 'Bearer $session');
    }
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.write(jsonEncode(body));
    }
    final response = await request.close().timeout(const Duration(seconds: 30));
    final bytes = await response
        .fold(BytesBuilder(), (buffer, chunk) => buffer..add(chunk))
        .timeout(const Duration(seconds: 30));
    final payload = bytes.takeBytes();
    if (response.statusCode != 200) {
      if (session != null && response.statusCode == 401 && _usesDeviceSession) {
        if (mounted) {
          _restorePending = false;
          _resetSession();
        }
        await _secureStorage.delete(key: _deviceSessionKey);
      } else if (session != null &&
          !_usesDeviceSession &&
          [401, 403].contains(response.statusCode) &&
          mounted) {
        _resetSession();
      }
      final result = jsonDecode(utf8.decode(payload));
      throw FormatException(
        result['message'] ?? 'AP Gurukulam is unavailable.',
      );
    }
    return payload;
  }

  Future<Map<String, dynamic>> _json(
    String path, {
    Map<String, dynamic>? body,
    String? accessToken,
  }) async => jsonDecode(
    utf8.decode(await _request(path, body: body, accessToken: accessToken)),
  );

  Future<void> _run(Future<void> Function() task) async {
    if (_busy) return;
    setState(() {
      _error = null;
      _busy = true;
    });
    try {
      await task();
    } on FormatException catch (error) {
      if (mounted) _error = error.message;
    } catch (_) {
      if (mounted) _error = 'Could not complete the request. Try again.';
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _signIn() => _run(() async {
    final mobile = _mobile.text.trim();
    if (!RegExp(r'^\d{10}$').hasMatch(mobile)) {
      throw const FormatException(
        'Enter your 10-digit registered mobile number.',
      );
    }
    FocusManager.instance.primaryFocus?.unfocus();
    if (_demo) {
      await _signInMapleGrove(mobile);
      return;
    }
    if (_usesPassword) {
      await _signInPrincipal(mobile);
      return;
    }
    String? deviceSession;
    if (_deviceEnrollment) {
      final random = Random.secure();
      final hex = List.generate(
        32,
        (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
      ).join();
      deviceSession = 'apgd_$hex';
    } else {
      await _json('sign-in', body: {'mobile': mobile});
    }
    if (!mounted) return;
    final verified = await showDialog<Map<String, dynamic>>(
      context: context,
      barrierDismissible: false,
      builder: (_) => _VerificationDialog(
        deviceEnrollment: _deviceEnrollment,
        verify: (code) async {
          if (deviceSession == null) {
            return _json('verify', body: {'mobile': mobile, 'code': code});
          }
          // Save before sending so an interrupted response can be recovered.
          await _secureStorage.write(
            key: _deviceSessionKey,
            value: deviceSession,
          );
          return _json(
            'enroll',
            body: {
              'mobile': mobile,
              'code': code,
              'device_session': deviceSession,
            },
          );
        },
      ),
    );
    if (verified == null) {
      if (deviceSession != null) {
        await _secureStorage.delete(key: _deviceSessionKey);
      }
      return;
    }
    if (!mounted) return;
    _session = deviceSession ?? verified['token'] as String;
    _requester = verified['requester_id'] as String;
    await _load();
  });

  Future<void> _signInPrincipal(String mobile) async {
    final password = _password.text;
    if (password.isEmpty) throw const FormatException('Enter your password.');
    try {
      final random = Random.secure();
      final hex = List.generate(
        32,
        (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
      ).join();
      final token = 'apgd_$hex';
      final result = await _json(
        'password-sign-in',
        body: {'mobile': mobile, 'password': password, 'device_session': token},
      );
      final requester = result['requester_id'];
      if (requester is! String || requester.isEmpty) {
        throw const FormatException('Could not confirm your school session.');
      }
      // Only a confirmed session is stored; the password never is.
      await _secureStorage.write(key: _deviceSessionKey, value: token);
      if (!mounted) return;
      _session = token;
      _requester = requester;
    } finally {
      if (mounted) _password.clear();
    }
    await _load();
  }

  Future<void> _signInMapleGrove(String loginId) async {
    if (_password.text.isEmpty) {
      throw const FormatException('Enter your password.');
    }
    final existing = await _secureStorage.read(key: _deviceSessionKey);
    final random = Random.secure();
    final token =
        existing != null && RegExp(r'^apgmp_[a-f0-9]{64}$').hasMatch(existing)
        ? existing
        : 'apgmp_${List.generate(32, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}';
    await _secureStorage.write(key: _deviceSessionKey, value: token);
    try {
      final result = await _json(
        'password-sign-in',
        body: {
          'login_id': loginId,
          'password': _password.text,
          'device_token': token,
        },
      );
      if (!mounted) return;
      _session = token;
      _requester = result['requester_id'] as String;
    } on FormatException {
      await _secureStorage.delete(key: _deviceSessionKey);
      rethrow;
    } finally {
      if (mounted) _password.clear();
    }
    await _load();
  }

  Future<void> _restoreDeviceSession() => _run(() async {
    final token = await _secureStorage.read(key: _deviceSessionKey);
    if (!mounted) return;
    if (token == null) {
      _restorePending = false;
      return;
    }
    final verified = await _json('session', accessToken: token);
    if (!mounted) return;
    _restorePending = false;
    _session = token;
    _requester = verified['requester_id'] as String;
    await _load();
  });

  Future<void> _signOut() => _run(() async {
    if (_usesDeviceSession) {
      await _json('sign-out', body: {});
      await _secureStorage.delete(key: _deviceSessionKey);
    }
    if (mounted) _resetSession();
  });

  void _resetSession() {
    setState(() {
      _session = null;
      _requester = null;
      _school = null;
      _tickets.clear();
      _ticketTab = _TicketTab.open;
      _supplyReviews.clear();
      _detail = null;
      _detailPhoto = null;
      _afterPhoto = null;
      _receipt = null;
      _clearForm();
    });
  }

  String get _pendingKey => 'gurukulam.pending-ticket.$_requester';

  Future<void> _load() async {
    final result = await _json('schools');
    final schools = (result['schools'] as List).cast<Map<String, dynamic>>();
    if (schools.length != 1) {
      throw const FormatException('Your school access could not be loaded.');
    }
    if (!mounted) return;
    _school = schools.single;
    final prefs = await SharedPreferences.getInstance();
    _requestId = prefs.getString(_pendingKey);
    if (_requestId != null) {
      final result = await _json('receipts/$_requestId');
      if (!mounted) return;
      _receipt = result['ticket'] as Map<String, dynamic>?;
      if (_receipt != null) {
        await prefs.remove(_pendingKey);
        _requestId = null;
        if (_deviceEnrollment &&
            !['open', 'accepted'].contains(_receipt?['status'])) {
          _receipt = null;
        }
      }
    }
    await _loadTickets();
    if (_ticketTab == _TicketTab.open &&
        _monthlySupplies &&
        _usesDeviceSession &&
        mounted) {
      final supplies = await _json(_canReview ? 'review/supplies' : 'supplies');
      if (!mounted) return;
      _supplyReviews
        ..clear()
        ..addAll((supplies['reviews'] as List).cast<Map<String, dynamic>>());
    }
  }

  void _putOpenTicket(Map<String, dynamic> ticket) {
    if (!['open', 'accepted'].contains(ticket['status'])) return;
    _tickets.removeWhere((row) => row['id'] == ticket['id']);
    _tickets.insert(0, ticket);
  }

  Future<void> _reviewSupplies(Map<String, dynamic> review) =>
      Navigator.of(context).push<void>(
        MaterialPageRoute(
          builder: (_) => Theme(
            data: _requesterTheme,
            child: _SuppliesScreen(
              school: _school!['name'] as String,
              month: review['month'] as String,
              submit: (status) async {
                final result = await _json(
                  _canReview ? 'review/supplies' : 'supplies',
                  body: {'month': review['month'], 'status': status},
                );
                if (mounted) {
                  setState(() {
                    final index = _supplyReviews.indexOf(review);
                    final ticket = result['ticket'] as Map<String, dynamic>?;
                    if (index >= 0) {
                      if (result['status'] == 'received') {
                        _supplyReviews.removeAt(index);
                      } else {
                        _supplyReviews[index] = {
                          'month': result['month'],
                          'status': result['status'],
                          'reference': ticket?['reference'],
                        };
                      }
                    }
                    if (ticket != null && _ticketTab == _TicketTab.open) {
                      _putOpenTicket(ticket);
                    }
                  });
                }
                return result;
              },
            ),
          ),
        ),
      );

  Future<void> _loadTickets({bool more = false}) async {
    final offset = more ? _tickets.length : 0;
    final result = await _json(
      _ticketTab == _TicketTab.open
          ? 'tickets?offset=$offset'
          : 'review/history?tab=${_ticketTab.name}&offset=$offset',
    );
    if (!mounted) return;
    final rows = (result['tickets'] as List).cast<Map<String, dynamic>>();
    if (!more) _tickets.clear();
    _tickets.addAll(
      rows.where((row) => !_tickets.any((t) => t['id'] == row['id'])),
    );
    _hasMore = result['has_more'] == true;
  }

  Future<void> _selectTicketTab(_TicketTab tab) => _run(() async {
    if (_ticketTab == tab) return;
    setState(() {
      _ticketTab = tab;
      _tickets.clear();
      _hasMore = false;
      _receipt = null;
      _scrollToTop();
    });
    await _load();
  });

  Future<void> _pick(ImageSource source) async {
    final file = await _picker.pickImage(
      source: source,
      maxWidth: 1600,
      maxHeight: 1600,
      imageQuality: 78,
    );
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    if (bytes.length > 2 * 1024 * 1024) {
      throw const FormatException('Choose a JPEG or PNG photo up to 2 MB.');
    }
    if (!mounted) return;
    _photo = bytes;
    _photoName = file.name;
  }

  String _newRequestId() {
    final random = Random.secure();
    final bytes = List<int>.generate(16, (_) => random.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
  }

  Future<void> _submit() => _run(() async {
    final prefs = await SharedPreferences.getInstance();
    if (!mounted) return;
    final id = _requestId ??= _newRequestId();
    if (!await prefs.setString(_pendingKey, id)) {
      throw const FormatException(
        'Could not save this submission for retry. Try again.',
      );
    }
    final receipt = await _json('receipts/$id');
    final result = receipt['ticket'] != null
        ? receipt
        : await _json(
            'tickets',
            body: {
              'request_id': id,
              'area_id': _area,
              'issue': _issue.text.trim(),
              'photo': base64Encode(_photo!),
            },
          );
    if (!mounted) return;
    final ticket = result['ticket'] as Map<String, dynamic>;
    final open = ['open', 'accepted'].contains(ticket['status']);
    _receipt = !_deviceEnrollment || open ? ticket : null;
    _putOpenTicket(ticket);
    await prefs.remove(_pendingKey);
    if (!mounted) return;
    _clearForm();
    await _loadTickets();
  });

  void _clearForm() {
    _requestId = null;
    _creating = false;
    _area = null;
    _photo = null;
    _photoName = null;
    _issue.clear();
    _scrollToTop();
  }

  void _scrollToTop() {
    if (_scroll.hasClients) _scroll.jumpTo(0);
  }

  Future<void> _open(Map<String, dynamic> row) => _run(() async {
    final id = row['id'];
    final result = await _json(
      _canReview ? 'review/tickets/$id' : 'tickets/$id',
    );
    if (!mounted) return;
    _detail = result['ticket'] as Map<String, dynamic>;
    _detailPhoto = _detail!['has_before'] == true
        ? _request(
            _canReview
                ? 'review/tickets/$id/photo/before'
                : 'tickets/$id/evidence/before',
          )
        : null;
    _afterPhoto = _canReview && _detail!['has_after'] == true
        ? _request('review/tickets/$id/photo/after')
        : null;
    _scrollToTop();
  });

  Future<void> _confirmClosure(Map<String, dynamic> ticket) async {
    if (_busy || ticket['awaiting_confirmation'] != true) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('Confirm Closure'),
        content: const Text(
          'Does the completion photo show that the issue is resolved?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('Not now'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            child: const Text('Confirm Closure'),
          ),
        ],
      ),
    );
    if (!mounted || confirmed != true) return;
    await _run(() async {
      final result = await _json(
        'review/tickets/${ticket['id']}/confirm',
        body: {},
      );
      if (!mounted) return;
      final updated = result['ticket'] as Map<String, dynamic>;
      if (updated['requester_confirmed_at'] == null) {
        throw const FormatException(
          'Closure could not be confirmed. Try again.',
        );
      }
      _detail = updated;
      await _loadTickets();
    });
  }

  void _showPhoto(String label, Uint8List data) {
    Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => Scaffold(
          backgroundColor: Colors.black,
          appBar: AppBar(title: Text(label)),
          body: Center(
            child: InteractiveViewer(
              maxScale: 5,
              child: Image.memory(
                data,
                fit: BoxFit.contain,
                semanticLabel: label,
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _ticketPhoto(String label, Future<Uint8List> photo) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    spacing: 8,
    children: [
      Text(label, style: const TextStyle(fontWeight: FontWeight.w800)),
      FutureBuilder<Uint8List>(
        future: photo,
        builder: (_, snapshot) {
          final data = snapshot.data;
          if (data == null) {
            return Text(
              snapshot.hasError
                  ? 'Could not load the photo.'
                  : 'Loading photo…',
            );
          }
          return InkWell(
            onTap: () => _showPhoto(label, data),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: Image.memory(
                    data,
                    height: 180,
                    fit: BoxFit.cover,
                    semanticLabel: label,
                  ),
                ),
                const Text('Tap to view photo'),
              ],
            ),
          );
        },
      ),
    ],
  );

  Future<void> _cancel() async {
    final ticket = _detail;
    if (_busy || ticket == null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('Delete Ticket'),
        content: const Text(
          'Cancel this ticket before the Field Officer starts work?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('Keep Ticket'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            child: const Text('Delete Ticket'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    await _run(() async {
      final id = ticket['id'];
      final result = await _json('tickets/$id/cancel', body: {});
      if (!mounted) return;
      if (result['ticket']['status'] != 'cancelled') {
        throw const FormatException('Cancellation could not be confirmed.');
      }
      _tickets.removeWhere((row) => row['id'] == id);
      if (_receipt?['id'] == id) _receipt = null;
      _detail = null;
      _detailPhoto = null;
      _afterPhoto = null;
      _scrollToTop();
      await _loadTickets();
    });
  }

  void _backToList() {
    setState(() {
      _creating = false;
      _detail = null;
      _detailPhoto = null;
      _afterPhoto = null;
      _error = null;
      _scrollToTop();
    });
  }

  @override
  void dispose() {
    _mobile.dispose();
    _password.dispose();
    _issue.dispose();
    _scroll.dispose();
    _http.close(force: true);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final signedIn = _session != null;
    final detail = _detail;
    final inList = signedIn && !_creating && detail == null;
    return Theme(
      data: _requesterTheme,
      child: PopScope(
        canPop: !signedIn || inList,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop && signedIn && !inList && !_busy) _backToList();
        },
        child: Scaffold(
          appBar: !signedIn
              ? null
              : AppBar(
                  toolbarHeight: 64,
                  leading: signedIn && !inList
                      ? BackButton(onPressed: _busy ? () {} : _backToList)
                      : null,
                  title: inList
                      ? _RequesterHeader(
                          title: _ticketTab.label,
                          school: _school?['name'] as String?,
                        )
                      : Text(_creating ? 'Create Ticket' : 'Ticket Details'),
                  actions: [
                    if (detail?['status'] == 'open')
                      PopupMenuButton<String>(
                        enabled: !_busy,
                        onSelected: (_) => _cancel(),
                        itemBuilder: (_) => const [
                          PopupMenuItem(
                            value: 'delete',
                            child: Text('Delete Ticket'),
                          ),
                        ],
                      ),
                    if (inList)
                      const DecoratedBox(
                        decoration: BoxDecoration(
                          color: Color(0xffdbe4ff),
                          borderRadius: BorderRadius.all(Radius.circular(20)),
                        ),
                        child: Padding(
                          padding: EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 4,
                          ),
                          child: Text(
                            'Requester',
                            style: TextStyle(fontSize: 11, color: _blue),
                          ),
                        ),
                      ),
                    if (inList)
                      IconButton(
                        tooltip: 'Sign out',
                        onPressed: _busy ? null : _signOut,
                        icon: const Icon(Icons.logout),
                      ),
                  ],
                ),
          bottomNavigationBar: inList
              ? const _RequesterTicketsBar()
              : _creating
              ? _RequesterFooter(
                  child: FilledButton(
                    onPressed:
                        _busy ||
                            _area == null ||
                            _issue.text.trim().isEmpty ||
                            _photo == null
                        ? null
                        : _submit,
                    child: const Text('Submit Ticket'),
                  ),
                )
              : null,
          body: SafeArea(
            child: RefreshIndicator(
              onRefresh: () async {
                if (inList) await _run(_load);
              },
              child: ListView(
                controller: _scroll,
                physics: const AlwaysScrollableScrollPhysics(),
                padding: EdgeInsets.fromLTRB(16, signedIn ? 16 : 56, 16, 28),
                children: [
                  if (_busy) const LinearProgressIndicator(),
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 10),
                      child: Text(
                        _error!,
                        style: const TextStyle(color: Color(0xffba1a1a)),
                      ),
                    ),
                  if (_restorePending)
                    OutlinedButton(
                      onPressed: _busy ? null : _restoreDeviceSession,
                      child: const Text('Retry saved session'),
                    )
                  else if (!signedIn)
                    _login()
                  else if (_school == null)
                    OutlinedButton(
                      onPressed: _busy ? null : () => _run(_load),
                      child: const Text('Retry'),
                    )
                  else if (detail != null)
                    _ticketDetail(detail)
                  else if (_creating)
                    _create()
                  else
                    ..._list(),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _login() => _Panel(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 18,
      children: [
        const Center(
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: _blue,
              borderRadius: BorderRadius.all(Radius.circular(16)),
            ),
            child: Padding(
              padding: EdgeInsets.all(12),
              child: Icon(Icons.verified_user, color: Colors.white, size: 25),
            ),
          ),
        ),
        const Text(
          'QPMS Ticketing System',
          textAlign: TextAlign.center,
          style: TextStyle(
            color: _ink,
            fontSize: 24,
            fontWeight: FontWeight.w800,
          ),
        ),
        TextField(
          controller: _mobile,
          enabled: !_busy,
          keyboardType: TextInputType.phone,
          inputFormatters: [
            FilteringTextInputFormatter.digitsOnly,
            LengthLimitingTextInputFormatter(10),
          ],
          textInputAction: _usesPassword
              ? TextInputAction.next
              : TextInputAction.done,
          decoration: InputDecoration(
            labelText: _demo
                ? 'Mobile Number or Demo ID'
                : 'Registered Mobile Number',
            hintText: _demo
                ? 'Enter 10-digit demo ID'
                : 'Enter 10-digit mobile number',
          ),
          onSubmitted: (_) {
            if (_usesPassword) {
              FocusScope.of(context).nextFocus();
            } else {
              _signIn();
            }
          },
        ),
        if (_usesPassword)
          TextField(
            key: ValueKey(
              _demo ? 'maple-grove-password' : 'principal-password',
            ),
            controller: _password,
            enabled: !_busy,
            obscureText: true,
            autocorrect: false,
            enableSuggestions: false,
            autofillHints: const [AutofillHints.password],
            textInputAction: TextInputAction.done,
            decoration: const InputDecoration(labelText: 'Password'),
            onSubmitted: (_) => _signIn(),
          ),
        FilledButton(
          onPressed: _busy ? null : _signIn,
          child: const Text('Sign In'),
        ),
        if (_canUsePrincipalPassword)
          TextButton(
            onPressed: _busy
                ? null
                : () {
                    FocusManager.instance.primaryFocus?.unfocus();
                    setState(() {
                      _principalPasswordMode = !_principalPasswordMode;
                      _password.clear();
                      _error = null;
                    });
                  },
            child: Text(
              _principalPasswordMode ? 'Use enrollment code' : 'Use password',
            ),
          ),
      ],
    ),
  );

  List<Widget> _list() => [
    if (_canReview)
      Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Wrap(
          spacing: 8,
          runSpacing: 4,
          children: [
            for (final tab in _TicketTab.values)
              ChoiceChip(
                label: Text(tab.chip),
                selected: _ticketTab == tab,
                onSelected: _busy ? null : (_) => _selectTicketTab(tab),
              ),
          ],
        ),
      ),
    if (_receipt != null)
      _Panel(
        child: ListTile(
          leading: const Icon(Icons.check_circle, color: Color(0xff15803d)),
          title: Text('Ticket submitted · ${_receipt!['reference']}'),
          subtitle: const Text('Visible in Open Tickets below.'),
        ),
      ),
    for (final review
        in (_ticketTab == _TicketTab.open
            ? _supplyReviews
            : <Map<String, dynamic>>[]))
      _SuppliesTile(
        review: review,
        onReview: _busy ? null : () => _reviewSupplies(review),
      ),
    if (_tickets.isEmpty && !_busy)
      _Panel(
        child: Text(switch (_ticketTab) {
          _TicketTab.open => 'No open tickets.',
          _TicketTab.pending => 'No tickets are awaiting your confirmation.',
          _TicketTab.closed => 'No closed tickets yet.',
        }),
      ),
    for (final ticket in _tickets)
      _Panel(
        child: InkWell(
          borderRadius: BorderRadius.circular(16),
          onTap: _busy ? null : () => _open(ticket),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            spacing: 8,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      '${ticket['reference']}',
                      style: const TextStyle(
                        fontFamily: 'monospace',
                        fontWeight: FontWeight.w600,
                        color: _blue,
                      ),
                    ),
                  ),
                  if (ticket['awaiting_confirmation'] != true) _Status(ticket),
                  const SizedBox(width: 8),
                  Text(
                    _age(ticket['created_at']),
                    style: const TextStyle(color: _muted, fontSize: 12),
                  ),
                ],
              ),
              if (ticket['awaiting_confirmation'] == true) _Status(ticket),
              Text(
                '${ticket['area']}',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              Text(
                '${ticket['issue']}',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: _muted),
              ),
            ],
          ),
        ),
      ),
    if (_hasMore)
      TextButton(
        onPressed: _busy ? null : () => _run(() => _loadTickets(more: true)),
        child: const Text('Load more'),
      ),
    if (_ticketTab == _TicketTab.open && _school != null)
      SizedBox(
        width: double.infinity,
        child: FilledButton.icon(
          onPressed: _busy
              ? null
              : () => setState(() {
                  _creating = true;
                  _receipt = null;
                  _error = null;
                  _scrollToTop();
                }),
          icon: const Icon(Icons.add),
          label: const Text('Create Ticket'),
        ),
      ),
  ];

  Widget _create() {
    final areas = (_school!['areas'] as List).cast<Map<String, dynamic>>();
    return _Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 14,
        children: [
          InputDecorator(
            decoration: const InputDecoration(
              labelText: 'Assigned School',
              suffixIcon: Icon(Icons.lock_outline),
            ),
            child: Text('${_school!['name']}\nRead-only'),
          ),
          const Text(
            'Select Area *',
            style: TextStyle(fontWeight: FontWeight.w800),
          ),
          if (areas.isEmpty)
            const Text('No areas are available for this school.'),
          LayoutBuilder(
            builder: (context, box) => Wrap(
              spacing: 10,
              runSpacing: 10,
              children: [
                for (final area in areas)
                  SizedBox(
                    width: box.maxWidth < 250
                        ? box.maxWidth
                        : (box.maxWidth - 10) / 2,
                    child: ChoiceChip(
                      label: Text('${area['name']}'),
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      showCheckmark: false,
                      selectedColor: _blue,
                      backgroundColor: _surface,
                      side: const BorderSide(color: Colors.white),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                      labelStyle: TextStyle(
                        color: _area == area['id'] ? Colors.white : _ink,
                      ),
                      selected: _area == area['id'],
                      onSelected: _busy
                          ? null
                          : (_) => setState(() => _area = area['id'] as String),
                    ),
                  ),
              ],
            ),
          ),
          TextField(
            controller: _issue,
            enabled: !_busy,
            minLines: 3,
            maxLines: 5,
            maxLength: 2000,
            decoration: const InputDecoration(
              labelText: 'Describe Issue *',
              hintText: 'Describe the issue clearly...',
              alignLabelWithHint: true,
            ),
            onChanged: (_) => setState(() {}),
          ),
          const Text(
            'Issue Photo *',
            style: TextStyle(fontWeight: FontWeight.w800),
          ),
          if (_photo != null)
            Row(
              spacing: 12,
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: Image.memory(
                    _photo!,
                    width: 64,
                    height: 64,
                    fit: BoxFit.cover,
                  ),
                ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _photoName ?? 'Issue photo',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                      const Text('Ready to submit'),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: _busy ? null : _chooseReplacement,
                  child: const Text('Replace'),
                ),
              ],
            )
          else
            Row(
              spacing: 8,
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: _busy
                        ? null
                        : () => _run(() => _pick(ImageSource.camera)),
                    icon: const Icon(Icons.photo_camera_outlined),
                    label: const Text('Camera'),
                  ),
                ),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: _busy
                        ? null
                        : () => _run(() => _pick(ImageSource.gallery)),
                    icon: const Icon(Icons.photo_library_outlined),
                    label: const Text('Gallery'),
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }

  Future<void> _chooseReplacement() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      builder: (sheet) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.photo_camera_outlined),
              title: const Text('Camera'),
              onTap: () => Navigator.pop(sheet, ImageSource.camera),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Gallery'),
              onTap: () => Navigator.pop(sheet, ImageSource.gallery),
            ),
          ],
        ),
      ),
    );
    if (source != null && mounted) await _run(() => _pick(source));
  }

  Widget _ticketDetail(Map<String, dynamic> ticket) => _Panel(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: 12,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                '${ticket['reference']}',
                style: const TextStyle(
                  fontSize: 24,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            _Status(ticket),
          ],
        ),
        Text('${ticket['school']} · ${ticket['area']}'),
        const Text(
          'Reported Issue',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
        Text('${ticket['issue']}'),
        if (_detailPhoto != null) _ticketPhoto('Reported Photo', _detailPhoto!),
        if (_afterPhoto != null) _ticketPhoto('Completion Photo', _afterPhoto!),
        if (ticket['awaiting_confirmation'] == true)
          FilledButton(
            onPressed: _busy ? null : () => _confirmClosure(ticket),
            child: const Text('Confirm Closure'),
          ),
        if (ticket['requester_confirmed_at'] != null)
          const Text('Closure confirmed.'),
      ],
    ),
  );
}

class _VerificationDialog extends StatefulWidget {
  const _VerificationDialog({
    required this.verify,
    required this.deviceEnrollment,
  });
  final Future<Map<String, dynamic>> Function(String code) verify;
  final bool deviceEnrollment;

  @override
  State<_VerificationDialog> createState() => _VerificationDialogState();
}

class _VerificationDialogState extends State<_VerificationDialog> {
  String _code = '';
  String? _error;
  bool _checking = false;
  int get _codeLength => widget.deviceEnrollment ? 32 : 6;

  Future<void> _submitCode() async {
    if (_checking || _code.length != _codeLength) return;
    setState(() {
      _checking = true;
      _error = null;
    });
    try {
      final verified = await widget.verify(_code);
      if (mounted) Navigator.pop(context, verified);
    } catch (error) {
      if (mounted) {
        setState(() {
          _checking = false;
          _error = error is FormatException
              ? error.message
              : 'Could not verify the code. Try again.';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(
      widget.deviceEnrollment
          ? 'Enroll This Device'
          : 'Verify Registered Mobile Number',
    ),
    content: TextField(
      autofocus: true,
      enabled: !_checking,
      keyboardType: widget.deviceEnrollment
          ? TextInputType.visiblePassword
          : TextInputType.number,
      obscureText: widget.deviceEnrollment,
      autofillHints: widget.deviceEnrollment
          ? const []
          : const [AutofillHints.oneTimeCode],
      inputFormatters: [
        widget.deviceEnrollment
            ? FilteringTextInputFormatter.allow(RegExp(r'[a-fA-F0-9]'))
            : FilteringTextInputFormatter.digitsOnly,
        LengthLimitingTextInputFormatter(_codeLength),
      ],
      decoration: InputDecoration(
        labelText: widget.deviceEnrollment
            ? 'Enrollment Code'
            : 'Verification Code',
        errorText: _error,
      ),
      onChanged: (value) => setState(() => _code = value),
      onSubmitted: (_) => _submitCode(),
    ),
    actions: [
      TextButton(
        onPressed: _checking ? null : () => Navigator.pop(context),
        child: const Text('Cancel'),
      ),
      FilledButton(
        onPressed: _checking || _code.length != _codeLength
            ? null
            : _submitCode,
        child: _checking
            ? const SizedBox.square(
                dimension: 16,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : Text(widget.deviceEnrollment ? 'Enroll' : 'Verify'),
      ),
    ],
  );
}

class _Panel extends StatelessWidget {
  const _Panel({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: 16),
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(
      color: _surface,
      borderRadius: BorderRadius.circular(16),
      border: Border.all(color: const Color(0xfff4f7fb)),
      boxShadow: const [
        BoxShadow(
          color: Color(0xffc5d0df),
          blurRadius: 12,
          offset: Offset(5, 5),
        ),
        BoxShadow(color: Colors.white, blurRadius: 10, offset: Offset(-5, -5)),
      ],
    ),
    child: child,
  );
}

class _Status extends StatelessWidget {
  const _Status(this.ticket);
  final Map<String, dynamic> ticket;

  @override
  Widget build(BuildContext context) {
    final status = ticket['status'];
    final label = ticket['awaiting_confirmation'] == true
        ? 'Awaiting Confirmation'
        : switch (status) {
            'accepted' => 'In Progress',
            'closed' => 'Closed',
            'cancelled' => 'Cancelled',
            _ => ticket['unassigned_reason'] != null ? 'Unassigned' : 'Open',
          };
    final isOpen = label == 'Open';
    return DecoratedBox(
      decoration: BoxDecoration(
        color: isOpen ? _blue : const Color(0xffdbe4ff),
        borderRadius: BorderRadius.circular(30),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Text(
          label,
          style: TextStyle(
            color: isOpen ? Colors.white : const Color(0xff1e3269),
            fontWeight: FontWeight.w600,
            fontSize: 12,
          ),
        ),
      ),
    );
  }
}

String _age(dynamic created) {
  final time = DateTime.tryParse('$created');
  if (time == null) return '';
  final age = DateTime.now().difference(time);
  if (age.inMinutes < 1) return 'Just now';
  if (age.inHours < 1) return '${age.inMinutes}m ago';
  if (age.inDays < 1) return '${age.inHours}h ago';
  return '${age.inDays}d ago';
}
