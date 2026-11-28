import 'package:flutter/material.dart';

import '../api/models.dart';
import '../core/session.dart';
import '../core/ui.dart';
import 'alerts.dart';

Future<List<FraudCase>> _listCases(Session session, Map<String, dynamic> query) async {
  final r = await session.api.get('/cases', query: query) as List;
  return r.cast<Json>().map(FraudCase.new).toList();
}

/// Can this person approve and close an escalated case? They need cases:approve and must not
/// be the investigator it is assigned to.
bool canApprove(Session session, FraudCase c) =>
    session.can('cases:approve') && c.assigneeId != session.me?.id;

/// Can this person close the case at all? Closing needs cases:manage; an escalated case also
/// needs an approver who is not the assignee.
bool canCloseCase(Session session, FraudCase c) =>
    !c.closed && session.can('cases:manage') && (!c.approvalRequired || canApprove(session, c));

class CasesScreen extends StatefulWidget {
  const CasesScreen({super.key, required this.session});

  final Session session;

  @override
  State<CasesScreen> createState() => _CasesScreenState();
}

class _CasesScreenState extends State<CasesScreen> {
  bool _mine = true;
  final _loader = GlobalKey<LoaderState<List<FraudCase>>>();

  Future<List<FraudCase>> _load() =>
      _listCases(widget.session, {'status': 'open', if (_mine) 'mine': true});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Cases'),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(52),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
            child: Row(
              children: [
                ChoiceChip(
                  key: const Key('cases-mine'),
                  label: const Text('My cases'),
                  selected: _mine,
                  onSelected: (_) => _setMine(true),
                ),
                const SizedBox(width: 8),
                ChoiceChip(
                  key: const Key('cases-open'),
                  label: const Text('All open cases'),
                  selected: !_mine,
                  onSelected: (_) => _setMine(false),
                ),
              ],
            ),
          ),
        ),
      ),
      body: Loader<List<FraudCase>>(
        key: _loader,
        load: _load,
        builder: (context, cases, reload) => CaseList(
          session: widget.session,
          cases: cases,
          onReturn: reload,
          empty: EmptyView(
            icon: Icons.folder_off_outlined,
            title: _mine ? 'No open cases assigned to you' : 'No open cases',
            message: 'Pull down to check again.',
          ),
        ),
      ),
    );
  }

  void _setMine(bool mine) {
    if (mine == _mine) return;
    setState(() => _mine = mine);
    _loader.currentState?.reload();
  }
}

/// Escalated cases waiting for a senior investigator. Cases assigned to the current person are
/// left out: someone else has to approve their work.
class ApprovalsScreen extends StatelessWidget {
  const ApprovalsScreen({super.key, required this.session});

  final Session session;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Approvals')),
      body: Loader<List<FraudCase>>(
        load: () async {
          final cases = await _listCases(session, {'status': 'escalated'});
          return cases.where((c) => c.approvalRequired && canApprove(session, c)).toList();
        },
        builder: (context, cases, reload) => CaseList(
          session: session,
          cases: cases,
          onReturn: reload,
          empty: const EmptyView(
            icon: Icons.fact_check_outlined,
            title: 'Nothing waiting for your approval',
            message: "Escalated cases you didn't investigate yourself appear here.",
          ),
        ),
      ),
    );
  }
}

class CaseList extends StatelessWidget {
  const CaseList({
    super.key,
    required this.session,
    required this.cases,
    required this.onReturn,
    required this.empty,
  });

  final Session session;
  final List<FraudCase> cases;
  final Future<void> Function() onReturn;
  final Widget empty;

  @override
  Widget build(BuildContext context) {
    if (cases.isEmpty) return empty;
    return ListView.separated(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(12),
      itemCount: cases.length,
      separatorBuilder: (_, _) => const SizedBox(height: 8),
      itemBuilder: (context, i) => CaseCard(
        session: session,
        fraudCase: cases[i],
        onTap: () async {
          await Navigator.of(context).push(
            MaterialPageRoute(
              builder: (_) => CaseDetailScreen(session: session, caseId: cases[i].id),
            ),
          );
          await onReturn();
        },
      ),
    );
  }
}

class CaseCard extends StatelessWidget {
  const CaseCard({super.key, required this.session, required this.fraudCase, required this.onTap});

