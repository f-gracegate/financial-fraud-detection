import 'package:flutter/material.dart';

import '../api/api_client.dart';
import 'config.dart';

/// Brand and design tokens shared with the web app.
class Brand {
  Brand._();

  static const primary = Color(0xFF2563EB);
  static const navy = Color(0xFF111827);
  static const gracegate = Color(0xFF9333EA);
  static const safe = Color(0xFF15803D);
  static const caution = Color(0xFFD97706);
  static const danger = Color(0xFFDC2626);
  static const elevated = Color(0xFFEA580C);
  static const unknown = Color(0xFF64748B);

  /// Risk levels from the scoring engine: critical ≥ 80, high ≥ 60, medium ≥ 40, guarded ≥ 20.
  static Color risk(String? level) => switch (level) {
    'critical' => danger,
    'high' => elevated,
    'medium' => caution,
    'guarded' => primary,
    'low' => safe,
    _ => unknown,
  };

  static const severity = {
    'critical': Color(0xFFDC2626),
    'high': Color(0xFFEA580C),
    'medium': Color(0xFFD97706),
    'low': Color(0xFF2563EB),
    'info': Color(0xFF64748B),
  };
}

const riskLabels = {
  'critical': 'Critical',
  'high': 'High',
  'medium': 'Medium',
  'guarded': 'Guarded',
  'low': 'Low',
};

const alertStatusLabels = {
  'new': 'New',
  'assigned': 'Assigned',
  'investigating': 'Investigating',
  'escalated': 'Escalated',
  'closed': 'Closed',
};

const caseStatusLabels = {
  'open': 'Open',
  'investigating': 'Investigating',
  'escalated': 'Waiting for approval',
  'closed': 'Closed',
};

const priorityLabels = {
  'critical': 'Critical priority',
  'high': 'High priority',
  'medium': 'Medium priority',
  'low': 'Low priority',
};

/// Ways to close an alert, with a plain explanation for each.
const dispositions = {
  'confirmed_fraud': 'Confirmed fraud',
  'false_positive': 'False positive',
  'legitimate_unusual': 'Unusual but legitimate',
  'duplicate': 'Duplicate',
  'insufficient_evidence': 'Not enough evidence',
};

const dispositionHelp = {
  'confirmed_fraud':
      'The customer or institution was defrauded. The receiving account is added to the watchlist.',
  'false_positive': 'Nothing suspicious happened; the rules flagged normal activity.',
  'legitimate_unusual': 'Out of character for the customer, but they confirmed it was them.',
  'duplicate': 'Another alert already covers these transactions.',
  'insufficient_evidence': "We can't tell either way from what we have.",
};

/// Closing an alert as one of these needs a written reason (at least 5 characters).
const dispositionsNeedingReason = {'false_positive', 'legitimate_unusual'};

const caseOutcomes = {
  'confirmed_fraud': 'Confirmed fraud',
  'false_positive': 'False positive',
  'legitimate': 'Legitimate',
  'inconclusive': 'Inconclusive',
};

/// "GH₵ 12,500.00". Amounts from the API are cedis, not pesewas.
String formatCedis(num amount) {
  final negative = amount < 0;
  final fixed = amount.abs().toStringAsFixed(2);
  final dot = fixed.indexOf('.');
  final whole = fixed.substring(0, dot);
  final buffer = StringBuffer();
  for (var i = 0; i < whole.length; i++) {
    if (i > 0 && (whole.length - i) % 3 == 0) buffer.write(',');
    buffer.write(whole[i]);
  }
  return '${negative ? '-' : ''}GH₵ $buffer${fixed.substring(dot)}';
}

/// A coloured risk pill: "Critical · 92".
class RiskBadge extends StatelessWidget {
  const RiskBadge({super.key, required this.level, required this.score});

  final String? level;
  final int? score;

  @override
  Widget build(BuildContext context) {
    final color = Brand.risk(level);
    final label = riskLabels[level] ?? 'Unscored';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: color.withValues(alpha: 0.5)),
      ),
      child: Text(
        score == null ? label : '$label · $score',
        style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 12),
      ),
    );
  }
}

/// A neutral label pill, for statuses and priorities.
class Pill extends StatelessWidget {
  const Pill(this.text, {super.key, this.color});

  final String text;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final c = color ?? scheme.onSurfaceVariant;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color == null ? scheme.surfaceContainerHighest : c.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        text,
        style: TextStyle(color: c, fontWeight: FontWeight.w500, fontSize: 12),
      ),
    );
  }
}

/// A small headline number with a label, for amounts on detail screens.
class StatTile extends StatelessWidget {
  const StatTile({super.key, required this.label, required this.value, this.color});

  final String label;
  final String value;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              label,
              style: theme.textTheme.labelMedium?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 4),
            Text(
              value,
              style: theme.textTheme.titleMedium?.copyWith(
                fontFamily: 'Montserrat',
                fontWeight: FontWeight.w700,
                color: color,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class SectionHeader extends StatelessWidget {
  const SectionHeader(this.text, {super.key});

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 20, 16, 8),
    child: Text(text, style: Theme.of(context).textTheme.titleSmall),
  );
}

