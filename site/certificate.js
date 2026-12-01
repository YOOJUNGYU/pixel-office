// The QR carries the public DER certificate in its URL fragment. The browser
// creates the download locally, before it needs a trusted connection to the PC.
let downloadUrl;
async function readCertificateQR() {
  if (downloadUrl) URL.revokeObjectURL(downloadUrl);
  const panel = document.getElementById('ca-download');
  const error = document.getElementById('ca-error');
  panel.hidden = true;
  error.hidden = true;
  const fragment = location.hash;
  if (!fragment.startsWith('#ca=')) return;
  try {
    const encoded = fragment.slice(4);
    if (!/^[A-Za-z0-9_-]{1,2600}$/.test(encoded)) throw new Error('Invalid certificate QR');
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    const der = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    // The generated RSA certificates use a DER SEQUENCE with a two-byte length.
    if (der[0] !== 0x30 || der[1] !== 0x82 || 4 + der[2] * 256 + der[3] !== der.length)
      throw new Error('Incomplete certificate');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', der));
    if (location.hash !== fragment) return;
    document.getElementById('ca-fingerprint').textContent = Array.from(digest, (byte) =>
      byte.toString(16).padStart(2, '0').toUpperCase(),
    ).join(':');
    downloadUrl = URL.createObjectURL(new Blob([der], { type: 'application/pkix-cert' }));
    panel.querySelector('a').href = downloadUrl;
    panel.hidden = false;
  } catch {
    if (location.hash !== fragment) return;
    error.hidden = false;
  }
  document.getElementById('mobile-certificate').scrollIntoView();
}
void readCertificateQR();
window.addEventListener('hashchange', readCertificateQR);
