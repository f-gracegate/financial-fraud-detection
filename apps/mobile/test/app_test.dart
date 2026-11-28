import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:fraud_watch/api/api_client.dart';
import 'package:fraud_watch/core/app_lock.dart';
import 'package:fraud_watch/core/config.dart';
import 'package:fraud_watch/core/push.dart';
import 'package:fraud_watch/core/session.dart';
import 'package:fraud_watch/core/ui.dart';
import 'package:fraud_watch/main.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

const orgId = '11111111-1111-1111-1111-111111111111';
const otherOrgId = '22222222-2222-2222-2222-222222222222';
const baseUrl = 'http://localhost:8300';

const analystPerms = ['org:read', 'alerts:read', 'alerts:manage', 'cases:read', 'cases:manage'];
const seniorPerms = [...analystPerms, 'cases:approve'];

Map<String, dynamic> membership(String id, String name, List<String> perms) => {
  'organisation_id': id,
  'organisation_name': name,
  'role': 'fraud_analyst',
  'role_label': 'Fraud analyst',
  'permissions': perms,
  'require_mfa': false,
};

Map<String, dynamic> me({List<String> perms = analystPerms, bool twoOrgs = false}) => {
  'user': {
    'id': 'u1',
    'email': 'kofi@example.com',
    'username': null,
    'full_name': 'Kofi Asante',
    'is_platform_admin': false,
    'must_change_password': false,
    'mfa_enabled': true,
    'last_login_at': null,
    'created_at': DateTime.now().toIso8601String(),
  },
  'memberships': [
    membership(orgId, 'Accra Savings Bank', perms),
    if (twoOrgs) membership(otherOrgId, 'Volta MoMo', perms),
  ],
};

const tokens = {
  'access_token': 'access-1',
  'refresh_token': 'refresh-1',
  'token_type': 'bearer',
  'expires_in': 900,
};

Map<String, dynamic> alert({String status = 'new', String? assignee}) => {
  'id': 'a1',
  'reference': 'ALT-000123',
  'title': 'Large transfer to a new mobile money wallet',
  'status': status,
  'risk_level': 'critical',
  'risk_score': 92,
  'typology': 'momo',
  'typology_label': 'Mobile money fraud',
  'amount_at_risk': 12500.0,
  'transactions': 1,
  'account': {'id': 'acc1', 'ref_hint': '…3456'},
  'assignee_id': assignee,
  'assignee': assignee == null ? null : 'Kofi Asante',
  'disposition': status == 'closed' ? 'false_positive' : null,
  'disposition_reason': null,
  'case_id': null,
  'merged_into': null,
  'created_at': DateTime.now().subtract(const Duration(minutes: 5)).toIso8601String(),
  'updated_at': DateTime.now().toIso8601String(),
  'closed_at': null,
};

Map<String, dynamic> alertDetail({String status = 'new'}) => {
  ...alert(status: status),
  'items': [
    {
      'id': 't1',
      'transaction_ref': 'TX-88213',
      'occurred_at': DateTime.now().toIso8601String(),
      'account': {'id': 'acc1', 'ref_hint': '…3456', 'type': 'wallet'},
      'beneficiary': {'id': 'b1', 'ref_hint': '…9012', 'kind': 'wallet', 'account_id': null},
      'direction': 'debit',
      'amount': 12500.0,
      'currency': 'GHS',
      'channel': 'mobile_app',
      'transaction_type': 'momo_transfer',
      'status': 'completed',
      'institution_decision': null,
      'outcome': null,
      'risk_score': 92,
      'risk_level': 'critical',
      'recommended_action': 'hold',
      'typology': 'momo',
      'typology_label': 'Mobile money fraud',
      'alert': null,
      'confidence': 'high',
      'signals': [
        {
          'code': 'new_beneficiary_large',
          'name': 'Large transfer to a new recipient',
          'family': 'beneficiary',
          'family_label': 'Beneficiary risk',
          'severity': 'high',
          'weight': 40,
          'reason': 'First payment to this wallet, and 9 times the usual amount.',
        },
      ],
    },
  ],
};

Map<String, dynamic> fraudCase(String id, String number, String assignee) => {
  'id': id,
  'case_number': number,
  'title': 'SIM swap then wallet drain',
  'summary': '',
  'status': 'escalated',
  'priority': 'high',
  'typology': 'account_takeover',
  'typology_label': 'Account takeover',
  'assignee_id': assignee,
  'assignee': assignee == 'u1' ? 'Kofi Asante' : 'Esi Boateng',
  'created_by': 'Esi Boateng',
  'account_ids': <String>[],
  'transaction_ids': <String>[],
  'value_at_risk': 48000.0,
  'confirmed_loss': 3000.0,
  'prevented_loss': 45000.0,
  'outcome': null,
  'approval_required': true,
  'approved_by': null,
  'closed_at': null,
  'created_at': DateTime.now().toIso8601String(),
  'updated_at': DateTime.now().toIso8601String(),
};

