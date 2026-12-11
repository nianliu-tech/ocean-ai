import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { demoActors } from '../shared/contracts.ts';
import type { Actor, CertificatePage, SortField } from '../shared/contracts.ts';
import { errorMessage, json } from './api.ts';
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
  const total = current?.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  return <main className="container">
    <div className="heading">
      <div>
        {actor && <p className="workspace-label">{actor.tenant.name} workspace</p>}
        <h1>Certificates</h1>
        <p className="subtitle">Review and manage training certificates.</p>
      </div>
    </div>
    {identityError && <p className="error" role="alert">{identityError}</p>}
    <section className="panel" aria-label="Certificate results">
      <div className="toolbar">
        <form className="search" onSubmit={(event) => {
          event.preventDefault();
          setQuery(search.trim());
          setPage(1);
        }}>
          <input type="search" value={search} maxLength={100} aria-label="Learner name or serial number"
            placeholder="Search learner or serial number" onChange={(event) => {
              const value = event.target.value;
              setSearch(value);
              if (!value) { setQuery(''); setPage(1); }
            }} />
          <button type="submit" className="button">Search</button>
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
      <div className="table-scroll">
        <table>
          <thead><tr><th>Learner</th><th>Course</th><th>Serial number</th><th>Issued locally</th><th>Status</th></tr></thead>
          <tbody>
            {!current && <tr><td colSpan={5}><p className="notice" role="status">Loading certificates…</p></td></tr>}
            {current?.error && <tr><td colSpan={5}><div className="notice error" role="alert">
              {current.error} <button className="button" onClick={() => setRefresh((value) => value + 1)}>Retry</button>
            </div></td></tr>}
            {current?.data?.items.length === 0 && <tr><td colSpan={5}>
              <p className="notice" role="status">No certificates found.</p>
            </td></tr>}
            {current?.data?.items.map((item) => <tr key={item.id}>
              <td className="learner">{item.learner.name}</td>
              <td>{item.course.title}</td>
              <td className="serial">{item.serialNumber}</td>
              <td className="issued">{item.issuedLocalDateTime.replace('T', ' ').slice(0, 16)}</td>
              <td><span className={item.status === 'ACTIVE' ? 'badge active' : 'badge'}>
                {item.status === 'ACTIVE' ? 'Active' : 'Revoked'}
              </span></td>
            </tr>)}
          </tbody>
        </table>
      </div>
      <footer className="pagination">
        <span>{current?.data && `${total.toLocaleString()} ${total === 1 ? 'certificate' : 'certificates'}`}</span>
        <div>
          <button className="button" disabled={page <= 1}
            onClick={() => setPage((value) => value - 1)}>Previous</button>
          <span>Page {page}{current?.data && ` of ${pages}`}</span>
          <button className="button" disabled={!current?.data || page >= pages}
            onClick={() => setPage((value) => value + 1)}>Next</button>
        </div>
      </footer>
    </section>
  </main>;
}

createRoot(document.getElementById('root')!).render(<App />);
