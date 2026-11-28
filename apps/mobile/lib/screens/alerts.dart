import 'package:flutter/material.dart';

import '../api/models.dart';
import '../core/session.dart';
import '../core/ui.dart';
import 'cases.dart';

/// Queue filters, as the API understands them.
const alertFilters = {
  'open': ('All open', {'status': 'open'}),
  'new': ('New', {'status': 'new'}),
  'mine': ('Mine', {'status': 'open', 'mine': true}),
  'escalated': ('Escalated', {'status': 'escalated'}),
};

class AlertsScreen extends StatefulWidget {
  const AlertsScreen({super.key, required this.session});

  final Session session;

  @override
  State<AlertsScreen> createState() => _AlertsScreenState();
}

class _AlertsScreenState extends State<AlertsScreen> {
  String _filter = 'open';
  final _loader = GlobalKey<LoaderState<PageOfAlerts>>();

  Future<PageOfAlerts> _load() async {
    final r = await widget.session.api.get(
      '/alerts',
      query: {...alertFilters[_filter]!.$2, 'page_size': 100},
    ) as Json;
    return PageOfAlerts(
      (r['items'] as List).cast<Json>().map(Alert.new).toList(),
      r['total'] as int? ?? 0,
    );
  }

  Future<void> _open(Alert a) async {
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => AlertDetailScreen(session: widget.session, alertId: a.id),
      ),
    );
    await _loader.currentState?.reload();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Alerts'),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
            child: Row(
              children: [
                for (final e in alertFilters.entries)
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      key: Key('filter-${e.key}'),
                      label: Text(e.value.$1),
                      selected: _filter == e.key,
                      onSelected: (_) {
                        setState(() => _filter = e.key);
                        _loader.currentState?.reload();
                      },
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
      body: Loader<PageOfAlerts>(
        key: _loader,
        load: _load,
        builder: (context, page, reload) {
          if (page.items.isEmpty) {
            return EmptyView(
              icon: Icons.task_alt,
              title: switch (_filter) {
                'mine' => 'No alerts assigned to you',
                'new' => 'No new alerts',
                'escalated' => 'No escalated alerts',
                _ => 'The queue is clear',
              },
              message: 'Pull down to check again.',
            );
          }
          return ListView.separated(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.all(12),
            itemCount: page.items.length,
            separatorBuilder: (_, _) => const SizedBox(height: 8),
            itemBuilder: (context, i) =>
                AlertCard(alert: page.items[i], onTap: () => _open(page.items[i])),
          );
        },
      ),
    );
  }
}

/// One page of the alert queue.
class PageOfAlerts {
  PageOfAlerts(this.items, this.total);

  final List<Alert> items;
  final int total;
}

class AlertCard extends StatelessWidget {
  const AlertCard({super.key, required this.alert, required this.onTap});