http.Response json(Object? body, [int status = 200]) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

http.Response error(int status, String code, String message) => json({
  'error': {'code': code, 'message': message},
}, status);

typedef Handler = Future<http.Response?> Function(http.Request req);

/// A fake API: the test's handler answers first, then sensible empty defaults.
MockClient fakeApi(Handler handler) => MockClient((req) async {
  final answer = await handler(req);
  if (answer != null) return answer;
  switch (req.url.path) {
    case '/api/v1/cases':
      return json(<Object>[]);
    case '/api/v1/notifications':
      return json({'unread': 0, 'items': <Object>[]});
  }
  return json({'items': <Object>[], 'total': 0, 'page': 1, 'page_size': 50});
});

/// Starts the app already signed in (a refresh token in secure storage).
Future<Session> pumpSignedIn(WidgetTester tester, Handler handler, {Map<String, dynamic>? who}) {
  final store = MemoryTokenStore()
    ..values[ApiClient.accessKey] = 'access-1'
    ..values[ApiClient.refreshKey] = 'refresh-1';
  return _pump(tester, store, (req) async {
    if (req.url.path == '/api/v1/auth/me') return json(who ?? me());
    return handler(req);
  });
}

Future<Session> _pump(WidgetTester tester, MemoryTokenStore store, Handler handler) async {
  tester.view.physicalSize = const Size(430, 2200);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final session = Session(ApiClient(store: store, baseUrl: baseUrl, client: fakeApi(handler)));
  await session.start();
  await tester.pumpWidget(
    FraudWatchApp(session: session, push: PushService(session), lock: AppLock(store)),
  );
  await tester.pumpAndSettle();
  return session;
}

