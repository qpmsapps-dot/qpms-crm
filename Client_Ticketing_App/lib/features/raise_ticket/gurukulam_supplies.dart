part of 'gurukulam_requester_screen.dart';

class _RequesterHeader extends StatelessWidget {
  const _RequesterHeader({required this.title, required this.school});
  final String title;
  final String? school;

  @override
  Widget build(BuildContext context) => Row(
    spacing: 10,
    children: [
      const DecoratedBox(
        decoration: BoxDecoration(
          color: _blue,
          borderRadius: BorderRadius.all(Radius.circular(10)),
        ),
        child: SizedBox.square(
          dimension: 32,
          child: Icon(Icons.verified_user, size: 18, color: Colors.white),
        ),
      ),
      Expanded(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              title,
              style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
            ),
            if (school != null)
              Text(
                school!,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 12, color: _muted),
              ),
          ],
        ),
      ),
    ],
  );
}

class _RequesterFooter extends StatelessWidget {
  const _RequesterFooter({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: const BoxDecoration(
      color: _surface,
      border: Border(top: BorderSide(color: Colors.white)),
    ),
    child: SafeArea(
      top: false,
      child: Padding(padding: const EdgeInsets.all(12), child: child),
    ),
  );
}

class _RequesterTicketsBar extends StatelessWidget {
  const _RequesterTicketsBar();

  @override
  Widget build(BuildContext context) => const _RequesterFooter(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      spacing: 2,
      children: [
        Icon(Icons.confirmation_number, size: 22, color: _blue),
        Text(
          'Tickets',
          style: TextStyle(
            color: _blue,
            fontWeight: FontWeight.w600,
            fontSize: 12,
          ),
        ),
      ],
    ),
  );
}

String _formatSupplyMonth(String value, BuildContext context) =>
    MaterialLocalizations.of(context).formatMonthYear(DateTime.parse(value));

class _SuppliesTile extends StatelessWidget {
  const _SuppliesTile({required this.review, required this.onReview});
  final Map<String, dynamic> review;
  final VoidCallback? onReview;

  @override
  Widget build(BuildContext context) => _Panel(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 12,
      children: [
        Row(
          spacing: 8,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 4,
                children: [
                  const Text(
                    'MONTHLY CLEANING SUPPLIES',
                    style: TextStyle(
                      color: _blue,
                      fontWeight: FontWeight.w700,
                      fontSize: 12,
                    ),
                  ),
                  Text(
                    _formatSupplyMonth(review['month'] as String, context),
                    style: const TextStyle(
                      fontWeight: FontWeight.w600,
                      fontSize: 16,
                    ),
                  ),
                ],
              ),
            ),
            _SupplyBadge(
              status: review['status'] == 'not_received'
                  ? 'Not Received'
                  : 'Pending',
            ),
          ],
        ),
        if (review['reference'] != null)
          Text(
            '${review['reference']}',
            style: const TextStyle(color: _blue, fontFamily: 'monospace'),
          ),
        FilledButton.icon(
          onPressed: onReview,
          icon: const Icon(Icons.inventory_2_outlined, size: 18),
          label: const Text('Review Supplies'),
        ),
      ],
    ),
  );
}

class _SuppliesScreen extends StatefulWidget {
  const _SuppliesScreen({
    required this.school,
    required this.month,
    required this.submit,
  });
  final String school;
  final String month;
  final Future<Map<String, dynamic>> Function(String status) submit;

  @override
  State<_SuppliesScreen> createState() => _SuppliesScreenState();
}

class _SuppliesScreenState extends State<_SuppliesScreen> {
  String? _choice;
  bool _busy = false;
  String? _error;
  Map<String, dynamic>? _result;

