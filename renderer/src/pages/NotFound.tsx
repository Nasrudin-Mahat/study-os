import { Link } from 'react-router-dom';

/**
 * A mistyped or stale hash route previously rendered the sidebar with a blank
 * content area, which reads as a broken app rather than a wrong address.
 */
export default function NotFound() {
  return (
    <div>
      <h1 className="page-title">Page not found</h1>
      <p className="page-sub">That address doesn't match anything in Study OS.</p>
      <Link className="btn" to="/">Back to Today</Link>
    </div>
  );
}
