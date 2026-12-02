import { useCallback, useEffect, useRef, useState } from 'react';

import { MOBILE_PERMISSION_HINT_MS, MOBILE_PUSH_TIMEOUT_MS } from '../constants.js';
import { t, useLang } from '../i18n.js';
import { TranscriptWindow } from '../lan/TranscriptWindow.js';
import { popoutFind, popoutId } from '../lan/transcriptWindows.js';
import { UsagePanel } from '../lan/UsagePanel.js';
import { useThemePref } from '../theme.js';
import { connectMobile, transport } from '../transport/index.js';
import { MobileInstall } from './MobileInstall.js';
import { NewSession } from './NewSession.js';

interface Device {
  pushKey: string;
  subscribed: boolean;
}

async function post(path: string, body: unknown) {
  return fetch('/api/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
function back() {
  if (history.state?.detail) history.back();
  else {
    history.replaceState({}, '', '/');
    window.dispatchEvent(new Event('popstate'));
  }
}

function Composer({ id }: { id: string }) {
  const [mode, setMode] = useState('loading');
  const [pc, setPc] = useState<{
    state?: string;
    requests?: Approval[];
    questions?: QuestionRequest[];
  }>({});
  const [text, setText] = useState('');
  const [tick, setTick] = useState(0);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ text: string; request: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let checking = false;
    async function refresh() {
      if (checking || document.hidden || controller.signal.aborted) return;
      checking = true;
      clearTimeout(timer);
      try {
        const r = await fetch('/api/prompt?id=' + encodeURIComponent(id), {
          signal: controller.signal,
        });
        if (!r.ok) throw new Error();
        const { mode: next, state, requests, questions } = await r.json();
        if (!controller.signal.aborted) {
          setMode(next);
          setPc({ state, requests, questions });
        }
      } catch {
        if (!controller.signal.aborted) setMode((old) => (old === 'loading' ? 'unavailable' : old));
      } finally {
        checking = false;
        if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [id, tick]);
  const sending = useRef(false);
  async function send() {
    if (sending.current || !text.trim()) return;
    sending.current = true;
    setBusy(true);
    setStatus('');
    if (attempt.current?.text !== text) attempt.current = { text, request: crypto.randomUUID() };
    try {
      const res = await post('prompt', { id, text, request: attempt.current.request });
      if (!res.ok) {
        const { error } = await res.json();
        if (error === 'busy') {
          setStatus(t('mobile.busy'));
          return;
        }
        if (error === 'read-only') {
          setMode('read');
          return;
        }
        setStatus(
          error === 'missing-folder' ? t('mobile.folderMissing') : t('mobile.deliveryError'),
        );
        attempt.current = null;
        return;
      }
      const { status: outcome } = await res.json();
      setStatus(
        outcome === 'channel'
          ? t('mobile.channel')
          : outcome === 'resumed'
            ? t('mobile.resumed')
            : outcome === 'queued-offline'
              ? t('mobile.queuedOffline')
              : t('mobile.queued'),
      );
      setText('');
      attempt.current = null;
    } catch {
      setStatus(t('mobile.noResponse'));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  if (mode === 'loading') return <p className="mobile-note">{t('mobile.checkingInput')}</p>;
  if (mode === 'unavailable') return <p className="mobile-note">{t('mobile.unavailable')}</p>;
  if (mode === 'read') return <p className="mobile-note">{t('mobile.readOnly')}</p>;
  const requests = pc.requests ?? [];
  const questions = pc.questions ?? [];
  // A resumed run must not start beside a turn the PC is still in (the server refuses it too).
  const held = mode === 'resume' && (pc.state === 'working' || pc.state === 'waiting');
  return (
    <>
      {requests.map((r) => (
        <ApprovalCard
          key={r.request_id}
          id={id}
          r={r}
          onDone={(msg) => {
            setStatus(msg);
            setTick((n) => n + 1);
          }}
        />
      ))}
      {questions.map((q) => (
        <QuestionCard
          key={q.request_id}
          id={id}
          q={q}
          onDone={(msg) => {
            setStatus(msg);
            setTick((n) => n + 1);
          }}
        />
      ))}
      {pc.state === 'waiting' && !requests.length && !questions.length && (
        <p className="mobile-note" role="status">
          {t(mode === 'channel' ? 'mobile.waitingPcQuestion' : 'mobile.waitingPc')}
        </p>
      )}
      {pc.state === 'working' && mode === 'resume' && (
        <p className="mobile-note" role="status">
          {t('mobile.workingPc')}
        </p>
      )}
      <form
        className="mobile-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="mobile-input-row">
          <textarea
            id="prompt"
            aria-label={t('mobile.prompt')}
            value={text}
            maxLength={6000}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            placeholder={t(mode === 'resume' ? 'mobile.resumeNote' : 'mobile.placeholder')}
          />
          <button disabled={busy || held || !text.trim()}>
            {busy ? t('mobile.sending') : t('mobile.send')}
          </button>
        </div>
        {status && <p role="status">{status}</p>}
      </form>
    </>
  );
}

interface Approval {
  request_id: string;
  tool_name: string;
  description: string;
  input_preview: string;
}

/** A tool approval Claude relayed through the session's channel: allow or deny from the phone. */
function ApprovalCard({
  id,
  r,
  onDone,
}: {
  id: string;
  r: Approval;
  onDone: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  async function decide(behavior: 'allow' | 'deny') {
    setBusy(true);
    try {
      const res = await post('permission', { id, request: r.request_id, behavior });
      onDone(
        res.ok
          ? t(behavior === 'allow' ? 'mobile.allowed' : 'mobile.denied')
          : t('mobile.approvalGone'),
      );
    } catch {
      onDone(t('mobile.noResponse'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mobile-approval" aria-label={t('mobile.approvalTitle')}>
      <strong>
        {t('mobile.approvalTitle')} · {r.tool_name}
      </strong>
      {r.description && <p>{r.description}</p>}
      {r.input_preview && <pre>{r.input_preview}</pre>}
      <div className="mobile-input-row">
        <button type="button" disabled={busy} onClick={() => void decide('deny')}>
          {t('mobile.deny')}
        </button>
        <button type="button" disabled={busy} onClick={() => void decide('allow')}>
          {t('mobile.allow')}
        </button>
      </div>
    </section>
  );
}

interface QuestionRequest {
  request_id: string;
  questions: {
    question: string;
    header: string;
    multiSelect: boolean;
    options: { label: string; description: string }[];
  }[];
}

/** A question (AskUserQuestion) the session asked: pick one or several options, or type an
 *  own answer. Multi-select answers join with ", " (Claude's own encoding). */
function QuestionCard({
  id,
  q,
  onDone,
}: {
  id: string;
  q: QuestionRequest;
  onDone: (msg: string) => void;
}) {
  const [picks, setPicks] = useState<string[][]>(() => q.questions.map(() => []));
  const [own, setOwn] = useState<(string | null)[]>(() => q.questions.map(() => null));
  const [busy, setBusy] = useState(false);
  const answerOf = (i: number) =>
    [...picks[i], ...(own[i]?.trim() ? [own[i]!.trim()] : [])].join(', ');
  const at = <T,>(list: T[], i: number, v: T) => list.map((x, j) => (j === i ? v : x));
  async function send() {
    setBusy(true);
    try {
      const answers = Object.fromEntries(q.questions.map((x, i) => [x.question, answerOf(i)]));
      const res = await post('answer', { id, request: q.request_id, answers });
      onDone(res.ok ? t('mobile.answered') : t('mobile.approvalGone'));
    } catch {
      onDone(t('mobile.noResponse'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mobile-approval mobile-question" aria-label={t('mobile.questionTitle')}>
      {q.questions.map((x, i) => {
        const type = x.multiSelect ? 'checkbox' : 'radio';
        const name = q.request_id + i;
        return (
          <fieldset key={x.question}>
            <legend>
              {x.header && <strong>{x.header} · </strong>}
              {x.question}
            </legend>
            {x.multiSelect && <span className="mobile-note">{t('mobile.multiSelect')}</span>}
            {x.options.map((o) => (
              <label key={o.label} className="mobile-choice">
                <input
                  type={type}
                  name={name}
                  checked={picks[i].includes(o.label)}
                  onChange={(e) => {
                    setPicks(
                      at(
                        picks,
                        i,
                        x.multiSelect
                          ? e.target.checked
                            ? [...picks[i], o.label]
                            : picks[i].filter((l) => l !== o.label)
                          : [o.label],
                      ),
                    );
                    if (!x.multiSelect) setOwn(at(own, i, null));
                  }}
                />
                <span>
                  <b>{o.label}</b>
                  {o.description && <small>{o.description}</small>}
                </span>
              </label>
            ))}
            <label className="mobile-choice">
              <input
                type={type}
                name={name}
                checked={own[i] !== null}
                onChange={(e) => {
                  setOwn(at(own, i, x.multiSelect && !e.target.checked ? null : (own[i] ?? '')));
                  if (!x.multiSelect) setPicks(at(picks, i, []));
                }}
              />
              <span>{t('mobile.answerOther')}</span>
            </label>
            {own[i] !== null && (
              <textarea
                aria-label={t('mobile.answerOther')}
                value={own[i]!}
                rows={2}
                maxLength={2000}
                placeholder={t('mobile.answerOtherHint')}
                onChange={(e) => setOwn(at(own, i, e.target.value))}
              />
            )}
          </fieldset>
        );
      })}
      <button
        type="button"
        disabled={busy || q.questions.some((_, i) => !answerOf(i))}
        onClick={() => void send()}
      >
        {t('mobile.answerSend')}
      </button>
    </section>
  );
}

const withTimeout = <T,>(p: Promise<T>, ms = MOBILE_PUSH_TIMEOUT_MS) =>
  Promise.race([
    p,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ]);

function PushButton({ device }: { device: Device }) {
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const supported =
    'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  useEffect(() => {
    if (supported)
      void navigator.serviceWorker.ready
        .then((r) => r.pushManager.getSubscription())
        .then((s) => setEnabled(!!s && device.subscribed))
        .catch(() => {});
  }, [supported, device.subscribed]);
  async function toggle() {
    setBusy(true);
    setMessage('');
    let asking = false;
    try {
      if (!enabled && Notification.permission === 'denied') {
        // Chrome never asks again once blocked: only the site settings can lift it.
        setMessage(t('mobile.permissionBlocked'));
        return;
      }
      if (!enabled && Notification.permission !== 'granted') {
        // Chrome may show only a quiet bell (invisible in a home-screen app) instead of a sheet;
        // an unanswered request must never leave the button stuck.
        asking = true;
        setMessage(t('mobile.permissionAsking'));
        const hint = setTimeout(
          () => setMessage(t('mobile.permissionQuiet')),
          MOBILE_PERMISSION_HINT_MS,
        );
        const permission = await withTimeout(Notification.requestPermission()).finally(() =>
          clearTimeout(hint),
        );
        asking = false;
        if (permission !== 'granted') {
          setMessage(t(permission === 'denied' ? 'mobile.permissionBlocked' : 'mobile.permission'));
          return;
        }
      }
      const reg = await withTimeout(navigator.serviceWorker.ready);
      const old = await reg.pushManager.getSubscription();
      if (enabled) {
        if (!(await post('push', { subscription: null })).ok) throw new Error();
        setEnabled(false);
        setMessage(t('mobile.pushOffDone'));
        await old?.unsubscribe();
      } else {
        const sub =
          old ??
          (await withTimeout(
            reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: device.pushKey,
            }),
          ));
        const res = await post('push', { subscription: sub.toJSON() });
        if (!res.ok) throw new Error();
        setEnabled(true);
        setMessage((await res.json()).sent ? t('mobile.pushOnDone') : t('mobile.pushTestFailed'));
      }
    } catch (err) {
      setMessage(
        asking
          ? t('mobile.permissionQuiet')
          : err instanceof Error && err.message === 'timeout'
            ? t('mobile.workerPending')
            : t('mobile.pushError'),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mobile-push">
      <button
        type="button"
        className="mobile-icon-button"
        aria-label={enabled ? t('mobile.pushOff') : t('mobile.pushOn')}
        title={enabled ? t('mobile.pushOff') : t('mobile.pushOn')}
        disabled={busy}
        aria-pressed={enabled}
        onClick={() => (supported ? void toggle() : setMessage(t('mobile.unsupported')))}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 9a6 6 0 0 0-12 0c0 5-2 6.5-2 8h16c0-1.5-2-3-2-8ZM10 20a2.2 2.2 0 0 0 4 0" />
          {enabled && <path d="M3 5 1.8 8M21 5l1.2 3" />}
        </svg>
      </button>
      {message && <span role="status">{message}</span>}
    </div>
  );
}

export function Mobile() {
  useLang();
  useThemePref();
  const [device, setDevice] = useState<Device | null>(null);
  const [state, setState] = useState<'loading' | 'pair' | 'pending' | 'offline' | 'ready'>(
    'loading',
  );
  const [label, setLabel] = useState(
    () => /Android|iPhone|iPad/i.exec(navigator.userAgent)?.[0] ?? '',
  );
  const [verification, setVerification] = useState('');
  const wasPending = useRef(false);
  const sequence = useRef(0);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('');
  const [pairing, setPairing] = useState(false);
  const [detail, setDetail] = useState(popoutId);
  const [connected, setConnected] = useState(false);
  const started = useRef(false);
  const check = useCallback(async () => {
    const seq = ++sequence.current;
    try {
      const res = await fetch('/api/device');
      if (seq !== sequence.current) return;
      if (res.status === 401) {
        if (started.current) {
          // Drop all in-memory session views and stop the authenticated socket retry loop.
          window.location.reload();
          return;
        }
        if (wasPending.current) setMessage(t('mobile.requestEnded'));
        wasPending.current = false;
        setDevice(null);
        setState('pair');
        return;
      }
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (seq !== sequence.current) return;
      if (res.status === 202) {
        wasPending.current = true;
        setVerification(data.verification);
        setState('pending');
        return;
      }
      wasPending.current = false;
      setDevice(data);
      setState('ready');
      if (!started.current) {
        started.current = true;
        connectMobile();
      }
    } catch {
      if (seq === sequence.current)
        setState((current) => (current === 'ready' || current === 'pending' ? current : 'offline'));
    }
  }, []);
  useEffect(() => {
    if (state !== 'pending') return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await check();
      if (!stopped) timer = setTimeout(poll, 2000);
    };
    timer = setTimeout(poll, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [state, check]);
  useEffect(() => {
    void check();
    const update = () => setDetail(popoutId());
    window.addEventListener('popstate', update);
    window.addEventListener('online', check);
    window.addEventListener('focus', check);
    const off = transport.onStateChange((s) => {
      setConnected(s === 'connected');
      if (s === 'reconnecting') void check();
    });
    return () => {
      window.removeEventListener('popstate', update);
      window.removeEventListener('online', check);
      window.removeEventListener('focus', check);
      off();
    };
  }, [check]);
  async function pair() {
    setPairing(true);
    setMessage('');
    try {
      if (!(await post('pair', { code, label: label.trim() })).ok) {
        setMessage(t('mobile.invalidCode'));
        return;
      }
      setCode('');
      await check();
    } catch {
      setMessage(t('mobile.pcOffline'));
    } finally {
      setPairing(false);
    }
  }
  return (
    <main className="mobile-app">
      <header className="mobile-header">
        {state === 'ready' && detail ? (
          <button onClick={back}>{t('mobile.back')}</button>
        ) : (
          <strong>Pixel Office</strong>
        )}
        <div className="mobile-header-actions">
          {state === 'ready' && detail && <div id="mobile-header-slot" />}
          {state === 'ready' && device && !detail && <PushButton device={device} />}
          <MobileInstall />
        </div>
      </header>
      {state === 'ready' && device ? (
        <>
          {!connected && (
            <div role="status" className="mobile-note">
              {t('mobile.connectingPC')}
            </div>
          )}
          <div className="mobile-content" hidden={!!detail}>
            <UsagePanel nowFooter={<NewSession />} />
          </div>
          {detail && (
            <>
              <div className="mobile-content">
                <TranscriptWindow key={detail} id={detail} find={popoutFind()} onBack={back} />
              </div>
              <Composer key={detail} id={detail} />
            </>
          )}
        </>
      ) : (
        <div className="mobile-pair pixel-panel">
          {state === 'pair' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void pair();
              }}
            >
              <h1>{t('mobile.pairTitle')}</h1>
              <label htmlFor="device-label">{t('mobile.deviceName')}</label>
              <input
                id="device-label"
                value={label}
                maxLength={64}
                required
                onChange={(e) => setLabel(e.target.value)}
              />
              <label htmlFor="pair-code">{t('mobile.pairHint')}</label>
              <input
                id="pair-code"
                inputMode="numeric"
                pattern="[0-9]{8}"
                autoComplete="one-time-code"
                maxLength={8}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
              <button disabled={pairing || !label.trim() || code.length !== 8}>
                {pairing ? t('mobile.pairing') : t('mobile.connect')}
              </button>
              {message && <p role="alert">{message}</p>}
            </form>
          ) : state === 'pending' ? (
            <section role="status">
              <h1>{t('mobile.awaitApproval')}</h1>
              <p>{t('mobile.verifyPhone')}</p>
              <strong className="font-mono text-lg tracking-widest">{verification}</strong>
            </section>
          ) : state === 'offline' ? (
            <>
              <p>{t('mobile.offline')}</p>
              <button onClick={() => void check()}>{t('mobile.reconnect')}</button>
            </>
          ) : (
            <p>{t('mobile.checking')}</p>
          )}
        </div>
      )}
    </main>
  );
}
