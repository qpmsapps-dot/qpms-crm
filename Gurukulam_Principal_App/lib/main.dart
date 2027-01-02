import 'package:flutter/material.dart';
import 'screens/landing_screen.dart';
import 'widgets/principal_branding.dart';

void main() => runApp(const GurukulamPrincipalApp());

class GurukulamPrincipalApp extends StatelessWidget {
  const GurukulamPrincipalApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Gurukulam Principal',
        debugShowCheckedModeBanner: false,
        theme: ThemeData(
          colorScheme: ColorScheme.fromSeed(
            seedColor: PrincipalBrand.green,
            surface: PrincipalBrand.paper,
          ),
          scaffoldBackgroundColor: PrincipalBrand.paper,
          useMaterial3: true,
          textTheme: const TextTheme(bodyMedium: TextStyle(color: PrincipalBrand.ink)),
        ),
        home: const LandingScreen(),
      );
}