  final Alert alert;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        key: Key('alert-${alert.id}'),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Expanded(
                    child: Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      children: [
                        RiskBadge(level: alert.riskLevel, score: alert.riskScore),
                        Pill(alertStatusLabels[alert.status] ?? alert.status),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(timeAgo(alert.createdAt), style: muted),
                ],
              ),
              const SizedBox(height: 8),
              Text(
                alert.typologyLabel ?? alert.title,
                style: theme.textTheme.titleSmall,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: 2),
              Text(
                [
                  alert.reference,
                  if (alert.accountHint != null) 'Account ${alert.accountHint}',
                  '${alert.transactionCount} transaction${alert.transactionCount == 1 ? '' : 's'}',
                ].join(' · '),
                style: muted,
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Text(
                    formatCedis(alert.amountAtRisk),
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontFamily: 'Montserrat',
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const Spacer(),
                  if (alert.assignee != null)
                    Flexible(
                      child: Text(alert.assignee!, style: muted, overflow: TextOverflow.ellipsis),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class AlertDetailScreen extends StatefulWidget {
  const AlertDetailScreen({super.key, required this.session, required this.alertId});

  final Session session;
  final String alertId;

  @override
  State<AlertDetailScreen> createState() => _AlertDetailScreenState();
}

class _AlertDetailScreenState extends State<AlertDetailScreen> {
  final _loader = GlobalKey<LoaderState<AlertDetail>>();
  bool _busy = false;

  Session get session => widget.session;

  Future<AlertDetail> _load() async =>
      AlertDetail(await session.api.get('/alerts/${widget.alertId}') as Json);

  Future<void> _patch(Map<String, dynamic> body, String done) async {
    setState(() => _busy = true);
    try {
      await session.api.patch('/alerts/${widget.alertId}', body);
      if (mounted) showMessage(context, done);
      await _loader.currentState?.reload();
    } catch (e) {
      if (mounted) showMessage(context, errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _close(AlertDetail alert) async {
    final closed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => CloseAlertScreen(session: session, alert: alert),
      ),
    );
    if (closed == true) {
      if (mounted) showMessage(context, 'Alert ${alert.reference} closed.');
      await _loader.currentState?.reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Alert')),
      body: Loader<AlertDetail>(
        key: _loader,
        load: _load,
        builder: (context, a, reload) => _body(context, a),
      ),
    );
  }

  Widget _body(BuildContext context, AlertDetail a) {
    final theme = Theme.of(context);
    final meId = session.me?.id;
    final canManage = session.can('alerts:manage');
    final muted = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  RiskBadge(level: a.riskLevel, score: a.riskScore),
                  const SizedBox(width: 8),
                  Pill(alertStatusLabels[a.status] ?? a.status),
                ],
              ),
              const SizedBox(height: 10),
              Text(a.typologyLabel ?? a.title, style: theme.textTheme.titleLarge),
              const SizedBox(height: 4),
              Text(
                '${a.reference} · raised ${timeAgo(a.createdAt)}'
                '${a.accountHint == null ? '' : ' · account ${a.accountHint}'}',
                style: muted,
              ),
              if (a.title.isNotEmpty && a.typologyLabel != null) ...[
                const SizedBox(height: 8),
                Text(a.title),
              ],
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
          child: Row(
            children: [
              Expanded(
                child: StatTile(label: 'Value at risk', value: formatCedis(a.amountAtRisk)),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: StatTile(
                  label: 'Assigned to',
                  value: a.assigneeId == null
                      ? 'Nobody yet'
                      : a.assigneeId == meId
                      ? 'You'
                      : (a.assignee ?? 'Someone'),
                ),
              ),
            ],
          ),
        ),
        if (a.closed)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Card(
              child: ListTile(
                leading: const Icon(Icons.lock_outline),
                title: Text('Closed as ${dispositions[a.disposition] ?? a.disposition ?? '—'}'),
                subtitle: a.dispositionReason == null || a.dispositionReason!.isEmpty
                    ? null
                    : Text(a.dispositionReason!),
              ),
            ),
          ),
        if (canManage && !a.closed)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (a.assigneeId != meId && meId != null)
                  OutlinedButton.icon(
                    key: const Key('assign-me'),
                    onPressed: _busy
                        ? null
                        : () => _patch({'assignee_id': meId}, 'Assigned to you.'),
                    icon: const Icon(Icons.person_add_alt),
                    label: const Text('Assign to me'),
                  ),
                if (a.status == 'new' || a.status == 'assigned')
                  OutlinedButton.icon(
                    key: const Key('set-investigating'),
                    onPressed: _busy
                        ? null
                        : () => _patch({'status': 'investigating'}, 'Marked as investigating.'),
                    icon: const Icon(Icons.search),
                    label: const Text('Start investigating'),
                  ),
                FilledButton.icon(
                  key: const Key('close-alert'),
                  onPressed: _busy ? null : () => _close(a),
                  icon: const Icon(Icons.check_circle_outline),
                  label: const Text('Close alert'),
                ),
              ],
            ),
          ),
        if (!canManage && !a.closed)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Text("You can view this alert, but your role can't change it.", style: muted),
          ),
        if (a.caseId != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: Card(
              child: ListTile(
                leading: const Icon(Icons.folder_open_outlined),
                title: const Text('Part of a case'),
                trailing: const Icon(Icons.chevron_right),
                onTap: session.can('cases:read')
                    ? () => Navigator.of(context).push(
                        MaterialPageRoute(
                          builder: (_) => CaseDetailScreen(session: session, caseId: a.caseId!),
                        ),
                      )
                    : null,
              ),
            ),
          ),
        const SectionHeader('Why it was flagged'),
        ..._signals(context, a),
        const SectionHeader('Transactions'),
        for (final t in a.items) TransactionTile(txn: t),
        if (a.items.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Text('No transactions attached.', style: muted),
          ),
      ],
    );
  }

  List<Widget> _signals(BuildContext context, AlertDetail a) {
    // The same rule can fire on several transactions; show each reason once, strongest first.
    final seen = <String>{};
    final signals = <Signal>[];
    for (final t in a.items) {
      for (final s in t.signals) {
        if (seen.add('${s.code}|${s.reason}')) signals.add(s);
      }
    }
    signals.sort((x, y) => y.weight.compareTo(x.weight));
    if (signals.isEmpty) {
      return [
        const Padding(
          padding: EdgeInsets.symmetric(horizontal: 16),
          child: Text('No detailed reasons were recorded for this alert.'),
        ),
      ];
    }
    return [for (final s in signals) SignalTile(signal: s)];
  }
}