  final Session session;
  final FraudCase fraudCase;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = fraudCase;
    final theme = Theme.of(context);
    final muted = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    final mine = c.assigneeId != null && c.assigneeId == session.me?.id;
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        key: Key('case-${c.id}'),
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
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        Text(c.caseNumber, style: theme.textTheme.labelLarge),
                        Pill(
                          caseStatusLabels[c.status] ?? c.status,
                          color: c.status == 'escalated' ? Brand.elevated : null,
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(timeAgo(c.updatedAt), style: muted),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                c.title,
                style: theme.textTheme.titleSmall,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              const SizedBox(height: 2),
              Text(
                [
                  priorityLabels[c.priority] ?? c.priority,
                  if (c.typologyLabel != null) c.typologyLabel!,
                  mine ? 'Assigned to you' : (c.assignee ?? 'Unassigned'),
                ].join(' · '),
                style: muted,
              ),
              const SizedBox(height: 6),
              Text(
                '${formatCedis(c.valueAtRisk)} at risk',
                style: theme.textTheme.titleMedium?.copyWith(
                  fontFamily: 'Montserrat',
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class CaseDetailScreen extends StatefulWidget {
  const CaseDetailScreen({super.key, required this.session, required this.caseId});

  final Session session;
  final String caseId;

  @override
  State<CaseDetailScreen> createState() => _CaseDetailScreenState();
}

class _CaseDetailScreenState extends State<CaseDetailScreen> {
  final _loader = GlobalKey<LoaderState<CaseDetail>>();
  bool _busy = false;

  Session get session => widget.session;

  Future<CaseDetail> _load() async =>
      CaseDetail(await session.api.get('/cases/${widget.caseId}') as Json);

  Future<void> _post(String path, Map<String, dynamic> body, String done) async {
    setState(() => _busy = true);
    try {
      await session.api.post('/cases/${widget.caseId}/$path', body: body);
      if (mounted) showMessage(context, done);
      await _loader.currentState?.reload();
    } catch (e) {
      if (mounted) showMessage(context, errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _addNote() async {
    final text = await _askText(
      context,
      title: 'Add a note',
      label: 'Note',
      hint: 'What did you find or do?',
      minLength: 1,
      action: 'Add note',
    );
    if (text != null) await _post('notes', {'message': text, 'kind': 'note'}, 'Note added.');
  }

  Future<void> _escalate() async {
    final text = await _askText(
      context,
      title: 'Escalate for approval',
      label: 'Why does this need a senior investigator?',
      hint: 'For example: loss above GH₵ 50,000, or several linked accounts.',
      minLength: 5,
      action: 'Escalate',
    );
    if (text != null) {
      await _post('escalate', {'reason': text}, 'Escalated. Senior investigators were told.');
    }
  }

  Future<void> _close(CaseDetail c) async {
    final closed = await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => CloseCaseScreen(session: session, fraudCase: c),
      ),
    );
    if (closed == true) {
      if (mounted) showMessage(context, 'Case ${c.caseNumber} closed.');
      await _loader.currentState?.reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Case')),
      body: Loader<CaseDetail>(
        key: _loader,
        load: _load,
        builder: (context, c, reload) => _body(context, c),
      ),
    );
  }

  Widget _body(BuildContext context, CaseDetail c) {
    final theme = Theme.of(context);
    final muted = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    final meId = session.me?.id;
    final canManage = session.can('cases:manage') && !c.closed;
    final canClose = canCloseCase(session, c);
    final pad = const EdgeInsets.fromLTRB(16, 12, 16, 0);
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Wrap(
                spacing: 8,
                runSpacing: 6,
                children: [
                  Pill(c.caseNumber),
                  Pill(
                    caseStatusLabels[c.status] ?? c.status,
                    color: c.status == 'escalated' ? Brand.elevated : null,
                  ),
                  Pill(priorityLabels[c.priority] ?? c.priority),
                ],
              ),
              const SizedBox(height: 10),
              Text(c.title, style: theme.textTheme.titleLarge),
              const SizedBox(height: 4),
              Text(
                [
                  if (c.typologyLabel != null) c.typologyLabel!,
                  c.assigneeId == null
                      ? 'Unassigned'
                      : c.assigneeId == meId
                      ? 'Assigned to you'
                      : 'Assigned to ${c.assignee ?? 'someone'}',
                  'opened ${formatDate(c.createdAt)}',
                ].join(' · '),
                style: muted,
              ),
              if (c.summary.isNotEmpty) ...[const SizedBox(height: 8), Text(c.summary)],
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
          child: Column(
            children: [
              Row(
                children: [
                  Expanded(
                    child: StatTile(
                      key: const Key('value-at-risk'),
                      label: 'Value at risk',
                      value: formatCedis(c.valueAtRisk),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Row(
                children: [
                  Expanded(
                    child: StatTile(
                      key: const Key('confirmed-loss'),
                      label: 'Confirmed loss',
                      value: formatCedis(c.confirmedLoss),
                      color: c.confirmedLoss > 0 ? Brand.danger : null,
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: StatTile(
                      key: const Key('prevented-loss'),
                      label: 'Prevented loss',
                      value: formatCedis(c.preventedLoss),
                      color: c.preventedLoss > 0 ? Brand.safe : null,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        if (c.closed)
          Padding(
            padding: pad,
            child: Card(
              child: ListTile(
                leading: const Icon(Icons.lock_outline),
                title: Text('Closed as ${caseOutcomes[c.outcome] ?? c.outcome ?? '—'}'),
                subtitle: c.approvedBy == null ? null : Text('Approved by ${c.approvedBy}'),
              ),
            ),
          ),
        if (c.approvalRequired && !c.closed)
          Padding(
            padding: pad,
            child: Card(
              child: ListTile(
                leading: const Icon(Icons.fact_check_outlined, color: Brand.elevated),
                title: const Text('Needs approval to close'),
                subtitle: Text(
                  canApprove(session, c)
                      ? 'You can approve the outcome and close this case.'
                      : c.assigneeId == meId
                      ? 'A senior investigator other than you must approve the outcome.'
                      : 'Only a senior investigator can approve the outcome.',
                ),
              ),
            ),
          ),
        if (canManage || canClose)
          Padding(
            padding: pad,
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (canManage)
                  OutlinedButton.icon(
                    key: const Key('add-note'),
                    onPressed: _busy ? null : _addNote,
                    icon: const Icon(Icons.note_add_outlined),
                    label: const Text('Add note'),
                  ),
                if (canManage && !c.approvalRequired)
                  OutlinedButton.icon(
                    key: const Key('escalate'),
                    onPressed: _busy ? null : _escalate,
                    icon: const Icon(Icons.trending_up),
                    label: const Text('Escalate'),
                  ),
                if (canClose)
                  FilledButton.icon(
                    key: const Key('close-case'),
                    onPressed: _busy ? null : () => _close(c),
                    icon: const Icon(Icons.check_circle_outline),
                    label: Text(c.approvalRequired ? 'Approve and close' : 'Close case'),
                  ),
              ],
            ),
          ),
        if (c.alerts.isNotEmpty) ...[
          const SectionHeader('Alerts'),
          for (final a in c.alerts)
            ListTile(
              leading: RiskBadge(level: a.riskLevel, score: a.riskScore),
              title: Text(a.reference),
              subtitle: Text(a.typologyLabel ?? a.title),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.of(context).push(
                MaterialPageRoute(
                  builder: (_) => AlertDetailScreen(session: session, alertId: a.id),
                ),
              ),
            ),
        ],
        const SectionHeader('Transactions'),
        for (final t in c.transactions) TransactionTile(txn: t),
        if (c.transactions.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Text('No transactions attached.', style: muted),
          ),
        const SectionHeader('Timeline'),
        for (final e in c.timeline.reversed) _TimelineTile(event: e),
        if (c.timeline.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Text('Nothing recorded yet.', style: muted),
          ),
      ],
    );
  }
}

class _TimelineTile extends StatelessWidget {
  const _TimelineTile({required this.event});

  final CaseEvent event;

  @override
  Widget build(BuildContext context) {
    final icon = switch (event.kind) {
      'created' => Icons.flag_outlined,
      'note' => Icons.sticky_note_2_outlined,
      'communication' => Icons.forum_outlined,
      'escalated' => Icons.trending_up,
      'assigned' => Icons.person_outline,
      'evidence' => Icons.attach_file,
      _ => Icons.history,
    };
    return ListTile(
      leading: Icon(icon),
      title: Text(event.message),
      subtitle: Text(
        [if (event.actor != null) event.actor!, formatDateTime(event.createdAt)].join(' · '),
      ),
    );
  }
}

Future<String?> _askText(
  BuildContext context, {
  required String title,
  required String label,
  required String hint,
  required int minLength,
  required String action,
}) {
  return showDialog<String>(
    context: context,
    builder: (context) =>
        _TextDialog(title: title, label: label, hint: hint, minLength: minLength, action: action),
  );
}

class _TextDialog extends StatefulWidget {
  const _TextDialog({
    required this.title,
    required this.label,
    required this.hint,
    required this.minLength,
    required this.action,
  });

  final String title;
  final String label;
  final String hint;
  final int minLength;
  final String action;

  @override
  State<_TextDialog> createState() => _TextDialogState();
}

class _TextDialogState extends State<_TextDialog> {
  final _text = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _submit() {
    final value = _text.text.trim();
    if (value.length < widget.minLength) {
      setState(
        () => _error = widget.minLength <= 1
            ? 'Write something first.'
            : 'Write at least ${widget.minLength} characters.',
      );
      return;
    }
    Navigator.pop(context, value);
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: Text(widget.title),
    content: TextField(
      key: const Key('dialog-text'),
      controller: _text,
      autofocus: true,
      minLines: 3,
      maxLines: 6,
      decoration: InputDecoration(
        labelText: widget.label,
        hintText: widget.hint,
        errorText: _error,
        alignLabelWithHint: true,
      ),
    ),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
      FilledButton(key: const Key('dialog-submit'), onPressed: _submit, child: Text(widget.action)),
    ],
  );
}

/// Close a case with an outcome, a summary and the losses. For an escalated case this is the
/// senior investigator's approval.
class CloseCaseScreen extends StatefulWidget {
  const CloseCaseScreen({super.key, required this.session, required this.fraudCase});

  final Session session;
  final FraudCase fraudCase;

  @override
  State<CloseCaseScreen> createState() => _CloseCaseScreenState();
}

class _CloseCaseScreenState extends State<CloseCaseScreen> {
  final _summary = TextEditingController();
  final _confirmed = TextEditingController();
  final _prevented = TextEditingController();
  String? _outcome;
  bool _watchlist = true;
  String? _error;
  bool _busy = false;

  @override
  void dispose() {
    _summary.dispose();
    _confirmed.dispose();
    _prevented.dispose();
    super.dispose();
  }

  /// Blank means zero. Commas and a "GH₵" prefix are tolerated.
  double? _amount(TextEditingController c) {
    final text = c.text.replaceAll(RegExp(r'[^0-9.]'), '');
    if (text.isEmpty) return 0;
    final v = double.tryParse(text);
    return v == null || v < 0 ? null : v;
  }

  Future<void> _submit() async {
    final summary = _summary.text.trim();
    final confirmed = _amount(_confirmed);
    final prevented = _amount(_prevented);
    String? problem;
    if (_outcome == null) {
      problem = 'Choose an outcome.';
    } else if (summary.length < 10) {
      problem = 'Write a summary of at least 10 characters.';
    } else if (confirmed == null || prevented == null) {
      problem = 'Enter losses as amounts in cedis, for example 2500.00.';
    }
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.session.api.post(
        '/cases/${widget.fraudCase.id}/close',
        body: {
          'outcome': _outcome,
          'summary': summary,
          'confirmed_loss': confirmed,
          'prevented_loss': prevented,
          'add_to_watchlist': _outcome == 'confirmed_fraud' && _watchlist,
        },
      );
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => _error = errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.fraudCase;
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        title: Text(c.approvalRequired ? 'Approve ${c.caseNumber}' : 'Close ${c.caseNumber}'),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text('Value at risk: ${formatCedis(c.valueAtRisk)}'),
          const SizedBox(height: 12),
          const Text('Outcome'),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final e in caseOutcomes.entries)
                ChoiceChip(
                  key: Key('outcome-${e.key}'),
                  label: Text(e.value),
                  selected: _outcome == e.key,
                  onSelected: (_) => setState(() => _outcome = e.key),
                ),
            ],
          ),
          const SizedBox(height: 16),
          TextField(
            key: const Key('case-summary'),
            controller: _summary,
            minLines: 3,
            maxLines: 8,
            decoration: const InputDecoration(
              labelText: 'Summary',
              hintText: 'What happened, what was done and why this outcome.',
              alignLabelWithHint: true,
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('confirmed-loss-input'),
            controller: _confirmed,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(
              labelText: 'Confirmed loss (GH₵)',
              helperText: 'Money actually lost. Leave blank for none.',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('prevented-loss-input'),
            controller: _prevented,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(
              labelText: 'Prevented loss (GH₵)',
              helperText: 'Money stopped or recovered before it was lost.',
            ),
          ),
          if (_outcome == 'confirmed_fraud')
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Add receiving accounts to the watchlist'),
              subtitle: const Text('Future payments to them are scored as higher risk.'),
              value: _watchlist,
              onChanged: (v) => setState(() => _watchlist = v),
            ),
          const SizedBox(height: 12),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(
                _error!,
                key: const Key('close-case-error'),
                style: TextStyle(color: scheme.error),
              ),
            ),
          FilledButton(
            key: const Key('confirm-close-case'),
            onPressed: _busy ? null : _submit,
            child: Text(
              _busy
                  ? 'Saving…'
                  : c.approvalRequired
                  ? 'Approve and close'
                  : 'Close case',
            ),
          ),
        ],
      ),
    );
  }
}
