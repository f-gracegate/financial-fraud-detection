/// Typed views over the API's JSON. Only the fields the app uses are mapped.
///
/// Amounts are Ghana cedis as plain numbers (not pesewas). Customer and account references are
/// only ever hints such as "…3456"; the API never sends full account numbers.
library;

typedef Json = Map<String, dynamic>;

DateTime? _date(Object? v) => v == null ? null : DateTime.tryParse(v as String)?.toLocal();

List<Json> _list(Object? v) => (v as List? ?? const []).cast<Json>();

double _money(Object? v) => (v as num? ?? 0).toDouble();

String? _hint(Object? v) => v is Map ? v['ref_hint'] as String? : null;

class Membership {
  Membership(Json j)
    : organisationId = j['organisation_id'] as String,
      organisationName = j['organisation_name'] as String,
      role = j['role'] as String? ?? '',
      roleLabel = j['role_label'] as String,
      permissions = (j['permissions'] as List).cast<String>().toSet(),
      requireMfa = j['require_mfa'] as bool? ?? false;

  final String organisationId;
  final String organisationName;
  final String role;
  final String roleLabel;
  final Set<String> permissions;
  final bool requireMfa;
}

class Me {
  Me(Json j)
    : id = j['user']['id'] as String,
      email = j['user']['email'] as String,
      fullName = j['user']['full_name'] as String,
      mustChangePassword = j['user']['must_change_password'] as bool,
      mfaEnabled = j['user']['mfa_enabled'] as bool,
      memberships = _list(j['memberships']).map(Membership.new).toList();

  final String id;
  final String email;
  final String fullName;
  final bool mustChangePassword;
  final bool mfaEnabled;
  final List<Membership> memberships;

  String get firstName => fullName.trim().split(' ').first;
}

/// One reason the risk engine flagged a transaction.
class Signal {
  Signal(Json j)
    : code = j['code'] as String? ?? '',
      name = j['name'] as String? ?? '',
      familyLabel = j['family_label'] as String? ?? '',
      severity = j['severity'] as String? ?? 'info',
      weight = (j['weight'] as num? ?? 0).toInt(),
      reason = j['reason'] as String? ?? '';

  final String code;
  final String name;
  final String familyLabel;
  final String severity;
  final int weight;
  final String reason;
}

class Txn {
  Txn(Json j)
    : id = j['id'] as String,
      reference = j['transaction_ref'] as String? ?? '',
      occurredAt = _date(j['occurred_at']),
      accountHint = _hint(j['account']),
      beneficiaryHint = _hint(j['beneficiary']),
      direction = j['direction'] as String? ?? '',
      amount = _money(j['amount']),
      channel = j['channel'] as String? ?? '',
      transactionType = j['transaction_type'] as String? ?? '',
      riskScore = (j['risk_score'] as num?)?.toInt(),
      riskLevel = j['risk_level'] as String?,
      outcome = j['outcome'] as String?,
      confidence = j['confidence'] as String?,
      signals = _list(j['signals']).map(Signal.new).toList();

  final String id;
  final String reference;
  final DateTime? occurredAt;
  final String? accountHint;
  final String? beneficiaryHint;
  final String direction;
  final double amount;
  final String channel;
  final String transactionType;
  final int? riskScore;
  final String? riskLevel;
  final String? outcome;
  final String? confidence;
  final List<Signal> signals;
}

class Alert {
  Alert(Json j)
    : id = j['id'] as String,
      reference = j['reference'] as String? ?? '',
      title = j['title'] as String? ?? '',
      status = j['status'] as String,
      riskLevel = j['risk_level'] as String? ?? 'low',
      riskScore = (j['risk_score'] as num? ?? 0).toInt(),
      typology = j['typology'] as String?,
      typologyLabel = j['typology_label'] as String?,
      amountAtRisk = _money(j['amount_at_risk']),
      transactionCount = (j['transactions'] as num? ?? 0).toInt(),
      accountHint = _hint(j['account']),
      assigneeId = j['assignee_id'] as String?,
      assignee = j['assignee'] as String?,
      disposition = j['disposition'] as String?,
      dispositionReason = j['disposition_reason'] as String?,
      caseId = j['case_id'] as String?,
      createdAt = _date(j['created_at']) ?? DateTime.now();

  final String id;
  final String reference;
  final String title;
  final String status;
  final String riskLevel;
  final int riskScore;
  final String? typology;
  final String? typologyLabel;
  final double amountAtRisk;
  final int transactionCount;
  final String? accountHint;
  final String? assigneeId;
  final String? assignee;
  final String? disposition;
  final String? dispositionReason;
  final String? caseId;
  final DateTime createdAt;

  bool get closed => status == 'closed';
}

class AlertDetail extends Alert {
  AlertDetail(super.j) : items = _list(j['items']).map(Txn.new).toList();

  final List<Txn> items;
}

class FraudCase {
  FraudCase(Json j)
    : id = j['id'] as String,
      caseNumber = j['case_number'] as String? ?? '',
      title = j['title'] as String? ?? '',
      summary = j['summary'] as String? ?? '',
      status = j['status'] as String,
      priority = j['priority'] as String? ?? 'medium',
      typologyLabel = j['typology_label'] as String?,
      assigneeId = j['assignee_id'] as String?,
      assignee = j['assignee'] as String?,
      valueAtRisk = _money(j['value_at_risk']),
      confirmedLoss = _money(j['confirmed_loss']),
      preventedLoss = _money(j['prevented_loss']),
      outcome = j['outcome'] as String?,
      approvalRequired = j['approval_required'] as bool? ?? false,
      approvedBy = j['approved_by'] as String?,
      createdAt = _date(j['created_at']) ?? DateTime.now(),
      updatedAt = _date(j['updated_at']) ?? _date(j['created_at']) ?? DateTime.now();

  final String id;
  final String caseNumber;
  final String title;
  final String summary;
  final String status;
  final String priority;
  final String? typologyLabel;
  final String? assigneeId;
  final String? assignee;
  final double valueAtRisk;
  final double confirmedLoss;
  final double preventedLoss;
  final String? outcome;
  final bool approvalRequired;
  final String? approvedBy;
  final DateTime createdAt;
  final DateTime updatedAt;

  bool get closed => status == 'closed';
}

class CaseEvent {
  CaseEvent(Json j)
    : kind = j['kind'] as String? ?? 'note',
      message = j['message'] as String? ?? '',
      actor = j['actor'] as String?,
      createdAt = _date(j['created_at']) ?? DateTime.now();

  final String kind;
  final String message;
  final String? actor;
  final DateTime createdAt;
}

class CaseDetail extends FraudCase {
  CaseDetail(super.j)
    : transactions = _list(j['transactions']).map(Txn.new).toList(),
      alerts = _list(j['alerts']).map(Alert.new).toList(),
      timeline = _list(j['timeline']).map(CaseEvent.new).toList();

  final List<Txn> transactions;
  final List<Alert> alerts;
  final List<CaseEvent> timeline;
}

class AppNotification {
  AppNotification(Json j)
    : title = j['title'] as String,
      body = j['body'] as String? ?? '',
      link = j['link'] as String?,
      severity = j['severity'] as String? ?? 'info',
      read = j['read'] as bool? ?? false,
      organisationId = j['organisation_id'] as String?,
      createdAt = _date(j['created_at'])!;

  final String title;
  final String body;
  final String? link;
  final String severity;
  final bool read;
  final String? organisationId;
  final DateTime createdAt;
}