void main() {
  test('only HTTPS, or HTTP to the developer machine, is allowed', () {
    expect(AppConfig.isAllowedBaseUrl('https://api.example.com'), isTrue);
    expect(AppConfig.isAllowedBaseUrl('http://localhost:8300'), isTrue);
    expect(AppConfig.isAllowedBaseUrl('http://10.0.2.2:8300'), isTrue);
    expect(AppConfig.isAllowedBaseUrl('http://api.example.com'), isFalse);
  });

  test('amounts are shown in Ghana cedis', () {
    expect(formatCedis(12500), 'GH₵ 12,500.00');
    expect(formatCedis(0.5), 'GH₵ 0.50');
    expect(formatCedis(1234567.891), 'GH₵ 1,234,567.89');
    expect(formatCedis(999), 'GH₵ 999.00');
  });

  test('an expired access token is refreshed once and the request retried', () async {
    final store = MemoryTokenStore()
      ..values[ApiClient.accessKey] = 'old'
      ..values[ApiClient.refreshKey] = 'refresh-0';
    var refreshes = 0;
    final client = MockClient((req) async {
      if (req.url.path.endsWith('/auth/refresh')) {
        refreshes++;
        expect(jsonDecode(req.body), {'refresh_token': 'refresh-0'});
        return json({'message': 'refreshed', 'tokens': tokens});
      }
      if (req.headers['authorization'] == 'Bearer old') {
        return error(401, 'session_expired', 'Please sign in again.');
      }
      expect(req.headers['authorization'], 'Bearer access-1');
      return json({'ok': true});
    });
    final api = ApiClient(store: store, baseUrl: baseUrl, client: client);
    expect(await api.get('/alerts'), {'ok': true});
    expect(refreshes, 1);
    expect(store.values[ApiClient.refreshKey], 'refresh-1');
  });

  test('org-scoped calls carry the chosen institution', () async {
    final seen = <String, String?>{};
    final client = MockClient((req) async {
      seen[req.url.path] = req.headers['x-organisation-id'];
      if (req.url.path.endsWith('/auth/login')) {
        return json({'status': 'ok', 'me': me(), 'tokens': tokens});
      }
      return json({'items': <Object>[], 'total': 0});
    });
    final session = Session(ApiClient(store: MemoryTokenStore(), baseUrl: baseUrl, client: client));
    await session.signIn('kofi@example.com', 'pw');
    // Only one institution, so it is chosen automatically.
    expect(session.orgId, orgId);
    await session.api.get('/alerts');
    expect(seen['/api/v1/auth/login'], isNull);
    expect(seen['/api/v1/alerts'], orgId);
  });

  testWidgets('sign in, then the alert queue renders', (tester) async {
    final alertQueries = <Map<String, String>>[];
    String? orgHeader;
    await _pump(tester, MemoryTokenStore(), (req) async {
      switch (req.url.path) {
        case '/api/v1/auth/login':
          final body = jsonDecode(req.body);
          expect(body['client'], 'mobile');
          if (body['password'] != 'right-password') {
            return error(401, 'invalid_credentials', 'Incorrect email/username or password.');
          }
          return json({'status': 'ok', 'me': me(), 'tokens': tokens});
        case '/api/v1/alerts':
          alertQueries.add(req.url.queryParameters);
          orgHeader = req.headers['x-organisation-id'];
          return json({
            'items': [alert()],
            'total': 1,
            'page': 1,
            'page_size': 100,
          });
      }
      return null;
    });

    await tester.enterText(find.byKey(const Key('identifier')), 'kofi@example.com');
    await tester.enterText(find.byKey(const Key('password')), 'wrong');
    await tester.tap(find.byKey(const Key('sign-in')));
    await tester.pumpAndSettle();
    expect(find.text('Incorrect email/username or password.'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('password')), 'right-password');
    await tester.tap(find.byKey(const Key('sign-in')));
    await tester.pumpAndSettle();

    expect(find.text('Alerts'), findsWidgets);
    expect(find.text('Critical · 92'), findsOneWidget);
    expect(find.text('Mobile money fraud'), findsOneWidget);
    expect(find.textContaining('ALT-000123'), findsOneWidget);
    expect(find.text('GH₵ 12,500.00'), findsOneWidget);
    expect(find.text('5 min ago'), findsOneWidget);
    expect(orgHeader, orgId);
    expect(alertQueries.last['status'], 'open');

    await tester.tap(find.byKey(const Key('filter-mine')));
    await tester.pumpAndSettle();
    expect(alertQueries.last['mine'], 'true');
    await tester.ensureVisible(find.byKey(const Key('filter-escalated')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('filter-escalated')));
    await tester.pumpAndSettle();
    expect(alertQueries.last['status'], 'escalated');
  });

  testWidgets('closing an alert as a false positive needs a reason', (tester) async {
    final patches = <Map<String, dynamic>>[];
    var closed = false;
    await pumpSignedIn(tester, (req) async {
      if (req.url.path == '/api/v1/alerts') {
        return json({
          'items': [alert(status: closed ? 'closed' : 'new')],
          'total': 1,
        });
      }
      if (req.url.path == '/api/v1/alerts/a1') {
        if (req.method == 'PATCH') {
          patches.add(jsonDecode(req.body) as Map<String, dynamic>);
          closed = true;
          return json(alert(status: 'closed'));
        }
        return json(alertDetail(status: closed ? 'closed' : 'new'));
      }
      return null;
    });

    await tester.tap(find.byKey(const Key('alert-a1')));
    await tester.pumpAndSettle();
    expect(find.text('Large transfer to a new recipient'), findsOneWidget);
    expect(find.textContaining('9 times the usual amount'), findsOneWidget);
    expect(find.text('GH₵ 12,500.00'), findsWidgets);
    expect(find.byKey(const Key('assign-me')), findsOneWidget);
    expect(find.byKey(const Key('set-investigating')), findsOneWidget);

    await tester.tap(find.byKey(const Key('close-alert')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('disposition-false_positive')));
    await tester.pump();
    expect(find.text('Reason (required)'), findsOneWidget);
    await tester.tap(find.byKey(const Key('confirm-close')));
    await tester.pumpAndSettle();
    expect(find.text('Explain why this is not fraud (at least 5 characters).'), findsOneWidget);
    expect(patches, isEmpty);

    await tester.enterText(
      find.byKey(const Key('disposition-reason')),
      'Customer confirmed by phone it was rent.',
    );
    await tester.tap(find.byKey(const Key('confirm-close')));
    await tester.pumpAndSettle();
    expect(patches.single, {
      'status': 'closed',
      'disposition': 'false_positive',
      'disposition_reason': 'Customer confirmed by phone it was rent.',
    });
    expect(find.text('Closed as False positive'), findsOneWidget);
    expect(find.byKey(const Key('close-alert')), findsNothing);
  });

  testWidgets('without alerts:manage the alert actions are hidden', (tester) async {
    await pumpSignedIn(tester, (req) async {
      if (req.url.path == '/api/v1/alerts') {
        return json({
          'items': [alert()],
          'total': 1,
        });
      }
      if (req.url.path == '/api/v1/alerts/a1') return json(alertDetail());
      return null;
    }, who: me(perms: ['org:read', 'alerts:read', 'cases:read']));

    expect(find.text('Approvals'), findsNothing);
    await tester.tap(find.byKey(const Key('alert-a1')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('close-alert')), findsNothing);
    expect(find.byKey(const Key('assign-me')), findsNothing);
    expect(find.textContaining("your role can't change it"), findsOneWidget);
  });

  testWidgets('approvals hide cases assigned to me; approve and close sends the losses', (
    tester,
  ) async {
    Map<String, dynamic>? closeBody;
    await pumpSignedIn(tester, (req) async {
      if (req.url.path == '/api/v1/cases' && req.url.queryParameters['status'] == 'escalated') {
        return json([fraudCase('c1', 'FC-00001', 'u1'), fraudCase('c2', 'FC-00002', 'u2')]);
      }
      if (req.url.path == '/api/v1/cases/c2') {
        return json({
          ...fraudCase('c2', 'FC-00002', 'u2'),
          'transactions': <Object>[],
          'accounts': <Object>[],
          'alerts': <Object>[],
          'evidence': <Object>[],
          'timeline': [
            {
              'id': 'e1',
              'kind': 'escalated',
              'message': 'Escalated: loss above threshold',
              'actor': 'Esi Boateng',
              'created_at': DateTime.now().toIso8601String(),
            },
          ],
        });
      }
      if (req.url.path == '/api/v1/cases/c2/close') {
        closeBody = jsonDecode(req.body) as Map<String, dynamic>;
        return json({...fraudCase('c2', 'FC-00002', 'u2'), 'status': 'closed'});
      }
      return null;
    }, who: me(perms: seniorPerms));

    await tester.tap(find.text('Approvals'));
    await tester.pumpAndSettle();
    expect(find.text('FC-00002'), findsOneWidget);
    expect(find.text('FC-00001'), findsNothing);
    expect(find.text('GH₵ 48,000.00 at risk'), findsOneWidget);

    await tester.tap(find.byKey(const Key('case-c2')));
    await tester.pumpAndSettle();
    // Value at risk, confirmed loss and prevented loss are shown separately.
    expect(
      find.descendant(
        of: find.byKey(const Key('value-at-risk')),
        matching: find.text('GH₵ 48,000.00'),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: find.byKey(const Key('confirmed-loss')),
        matching: find.text('GH₵ 3,000.00'),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: find.byKey(const Key('prevented-loss')),
        matching: find.text('GH₵ 45,000.00'),
      ),
      findsOneWidget,
    );
    expect(find.text('Escalated: loss above threshold'), findsOneWidget);

    await tester.tap(find.byKey(const Key('close-case')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm-close-case')));
    await tester.pump();
    expect(find.text('Choose an outcome.'), findsOneWidget);

    await tester.tap(find.byKey(const Key('outcome-confirmed_fraud')));
    await tester.enterText(find.byKey(const Key('case-summary')), 'short');
    await tester.tap(find.byKey(const Key('confirm-close-case')));
    await tester.pump();
    expect(find.text('Write a summary of at least 10 characters.'), findsOneWidget);
    expect(closeBody, isNull);

    await tester.enterText(
      find.byKey(const Key('case-summary')),
      'SIM swap confirmed with the telco; wallet drained to two mule wallets.',
    );
    await tester.enterText(find.byKey(const Key('confirmed-loss-input')), '3,000');
    await tester.enterText(find.byKey(const Key('prevented-loss-input')), '45000.50');
    await tester.tap(find.byKey(const Key('confirm-close-case')));
    await tester.pumpAndSettle();
    expect(closeBody, {
      'outcome': 'confirmed_fraud',
      'summary': 'SIM swap confirmed with the telco; wallet drained to two mule wallets.',
      'confirmed_loss': 3000.0,
      'prevented_loss': 45000.5,
      'add_to_watchlist': true,
    });
  });

  testWidgets('API error messages are shown', (tester) async {
    await pumpSignedIn(tester, (req) async {
      if (req.url.path == '/api/v1/alerts') {
        return json({
          'items': [alert()],
          'total': 1,
        });
      }
      if (req.url.path == '/api/v1/alerts/a1' && req.method == 'PATCH') {
        return error(403, 'forbidden', "You don't have permission to do that.");
      }
      if (req.url.path == '/api/v1/alerts/a1') return json(alertDetail());
      return null;
    });
    await tester.tap(find.byKey(const Key('alert-a1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('assign-me')));
    await tester.pumpAndSettle();
    expect(find.text("You don't have permission to do that."), findsOneWidget);
  });

  testWidgets('with several institutions the analyst picks one first', (tester) async {
    final headers = <String?>[];
    final session = await pumpSignedIn(tester, (req) async {
      if (req.url.path == '/api/v1/alerts') headers.add(req.headers['x-organisation-id']);
      return null;
    }, who: me(twoOrgs: true));

    expect(find.text('Choose an institution'), findsOneWidget);
    await tester.tap(find.byKey(const Key('org-$otherOrgId')));
    await tester.pumpAndSettle();
    expect(session.orgId, otherOrgId);
    expect(headers, [otherOrgId]);
    expect(find.text('The queue is clear'), findsOneWidget);
  });
}
