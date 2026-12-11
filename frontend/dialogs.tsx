import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { BulkResult, Certificate, Course, CourseLearnerPage, IssueResult, LearnerIssuanceStatus } from '../shared/contracts.ts';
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
      {item.status === 'REVOKED' && <p className="subtitle">This enrollment is excluded from bulk issuance.</p>}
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
  CERTIFICATE_REVOKED: 'Certificate revoked · reissue unavailable',
  SERIAL_UNAVAILABLE: 'A unique serial number could not be allocated',
};

const learnerStatuses: Record<LearnerIssuanceStatus, string> = { ...reasons, ELIGIBLE: 'Eligible to issue' };
const rosterPageSize = 10;

export function BulkIssueDialog({ token, reviewOnly, onClose, onChanged }: {
  token: string; reviewOnly: boolean; onClose: () => void; onChanged: () => void;
}) {
  const [courses, setCourses] = useState<Course[]>();
  const [courseId, setCourseId] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BulkResult>();
  const [page, setPage] = useState(1);
  const [rosterRetry, setRosterRetry] = useState(0);
  const [rosterResponse, setRosterResponse] = useState<{ key: string; data?: CourseLearnerPage; error?: string }>();
  const attempt = useRef<{ courseId: number; key: string } | undefined>(undefined);
  const rosterRoute = `/courses/${courseId}/learners?page=${page}&pageSize=${rosterPageSize}`;
  const rosterKey = rosterRoute + '#' + rosterRetry;
  const roster = rosterResponse?.key === rosterKey ? rosterResponse : undefined;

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

  useEffect(() => {
    if (!courseId) return;
    const controller = new AbortController();
    json<CourseLearnerPage>(token, rosterRoute, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setRosterResponse({ key: rosterKey, data }); })
      .catch((error) => {
        if (!controller.signal.aborted) setRosterResponse({ key: rosterKey, error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [courseId, rosterKey, rosterRoute, token]);

  async function submit() {
    if (reviewOnly || !roster?.data?.total || busy) return;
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

  return <Dialog title={reviewOnly ? 'Course learners' : 'Issue certificates'} busy={busy} onClose={onClose}>
    {error && <p className="error" role="alert">{error}</p>}
    {!courses && !error && <p role="status">Loading courses…</p>}
    {courses?.length === 0 && <p>No courses available.</p>}
    {!!courses?.length && !result && <form onSubmit={(event) => {
      event.preventDefault();
      void submit();
    }}>
      <p>{reviewOnly ? 'Review completion and certificate eligibility for each learner.' :
        'Issue certificates to all eligible learners in the selected course.'}</p>
      <label className="course-field">Course
        <select value={courseId} disabled={busy} onChange={(event) => {
          setCourseId(Number(event.target.value));
          setPage(1);
          setError('');
        }}>
          {courses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
        </select>
      </label>
      {!roster && <p role="status">Loading learners…</p>}
      {roster?.error && <p className="error" role="alert">{roster.error}{' '}
        <button type="button" className="button" onClick={() => setRosterRetry((value) => value + 1)}>Retry loading learners</button>
      </p>}
      {roster?.data && (roster.data.total === 0 ? <p>No enrolled learners.</p> : <>
        <p className="subtitle" role="status">{roster.data.total.toLocaleString()} enrolled {roster.data.total === 1 ? 'learner' : 'learners'}</p>
        <div className="table-scroll"><table className="learner-roster" aria-label="Course enrollments">
          <thead><tr><th scope="col">Learner</th><th scope="col">Completion</th><th scope="col">Issuance status</th></tr></thead>
          <tbody>{roster.data.items.map((learner) => <tr key={learner.enrollmentId}>
            <th scope="row">{learner.learnerName}</th><td>{learner.completed ? 'Completed' : 'Incomplete'}</td>
            <td>{learnerStatuses[learner.status]}</td>
          </tr>)}</tbody>
        </table></div>
        {roster.data.total > rosterPageSize && <div className="pagination">
          <button type="button" className="button" disabled={busy || page === 1} onClick={() => setPage(page - 1)}>Previous learners</button>
          <span>Page {page} of {Math.ceil(roster.data.total / rosterPageSize)}</span>
          <button type="button" className="button" disabled={busy || page * rosterPageSize >= roster.data.total} onClick={() => setPage(page + 1)}>Next learners</button>
        </div>}
      </>)}
      {!reviewOnly && <div className="dialog-actions">
        <button className="button primary" disabled={busy || !roster?.data?.total}>
          {busy ? 'Issuing…' : error ? 'Retry issuance' : 'Issue certificates'}
        </button>
      </div>}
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