class SignalTile extends StatelessWidget {
  const SignalTile({super.key, required this.signal});

  final Signal signal;

  @override
  Widget build(BuildContext context) {
    final color = Brand.severity[signal.severity] ?? Brand.unknown;
    return ListTile(
      leading: Icon(Icons.flag_outlined, color: color),
      title: Text(signal.name.isEmpty ? signal.familyLabel : signal.name),
      subtitle: Text(
        [
          if (signal.reason.isNotEmpty) signal.reason,
          if (signal.familyLabel.isNotEmpty) signal.familyLabel,
        ].join('\n'),
      ),
      isThreeLine: signal.reason.isNotEmpty && signal.familyLabel.isNotEmpty,
    );
  }
}

class TransactionTile extends StatelessWidget {
  const TransactionTile({super.key, required this.txn});

  final Txn txn;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final detail = [
      if (txn.transactionType.isNotEmpty) txn.transactionType.replaceAll('_', ' '),
      if (txn.channel.isNotEmpty) txn.channel.replaceAll('_', ' '),
      if (txn.beneficiaryHint != null) 'to ${txn.beneficiaryHint}',
      if (txn.occurredAt != null) formatDateTime(txn.occurredAt!),
    ].join(' · ');
    return ListTile(
      leading: Icon(
        txn.direction == 'inbound' || txn.direction == 'credit'
            ? Icons.south_west
            : Icons.north_east,
        color: Brand.risk(txn.riskLevel),
      ),
      title: Text(
        formatCedis(txn.amount),
        style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w600),
      ),
      subtitle: Text(
        [if (txn.reference.isNotEmpty) txn.reference, if (detail.isNotEmpty) detail].join('\n'),
      ),
      isThreeLine: txn.reference.isNotEmpty && detail.isNotEmpty,
      trailing: txn.riskScore == null
          ? null
          : RiskBadge(level: txn.riskLevel, score: txn.riskScore),
    );
  }
}

/// Close an alert with a disposition. False positives and "unusual but legitimate" need a reason.
class CloseAlertScreen extends StatefulWidget {
  const CloseAlertScreen({super.key, required this.session, required this.alert});

  final Session session;
  final Alert alert;

  @override
  State<CloseAlertScreen> createState() => _CloseAlertScreenState();
}

class _CloseAlertScreenState extends State<CloseAlertScreen> {
  final _reason = TextEditingController();
  String? _disposition;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  bool get _needsReason => dispositionsNeedingReason.contains(_disposition);

  Future<void> _submit() async {
    if (_disposition == null) {
      setState(() => _error = 'Choose how to close this alert.');
      return;
    }
    final reason = _reason.text.trim();
    if (_needsReason && reason.length < 5) {
      setState(() => _error = 'Explain why this is not fraud (at least 5 characters).');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.session.api.patch('/alerts/${widget.alert.id}', {
        'status': 'closed',
        'disposition': _disposition,
        if (reason.isNotEmpty) 'disposition_reason': reason,
      });
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(title: Text('Close ${widget.alert.reference}')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text('What did you find?'),
          const SizedBox(height: 8),
          for (final e in dispositions.entries)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('disposition-${e.key}'),
                selected: _disposition == e.key,
                leading: Icon(
                  _disposition == e.key ? Icons.radio_button_checked : Icons.radio_button_off,
                ),
                title: Text(e.value),
                subtitle: Text(dispositionHelp[e.key]!),
                onTap: () => setState(() {
                  _disposition = e.key;
                  _error = null;
                }),
              ),
            ),
          const SizedBox(height: 8),
          TextField(
            key: const Key('disposition-reason'),
            controller: _reason,
            minLines: 2,
            maxLines: 5,
            maxLength: 2000,
            decoration: InputDecoration(
              labelText: _needsReason ? 'Reason (required)' : 'Reason (optional)',
              hintText: 'For example: customer confirmed the payment by phone.',
            ),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(
                _error!,
                key: const Key('close-error'),
                style: TextStyle(color: scheme.error),
              ),
            ),
          FilledButton(
            key: const Key('confirm-close'),
            onPressed: _busy ? null : _submit,
            child: Text(_busy ? 'Closing…' : 'Close alert'),
          ),
        ],
      ),
    );
  }
}
