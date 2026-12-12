// Is this certificate authority one of the PUBLIC authorities Android already trusts?
//
// Used by scripts/build-site-apk.ps1 (FE-01, security assessment 2026-12-10). A site APK
// trusts only the authority built into it. With a public authority that would mean every
// server that authority certifies for anyone, not only this site, and the tablets would
// stop working when the site's certificate is renewed under another public authority.
// Such a site uses the general DigiLog-FilterOps.apk.
//
// Node's list (tls.rootCertificates, the Mozilla list) is close to Android's own. A
// public ROOT is matched by PUBLIC KEY, so a re-issued or cross-signed copy matches too.
// An authority ISSUED BY a public root (a public intermediate, e.g. a GlobalSign issuing
// CA given instead of the root) is public too: matched by its issuer's name. Deeper
// intermediates (issued by a public intermediate) are not detected: Node ships roots only.
//
//   node scripts/is-public-root.mjs <certificate.pem>
//   exit 0 + "PRIVATE"            not a public authority
//   exit 3 + "PUBLIC <subject>"   a public root, or one issued by a public root
//   exit 2 + "UNREADABLE <why>"   not a certificate this can read
import { readFileSync } from 'node:fs';
import { X509Certificate, createHash } from 'node:crypto';
import { rootCertificates } from 'node:tls';

const keyHash = (cert) => createHash('sha256')
  .update(cert.publicKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');

let ca;
try {
  ca = new X509Certificate(readFileSync(process.argv[2]));
} catch (e) {
  console.log(`UNREADABLE ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
const name = (dn) => dn.split('\n').join(', ');
const wanted = keyHash(ca);
const roots = rootCertificates.map((pem) => new X509Certificate(pem));
for (const root of roots) {
  if (keyHash(root) === wanted) {
    console.log(`PUBLIC ${name(root.subject)}`);
    process.exit(3);
  }
}
if (ca.issuer !== ca.subject) {
  const issuer = roots.find((root) => root.subject === ca.issuer);
  if (issuer) {
    console.log(`PUBLIC ${name(ca.subject)} (issued by the public authority ${name(issuer.subject)})`);
    process.exit(3);
  }
}
console.log('PRIVATE');
