// Mobile HTTPS over the NetBird interface. Only the leaf key is retained.
import { execFile } from 'node:child_process';
import { generateKeyPair, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

import * as forge from 'node-forge';

const run = promisify(execFile);
const rsa = promisify(generateKeyPair);
export const autoTlsFile = 'mobile-netbird-tls.json';

// Node caches the OS trust store per process. Read it in a fresh bundled Node
// process so a recheck sees certificates installed while the office is running.
export async function systemTrust(fingerprint: string): Promise<'trusted' | 'absent' | 'unknown'> {
  const script = `
    const { X509Certificate } = require('node:crypto');
    const roots = require('node:tls').getCACertificates('system');
    const found = roots.some(pem => new X509Certificate(pem).fingerprint256 === process.argv[1]);
    process.stdout.write(found ? 'trusted' : 'absent');
  `;
  try {
    const { stdout } = await run(process.execPath, ['-e', script, fingerprint], {
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 1024,
    });
    if (stdout === 'trusted' || stdout === 'absent') return stdout;
  } catch {
    // Older development runtimes or a store that cannot be read.
  }
  return 'unknown';
}

export function localPeerAddress(ip: string): boolean {
  if (
    !isIPv4(ip) ||
    !/^(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(
      ip,
    )
  )
    return false;
  return Object.values(networkInterfaces()).some((addresses) =>
    addresses?.some((a) => !a.internal && a.address === ip),
  );
}

export async function netbirdAddress(): Promise<string | undefined> {
  const binaries =
    process.platform === 'win32'
      ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'NetBird', 'netbird.exe')]
      : [
          '/usr/local/bin/netbird',
          '/opt/homebrew/bin/netbird',
          '/usr/bin/netbird',
          '/usr/local/sbin/netbird',
        ];
  const binary = binaries.find((f) => existsSync(f));
  if (!binary) return;
  try {
    const { stdout } = await run(binary, ['status', '--ipv4'], {
      timeout: 3500,
      windowsHide: true,
    });
    const ip = stdout.trim();
    if (localPeerAddress(ip)) return ip;
  } catch {
    /* Not logged in or the daemon is stopped. */
  }
}

export interface MobileIdentity {
  ca: string;
  cert: string;
  key: string;
}

export interface DesktopEnrollment {
  previous: string;
  trusted: (fingerprint: string) => ReturnType<typeof systemTrust>;
  remember: (fingerprint: string) => Promise<void>;
  register: (ca: X509Certificate) => Promise<void>;
}

export async function peerIdentity(
  dir: string,
  ip: string,
  enrollment?: DesktopEnrollment,
): Promise<MobileIdentity> {
  const file = path.join(dir, autoTlsFile);
  try {
    const saved: MobileIdentity = JSON.parse(await readFile(file, 'utf8'));
    const cert = new X509Certificate(saved.cert);
    if (cert.checkIP(ip) && Date.parse(cert.validTo) > Date.now() + 86400000) {
      if (!enrollment) return saved;
      const fingerprint = new X509Certificate(saved.ca).fingerprint256;
      if (enrollment.previous === fingerprint) return saved;
      const status = await enrollment.trusted(fingerprint);
      if (status !== 'absent') {
        if (status === 'trusted') await enrollment.remember(fingerprint);
        return saved;
      }
      // Never promote an untrusted root read from user-writable JSON to an OS trust anchor.
      // For a legacy installation, issue a fresh CA and discard its signing key.
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const makePair = () =>
    rsa('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
  const [authority, server] = await Promise.all([makePair(), makePair()]);
  const ca = forge.pki.createCertificate();
  const leaf = forge.pki.createCertificate();
  for (const cert of [ca, leaf]) {
    cert.serialNumber = '01' + randomBytes(15).toString('hex');
    cert.validity.notBefore = new Date(Date.now() - 300000);
    cert.validity.notAfter = new Date(Date.now() + 365 * 86400000);
  }
  ca.publicKey = forge.pki.publicKeyFromPem(authority.publicKey);
  ca.setSubject([{ name: 'commonName', value: 'Pixel Office ' + ip + ' CA' }]);
  ca.setIssuer(ca.subject.attributes);
  ca.setExtensions([
    { name: 'basicConstraints', critical: true, cA: true, pathLenConstraint: 0 },
    { name: 'keyUsage', critical: true, keyCertSign: true, cRLSign: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  leaf.publicKey = forge.pki.publicKeyFromPem(server.publicKey);
  leaf.setSubject([{ name: 'commonName', value: ip }]);
  leaf.setIssuer(ca.subject.attributes);
  leaf.setExtensions([
    { name: 'basicConstraints', critical: true, cA: false },
    { name: 'keyUsage', critical: true, digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectKeyIdentifier' },
    { name: 'authorityKeyIdentifier', keyIdentifier: ca.generateSubjectKeyIdentifier().getBytes() },
    { name: 'subjectAltName', altNames: [{ type: 7, ip }] },
  ]);
  const signer = forge.pki.privateKeyFromPem(authority.privateKey);
  ca.sign(signer, forge.md.sha256.create());
  leaf.sign(signer, forge.md.sha256.create());
  const identity = {
    ca: forge.pki.certificateToPem(ca),
    cert: forge.pki.certificateToPem(leaf),
    key: server.privateKey,
  };
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomBytes(8).toString('hex');
  await writeFile(tmp, JSON.stringify(identity), { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
  if (enrollment) {
    const root = new X509Certificate(identity.ca);
    await enrollment.remember(root.fingerprint256);
    try {
      await enrollment.register(root);
    } catch (err) {
      // Leave mobile access available when OS policy or the user declines trust.
      console.warn(
        '[Pixel Office] Could not register the mobile certificate:',
        err instanceof Error ? err.message : err,
      );
    }
  }
  return identity;
}
