import './mobile.css';

import { useEffect, useRef, useState } from 'react';

import { t } from '../i18n.js';
import { post } from './api.js';

/** Session input under a transcript: prompt box, tool approvals and question answers. The phone's
 *  session detail and the PC's transcript window both show it (same API on either server). */
export function Composer({ id }: { id: string }) {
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
  const waitingNote = pc.state === 'waiting' && !requests.length && !questions.length;
  // Nothing to show while the PC's turn runs: the input appears only when it can send.
  if (held && !waitingNote && !requests.length && !questions.length && !status) return null;
  return (
    <div className="mobile-dock">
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
      {waitingNote && (
        <p className="mobile-note" role="status">
          {t(mode === 'channel' ? 'mobile.waitingPcQuestion' : 'mobile.waitingPc')}
        </p>
      )}
      {held ? (
        status && <p role="status">{status}</p>
      ) : (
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
            <button disabled={busy || !text.trim()}>
              {busy ? t('mobile.sending') : t('mobile.send')}
            </button>
          </div>
          {status && <p role="status">{status}</p>}
        </form>
      )}
    </div>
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