  Future<void> _submit() async {
    if (_busy || _choice == null) return;
    setState(() {
      _error = null;
      _busy = true;
    });
    try {
      final result = await widget.submit(_choice!);
      if (mounted) setState(() => _result = result);
    } on FormatException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } catch (_) {
      if (mounted) {
        setState(
          () => _error = 'Could not submit the supplies review. Try again.',
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final month = _formatSupplyMonth(widget.month, context);
    final result = _result;
    final received = result?['status'] == 'received';
    return PopScope(
      canPop: !_busy,
      child: Scaffold(
        appBar: AppBar(
          title: result == null
              ? const Text('Review Supplies')
              : _RequesterHeader(
                  title: 'QPMS Ticketing System',
                  school: widget.school,
                ),
          automaticallyImplyLeading: result == null,
        ),
        bottomNavigationBar: const _RequesterTicketsBar(),
        body: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (result == null) ...[
              _Panel(
                child: Column(
                  children: [
                    const Text(
                      'MONTHLY CLEANING SUPPLIES',
                      style: TextStyle(
                        color: _blue,
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const Align(
                      alignment: Alignment.centerRight,
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.lock_outline, size: 14),
                          SizedBox(width: 4),
                          Text('Read-only'),
                        ],
                      ),
                    ),
                    _SupplyFact(label: 'School', value: Text(widget.school)),
                    _SupplyFact(label: 'Month', value: Text(month)),
                  ],
                ),
              ),
              const Padding(
                padding: EdgeInsets.only(bottom: 14),
                child: Text(
                  'Did you receive this month’s cleaning supplies?',
                  style: TextStyle(fontSize: 23, fontWeight: FontWeight.w700),
                ),
              ),
              _option('received', 'Received'),
              const SizedBox(height: 12),
              _option('not_received', 'Not Received'),
              const SizedBox(height: 16),
              if (_busy) const LinearProgressIndicator(),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(
                    _error!,
                    style: const TextStyle(color: Color(0xffba1a1a)),
                  ),
                ),
              FilledButton(
                onPressed: _busy || _choice == null ? null : _submit,
                child: const Text('Submit'),
              ),
            ] else ...[
              _Panel(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  spacing: 12,
                  children: [
                    Icon(
                      received ? Icons.check_circle : Icons.report_problem,
                      size: 40,
                      color: received ? const Color(0xff15803d) : _blue,
                    ),
                    Text(
                      received
                          ? 'Supplies marked as received.'
                          : 'Supplies ticket raised',
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 24,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      received
                          ? 'No new ticket was created. $month cleaning supplies are confirmed for ${widget.school}.'
                          : 'One Cleaning Supplies ticket covers $month and goes to the assigned Field Officer.',
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: _muted),
                    ),
                    if (!received && result['ticket'] != null)
                      _SupplyFact(
                        label: 'Ticket Reference',
                        value: Text(
                          '${result['ticket']['reference']}',
                          style: const TextStyle(
                            fontFamily: 'monospace',
                            color: _blue,
                            fontSize: 18,
                          ),
                        ),
                      ),
                    _SupplyFact(label: 'School', value: Text(widget.school)),
                    _SupplyFact(label: 'Month', value: Text(month)),
                    _SupplyFact(
                      label: received ? 'Status' : 'Delivery Status',
                      value: _SupplyBadge(
                        status: received ? 'Received' : 'Not Received',
                      ),
                    ),
                  ],
                ),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(context),
                child: const Text('Back to Open Tickets'),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _option(String value, String label) {
    final selected = _choice == value;
    return Semantics(
      checked: selected,
      inMutuallyExclusiveGroup: true,
      child: OutlinedButton(
        style: OutlinedButton.styleFrom(
          backgroundColor: selected ? const Color(0xffdbe4ff) : _surface,
          minimumSize: const Size(0, 54),
          side: BorderSide(color: selected ? _blue : Colors.white),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(12),
          ),
        ),
        onPressed: _busy ? null : () => setState(() => _choice = value),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label),
            Icon(
              selected ? Icons.radio_button_checked : Icons.radio_button_off,
              size: 20,
            ),
          ],
        ),
      ),
    );
  }
}

class _SupplyFact extends StatelessWidget {
  const _SupplyFact({required this.label, required this.value});
  final String label;
  final Widget value;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 6),
    child: Row(
      spacing: 12,
      children: [
        Text(label, style: const TextStyle(color: _muted, fontSize: 12)),
        Expanded(
          child: Align(alignment: Alignment.centerRight, child: value),
        ),
      ],
    ),
  );
}

class _SupplyBadge extends StatelessWidget {
  const _SupplyBadge({required this.status});
  final String status;

  @override
  Widget build(BuildContext context) {
    final color = switch (status) {
      'Received' => const Color(0xffdbe4ff),
      'Not Received' => const Color(0xffffdad6),
      _ => const Color(0xffdce4ef),
    };
    return DecoratedBox(
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(24),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Text(
          status,
          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
        ),
      ),
    );
  }
}
