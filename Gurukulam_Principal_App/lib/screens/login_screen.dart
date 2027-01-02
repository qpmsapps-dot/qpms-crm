import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../widgets/principal_branding.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});
  @override State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _form = GlobalKey<FormState>();
  final _mobile = TextEditingController();
  final _password = TextEditingController();
  final _passwordFocus = FocusNode();
  bool _obscure = true;

  @override
  void dispose() {
    _mobile.dispose();
    _password.dispose();
    _passwordFocus.dispose();
    super.dispose();
  }

  InputDecoration _decoration(String hint, {Widget? trailing}) => InputDecoration(
    hintText: hint,
    hintStyle: const TextStyle(color: PrincipalBrand.muted, fontSize: 13),
    filled: true,
    fillColor: Colors.white,
    contentPadding: const EdgeInsets.symmetric(horizontal: 13, vertical: 12),
    border: OutlineInputBorder(borderRadius: BorderRadius.circular(9),
        borderSide: const BorderSide(color: PrincipalBrand.line)),
    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(9),
        borderSide: const BorderSide(color: PrincipalBrand.line)),
    suffixIcon: trailing,
  );

  void _submitPreview() {
    if (!(_form.currentState?.validate() ?? false)) return;
    FocusScope.of(context).unfocus();
    // UI review only: never transmit, persist or log the entered credentials.
    _password.clear();
    showDialog<void>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('UI preview'),
        content: const Text('The form is ready. Secure sign-in will be connected after the backend review. No login request was sent.'),
        actions: [TextButton(onPressed: () => Navigator.pop(context), child: const Text('OK'))],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => PrincipalPage(
    content: Form(
      key: _form,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Text('Sign in to your account', style: TextStyle(
            fontSize: 19, fontWeight: FontWeight.w800, color: PrincipalBrand.ink)),
        const SizedBox(height: 12),
        const Text('Mobile Number:', style: TextStyle(fontWeight: FontWeight.w700,
            color: PrincipalBrand.ink, fontSize: 12)),
        const SizedBox(height: 5),
        TextFormField(
          key: const Key('mobile_number'),
          controller: _mobile,
          keyboardType: TextInputType.phone,
          textInputAction: TextInputAction.next,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(10)],
          decoration: _decoration('Enter registered mobile number'),
          onFieldSubmitted: (_) => _passwordFocus.requestFocus(),
          validator: (value) => RegExp(r'^\d{10}$').hasMatch(value ?? '')
              ? null : 'Enter a valid 10-digit mobile number.',
        ),
        const SizedBox(height: 10),
        const Text('Password:', style: TextStyle(fontWeight: FontWeight.w700,
            color: PrincipalBrand.ink, fontSize: 12)),
        const SizedBox(height: 5),
        TextFormField(
          key: const Key('password'),
          controller: _password,
          focusNode: _passwordFocus,
          obscureText: _obscure,
          enableSuggestions: false,
          autocorrect: false,
          textInputAction: TextInputAction.done,
          decoration: _decoration('Enter your password', trailing: IconButton(
            tooltip: _obscure ? 'Show password' : 'Hide password',
            onPressed: () => setState(() => _obscure = !_obscure),
            icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined,
                color: PrincipalBrand.muted, size: 19),
          )),
          onFieldSubmitted: (_) => _submitPreview(),
          validator: (value) => (value?.isEmpty ?? true) ? 'Enter your password.' : null,
        ),
        const SizedBox(height: 12),
        PrincipalButton(text: 'Sign In', onPressed: _submitPreview),
      ]),
    ),
  );
}
