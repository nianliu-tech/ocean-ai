import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { BulkResult, Certificate, Course, IssueResult } from '../shared/contracts.ts';
import { errorMessage, json } from './api.ts';

function Dialog({ title, busy, onClose, children }: {
  title: string; busy?: boolean; onClose: () => void; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby={titleId} onCancel={(event) => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <div className="dialog-heading">
      <h2 id={titleId}>{title}</h2>
      <button className="button" autoFocus disabled={busy} onClick={onClose}>Close</button>
    </div>
    {children}
  </dialog>;
}

export function CertificateDialog({ id, token, onClose, onChanged }: {
  id: number; token: string; onClose: () => void; onChanged: () => void;
}) {
  const [item, setItem] = useState<Certificate>();
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    json<Certificate>(token, `/certificates/${id}`, { signal: controller.signal })
      .then(setItem)
      .catch((error) => { if (!controller.signal.aborted) setError(errorMessage(error)); });
    return () => controller.abort();
  }, [id, token]);

  async function revoke() {
    setBusy(true);
    setError('');
    try {
      const updated = await json<Certificate>(token, `/certificates/${id}/revoke`, { method: 'POST' });
      setItem(updated);
      setConfirming(false);
      onChanged();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Certificate details" busy={busy} onClose={onClose}>
    {error && <p role="alert" className="error">{error}</p>}
    {!item && !error && <p role="status">Loading details…</p>}
    {item && <>
      <dl className="details">
        <dt>Learner</dt><dd>{item.learner.name}</dd>
        <dt>Course</dt><dd>{item.course.title}</dd>
        <dt>Serial number</dt><dd className="serial">{item.serialNumber}</dd>
        <dt>Issued locally</dt><dd>{item.issuedLocalDateTime.replace('T', ' ')} <small>{item.issuedTimeZone}</small></dd>
        <dt>Status</dt><dd>{item.status === 'ACTIVE' ? 'Active' : 'Revoked'}</dd>
      </dl>
      {item.status === 'ACTIVE' && <div className="dialog-actions">
        {confirming && <p>Revoke this certificate for {item.learner.name}?</p>}
        <button className="button danger" disabled={busy} onClick={() => {
          if (confirming) void revoke();
          else setConfirming(true);
        }}>{busy ? 'Revoking…' : confirming ? 'Confirm revocation' : 'Revoke certificate'}</button>
        {confirming && <button className="button" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>}
      </div>}
    </>}
  </Dialog>;
}

const reasons: Record<Extract<IssueResult, { reason: string }>['reason'], string> = {
  NOT_COMPLETED: 'Course not completed',
  ALREADY_CERTIFIED: 'Already certified',
  SERIAL_UNAVAILABLE: 'A unique serial number could not be allocated',
};

export function BulkIssueDialog({ token, onClose, onChanged }: {
  token: string; onClose: () => void; onChanged: () => void;
}) {
  const [courses, setCourses] = useState<Course[]>();
  const [courseId, setCourseId] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BulkResult>();
  const attempt = useRef<{ courseId: number; key: string } | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    json<{ items: Course[] }>(token, '/courses', { signal: controller.signal })
      .then(({ items }) => {
        setCourses(items);
        setCourseId(items[0]?.id ?? 0);
      })
      .catch((error) => { if (!controller.signal.aborted) setError(errorMessage(error)); });
    return () => controller.abort();
  }, [token]);

  async function submit() {
    if (!courseId || busy) return;
    if (attempt.current?.courseId !== courseId) {
      attempt.current = { courseId, key: crypto.randomUUID() };
    }
    setBusy(true);
    setError('');
    try {
      const issued = await json<BulkResult>(token, '/certificates/bulk-issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.current.key },
        body: JSON.stringify({ courseId }),
      });
      setResult(issued);
      onChanged();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Issue certificates" busy={busy} onClose={onClose}>
    {error && <p className="error" role="alert">{error}</p>}
    {!courses && !error && <p role="status">Loading courses…</p>}
    {courses?.length === 0 && <p>No courses available.</p>}
    {!!courses?.length && !result && <form onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <p>Issue certificates to eligible learners enrolled in the selected course.</p>
      <label className="course-field">Course
        <select value={courseId} disabled={busy} onChange={(event) => setCourseId(Number(event.target.value))}>
          {courses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
        </select>
      </label>
      <div className="dialog-actions">
        <button className="button primary" disabled={busy || !courseId}>
          {busy ? 'Issuing…' : error ? 'Retry issuance' : 'Issue certificates'}
        </button>
      </div>
    </form>}
    {result && <>
      <p role="status" className="issue-summary">
        {result.summary.issued} issued · {result.summary.skipped} skipped · {result.summary.failed} failed
      </p>
      <ul className="issue-results">
        {result.results.map((item) => <li key={item.enrollmentId}>
          <strong>{item.learnerName}</strong><span>{item.outcome === 'issued' ? 'Issued' : reasons[item.reason]}</span>
        </li>)}
      </ul>
    </>}
  </Dialog>;
}