ThemeData buildTheme(Brightness brightness) {
  // Keep the exact brand blue for buttons and accents, as on the web dashboard.
  final scheme = ColorScheme.fromSeed(
    seedColor: Brand.primary,
    brightness: brightness,
  ).copyWith(primary: brightness == Brightness.light ? Brand.primary : null);
  // House fonts: Poppins for text, Montserrat for headings and big numbers.
  final text = ThemeData(brightness: brightness, fontFamily: 'Poppins').textTheme;
  TextStyle? heading(TextStyle? s) => s?.copyWith(fontFamily: 'Montserrat');
  return ThemeData(
    colorScheme: scheme,
    useMaterial3: true,
    fontFamily: 'Poppins',
    textTheme: text.copyWith(
      displayLarge: heading(text.displayLarge),
      displayMedium: heading(text.displayMedium),
      displaySmall: heading(text.displaySmall),
      headlineLarge: heading(text.headlineLarge),
      headlineMedium: heading(text.headlineMedium),
      headlineSmall: heading(text.headlineSmall),
      titleLarge: heading(text.titleLarge),
    ),
    scaffoldBackgroundColor: brightness == Brightness.light ? const Color(0xFFF8FAFC) : null,
    appBarTheme: const AppBarTheme(centerTitle: false),
    cardTheme: CardThemeData(
      elevation: 0,
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: scheme.outlineVariant),
      ),
    ),
    inputDecorationTheme: const InputDecorationTheme(border: OutlineInputBorder()),
  );
}

class EmptyView extends StatelessWidget {
  const EmptyView({super.key, required this.icon, required this.title, this.message});

  final IconData icon;
  final String title;
  final String? message;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListView(
      // Scrollable so pull-to-refresh still works on an empty list.
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(32),
      children: [
        const SizedBox(height: 48),
        Icon(icon, size: 40, color: theme.colorScheme.outline),
        const SizedBox(height: 12),
        Text(title, textAlign: TextAlign.center, style: theme.textTheme.titleMedium),
        if (message != null) ...[
          const SizedBox(height: 6),
          Text(
            message!,
            textAlign: TextAlign.center,
            style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
        ],
      ],
    );
  }
}

class ErrorView extends StatelessWidget {
  const ErrorView({super.key, required this.error, required this.onRetry});

  final Object error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.cloud_off_outlined, size: 40, color: Theme.of(context).colorScheme.outline),
            const SizedBox(height: 12),
            Text(errorText(error), textAlign: TextAlign.center),
            const SizedBox(height: 16),
            FilledButton.tonal(onPressed: onRetry, child: const Text('Try again')),
          ],
        ),
      ),
    );
  }
}

String errorText(Object error) =>
    error is ApiException ? error.message : 'Something went wrong. Try again.';

void showMessage(BuildContext context, String message, {bool error = false}) {
  final messenger = ScaffoldMessenger.of(context);
  messenger.hideCurrentSnackBar();
  messenger.showSnackBar(
    SnackBar(
      content: Text(message),
      backgroundColor: error ? Theme.of(context).colorScheme.error : null,
      behavior: SnackBarBehavior.floating,
    ),
  );
}

class PoweredBy extends StatelessWidget {
  const PoweredBy({super.key});

  @override
  Widget build(BuildContext context) => Text.rich(
    TextSpan(
      text: 'Powered by ',
      children: [
        TextSpan(
          text: AppConfig.companyName,
          style: const TextStyle(color: Brand.gracegate, fontWeight: FontWeight.w600),
        ),
      ],
    ),
    textAlign: TextAlign.center,
    style: Theme.of(context).textTheme.bodySmall,
  );
}

/// "5 min ago", "Yesterday", "3 Dec".
String timeAgo(DateTime t) {
  final d = DateTime.now().difference(t);
  if (d.inMinutes < 1) return 'Just now';
  if (d.inMinutes < 60) return '${d.inMinutes} min ago';
  if (d.inHours < 24) return '${d.inHours} h ago';
  if (d.inDays == 1) return 'Yesterday';
  if (d.inDays < 7) return '${d.inDays} days ago';
  return formatDate(t);
}

const _months = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', //
];

String formatDate(DateTime t) =>
    '${t.day} ${_months[t.month - 1]}${t.year == DateTime.now().year ? '' : ' ${t.year}'}';

String formatDateTime(DateTime t) =>
    '${formatDate(t)}, ${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';

/// Loads data for a screen and rebuilds on refresh. Keeps screens free of boilerplate.
class Loader<T> extends StatefulWidget {
  const Loader({super.key, required this.load, required this.builder});

  final Future<T> Function() load;
  final Widget Function(BuildContext context, T data, Future<void> Function() reload) builder;

  @override
  State<Loader<T>> createState() => LoaderState<T>();
}

class LoaderState<T> extends State<Loader<T>> {
  late Future<T> _future = widget.load();

  Future<void> reload() async {
    final next = widget.load();
    setState(() {
      _future = next;
    });
    try {
      await next;
    } catch (_) {
      // Shown by the builder.
    }
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<T>(
      future: _future,
      builder: (context, snap) {
        if (snap.hasError) return ErrorView(error: snap.error!, onRetry: reload);
        if (!snap.hasData) return const Center(child: CircularProgressIndicator());
        return RefreshIndicator(
          onRefresh: reload,
          child: widget.builder(context, snap.data as T, reload),
        );
      },
    );
  }
}
