import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useState } from 'react';

import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { t, useLang } from '../i18n.js';

interface Pairing {
  origin: string;
  code: string;
  expiresAt: number;
  certificateFingerprint?: string;
  publicCertificate?: string;
}
interface DeviceList {
  activeCode: string | null;
  pending: { id: string; label: string; verification: string }[];
  approved: { id: string; label: string; approvedAt: number }[];
}

type Notice =
  | 'mobile.setup'
  | 'mobile.desktopOffline'
  | 'mobile.revoked'
  | 'mobile.revokeError'
  | 'mobile.deviceError';

function DesktopTrust({ fingerprint }: { fingerprint: string }) {
  const [status, setStatus] = useState<'checking' | 'trusted' | 'absent' | 'unknown'>('checking');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      try {
        const res = await fetch('/api/mobile/certificate/trust', { signal: controller.signal });
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (
          data.fingerprint !== fingerprint ||
          !['trusted', 'absent', 'unknown'].includes(data.status)
        )
          throw new Error();
        if (!controller.signal.aborted) setStatus(data.status);
      } catch {
        if (!controller.signal.aborted) setStatus('unknown');
      }
    }
    void check();
    return () => controller.abort();
  }, [fingerprint, revision]);
  return (
    <div className="flex items-center gap-4 justify-between">
      <span
        role="status"
        className={status === 'trusted' ? 'font-bold text-accent-bright' : undefined}
      >
        {t(`mobile.hostTrust.${status}`)}
      </span>
      <Button
        size="sm"
        disabled={status === 'checking'}
        onClick={() => {
          setStatus('checking');
          setRevision((v) => v + 1);
        }}
      >
        {t('mobile.recheckTrust')}
      </Button>
    </div>
  );
}

interface Listing {
  path: string;
  parent: string | null;
  dirs: string[];
  more: boolean;
  home: string;
  starts: string[];
}
const join = (dir: string, name: string) =>
  dir + (/[\\/]$/.test(dir) ? '' : dir.includes('\\') ? '\\' : '/') + name;

/** A folder dialog over this PC's folders (the browser cannot hand out a folder's path):
 *  open a folder by clicking it, then add the one shown. */
function FolderPicker({ onPick, onClose }: { onPick: (dir: string) => void; onClose: () => void }) {
  const [at, setAt] = useState<string | undefined>();
  const [list, setList] = useState<Listing | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    void fetch('/api/mobile/browse' + (at ? '?path=' + encodeURIComponent(at) : ''), {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(setList)
      .catch(() => !controller.signal.aborted && setError(true));
    return () => controller.abort();
  }, [at]);
  const row =
    'w-full text-left px-6 py-2 bg-transparent border-0 cursor-pointer hover:bg-btn-hover';
  return (
    <Modal isOpen onClose={onClose} title={t('mobile.pickTitle')} zIndex={80}>
      <div className="flex flex-col gap-6 w-[min(520px,90vw)] text-sm">
        {list && (
          <>
            <div className="flex flex-wrap gap-4">
              <Button size="sm" onClick={() => setAt(list.home)}>
                {t('mobile.pickHome')}
              </Button>
              {list.starts.map((s) => (
                <Button key={s} size="sm" onClick={() => setAt(s)}>
                  {s}
                </Button>
              ))}
            </div>
            <div className="flex items-center gap-4">
              <Button
                size="sm"
                disabled={!list.parent}
                aria-label={t('mobile.folderUp')}
                onClick={() => list.parent && setAt(list.parent)}
              >
                ‹
              </Button>
              <code className="flex-1 min-w-0 break-all select-text">{list.path}</code>
            </div>
            <div className="h-[min(320px,50vh)] overflow-y-auto pixel-scrollbar border-2 border-border">
              {list.dirs.map((d) => (
                <button key={d} className={row} onClick={() => setAt(join(list.path, d))}>
                  📁 {d}
                </button>
              ))}
              {!list.dirs.length && (
                <p className="px-6 py-4 text-text-muted">{t('mobile.newEmptyFolder')}</p>
              )}
              {list.more && (
                <p className="px-6 py-4 text-text-muted">
                  {t('mobile.pickMore', { n: String(list.dirs.length) })}
                </p>
              )}
            </div>
          </>
        )}
        {error && <p role="alert">{t('mobile.newFolderGone')}</p>}
        <div className="flex justify-end gap-4">
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t('mobile.close')}
          </Button>
          <Button
            size="sm"
            variant="accent"
            disabled={!list || error}
            onClick={() => list && onPick(list.path)}
          >
            {t('mobile.pickThis')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** The top folders a paired phone may start new sessions in (and below). None by default. */
function MobileFolders() {
  const [roots, setRoots] = useState<string[] | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/mobile/folders', { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then((d: { roots: string[] }) => setRoots(d.roots))
      .catch(() => {});
    return () => controller.abort();
  }, []);
  async function save(next: string[]) {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/mobile/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roots: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(
          data.error === 'missing'
            ? t('mobile.rootMissing', { path: data.path })
            : t('mobile.rootInvalid'),
        );
        return false;
      }
      setRoots(data.roots);
      return true;
    } catch {
      setError(t('mobile.desktopOffline'));
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (!roots) return null;
  return (
    <section aria-label={t('mobile.roots')} className="grid gap-6 border-t-2 border-border pt-6">
      <strong>{t('mobile.roots')}</strong>
      <p className="text-text-muted">
        {t(roots.length ? 'mobile.rootsHelp' : 'mobile.rootsEmpty')}
      </p>
      {roots.map((r) => (
        <div key={r} className="flex items-center gap-4">
          <code className="flex-1 min-w-0 break-all select-text">{r}</code>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void save(roots.filter((x) => x !== r))}
          >
            {t('mobile.rootRemove')}
          </Button>
        </div>
      ))}
      <form
        className="flex gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const path = draft.trim();
          if (path) void save([...roots, path]).then((ok) => ok && setDraft(''));
        }}
      >
        <input
          aria-label={t('mobile.roots')}
          value={draft}
          placeholder={t('mobile.rootPlaceholder')}
          onChange={(e) => setDraft(e.target.value)}
          className="flex-1 min-w-0 py-2 px-4 bg-bg border-2 border-border rounded-none text-text"
        />
        <Button size="sm" variant="accent" disabled={busy || !draft.trim()}>
          {t('mobile.rootAdd')}
        </Button>
      </form>
      <Button size="sm" disabled={busy} onClick={() => setPicking(true)}>
        📁 {t('mobile.rootBrowse')}
      </Button>
      {error && <p role="alert">{error}</p>}
      {picking && (
        <FolderPicker
          onClose={() => setPicking(false)}
          onPick={(dir) => {
            if (roots.includes(dir)) return setPicking(false);
            void save([...roots, dir]).finally(() => setPicking(false)); // errors show in the panel
          }}
        />
      )}
    </section>
  );
}

