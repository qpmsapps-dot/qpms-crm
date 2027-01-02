import 'package:flutter/material.dart';

abstract final class PrincipalBrand {
  static const paper = Color(0xfff8faf7);
  static const green = Color(0xff135b3c);
  static const ink = Color(0xff173f30);
  static const muted = Color(0xff65776e);
  static const line = Color(0xffd5e0d9);
  static const assets = 'assets/branding/';
}

/// Shared presentation only. No profile, session, or backend dependency.
class PrincipalPage extends StatelessWidget {
  const PrincipalPage({super.key, required this.content});
  final Widget content;

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: LayoutBuilder(
            builder: (context, constraints) => SingleChildScrollView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: const EdgeInsets.fromLTRB(22, 18, 22, 12),
              child: Center(
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: 440,
                    minHeight: (constraints.maxHeight - 30).clamp(0.0, double.infinity).toDouble(),
                  ),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const PrincipalHeader(),
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 20),
                        child: content,
                      ),
                      const PrincipalFooter(),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
}

class PrincipalHeader extends StatelessWidget {
  const PrincipalHeader({super.key});

  @override
  Widget build(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Image.asset('${PrincipalBrand.assets}ap_emblem_review.png',
              height: 78, fit: BoxFit.contain, semanticLabel: 'Andhra Pradesh state emblem'),
          const SizedBox(height: 9),
          const Text('GOVERNMENT OF ANDHRA PRADESH',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800,
                  color: PrincipalBrand.ink, letterSpacing: .3)),
          const SizedBox(height: 5),
          const Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            _FlagBar(Color(0xfff18e2d)), _FlagBar(Colors.white), _FlagBar(Color(0xff15884d)),
          ]),
          const SizedBox(height: 13),
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: const [
            Expanded(child: _Portrait(
              file: 'social_welfare_minister.png',
              name: 'Dr. Dola Sree Bala\nVeeranjaneya Swamy',
              role: 'Hon’ble Minister for Social Welfare',
            )),
            SizedBox(width: 12),
            Expanded(child: _Portrait(
              file: 'chief_minister_review.png',
              name: 'Shri N. Chandrababu Naidu',
              role: 'Hon’ble Chief Minister',
            )),
          ]),
          const SizedBox(height: 8),
          const Divider(color: PrincipalBrand.line, height: 1),
          const SizedBox(height: 12),
          IntrinsicHeight(
            child: Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
              Expanded(
                flex: 10,
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Image.asset('${PrincipalBrand.assets}swachh_bharat_review.png',
                      height: 50, fit: BoxFit.contain, semanticLabel: 'Swachh Bharat logo'),
                  const SizedBox(height: 3),
                  const Text('Clean schools.\nHealthy futures.',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontWeight: FontWeight.w700, fontSize: 12,
                          color: PrincipalBrand.green, height: 1.18)),
                ]),
              ),
              const VerticalDivider(color: PrincipalBrand.line, width: 18, thickness: 1),
              const Expanded(
                flex: 12,
                child: Column(crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisAlignment: MainAxisAlignment.center, children: [
                  Text('PRINCIPAL PORTAL', style: TextStyle(color: PrincipalBrand.muted,
                      fontWeight: FontWeight.w700, fontSize: 10, letterSpacing: .15)),
                  SizedBox(height: 4),
                  Text('Dr. B. R. Ambedkar\nGurukulam', style: TextStyle(
                      fontFamily: 'serif', fontSize: 17, height: 1.13,
                      fontWeight: FontWeight.w800, color: PrincipalBrand.ink)),
                  SizedBox(height: 5),
                  Text('School cleanliness &\nservice management', style: TextStyle(
                      color: PrincipalBrand.muted, fontSize: 11, height: 1.3)),
                ]),
              ),
            ]),
          ),
          const SizedBox(height: 12),
          const Divider(color: PrincipalBrand.line, height: 1),
        ],
      );
}

class _FlagBar extends StatelessWidget {
  const _FlagBar(this.color);
  final Color color;
  @override Widget build(BuildContext context) =>
      Container(width: 15, height: 2.5, color: color);
}

class _Portrait extends StatelessWidget {
  const _Portrait({required this.file, required this.name, required this.role});
  final String file, name, role;
  @override
  Widget build(BuildContext context) => Column(
        children: [
          Container(
            width: 91,
            height: 103,
            padding: const EdgeInsets.all(2),
            decoration: BoxDecoration(
              border: Border.all(color: PrincipalBrand.line),
              borderRadius: BorderRadius.circular(10),
            ),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(7),
              child: Image.asset('${PrincipalBrand.assets}$file',
                  fit: BoxFit.cover, alignment: Alignment.topCenter,
                  semanticLabel: name.replaceAll('\n', ' ')),
            ),
          ),
          const SizedBox(height: 4),
          Text(name, textAlign: TextAlign.center, style: const TextStyle(
              color: PrincipalBrand.ink, fontSize: 11, height: 1.18, fontWeight: FontWeight.w800)),
          const SizedBox(height: 3),
          Text(role, textAlign: TextAlign.center,
              style: const TextStyle(color: PrincipalBrand.muted, fontSize: 9.5, height: 1.2)),
        ],
      );
}

class PrincipalFooter extends StatelessWidget {
  const PrincipalFooter({super.key});
  @override
  Widget build(BuildContext context) => Column(children: [
        const Divider(color: PrincipalBrand.line, height: 1),
        const SizedBox(height: 14),
        Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
          Expanded(child: Row(children: [
            Image.asset('${PrincipalBrand.assets}apswreis_review.png',
                width: 48, height: 48, fit: BoxFit.contain, semanticLabel: 'APSWREIS logo'),
            const SizedBox(width: 7),
            const Flexible(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('APSWREIS', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800,
                  color: PrincipalBrand.ink)),
              Text('Gurukulam\nAndhra Pradesh', style: TextStyle(fontSize: 9,
                  color: PrincipalBrand.muted, height: 1.2)),
            ])),
          ])),
          const SizedBox(width: 12),
          Expanded(child: Column(children: [
            Image.asset('${PrincipalBrand.assets}qpms_wordmark.png',
                width: 96, fit: BoxFit.contain, semanticLabel: 'QPMS'),
            const SizedBox(height: 3),
            const Text('Service partner', style: TextStyle(
                fontSize: 10, color: PrincipalBrand.muted)),
          ])),
        ]),
        const SizedBox(height: 14),
        const Text('Dr. B. R. Ambedkar Gurukulam',
            style: TextStyle(fontSize: 10, color: PrincipalBrand.muted),
            textAlign: TextAlign.center),
      ]);
}

class PrincipalButton extends StatelessWidget {
  const PrincipalButton({super.key, required this.text, required this.onPressed});
  final String text;
  final VoidCallback onPressed;
  @override
  Widget build(BuildContext context) => SizedBox(
        width: double.infinity,
        child: FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: PrincipalBrand.green, foregroundColor: Colors.white,
            minimumSize: const Size(0, 48),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
            textStyle: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15),
          ),
          onPressed: onPressed,
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Text(text), const SizedBox(width: 12), const Icon(Icons.arrow_forward, size: 18),
          ]),
        ),
      );
}
