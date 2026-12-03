import crypto from 'crypto';

// Password for an account created on someone's behalf (a signer added as a contact).
// Those users sign in by email OTP (`AuthLoginAsMail`), never with this password, so it
// only has to be unguessable. Using their email as the password let anyone who knew
// the address log in as them.
export function generateRandomPassword() {
  return crypto.randomBytes(24).toString('base64url');
}
