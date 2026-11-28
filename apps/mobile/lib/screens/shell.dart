import 'dart:async';

import 'package:flutter/material.dart';

import '../core/app_lock.dart';
import '../core/push.dart';
import '../core/session.dart';
import 'alerts.dart';
import 'cases.dart';
import 'more.dart';

/// Opens an in-app link from a notification: `/alerts/ID`, `/investigations/ID` or `/cases/ID`.
void openLink(BuildContext context, Session session, String link) {
  final parts = Uri.parse(link).pathSegments;
  if (parts.length < 2) return;
  final kind = parts[parts.length - 2];
  final id = parts.last;
  Widget? screen;
  if (kind == 'alerts') {
    screen = AlertDetailScreen(session: session, alertId: id);
  } else if (kind == 'investigations' || kind == 'cases') {
    screen = CaseDetailScreen(session: session, caseId: id);
  }
  if (screen != null) {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen!));
  }
}

class _Tab {
  const _Tab(this.icon, this.label, this.build);

  final IconData icon;
  final String label;
  final Widget Function() build;
}

class HomeShell extends StatefulWidget {
  const HomeShell({super.key, required this.session, required this.push, required this.lock});

  final Session session;
  final PushService push;
  final AppLock lock;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int _tab = 0;
  StreamSubscription<dynamic>? _foreground;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_onSession);
    widget.push.enable();
    _foreground = widget.push.foreground.stream.listen((m) {
      if (!mounted) return;
      final title = m.notification?.title ?? 'New notification';
      final link = m.data['link'] as String?;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(title),
          action: link == null
              ? null
              : SnackBarAction(
                  label: 'Open',
                  onPressed: () => openLink(context, widget.session, link),
                ),
        ),
      );
    });
    WidgetsBinding.instance.addPostFrameCallback((_) => _onSession());
  }

  @override
  void dispose() {
    widget.session.removeListener(_onSession);
    _foreground?.cancel();
    super.dispose();
  }

  void _onSession() {
    final link = widget.session.takePendingLink();
    if (link != null && mounted) openLink(context, widget.session, link);
  }

  @override
  Widget build(BuildContext context) {
    final session = widget.session;
    final tabs = [
      if (session.can('alerts:read'))
        _Tab(Icons.notifications_active_outlined, 'Alerts', () => AlertsScreen(session: session)),
      if (session.can('cases:read'))
        _Tab(Icons.folder_open_outlined, 'Cases', () => CasesScreen(session: session)),
      if (session.can('cases:approve'))
        _Tab(Icons.fact_check_outlined, 'Approvals', () => ApprovalsScreen(session: session)),
      _Tab(
        Icons.more_horiz,
        'More',
        () => MoreScreen(session: session, push: widget.push, lock: widget.lock),
      ),
    ];
    final index = _tab.clamp(0, tabs.length - 1);
    return Scaffold(
      body: IndexedStack(index: index, children: [for (final t in tabs) t.build()]),
      bottomNavigationBar: NavigationBar(
        selectedIndex: index,
        onDestinationSelected: (i) => setState(() => _tab = i),
        destinations: [
          for (final t in tabs) NavigationDestination(icon: Icon(t.icon), label: t.label),
        ],
      ),
    );
  }
}
