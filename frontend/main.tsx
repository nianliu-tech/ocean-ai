import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { demoActors } from '../shared/contracts.ts';
import type { Actor, CertificatePage, SortField } from '../shared/contracts.ts';
import { errorMessage, json, request } from './api.ts';
import { BulkIssueDialog, CertificateDialog } from './dialogs.tsx';
import './style.css';

type DemoActor = keyof typeof demoActors;
const pageSize = 10;

function App() {
  const [selected, setSelected] = useState<DemoActor>('east');
  return <>
    <header className="topbar">
      <div className="topbar-inner">
        <div className="wordmark"><span className="brand-mark" aria-hidden="true">O</span> Ocean AI</div>
        <label className="actor-select">
          <span>Demo administrator</span>
          <select value={selected} onChange={(event) => setSelected(event.target.value as DemoActor)}>
            {Object.entries(demoActors).map(([id, actor]) =>
              <option key={id} value={id}>{actor.label}</option>)}
          </select>
        </label>
      </div>
    </header>
    <Workspace key={selected} token={demoActors[selected].token} />
  </>;
}

function Workspace({ token }: { token: string }) {
  const [actor, setActor] = useState<Actor>();
  const [identityError, setIdentityError] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortField>('issuedDate');
  const [direction, setDirection] = useState('desc');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: CertificatePage; error?: string }>();
  const [selectedCertificate, setSelectedCertificate] = useState<number>();
  const [courseDialog, setCourseDialog] = useState<'review' | 'issue'>();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const filters = new URLSearchParams({ q: query, sort, direction });
  const listParams = new URLSearchParams(filters);
  listParams.set('page', String(page));
  listParams.set('pageSize', String(pageSize));
  const route = '/certificates?' + listParams.toString();
  const key = route + '#' + refresh;

  useEffect(() => {
    const controller = new AbortController();
    json<Actor>(token, '/me', { signal: controller.signal })
      .then(setActor)
      .catch((error) => { if (!controller.signal.aborted) setIdentityError(errorMessage(error)); });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    const controller = new AbortController();
    json<CertificatePage>(token, route, { signal: controller.signal })
      .then((data) => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ key, error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [key, route, token]);

  const current = result?.key === key ? result : undefined;
  const loading = !current;
  const visibleItems = (loading ? result : current)?.data?.items;
  const total = current?.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  let resultSummary = 'Loading certificates…';
  if (loading && query) resultSummary = 'Searching for “' + query + '”…';
  if (current?.error) resultSummary = 'Unable to load certificates.';
  if (current?.data) {
    resultSummary = `${total.toLocaleString()} ${total === 1 ? 'certificate' : 'certificates'}`;
    if (query) resultSummary += ` matching “${query}”`;
  }

  async function downloadCsv() {
    setExporting(true);
    setExportError('');
    try {
      const response = await request(token, '/certificates/export?' + filters.toString());
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = 'certificates.csv';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      setExportError(errorMessage(error));
    } finally {
      setExporting(false);
    }
  }

  const reload = () => setRefresh((value) => value + 1);

  return <main className="container">
    <div className="heading">
      <div>
        {actor && <p className="workspace-label">{actor.tenant.name} workspace</p>}
        <h1>Certificates</h1>
        <p className="subtitle">Review and manage training certificates.</p>
      </div>
      <div className="actions">
        <button className="button" disabled={!actor} onClick={() => setCourseDialog('review')}>Course learners</button>
        <button className="button" disabled={!actor || exporting} onClick={() => void downloadCsv()}>
          {exporting ? 'Preparing CSV…' : 'Export CSV'}
        </button>
        <button className="button primary" disabled={!actor} onClick={() => setCourseDialog('issue')}>
          Issue certificates
        </button>
      </div>
    </div>
    {exportError && <p className="error" role="alert">{exportError}</p>}
    {identityError && <p className="error" role="alert">{identityError}</p>}
    <section className="panel" aria-label="Certificate results">
      <div className="toolbar">
        <form className="search" onSubmit={(event) => {
          event.preventDefault();
          const submittedQuery = search.trim();
          if (submittedQuery === query && page === 1) reload();
          setQuery(submittedQuery);
          setPage(1);
        }}>
          <input type="search" value={search} maxLength={100} aria-label="Learner name or serial number"
            placeholder="Search learner or serial number" onChange={(event) => {
              const value = event.target.value;
              setSearch(value);
              if (!value) { setQuery(''); setPage(1); }
            }} />
          <button type="submit" className="button search-button">Search</button>
        </form>
        <div className="sort">
          <label htmlFor="sort">Sort by</label>
          <select id="sort" value={sort} onChange={(event) => {
            setSort(event.target.value as SortField); setPage(1);
          }}>
            <option value="issuedDate">Issue date</option>
            <option value="learnerName">Learner</option>
            <option value="serialNumber">Serial number</option>
          </select>
          <select aria-label="Sort direction" value={direction}
            onChange={(event) => { setDirection(event.target.value); setPage(1); }}>
            <option value="desc">Descending</option>
            <option value="asc">Ascending</option>
          </select>
        </div>
      </div>
      <div className="search-feedback" role="status">
        {loading && <span className="search-spinner" aria-hidden="true" />}
        <span key={key} className={query && current?.data ? 'search-match' : undefined}>{resultSummary}</span>
      </div>
      <div className={`table-scroll${loading ? ' is-loading' : ''}`} aria-busy={loading}>
        <table>
          <thead><tr><th>Learner</th><th>Course</th><th>Serial number</th><th>Issued locally</th><th>Status</th></tr></thead>
          <tbody>
            {loading && !visibleItems?.length && <tr><td colSpan={5}><p className="notice">Loading certificates…</p></td></tr>}
            {current?.error && <tr><td colSpan={5}><div className="notice error" role="alert">
              {current.error} <button className="button" onClick={() => setRefresh((value) => value + 1)}>Retry</button>
            </div></td></tr>}
            {current?.data?.items.length === 0 && <tr><td colSpan={5}>
              <p className="notice">No certificates found.</p>
            </td></tr>}
            {visibleItems?.map((item) => <tr key={item.id}>
              <td className="learner">{item.learner.name}</td>
              <td>{item.course.title}</td>
              <td className="serial"><button className="serial-link" aria-label={`Open certificate ${item.serialNumber}`}
                onClick={() => setSelectedCertificate(item.id)}>{item.serialNumber}</button></td>
              <td className="issued">{item.issuedLocalDateTime.replace('T', ' ').slice(0, 16)}</td>
              <td><span className={item.status === 'ACTIVE' ? 'badge active' : 'badge'}>
                {item.status === 'ACTIVE' ? 'Active' : 'Revoked'}
              </span></td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <footer className="pagination">
        <div>
          <button className="button" disabled={loading || page <= 1}
            onClick={() => setPage((value) => value - 1)}>Previous</button>
          <span>Page {page}{current?.data && ` of ${pages}`}</span>
          <button className="button" disabled={!current?.data || page >= pages}
            onClick={() => setPage((value) => value + 1)}>Next</button>
        </div>
      </footer>
    </section>
    {selectedCertificate !== undefined && <CertificateDialog id={selectedCertificate}
      token={token} onClose={() => setSelectedCertificate(undefined)} onChanged={reload} />}
    {courseDialog && <BulkIssueDialog token={token} reviewOnly={courseDialog === 'review'}
      onClose={() => setCourseDialog(undefined)} onChanged={reload} />}
  </main>;
}

createRoot(document.getElementById('root')!).render(<App />);
