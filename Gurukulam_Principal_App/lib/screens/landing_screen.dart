import 'package:flutter/material.dart';
import '../widgets/principal_branding.dart';
import 'login_screen.dart';

class LandingScreen extends StatelessWidget {
  const LandingScreen({super.key});

  @override
  Widget build(BuildContext context) => PrincipalPage(
        content: Column(children: [
          const Text('Welcome, Principal', textAlign: TextAlign.center,
              style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: PrincipalBrand.ink)),
          const SizedBox(height: 6),
          const Text('Report service issues and monitor cleanliness\nat your school.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 13, color: PrincipalBrand.muted, height: 1.4)),
          const SizedBox(height: 24),
          PrincipalButton(
            text: 'Login',
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<void>(builder: (_) => const LoginScreen()),
            ),
          ),
          const SizedBox(height: 8),
          const Text('Secure access for authorized Principals', textAlign: TextAlign.center,
              style: TextStyle(fontSize: 11, color: PrincipalBrand.muted)),
        ]),
      );
}
