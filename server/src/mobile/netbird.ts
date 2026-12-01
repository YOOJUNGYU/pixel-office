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

export async function peerIdentity(dir: string, ip: string): Promise<MobileIdentity> {
  const file = path.join(dir, autoTlsFile);
  try {
    const saved: MobileIdentity = JSON.parse(await readFile(file, 'utf8'));
    const cert = new X509Certificate(saved.cert);
    if (cert.checkIP(ip) && Date.parse(cert.validTo) > Date.now() + 86400000) return saved;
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
  return identity;
}