export function PairPhone({ onClose }: { onClose: () => void }) {
  const lang = useLang();
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [devices, setDevices] = useState<DeviceList | null>(null);
  const [revision, setRevision] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);
  const [busy, setBusy] = useState(true);
  const [expired, setExpired] = useState(false);
  const [request, setRequest] = useState(0);
  const [showCertificate, setShowCertificate] = useState(false);
  const guide = t('mobile.setupGuideUrl') + '#mobile';
  const certificateUrl =
    showCertificate && pairing?.publicCertificate
      ? t('mobile.setupGuideUrl') + '#ca=' + pairing.publicCertificate
      : null;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        // Opening the panel from either menu keeps an outstanding code usable.
        const res = await fetch('/api/mobile/pairing' + (request === 0 ? '?reuse=1' : ''), {
          method: 'POST',
          signal: controller.signal,
        });
        if (!res.ok) {
          setNotice(res.status === 503 ? 'mobile.setup' : 'mobile.desktopOffline');
          return;
        }
        const data: Pairing = await res.json();
        if (controller.signal.aborted) return;
        setPairing(data);
        setExpired(data.expiresAt <= Date.now());
      } catch {
        if (!controller.signal.aborted) setNotice('mobile.desktopOffline');
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [request]);
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, pairing.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing]);
  useEffect(() => {
    if (!pairing) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const res = await fetch('/api/mobile/devices', { signal: controller.signal });
        if (!res.ok) throw new Error();
        const data: DeviceList = await res.json();
        if (!controller.signal.aborted) setDevices(data);
      } catch {
        if (!controller.signal.aborted) {
          setDevices(null);
          setNotice('mobile.desktopOffline');
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pairing, revision]);

  async function decide(id: string, action: 'approve' | 'deny' | 'revoke') {
    setActionBusy(true);
    setNotice(null);
    try {
      const res = await fetch('/api/mobile/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action }),
      });
      if (!res.ok) throw new Error();
    } catch {
      setNotice('mobile.deviceError');
    } finally {
      setActionBusy(false);
      setRevision((n) => n + 1);
    }
  }
  function refresh() {
    setPairing(null);
    setDevices(null);
    setNotice(null);
    setBusy(true);
    setRequest((n) => n + 1);
  }
  async function revoke() {
    if (!confirm(t('mobile.confirmRevoke'))) return;
    setBusy(true);
    try {
      if (!(await fetch('/api/mobile/revoke', { method: 'POST' })).ok) throw new Error();
      setPairing(null);
      setNotice('mobile.revoked');
    } catch {
      setNotice('mobile.revokeError');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id="mobile-qr-panel"
      aria-label={t('mobile.qr')}
      className={`pixel-panel ${certificateUrl ? 'w-[min(540px,calc(100vw-24px))]' : 'w-[min(324px,calc(100vw-24px))]'} max-h-[calc(100dvh-72px)] overflow-auto p-12 text-sm text-text flex flex-col gap-8`}
    >
      <header className="flex items-center justify-between">
        <strong>{t('mobile.qr')}</strong>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label={t('mobile.closeQr')}>
          ×
        </Button>
      </header>
      {pairing && (
        <>
          {pairing.certificateFingerprint && (
            <div className="grid gap-4 border-b-2 border-border pb-6">
              <strong>{t('mobile.autoNetbird')}</strong>
              <DesktopTrust
                key={pairing.certificateFingerprint}
                fingerprint={pairing.certificateFingerprint}
              />
              <p>{t('mobile.trustPhone')}</p>
              {pairing.publicCertificate && (
                <Button
                  size="sm"
                  aria-pressed={!!certificateUrl}
                  onClick={() => setShowCertificate((v) => !v)}
                >
                  {t(certificateUrl ? 'mobile.showAccessQR' : 'mobile.showCertificateQR')}
                </Button>
              )}
              <a
                className="underline text-accent-bright"
                download="PixelOffice-CA.cer"
                href="/api/mobile/certificate"
              >
                {t('mobile.downloadCA')}
              </a>
              <details open={certificateUrl ? true : undefined}>
                <summary>{t('mobile.fingerprint')}</summary>
                <code className="break-all select-text">{pairing.certificateFingerprint}</code>
              </details>
            </div>
          )}
          <QRCodeSVG
            value={certificateUrl ?? pairing.origin}
            size={certificateUrl ? 496 : 200}
            marginSize={4}
            level="M"
            role="img"
            title={t(certificateUrl ? 'mobile.showCertificateQR' : 'mobile.scan')}
            className="self-center shrink-0 max-w-full h-auto"
          />
          {certificateUrl ? (
            <p>{t('mobile.scanCA')}</p>
          ) : (
            <>
              <a
                href={pairing.origin}
                target="_blank"
                rel="noreferrer"
                className="break-all text-center underline select-text"
              >
                {pairing.origin}
              </a>
              <p>{t('mobile.scan')}</p>
              <div className="border-y-2 border-border py-6" role="status">
                {expired ? (
                  t('mobile.expired')
                ) : devices && devices.activeCode !== pairing.code ? (
                  t('mobile.codeUsed')
                ) : (
                  <>
                    {t('mobile.code')}{' '}
                    <strong className="font-mono text-lg tracking-widest select-all">
                      {pairing.code}
                    </strong>
                    <span className="ml-6 text-text-muted">
                      {t('mobile.until', {
                        time: new Date(pairing.expiresAt).toLocaleTimeString(lang, {
                          hour: '2-digit',
                          minute: '2-digit',
                        }),
                      })}
                    </span>
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
      {pairing && devices && devices.pending.length > 0 && (
        <section aria-label={t('mobile.requests')} className="grid gap-6">
          <strong>{t('mobile.requests')}</strong>
          <p>{t('mobile.verifyDesktop')}</p>
          {devices.pending.map(({ id, label, verification }) => (
            <div key={id} className="border-b border-border pb-6">
              <p className="break-words">
                <bdi>{label}</bdi> ·{' '}
                <strong className="font-mono tracking-widest">{verification}</strong>
              </p>
              <div className="flex gap-4">
                <Button size="sm" disabled={actionBusy} onClick={() => void decide(id, 'approve')}>
                  {t('mobile.approve')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={actionBusy}
                  onClick={() => void decide(id, 'deny')}
                >
                  {t('mobile.deny')}
                </Button>
              </div>
            </div>
          ))}
        </section>
      )}
      {pairing && devices && devices.approved.length > 0 && (
        <section aria-label={t('mobile.approved')} className="grid gap-6">
          <strong>{t('mobile.approved')}</strong>
          {devices.approved.map(({ id, label, approvedAt }) => (
            <div key={id}>
              <p className="break-words">
                <bdi>{label}</bdi> · {new Date(approvedAt).toLocaleString(lang)}
              </p>
              <Button
                size="sm"
                variant="ghost"
                disabled={actionBusy}
                onClick={() => void decide(id, 'revoke')}
              >
                {t('mobile.removeDevice')}
              </Button>
            </div>
          ))}
        </section>
      )}
      {pairing && <MobileFolders />}
      {busy && !pairing && <p role="status">{t('mobile.checking')}</p>}
      {notice && <p role="status">{t(notice)}</p>}
      <a href={guide} target="_blank" rel="noreferrer" className="underline text-accent-bright">
        {t('mobile.guide')} ↗
      </a>
      {!busy && (
        <div className="flex flex-wrap gap-4">
          <Button size="sm" onClick={refresh}>
            {t(pairing ? 'mobile.newCode' : 'mobile.reconnect')}
          </Button>
          {pairing && (
            <Button size="sm" variant="ghost" onClick={() => void revoke()}>
              {t('mobile.revoke')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
